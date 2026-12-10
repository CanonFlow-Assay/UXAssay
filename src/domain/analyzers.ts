import { findUxRule, uxRuleCatalog } from './catalog.js';
import {
  apcaLightnessContrast,
  lookupTokenColor,
  wcagContrastRatio
} from './contrast.js';
import type {
  A2uiComponentNode,
  A2uiStreamSpec,
  AtomicOutcomeTag,
  Certainty,
  EightStateMatrix,
  Finding,
  FlowState,
  Hasher,
  ObservedSourceFile,
  RuleLifecycle,
  RuleOutcomeRecord,
  ScreenStateDeclaration,
  UxContract,
  UxFlow,
  UxLayer,
  WaiverGrant
} from './model.js';
import { mergeSort } from './model.js';

export interface StaticAnalysisOutput {
  readonly findings: readonly Finding[];
  readonly ruleOutcomes: readonly RuleOutcomeRecord[];
}

interface RawFindingSpec {
  readonly ruleId: string;
  readonly severity: 'error' | 'warning';
  readonly certainty?: Certainty;
  readonly lifecycle?: RuleLifecycle;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
  readonly observed: string;
  readonly expected: string;
}

const isWaived = (
  pinnedReviewDate: string,
  waivers: readonly WaiverGrant[],
  ruleId: string,
  fingerprint: string
): boolean =>
  waivers.some(
    (grant) =>
      grant.ruleId === ruleId &&
      grant.fingerprint === fingerprint &&
      grant.expires.localeCompare(pinnedReviewDate) >= 0
  );

const materializeFinding = (
  spec: RawFindingSpec,
  contractPath: string,
  pinnedReviewDate: string,
  waivers: readonly WaiverGrant[],
  hash: Hasher
): Finding => {
  const rule = findUxRule(spec.ruleId);
  const layer: UxLayer = rule !== undefined ? rule.layer : 'Flows';
  const lifecycle: RuleLifecycle =
    spec.lifecycle !== undefined
      ? spec.lifecycle
      : rule !== undefined
        ? rule.lifecycle
        : 'Admitted';
  const certainty: Certainty =
    spec.certainty !== undefined
      ? spec.certainty
      : rule !== undefined
        ? rule.certainty
        : 'Deterministic';
  const remediation =
    rule !== undefined ? rule.remediation : 'Inspect the UX contract obligation.';
  const targetPath = spec.path.length > 0 ? spec.path : contractPath;
  const fingerprint = hash(
    `${spec.ruleId}|${targetPath}|${String(spec.line)}|${spec.observed}|${spec.message}`
  );
  return {
    ruleId: spec.ruleId,
    layer,
    severity: spec.severity,
    lifecycle,
    certainty,
    path: targetPath,
    line: spec.line,
    column: spec.column,
    message: spec.message,
    observed: spec.observed,
    expected: spec.expected,
    remediation,
    fingerprint,
    waived: isWaived(pinnedReviewDate, waivers, spec.ruleId, fingerprint)
  };
};

const bfsReachable = (
  states: readonly FlowState[],
  frontier: readonly string[],
  visited: readonly string[]
): readonly string[] => {
  if (frontier.length === 0) return visited;
  const currentId = frontier.at(0);
  if (currentId === undefined) return visited;
  const restFrontier = frontier.slice(1);
  if (visited.includes(currentId)) {
    return bfsReachable(states, restFrontier, visited);
  }
  const nextVisited = [...visited, currentId];
  const node = states.find((s) => s.id === currentId);
  if (node === undefined) {
    return bfsReachable(states, restFrontier, nextVisited);
  }
  const outgoing = [
    ...node.transitions.map((t) => t.target),
    ...(node.onFailure !== null ? [node.onFailure] : [])
  ].filter((target) => !nextVisited.includes(target));
  return bfsReachable(states, [...restFrontier, ...outgoing], nextVisited);
};

interface PathNode {
  readonly stateId: string;
  readonly taps: number;
  readonly screens: readonly string[];
}

const shortestPathToGoal = (
  flow: UxFlow,
  queue: readonly PathNode[],
  seen: readonly string[]
): PathNode | null => {
  if (queue.length === 0) return null;
  const head = queue.at(0);
  if (head === undefined) return null;
  if (head.stateId === flow.firstValueState) return head;
  const tail = queue.slice(1);
  if (seen.includes(head.stateId)) {
    return shortestPathToGoal(flow, tail, seen);
  }
  const nextSeen = [...seen, head.stateId];
  const state = flow.states.find((s) => s.id === head.stateId);
  if (state === undefined) {
    return shortestPathToGoal(flow, tail, nextSeen);
  }
  const neighbors: readonly PathNode[] = state.transitions.map((tr) => {
    const targetState = flow.states.find((s) => s.id === tr.target);
    const screenId = targetState !== undefined ? targetState.screenId : null;
    const nextScreens =
      screenId !== null && !head.screens.includes(screenId)
        ? [...head.screens, screenId]
        : head.screens;
    return {
      stateId: tr.target,
      taps: head.taps + (tr.isUserTap ? 1 : 0),
      screens: nextScreens
    };
  });
  const orderedQueue = mergeSort(
    [...tail, ...neighbors],
    (a, b) => a.taps - b.taps || a.screens.length - b.screens.length
  );
  return shortestPathToGoal(flow, orderedQueue, nextSeen);
};

const checkFlows = (contract: UxContract, contractPath: string): readonly RawFindingSpec[] => {
  const screenIds = contract.screens.map((s) => s.id);
  const referencedScreens = contract.flows.flatMap((f) =>
    f.states.flatMap((s) => (s.screenId !== null ? [s.screenId] : []))
  );

  const orphanScreenFindings: readonly RawFindingSpec[] = contract.screens
    .filter((screen) => !referencedScreens.includes(screen.id))
    .map((screen) => ({
      ruleId: 'UXA-FLOW-002',
      severity: 'error',
      path: contractPath,
      line: 1,
      column: 1,
      message: `Orphan screen '${screen.id}' is not referenced by any flow state.`,
      observed: `screen '${screen.id}' has 0 flow bindings`,
      expected: 'Every screen referenced by >= 1 reachable flow state'
    }));

  const perFlowFindings = contract.flows.flatMap((flow): readonly RawFindingSpec[] => {
    const stateIds = flow.states.map((s) => s.id);
    const initialState = flow.states.find((s) => s.id === flow.initial);
    const reachable =
      initialState !== undefined ? bfsReachable(flow.states, [flow.initial], []) : [];

    const missingInitial: readonly RawFindingSpec[] =
      initialState === undefined
        ? [
            {
              ruleId: 'UXA-FLOW-001',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Flow '${flow.id}' initial state '${flow.initial}' does not exist.`,
              observed: `initial='${flow.initial}' absent`,
              expected: 'initial state present in flow.states'
            }
          ]
        : [];

    const unreachableFindings: readonly RawFindingSpec[] = flow.states
      .filter((s) => !reachable.includes(s.id))
      .map((s) => ({
        ruleId: 'UXA-FLOW-001',
        severity: 'error',
        path: contractPath,
        line: 1,
        column: 1,
        message: `State '${s.id}' in flow '${flow.id}' is unreachable from '${flow.initial}'.`,
        observed: `unreachable state '${flow.id}.${s.id}'`,
        expected: `path from '${flow.initial}' to '${s.id}'`
      }));

    const missingScreenRefFindings: readonly RawFindingSpec[] = flow.states
      .filter((s) => s.screenId !== null && !screenIds.includes(s.screenId))
      .map((s) => ({
        ruleId: 'UXA-FLOW-002',
        severity: 'error',
        path: contractPath,
        line: 1,
        column: 1,
        message: `Flow '${flow.id}' state '${s.id}' references undeclared screen '${String(s.screenId)}'.`,
        observed: `screenId='${String(s.screenId)}'`,
        expected: `screenId in [${screenIds.join(', ')}]`
      }));

    const hasTerminal = flow.states.some((s) => s.kind === 'terminal');
    const terminalFinding: readonly RawFindingSpec[] = !hasTerminal
      ? [
          {
            ruleId: 'UXA-FLOW-003',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Flow '${flow.id}' declares no terminal completion state.`,
            observed: '0 states with kind="terminal"',
            expected: '>= 1 terminal completion state'
          }
        ]
      : [];

    const deadEndFindings: readonly RawFindingSpec[] = flow.states.flatMap(
      (s): readonly RawFindingSpec[] => {
        if (s.kind === 'terminal') return [];
        const validTargets = [
          ...s.transitions.map((t) => t.target),
          ...(s.onFailure !== null ? [s.onFailure] : [])
        ].filter((target) => stateIds.includes(target) && target !== s.id);
        if (validTargets.length === 0) {
          return [
            {
              ruleId: 'UXA-FLOW-003',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Non-terminal state '${flow.id}.${s.id}' (${s.kind}) is a dead end with no valid outgoing recovery transition.`,
              observed: '0 outgoing transitions to another declared state',
              expected: '>= 1 outgoing transition or recovery target'
            }
          ];
        }
        return [];
      }
    );

    const asyncFindings: readonly RawFindingSpec[] = flow.states.flatMap(
      (s): readonly RawFindingSpec[] => {
        if (s.kind !== 'async') return [];
        const badTimeout =
          s.timeoutMs === null || s.timeoutMs <= 0 || s.timeoutMs > 60000;
        const badFailure = s.onFailure === null || !stateIds.includes(s.onFailure);
        if (badTimeout || badFailure) {
          return [
            {
              ruleId: 'UXA-FLOW-004',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Async state '${flow.id}.${s.id}' must declare finite timeoutMs (1..60000) and valid onFailure state.`,
              observed: `timeoutMs=${String(s.timeoutMs)}, onFailure=${String(s.onFailure)}`,
              expected: 'timeoutMs in 1..60000 and onFailure in flow.states'
            }
          ];
        }
        return [];
      }
    );

    const initScreen =
      initialState !== undefined && initialState.screenId !== null
        ? [initialState.screenId]
        : [];
    const bestPath =
      initialState !== undefined
        ? shortestPathToGoal(
            flow,
            [{ stateId: flow.initial, taps: 0, screens: initScreen }],
            []
          )
        : null;

    const klmFindings: readonly RawFindingSpec[] =
      bestPath === null
        ? [
            {
              ruleId: 'UXA-FLOW-005',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Flow '${flow.id}' firstValueState '${flow.firstValueState}' is unreachable from '${flow.initial}'.`,
              observed: 'no path to firstValueState',
              expected: `<= ${String(contract.budgets.tapsToFirstValueMax)} taps and <= ${String(contract.budgets.screensToFirstValueMax)} screens`
            }
          ]
        : bestPath.taps > contract.budgets.tapsToFirstValueMax ||
            bestPath.screens.length > contract.budgets.screensToFirstValueMax
          ? [
              {
                ruleId: 'UXA-FLOW-005',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `Flow '${flow.id}' path to first value exceeds interaction budget.`,
                observed: `${String(bestPath.taps)} taps across ${String(bestPath.screens.length)} screens`,
                expected: `<= ${String(contract.budgets.tapsToFirstValueMax)} taps across <= ${String(contract.budgets.screensToFirstValueMax)} screens`
              }
            ]
          : [];

    const resumableFinding: readonly RawFindingSpec[] = !flow.states.some((s) => s.resumable)
      ? [
          {
            ruleId: 'UXA-EDGE-004',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Flow '${flow.id}' has zero resumable states for process-death survival.`,
            observed: '0 states with resumable=true',
            expected: '>= 1 active interactive state marked resumable=true'
          }
        ]
      : [];

    const errorStateIds = flow.states
      .filter((s) => s.kind === 'error')
      .map((s) => s.id);
    const transitionDraftLossFindings: readonly RawFindingSpec[] = flow.states.flatMap((s) =>
      s.transitions
        .filter((tr) => errorStateIds.includes(tr.target) && !tr.preservesDraft)
        .map(
          (tr): RawFindingSpec => ({
            ruleId: 'UXA-EDGE-002',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Transition '${flow.id}.${s.id} --(${tr.event})--> ${tr.target}' discards user draft data.`,
            observed: 'preservesDraft=false on error transition',
            expected: 'preservesDraft=true'
          })
        )
    );

    return [
      ...missingInitial,
      ...unreachableFindings,
      ...missingScreenRefFindings,
      ...terminalFinding,
      ...deadEndFindings,
      ...asyncFindings,
      ...klmFindings,
      ...resumableFinding,
      ...transitionDraftLossFindings
    ];
  });

  return [...orphanScreenFindings, ...perFlowFindings];
};

const eightStateEntries = (
  matrix: EightStateMatrix
): readonly { readonly name: string; readonly decl: ScreenStateDeclaration }[] => [
  { name: 'firstRunEmpty', decl: matrix.firstRunEmpty },
  { name: 'loading', decl: matrix.loading },
  { name: 'partialStale', decl: matrix.partialStale },
  { name: 'userError', decl: matrix.userError },
  { name: 'systemError', decl: matrix.systemError },
  { name: 'offline', decl: matrix.offline },
  { name: 'authPermission', decl: matrix.authPermission },
  { name: 'extremeContent', decl: matrix.extremeContent }
];

const rawJargonPattern =
  /\b(HTTP\s*5\d\d|StackTrace|NullPointerException|UnhandledException|Traceback|ERR_[A-Z0-9_]+)\b/i;

const checkEdgeMatrix = (
  contract: UxContract,
  contractPath: string
): readonly RawFindingSpec[] =>
  contract.screens.flatMap((screen): readonly RawFindingSpec[] => {
    const entries = eightStateEntries(screen.states);

    const completenessFindings: readonly RawFindingSpec[] = entries.flatMap(
      ({ name, decl }): readonly RawFindingSpec[] => {
        const text = decl.kind === 'supported' ? decl.summary.trim() : decl.reason.trim();
        if (text.length < 4) {
          return [
            {
              ruleId: 'UXA-EDGE-001',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Screen '${screen.id}' state '${name}' lacks an explicit specification or na reason.`,
              observed: `${decl.kind} text='${text}'`,
              expected: 'Non-empty behavioral specification or na justification (>= 4 chars)'
            }
          ];
        }
        return [];
      }
    );

    const draftCriticalNames = ['userError', 'systemError', 'offline', 'authPermission'];
    const draftFindings: readonly RawFindingSpec[] = entries.flatMap(
      ({ name, decl }): readonly RawFindingSpec[] => {
        if (
          draftCriticalNames.includes(name) &&
          decl.kind === 'supported' &&
          !decl.preservesDraft
        ) {
          return [
            {
              ruleId: 'UXA-EDGE-002',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Screen '${screen.id}' state '${name}' fails to preserve user-entered draft data.`,
              observed: 'preservesDraft=false',
              expected: 'preservesDraft=true'
            }
          ];
        }
        return [];
      }
    );

    const taxonomyNames = ['userError', 'systemError'];
    const taxonomyFindings: readonly RawFindingSpec[] = entries.flatMap(
      ({ name, decl }): readonly RawFindingSpec[] => {
        if (!taxonomyNames.includes(name) || decl.kind !== 'supported') return [];
        const missingClass = decl.errorClass === null;
        const hasRawJargon = rawJargonPattern.test(decl.summary);
        if (missingClass || hasRawJargon) {
          return [
            {
              ruleId: 'UXA-EDGE-003',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Screen '${screen.id}' state '${name}' must assign a 4-class errorClass and use jargon-free recovery copy.`,
              observed: `errorClass=${String(decl.errorClass)}, summary='${decl.summary}'`,
              expected:
                'errorClass in [user-fixable, retryable, degraded, fatal] with human recovery copy'
            }
          ];
        }
        return [];
      }
    );

    return [...completenessFindings, ...draftFindings, ...taxonomyFindings];
  });

const checkTokens = (
  contract: UxContract,
  contractPath: string
): readonly RawFindingSpec[] => {
  const lightKeys = mergeSort(
    contract.tokens.light.map((t) => t.key),
    (a, b) => a.localeCompare(b)
  );
  const darkKeys = mergeSort(
    contract.tokens.dark.map((t) => t.key),
    (a, b) => a.localeCompare(b)
  );

  const symmetryFindings: readonly RawFindingSpec[] =
    lightKeys.join(',') !== darkKeys.join(',')
      ? [
          {
            ruleId: 'UXA-TOK-001',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: 'Light and dark semantic token keys are asymmetric.',
            observed: `light=[${lightKeys.join(', ')}] vs dark=[${darkKeys.join(', ')}]`,
            expected: 'Identical semantic role keys in light and dark token sets'
          }
        ]
      : [];

  const contrastFindings: readonly RawFindingSpec[] = contract.tokens.pairs.flatMap((pair) => {
    const minRatio = pair.usage === 'body-text' ? 4.5 : 3.0;
    const themes: readonly {
      readonly mode: 'light' | 'dark';
      readonly palette: readonly { readonly key: string; readonly value: string }[];
    }[] = [
      { mode: 'light', palette: contract.tokens.light },
      { mode: 'dark', palette: contract.tokens.dark }
    ];

    return themes.flatMap(({ mode, palette }): readonly RawFindingSpec[] => {
      const fg = lookupTokenColor(palette, pair.foregroundKey);
      const bg = lookupTokenColor(palette, pair.backgroundKey);
      if (fg.kind === 'err' || bg.kind === 'err') {
        return [
          {
            ruleId: 'UXA-TOK-001',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Token contrast pair '${pair.id}' (${mode}) could not resolve hex colors.`,
            observed: `${pair.foregroundKey} on ${pair.backgroundKey}`,
            expected: 'Valid #RRGGBB or alias token references'
          }
        ];
      }
      const ratio = wcagContrastRatio(fg.value, bg.value);
      const wcagFail: readonly RawFindingSpec[] =
        ratio < minRatio
          ? [
              {
                ruleId: 'UXA-TOK-001',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `Token pair '${pair.id}' (${mode}) contrast ${ratio.toFixed(2)}:1 is below WCAG 2.2 AA ${minRatio.toFixed(1)}:1.`,
                observed: `${ratio.toFixed(2)}:1 (${pair.foregroundKey} on ${pair.backgroundKey})`,
                expected: `>= ${minRatio.toFixed(1)}:1 for ${pair.usage}`
              }
            ]
          : [];

      const apca = apcaLightnessContrast(fg.value, bg.value);
      const apcaAdvisory: readonly RawFindingSpec[] =
        pair.usage === 'body-text' && apca < 60
          ? [
              {
                ruleId: 'UXA-TOK-004',
                severity: 'warning',
                certainty: 'Heuristic',
                lifecycle: 'Advisory',
                path: contractPath,
                line: 1,
                column: 1,
                message: `Advisory outdoor sunlight review: '${pair.id}' (${mode}) APCA Lc=${apca.toFixed(1)} (< 60).`,
                observed: `APCA Lc=${apca.toFixed(1)}`,
                expected: 'APCA Lc >= 60 for bright outdoor sunlight legibility'
              }
            ]
          : [];

      return [...wcagFail, ...apcaAdvisory];
    });
  });

  const hasTamilLocale = contract.locales.some(
    (loc) => loc.toLowerCase() === 'ta' || loc.toLowerCase().startsWith('ta-')
  );
  const tamilMin = Math.max(1.6, contract.budgets.tamilLineHeightMin);
  const tamilFindings: readonly RawFindingSpec[] = contract.tokens.typography.flatMap(
    (typo): readonly RawFindingSpec[] => {
      const checksTamil =
        typo.scripts.some((s) => s.toLowerCase() === 'tamil' || s.toLowerCase() === 'ta') ||
        (hasTamilLocale && typo.role.toLowerCase().includes('body'));
      if (checksTamil && typo.lineHeightRatio < tamilMin) {
        return [
          {
            ruleId: 'UXA-TOK-002',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Typography role '${typo.role}' lineHeightRatio ${typo.lineHeightRatio.toFixed(2)} risks clipping Tamil vowel diacritics.`,
            observed: `lineHeightRatio=${typo.lineHeightRatio.toFixed(2)}`,
            expected: `>= ${tamilMin.toFixed(2)}`
          }
        ];
      }
      return [];
    }
  );

  const strata = contract.tokens.zStrata;
  const strataDisordered = strata.some((item, idx) => {
    if (idx === 0) return false;
    const prev = strata.at(idx - 1);
    return prev !== undefined && item.zIndex <= prev.zIndex;
  });

  const strataFindings: readonly RawFindingSpec[] =
    strata.length < 3 || strataDisordered
      ? [
          {
            ruleId: 'UXA-TOK-003',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: 'zStrata must define >= 3 strictly increasing elevation strata.',
            observed: strata.map((s) => `${s.name}:${String(s.zIndex)}`).join(', '),
            expected: 'Strictly increasing zIndex order (e.g. base < sticky < drawer < modal < toast)'
          }
        ]
      : [];
  const modalStackFindings: readonly RawFindingSpec[] = contract.tokens.allowStackedModals
    ? [
        {
          ruleId: 'UXA-TOK-003',
          severity: 'error',
          path: contractPath,
          line: 1,
          column: 1,
          message: 'Stacked modals (modal-over-modal) are forbidden.',
          observed: 'allowStackedModals=true',
          expected: 'allowStackedModals=false'
        }
      ]
    : [];
  const zFindings: readonly RawFindingSpec[] = [
    ...strataFindings,
    ...modalStackFindings,
    ...contract.screens
      .filter((s) => !s.focusNotObscured)
      .map(
        (s): RawFindingSpec => ({
          ruleId: 'UXA-TOK-003',
          severity: 'error',
          path: contractPath,
          line: 1,
          column: 1,
          message: `Screen '${s.id}' violates WCAG 2.2 SC 2.4.11 Focus Not Obscured.`,
          observed: 'focusNotObscured=false',
          expected: 'focusNotObscured=true with sticky-bar scroll-padding/inset clearance'
        })
      )
  ];

  const motionFindings: readonly RawFindingSpec[] = !contract.tokens.reducedMotionFallback
    ? [
        {
          ruleId: 'UXA-TOK-004',
          severity: 'error',
          path: contractPath,
          line: 1,
          column: 1,
          message: 'Tokens must declare reducedMotionFallback=true.',
          observed: 'reducedMotionFallback=false',
          expected: 'reducedMotionFallback=true'
        }
      ]
    : [];

  return [
    ...symmetryFindings,
    ...contrastFindings,
    ...tamilFindings,
    ...zFindings,
    ...motionFindings
  ];
};

const checkLoadAndFormFactors = (
  contract: UxContract,
  contractPath: string
): readonly RawFindingSpec[] => {
  const navFinding: readonly RawFindingSpec[] =
    contract.mobileBottomNavCount > contract.budgets.mobileBottomNavMax
      ? [
          {
            ruleId: 'UXA-LOAD-001',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Mobile bottom navigation count (${String(contract.mobileBottomNavCount)}) exceeds budget (${String(contract.budgets.mobileBottomNavMax)}).`,
            observed: `mobileBottomNavCount=${String(contract.mobileBottomNavCount)}`,
            expected: `<= ${String(contract.budgets.mobileBottomNavMax)}`
          }
        ]
      : [];

  const screenBudgetFindings: readonly RawFindingSpec[] = contract.screens.flatMap(
    (screen): readonly RawFindingSpec[] => {
      const overBudget =
        screen.primaryActions > contract.budgets.primaryActionsMax ||
        screen.decisions > contract.budgets.decisionsPerScreenMax ||
        screen.formFields > contract.budgets.formFieldsMax;
      const budgetItems: readonly RawFindingSpec[] = overBudget
        ? [
            {
              ruleId: 'UXA-LOAD-001',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `Screen '${screen.id}' exceeds cognitive load budgets.`,
              observed: `primaryActions=${String(screen.primaryActions)}, decisions=${String(screen.decisions)}, formFields=${String(screen.formFields)}`,
              expected: `primaryActions<=${String(contract.budgets.primaryActionsMax)}, decisions<=${String(contract.budgets.decisionsPerScreenMax)}, formFields<=${String(contract.budgets.formFieldsMax)}`
            }
          ]
        : [];

      const formFactorItems: readonly RawFindingSpec[] = contract.formFactors.flatMap(
        (ff): readonly RawFindingSpec[] => {
          const layoutText =
            ff === 'mobile'
              ? screen.layouts.mobile.trim()
              : ff === 'tablet'
                ? screen.layouts.tablet.trim()
                : screen.layouts.web.trim();
          if (layoutText.length < 4) {
            return [
              {
                ruleId: 'UXA-LOAD-002',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `Screen '${screen.id}' omits layout specification for declared form factor '${ff}'.`,
                observed: `${ff}='${layoutText}'`,
                expected: `Non-empty adaptive layout grammar for '${ff}'`
              }
            ];
          }
          if (
            (ff === 'tablet' || ff === 'web') &&
            contract.formFactors.includes('mobile') &&
            layoutText === screen.layouts.mobile.trim()
          ) {
            return [
              {
                ruleId: 'UXA-LOAD-002',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `Screen '${screen.id}' reuses identical phone layout on '${ff}' instead of adaptive rail/split-pane grammar.`,
                observed: `${ff} layout identical to mobile ('${layoutText}')`,
                expected: 'Distinct adaptive rail, multi-column, or split-pane layout for tablet/web'
              }
            ];
          }
          return [];
        }
      );

      const minTarget = Math.max(24, contract.budgets.targetRecommendedPx);
      const targetAndAuthItems: readonly RawFindingSpec[] =
        screen.touchTargetPx < minTarget || !screen.allowsAuthPaste
          ? [
              {
                ruleId: 'UXA-LOAD-004',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `Screen '${screen.id}' fails touch-target minimum or accessible auth paste requirement.`,
                observed: `touchTargetPx=${String(screen.touchTargetPx)}, allowsAuthPaste=${String(screen.allowsAuthPaste)}`,
                expected: `touchTargetPx >= ${String(minTarget)} and allowsAuthPaste=true`
              }
            ]
          : [];

      return [...budgetItems, ...formFactorItems, ...targetAndAuthItems];
    }
  );

  const redundantEntryFindings: readonly RawFindingSpec[] = contract.flows.flatMap((flow) => {
    const distinctScreenIds = flow.states.reduce<readonly string[]>((acc, st) => {
      if (st.screenId !== null && !acc.includes(st.screenId)) {
        return [...acc, st.screenId];
      }
      return acc;
    }, []);

    const flowScreens = distinctScreenIds.flatMap((id) => {
      const found = contract.screens.find((s) => s.id === id);
      return found !== undefined ? [found] : [];
    });

    const unprefilledFields = flowScreens.flatMap((screen) =>
      screen.manualInputFieldIds
        .filter((fieldId) => !screen.prefilledFieldIds.includes(fieldId))
        .map((fieldId) => ({ screenId: screen.id, fieldId }))
    );

    const duplicatedFields = unprefilledFields.reduce<readonly string[]>((dups, entry, idx) => {
      const earlier = unprefilledFields
        .slice(0, idx)
        .some(
          (prev) =>
            prev.fieldId === entry.fieldId && prev.screenId !== entry.screenId
        );
      return earlier && !dups.includes(entry.fieldId) ? [...dups, entry.fieldId] : dups;
    }, []);

    return duplicatedFields.map(
      (fieldId): RawFindingSpec => ({
        ruleId: 'UXA-LOAD-003',
        severity: 'error',
        path: contractPath,
        line: 1,
        column: 1,
        message: `Flow '${flow.id}' requests manual entry of '${fieldId}' on multiple screens without prefill (WCAG 2.2 SC 3.3.7).`,
        observed: `duplicate unprefilled manual field '${fieldId}'`,
        expected: 'Field entered once and auto-prefilled on subsequent screens'
      })
    );
  });

  return [...navFinding, ...screenBudgetFindings, ...redundantEntryFindings];
};

const detectDagCycle = (
  nodes: readonly A2uiComponentNode[],
  currentId: string,
  ancestors: readonly string[]
): boolean => {
  if (ancestors.includes(currentId)) return true;
  const node = nodes.find((n) => n.id === currentId);
  if (node === undefined) return false;
  const nextAncestors = [...ancestors, currentId];
  return node.childIds.some((childId) => detectDagCycle(nodes, childId, nextAncestors));
};

const collectStreamReachable = (
  nodes: readonly A2uiComponentNode[],
  frontier: readonly string[],
  visited: readonly string[]
): readonly string[] => {
  if (frontier.length === 0) return visited;
  const head = frontier.at(0);
  if (head === undefined) return visited;
  const tail = frontier.slice(1);
  if (visited.includes(head)) return collectStreamReachable(nodes, tail, visited);
  const nextVisited = [...visited, head];
  const node = nodes.find((n) => n.id === head);
  const children = node !== undefined ? node.childIds : [];
  return collectStreamReachable(nodes, [...tail, ...children], nextVisited);
};

const checkA2ui = (contract: UxContract, contractPath: string): readonly RawFindingSpec[] => {
  const catalog = contract.a2ui.catalog;
  const minFloor = Math.max(24, contract.budgets.targetMinPx);

  const catalogHeaderFindings: readonly RawFindingSpec[] =
    catalog.protocolVersion !== '1.0' || !catalog.catalogId.startsWith('urn:')
      ? [
          {
            ruleId: 'UXA-A2UI-001',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: 'A2UI catalog must use protocolVersion "1.0" and a URN catalogId.',
            observed: `catalogId='${catalog.catalogId}', protocolVersion='${catalog.protocolVersion}'`,
            expected: 'catalogId starting with "urn:" and protocolVersion="1.0"'
          }
        ]
      : [];

  const catalogComponentFindings: readonly RawFindingSpec[] = catalog.components.flatMap(
    (comp): readonly RawFindingSpec[] => {
      if (comp.allowsRawHtmlOrScript) {
        return [
          {
            ruleId: 'UXA-A2UI-001',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `A2UI catalog component '${comp.name}' permits unsafe raw HTML or script injection.`,
            observed: 'allowsRawHtmlOrScript=true',
            expected: 'allowsRawHtmlOrScript=false'
          }
        ];
      }
      if (
        comp.interactive &&
        (!comp.requiresAccessibleLabel || comp.minTargetPx < minFloor)
      ) {
        return [
          {
            ruleId: 'UXA-A2UI-001',
            severity: 'error',
            path: contractPath,
            line: 1,
            column: 1,
            message: `Interactive A2UI component '${comp.name}' must require accessible labels and minTargetPx >= ${String(minFloor)}.`,
            observed: `requiresAccessibleLabel=${String(comp.requiresAccessibleLabel)}, minTargetPx=${String(comp.minTargetPx)}`,
            expected: `requiresAccessibleLabel=true, minTargetPx>=${String(minFloor)}`
          }
        ];
      }
      return [];
    }
  );

  const streamFindings: readonly RawFindingSpec[] = contract.a2ui.streams.flatMap(
    (stream: A2uiStreamSpec): readonly RawFindingSpec[] => {
      const nodeIds = stream.components.map((n) => n.id);
      const hasRoot = nodeIds.includes(stream.rootId);
      const headerBad =
        stream.protocolVersion !== '1.0' ||
        stream.catalogId !== catalog.catalogId ||
        !hasRoot;

      const headerItems: readonly RawFindingSpec[] = headerBad
        ? [
            {
              ruleId: 'UXA-A2UI-002',
              severity: 'error',
              path: contractPath,
              line: 1,
              column: 1,
              message: `A2UI stream '${stream.id}' has mismatched catalogId/protocolVersion or missing rootId '${stream.rootId}'.`,
              observed: `catalogId='${stream.catalogId}', version='${stream.protocolVersion}', hasRoot=${String(hasRoot)}`,
              expected: `catalogId='${catalog.catalogId}', version='1.0', valid rootId`
            }
          ]
        : [];

      const hasCycle = hasRoot && detectDagCycle(stream.components, stream.rootId, []);
      const reachableIds = hasRoot
        ? collectStreamReachable(stream.components, [stream.rootId], [])
        : [];
      const orphanNodes = stream.components.filter((n) => !reachableIds.includes(n.id));

      const topologyItems: readonly RawFindingSpec[] =
        hasCycle || orphanNodes.length > 0
          ? [
              {
                ruleId: 'UXA-A2UI-002',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `A2UI stream '${stream.id}' component adjacency graph contains cycles or orphan nodes.`,
                observed: `hasCycle=${String(hasCycle)}, orphans=[${orphanNodes.map((n) => n.id).join(', ')}]`,
                expected: 'Rooted acyclic DAG covering all components in updateComponents'
              }
            ]
          : [];

      const nodeItems: readonly RawFindingSpec[] = stream.components.flatMap(
        (node): readonly RawFindingSpec[] => {
          const catalogEntry = catalog.components.find((c) => c.name === node.component);
          const missingComp = catalogEntry === undefined;
          const missingChildren = node.childIds.filter((cid) => !nodeIds.includes(cid));
          const unboundPaths = node.dataPaths.filter(
            (dp) => !stream.availableDataPaths.includes(dp)
          );
          const missingA11y =
            catalogEntry !== undefined &&
            catalogEntry.interactive &&
            (node.accessibleLabel === null || node.accessibleLabel.trim().length === 0);

          if (
            missingComp ||
            missingChildren.length > 0 ||
            unboundPaths.length > 0 ||
            missingA11y
          ) {
            return [
              {
                ruleId: 'UXA-A2UI-002',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `A2UI node '${stream.id}.${node.id}' (${node.component}) has invalid catalog type, dangling childIds, unbound @path, or missing accessibleLabel.`,
                observed: `knownType=${String(!missingComp)}, missingChildren=[${missingChildren.join(',')}], unboundPaths=[${unboundPaths.join(',')}], missingA11y=${String(missingA11y)}`,
                expected: 'Registered catalog type, resolved children, bound @path values, and accessibleLabel on interactive controls'
              }
            ];
          }
          return [];
        }
      );

      const primaryCount = stream.components.filter((n) => n.isPrimaryAction).length;
      const primaryBudgetItems: readonly RawFindingSpec[] =
        primaryCount > contract.budgets.primaryActionsMax
          ? [
              {
                ruleId: 'UXA-A2UI-002',
                severity: 'error',
                path: contractPath,
                line: 1,
                column: 1,
                message: `A2UI stream '${stream.id}' declares ${String(primaryCount)} primary actions (budget <= ${String(contract.budgets.primaryActionsMax)}).`,
                observed: `primaryActions=${String(primaryCount)}`,
                expected: `<= ${String(contract.budgets.primaryActionsMax)}`
              }
            ]
          : [];

      return [...headerItems, ...topologyItems, ...nodeItems, ...primaryBudgetItems];
    }
  );

  return [...catalogHeaderFindings, ...catalogComponentFindings, ...streamFindings];
};

const externalCdnPattern =
  /https?:\/\/(fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)/i;

const checkObservedSources = (
  contract: UxContract,
  files: readonly ObservedSourceFile[]
): readonly RawFindingSpec[] => {
  const webHtml = files.filter((f) => f.kind === 'web-html');
  const webCss = files.filter((f) => f.kind === 'web-css');
  const webScripts = files.filter((f) => f.kind === 'web-ts' || f.kind === 'web-js');
  const composeFiles = files.filter((f) => f.kind === 'compose-kotlin');

  const externalAssetFindings: readonly RawFindingSpec[] = [...webHtml, ...webCss]
    .filter((file) => externalCdnPattern.test(file.content))
    .map(
      (file): RawFindingSpec => ({
        ruleId: 'UXA-SRC-001',
        severity: 'error',
        path: file.path,
        line: 1,
        column: 1,
        message: `Web source '${file.path}' references external CDN/font URLs, violating offline-first operation.`,
        observed: 'external CDN or Google Fonts URL detected',
        expected: 'Local self-hosted fonts, tokens, and assets only'
      })
    );

  const htmlLandmarkFindings: readonly RawFindingSpec[] = webHtml.flatMap(
    (file): readonly RawFindingSpec[] => {
      const hasViewport = /<meta\s+[^>]*name=["']viewport["']/i.test(file.content);
      const hasMain = /<main[\s>]/i.test(file.content);
      if (!hasViewport || !hasMain) {
        return [
          {
            ruleId: 'UXA-SRC-001',
            severity: 'error',
            path: file.path,
            line: 1,
            column: 1,
            message: `HTML entry '${file.path}' must include <meta name="viewport"> and a <main> landmark.`,
            observed: `hasViewport=${String(hasViewport)}, hasMain=${String(hasMain)}`,
            expected: '<meta name="viewport"> and <main> landmark present'
          }
        ];
      }
      return [];
    }
  );

  const makeSrcErr = (path: string, message: string, observed: string, expected: string): RawFindingSpec => ({
    ruleId: 'UXA-SRC-001',
    severity: 'error',
    path,
    line: 1,
    column: 1,
    message,
    observed,
    expected
  });
  const makeComposeErr = (path: string, message: string, observed: string, expected: string): RawFindingSpec => ({
    ruleId: 'UXA-SRC-002',
    severity: 'error',
    path,
    line: 1,
    column: 1,
    message,
    observed,
    expected
  });

  const combinedCss = webCss.map((f) => f.content).join('\n');
  const firstCssPath = webCss.at(0)?.path ?? '';
  const cssFindings: readonly RawFindingSpec[] =
    webCss.length > 0
      ? [
          ...(!/:focus-visible\b/.test(combinedCss)
            ? [
                makeSrcErr(
                  firstCssPath,
                  'Web CSS lacks explicit :focus-visible keyboard focus styling.',
                  'no :focus-visible rule',
                  ':focus-visible outline rule (>= 3:1 contrast)'
                )
              ]
            : []),
          ...(!/prefers-reduced-motion\s*:\s*reduce/.test(combinedCss)
            ? [
                makeSrcErr(
                  firstCssPath,
                  'Web CSS lacks @media (prefers-reduced-motion: reduce) fallback.',
                  'no prefers-reduced-motion media query',
                  '@media (prefers-reduced-motion: reduce) fallback'
                )
              ]
            : []),
          ...(!/forced-colors\s*:\s*active/.test(combinedCss)
            ? [
                makeSrcErr(
                  firstCssPath,
                  'Web CSS lacks @media (forced-colors: active) high-contrast adaptation.',
                  'no forced-colors media query',
                  '@media (forced-colors: active) high-contrast border/focus support'
                )
              ]
            : []),
          ...(contract.formFactors.includes('tablet') &&
          !/min-width\s*:\s*(600|640|720|768)px/.test(combinedCss)
            ? [
                makeSrcErr(
                  firstCssPath,
                  'Web CSS lacks responsive tablet @media (min-width: 600..768px) breakpoint.',
                  'no tablet min-width media query',
                  'Tablet adaptive breakpoint (@media (min-width: 600px..768px))'
                )
              ]
            : [])
        ]
      : [];

  const totalScriptBytes = webScripts.reduce((sum, f) => sum + f.byteLength, 0);
  const maxScriptBytes = contract.budgets.jsBundleKbMax * 1024;
  const combinedScript = webScripts.map((f) => f.content).join('\n');
  const firstScriptPath = webScripts.at(0)?.path ?? '';
  const scriptFindings: readonly RawFindingSpec[] =
    webScripts.length > 0
      ? [
          ...(totalScriptBytes > maxScriptBytes
            ? [
                makeSrcErr(
                  firstScriptPath,
                  `Observed web script payload (${String(totalScriptBytes)} B) exceeds jsBundleKbMax (${String(maxScriptBytes)} B).`,
                  `${String(totalScriptBytes)} bytes`,
                  `<= ${String(maxScriptBytes)} bytes`
                )
              ]
            : []),
          ...(!/\b(localStorage|indexedDB|sessionStorage)\b/.test(combinedScript)
            ? [
                makeSrcErr(
                  firstScriptPath,
                  'Observed web application scripts lack local state persistence (localStorage/indexedDB) for tab-eviction survival.',
                  'no localStorage/indexedDB persistence detected',
                  'Draft/navigation persistence for offline and tab-eviction recovery'
                )
              ]
            : [])
        ]
      : [];

  const combinedCompose = composeFiles.map((f) => f.content).join('\n');
  const firstComposePath = composeFiles.at(0)?.path ?? '';
  const composeFindings: readonly RawFindingSpec[] =
    composeFiles.length > 0
      ? [
          ...(contract.formFactors.includes('tablet') &&
          !(/\bNavigationRail\b/.test(combinedCompose) ||
            (/\bscreenWidthDp\b/.test(combinedCompose) &&
              /\b(600|840)\b/.test(combinedCompose)))
            ? [
                makeComposeErr(
                  firstComposePath,
                  'Compose UI lacks tablet adaptive layout branching (NavigationRail or screenWidthDp >= 600/840 split pane).',
                  'phone-only navigation layout',
                  'NavigationRail and/or two-pane tablet adaptation at >= 600dp / 840dp'
                )
              ]
            : []),
          ...(!/\brememberSaveable\b/.test(combinedCompose)
            ? [
                makeComposeErr(
                  firstComposePath,
                  'Compose UI uses volatile remember without rememberSaveable for navigation/session survival across process recreation.',
                  '0 occurrences of rememberSaveable',
                  'rememberSaveable on active navigation and user task state'
                )
              ]
            : []),
          ...(!/\b(semantics|contentDescription)\b/.test(combinedCompose)
            ? [
                makeComposeErr(
                  firstComposePath,
                  'Compose UI lacks explicit TalkBack accessibility semantics or contentDescription annotations.',
                  '0 semantics/contentDescription annotations',
                  'Explicit semantics / contentDescription on custom controls and visual canvases'
                )
              ]
            : []),
          ...(!/\d+\.sp\b/.test(combinedCompose)
            ? [
                makeComposeErr(
                  firstComposePath,
                  'Compose UI lacks scalable .sp typography units.',
                  '0 .sp font size declarations',
                  'Scalable .sp typography supporting 200% font scaling'
                )
              ]
            : [])
        ]
      : [];

  return [
    ...externalAssetFindings,
    ...htmlLandmarkFindings,
    ...cssFindings,
    ...scriptFindings,
    ...composeFindings
  ];
};

export const analyzeUxScope = (
  contract: UxContract,
  contractPath: string,
  files: readonly ObservedSourceFile[],
  hash: Hasher
): StaticAnalysisOutput => {
  const rawSpecs: readonly RawFindingSpec[] = [
    ...checkFlows(contract, contractPath),
    ...checkEdgeMatrix(contract, contractPath),
    ...checkTokens(contract, contractPath),
    ...checkLoadAndFormFactors(contract, contractPath),
    ...checkA2ui(contract, contractPath),
    ...checkObservedSources(contract, files)
  ];

  const materialized = rawSpecs.map((spec) =>
    materializeFinding(
      spec,
      contractPath,
      contract.pinnedReviewDate,
      contract.waivers,
      hash
    )
  );

  const sortedFindings = mergeSort(
    materialized,
    (left, right) =>
      left.path.localeCompare(right.path) ||
      left.line - right.line ||
      left.column - right.column ||
      left.ruleId.localeCompare(right.ruleId) ||
      left.fingerprint.localeCompare(right.fingerprint)
  );

  const hasWebFiles = files.some(
    (f) =>
      f.kind === 'web-html' ||
      f.kind === 'web-css' ||
      f.kind === 'web-ts' ||
      f.kind === 'web-js'
  );
  const hasComposeFiles = files.some((f) => f.kind === 'compose-kotlin');

  const ruleOutcomes: readonly RuleOutcomeRecord[] = uxRuleCatalog.map(
    (rule): RuleOutcomeRecord => {
      if (rule.id === 'UXA-SRC-001' && !hasWebFiles) {
        return {
          ruleId: rule.id,
          lifecycle: rule.lifecycle,
          outcome: 'inapplicable',
          detail: 'No web HTML/CSS/TS/JS files in declared policy scope'
        };
      }
      if (rule.id === 'UXA-SRC-002' && !hasComposeFiles) {
        return {
          ruleId: rule.id,
          lifecycle: rule.lifecycle,
          outcome: 'inapplicable',
          detail: 'No Jetpack Compose Kotlin files in declared policy scope'
        };
      }
      const blockingForRule = sortedFindings.filter(
        (f) => f.ruleId === rule.id && f.severity === 'error' && !f.waived
      );
      if (blockingForRule.length > 0) {
        const failedTag: AtomicOutcomeTag = 'failed';
        return {
          ruleId: rule.id,
          lifecycle: rule.lifecycle,
          outcome: failedTag,
          detail: `${String(blockingForRule.length)} blocking finding(s)`
        };
      }
      return {
        ruleId: rule.id,
        lifecycle: rule.lifecycle,
        outcome: 'passed',
        detail: 'All evaluated obligations satisfied'
      };
    }
  );

  return { findings: sortedFindings, ruleOutcomes };
};
