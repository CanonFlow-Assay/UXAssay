import { codeOnly, cssOnly, htmlOnly, breakpoint, externalAsset, position } from './sources.js';
import { reachableFrom } from './graph.js';
import { deriveOutcomes, findingFingerprint, isWaived } from './evidence.js';
import { findUxRule } from './catalog.js';
import {
  apcaLightnessContrast,
  lookupTokenColor,
  wcagContrastRatio
} from './contrast.js';
import type {
  A2uiComponentNode,
  A2uiStreamSpec,
  Certainty,
  EightStateMatrix,
  Finding,
  FlowState,
  Hasher,
  ObservedSourceFile,
  RuleCoverage,
  RuleLifecycle,
  RuleOutcomeRecord,
  ScreenStateDeclaration,
  UxContract,
  UxFlow,
  UxLayer,
  WaiverGrant
} from './model.js';
import { compareText, mergeSort } from './model.js';

export interface StaticAnalysisOutput {
  readonly limitedFlows: readonly string[];
  readonly coverage: RuleCoverage;
  readonly findings: readonly Finding[];
  readonly ruleOutcomes: readonly RuleOutcomeRecord[];
}

interface RawFindingSpec {
  readonly ruleId: string;
  readonly severity: 'error' | 'warning';
  readonly certainty?: Certainty;
  readonly lifecycle?: RuleLifecycle;
  readonly path: string;
  readonly pointer?: string;
  readonly offset?: number;
  readonly message: string;
  readonly observed: string;
  readonly expected: string;
}

const materializeFinding = (
  spec: RawFindingSpec,
  files: ReadonlyMap<string, ObservedSourceFile>,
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
  const file = files.get(targetPath);
  const source = file?.content ?? '';
  const offset = spec.offset ?? file?.offsets?.get(spec.pointer ?? '') ?? source.search(/\S/);
  const point = position(source, offset);
  const fingerprint = findingFingerprint({ ...spec, path: targetPath, line: point.line }, hash);
  return {
    ruleId: spec.ruleId,
    layer,
    severity: spec.severity,
    lifecycle,
    certainty,
    path: targetPath,
    ...point,
    message: spec.message,
    observed: spec.observed,
    expected: spec.expected,
    remediation,
    fingerprint,
    waived: isWaived(pinnedReviewDate, waivers, spec.ruleId, fingerprint)
  };
};

const flowPointer = (contract: UxContract, flow: UxFlow, field: string) =>
  '/flows/' + String(contract.flows.indexOf(flow)) + '/' + field;
const statePointer = (contract: UxContract, flow: UxFlow, state: FlowState, field: string) =>
  flowPointer(contract, flow, 'states/' + String(flow.states.indexOf(state)) + '/' + field);
const screenPointer = (contract: UxContract, screen: UxContract['screens'][number], field: string) =>
  '/screens/' + String(contract.screens.indexOf(screen)) + '/' + field;

const outgoing = (state: FlowState): readonly string[] => [
  ...state.transitions.map((t) => t.target),
  ...(state.kind === 'async' && state.onFailure !== null ? [state.onFailure] : [])
];

// Fixed point in the reverse graph. A closed retry loop has outgoing edges
// but cannot reach a terminal, so no member of that loop enters this set.
const canComplete = (states: readonly FlowState[]): ReadonlySet<string> => {
  let known = new Set(states.filter((s) => s.kind === 'terminal').map((s) => s.id));
  while (true) {
    const predecessors = states.filter((s) =>
      !known.has(s.id) && outgoing(s).some((id) => known.has(id))
    );
    if (predecessors.length === 0) return known;
    known = new Set([...known, ...predecessors.map((s) => s.id)]);
  }
};

interface PathNode {
  readonly stateId: string;
  readonly taps: number;
  readonly screens: readonly string[];
}

// Two paths to one state are interchangeable only if the cheaper one
// has visited a subset of the screens. Future steps can reuse those screens.
const dominates = (a: PathNode, b: PathNode): boolean =>
  a.taps <= b.taps && a.screens.every((id) => b.screens.includes(id));

export const withinBudget = (flow: UxFlow, taps: number, screens: number): boolean | 'limit' => {
  const states = new Map(flow.states.map((s) => [s.id, s]));
  const start = states.get(flow.initial);
  if (!start) return false;
  const initial = start.screenId === null ? [] : [start.screenId];
  if (initial.length > screens) return false;
  let frontier: readonly PathNode[] = [{ stateId: start.id, taps: 0, screens: initial }];
  let seen: ReadonlyMap<string, readonly PathNode[]> = new Map([[start.id, frontier]]);
  let work = 0;
  let limited = false;
  while (frontier.length > 0) {
    if (frontier.some((p) => p.stateId === flow.firstValueState)) return true;
    const next = frontier.flatMap((path) => {
      if (limited) return [];
      const edges = states.get(path.stateId)?.transitions ?? [];
      work += edges.length;
      if (work > 2_000_000) { limited = true; return []; }
      return edges.flatMap((edge): readonly PathNode[] => {
        const to = states.get(edge.target);
        if (!to) return [];
        const cost = path.taps + (edge.isUserTap ? 1 : 0);
        const ids = to.screenId !== null && !path.screens.includes(to.screenId)
          ? [...path.screens, to.screenId] : path.screens;
        if (cost > taps || ids.length > screens) return [];
        const candidate = { stateId: to.id, taps: cost, screens: ids };
        const prior = seen.get(to.id) ?? [];
        if (prior.some((p) => dominates(p, candidate))) return [];
        if (prior.length >= 1024) { limited = true; return []; }
        const kept = [...prior.filter((p) => !dominates(candidate, p)), candidate];
        seen = new Map([...seen, [to.id, kept]]);
        return [candidate];
      });
    });
    if (limited) return 'limit';
    frontier = next.filter((p) => seen.get(p.stateId)?.includes(p));
  }
  return false;
};

const checkFlows = (contract: UxContract, contractPath: string, paths: ReadonlyMap<string, boolean | 'limit'>): readonly RawFindingSpec[] => {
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
      pointer: screenPointer(contract, screen, 'id'),
      message: `Orphan screen '${screen.id}' is not referenced by any flow state.`,
      observed: `screen '${screen.id}' has 0 flow bindings`,
      expected: 'Every screen referenced by >= 1 reachable flow state'
    }));

  const perFlowFindings = contract.flows.flatMap((flow): readonly RawFindingSpec[] => {
    const stateIds = flow.states.map((s) => s.id);
    const initialState = flow.states.find((s) => s.id === flow.initial);
    const reachable = reachableFrom([flow.initial], new Map(flow.states.map((s) => [s.id, outgoing(s)])));
    const completing = canComplete(flow.states);
    const danglingTargets = flow.states.flatMap((s) =>
      outgoing(s).filter((target) => !stateIds.includes(target)).map((target): RawFindingSpec => ({
        ruleId: 'UXA-FLOW-001',
        severity: 'error',
        path: contractPath,
        pointer: statePointer(contract, flow, s, 'transitions'),
        message: `State '${flow.id}.${s.id}' targets undeclared state '${target}'.`,
        observed: `target='${target}'`,
        expected: 'Every transition target must exist in the same flow'
      }))
    );

    const missingInitial: readonly RawFindingSpec[] =
      initialState === undefined
        ? [
            {
              ruleId: 'UXA-FLOW-001',
              severity: 'error',
              path: contractPath,
              pointer: flowPointer(contract, flow, 'initial'),
              message: `Flow '${flow.id}' initial state '${flow.initial}' does not exist.`,
              observed: `initial='${flow.initial}' absent`,
              expected: 'initial state present in flow.states'
            }
          ]
        : [];

    const unreachableFindings: readonly RawFindingSpec[] = flow.states
      .filter((s) => !reachable.has(s.id))
      .map((s) => ({
        ruleId: 'UXA-FLOW-001',
        severity: 'error',
        path: contractPath,
        pointer: statePointer(contract, flow, s, 'id'),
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
        pointer: statePointer(contract, flow, s, 'screenId'),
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
            pointer: flowPointer(contract, flow, 'states'),
            message: `Flow '${flow.id}' declares no terminal completion state.`,
            observed: '0 states with kind="terminal"',
            expected: '>= 1 terminal completion state'
          }
        ]
      : [];

    const deadEndFindings: readonly RawFindingSpec[] = flow.states
      .filter((s) => !completing.has(s.id))
      .map((s) => ({
        ruleId: 'UXA-FLOW-003',
        severity: 'error',
        path: contractPath,
        pointer: statePointer(contract, flow, s, 'transitions'),
        message: `State '${flow.id}.${s.id}' has no path to a terminal state.`,
        observed: `outgoing targets: [${outgoing(s).join(', ')}]`,
        expected: 'At least one path to a terminal state, including from error and retry loops'
      }));

    const asyncFindings: readonly RawFindingSpec[] = flow.states.flatMap(
      (s): readonly RawFindingSpec[] => {
        if (s.kind !== 'async') return [];
        const badTimeout =
          s.timeoutMs === null || s.timeoutMs <= 0 || s.timeoutMs > 60000;
        const badFailure = s.onFailure === null || s.onFailure === s.id || !stateIds.includes(s.onFailure);
        if (badTimeout || badFailure) {
          return [
            {
              ruleId: 'UXA-FLOW-004',
              severity: 'error',
              path: contractPath,
              pointer: statePointer(contract, flow, s, 'timeoutMs'),
              message: `Async state '${flow.id}.${s.id}' must declare finite timeoutMs (1..60000) and valid onFailure state.`,
              observed: `timeoutMs=${String(s.timeoutMs)}, onFailure=${String(s.onFailure)}`,
              expected: 'timeoutMs in 1..60000 and onFailure in flow.states'
            }
          ];
        }
        return [];
      }
    );

    const { tapsToFirstValueMax: taps, screensToFirstValueMax: screens } = contract.budgets;
    const klmFindings: readonly RawFindingSpec[] = paths.get(flow.id) !== false ? [] : [{
      ruleId: 'UXA-FLOW-005', severity: 'error', path: contractPath, pointer: flowPointer(contract, flow, 'firstValueState'),
      message: `Flow '${flow.id}' cannot reach '${flow.firstValueState}' within the interaction budget.`,
      observed: 'No declared path satisfies both limits',
      expected: `<= ${String(taps)} taps across <= ${String(screens)} screens`
    }];

    const resumableFinding: readonly RawFindingSpec[] = !flow.states.some((s) => s.kind === 'sync' && reachable.has(s.id) && s.resumable)
      ? [
          {
            ruleId: 'UXA-EDGE-004',
            severity: 'error',
            path: contractPath,
            pointer: flowPointer(contract, flow, 'states'),
            message: `Flow '${flow.id}' has zero reachable resumable interactive states for process-death survival.`,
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
            pointer: statePointer(contract, flow, s, 'transitions/' + String(s.transitions.indexOf(tr)) + '/preservesDraft'),
            message: `Transition '${flow.id}.${s.id} --(${tr.event})--> ${tr.target}' discards user draft data.`,
            observed: 'preservesDraft=false on error transition',
            expected: 'preservesDraft=true'
          })
        )
    );

    return [
      ...missingInitial,
      ...danglingTargets,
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
              pointer: screenPointer(contract, screen, 'states/' + name),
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
              pointer: screenPointer(contract, screen, 'states/' + name + '/preservesDraft'),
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
              pointer: screenPointer(contract, screen, 'states/' + name),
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
  contractPath: string,
  files: readonly ObservedSourceFile[]
): readonly RawFindingSpec[] => {
  const lightKeys = mergeSort(
    contract.tokens.light.map((t) => t.key),
    compareText
  );
  const darkKeys = mergeSort(
    contract.tokens.dark.map((t) => t.key),
    compareText
  );

  const symmetryFindings: readonly RawFindingSpec[] =
    JSON.stringify(lightKeys) !== JSON.stringify(darkKeys)
      ? [
          {
            ruleId: 'UXA-TOK-001',
            severity: 'error',
            path: contractPath,
            pointer: '/tokens/light',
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
      readonly palette: UxContract['tokens']['light'];
    }[] = [
      { mode: 'light', palette: contract.tokens.light },
      { mode: 'dark', palette: contract.tokens.dark }
    ];

    return themes.flatMap(({ mode, palette }): readonly RawFindingSpec[] => {
      const origin = palette.find((t) => t.key === pair.foregroundKey)?.origin ??
        palette.find((t) => t.key === pair.backgroundKey)?.origin;
      const fg = lookupTokenColor(palette, pair.foregroundKey);
      const bg = lookupTokenColor(palette, pair.backgroundKey);
      if (fg.kind === 'err' || bg.kind === 'err') {
        return [
          {
            ruleId: 'UXA-TOK-001',
            severity: 'error',
            path: origin?.path ?? contractPath,
            ...(origin ? { offset: origin.offset } : {}), pointer: '/tokens/pairs/' + String(contract.tokens.pairs.indexOf(pair)),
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
                path: origin?.path ?? contractPath,
                ...(origin ? { offset: origin.offset } : {}), pointer: '/tokens/pairs/' + String(contract.tokens.pairs.indexOf(pair)),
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
                path: origin?.path ?? contractPath,
                ...(origin ? { offset: origin.offset } : {}), pointer: '/tokens/pairs/' + String(contract.tokens.pairs.indexOf(pair)),
                message: `Advisory outdoor sunlight review: '${pair.id}' (${mode}) APCA Lc=${apca.toFixed(1)} (< 60).`,
                observed: `APCA Lc=${apca.toFixed(1)}`,
                expected: 'APCA Lc >= 60 for bright outdoor sunlight legibility'
              }
            ]
          : [];

      return [...wcagFail, ...apcaAdvisory];
    });
  });

  const indic = (name: string) =>
    /^(?:ta|tamil|hi|mr|ne|devanagari|deva|te|telugu|telu|kn|kannada|knda|ml|malayalam|mlym|bn|bengali|beng|gu|gujarati|gujr|pa|gurmukhi|guru|or|odia|oriya|orya)(?:-|$)/i.test(name);
  const localized = contract.locales.some(indic);
  const indicHeading = files.some((f) => f.kind === 'web-html' &&
    [...htmlOnly(f.content).matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/gi)]
      .some((h) => /[\u0900-\u0d7f]/.test(h.at(1) ?? '')));
  const tamilMin = Math.max(1.6, contract.budgets.tamilLineHeightMin);
  const tamilFindings: readonly RawFindingSpec[] = contract.tokens.typography.flatMap(
    (typo): readonly RawFindingSpec[] => {
      const checksTamil =
        typo.scripts.some(indic) || (localized && /body|reading/i.test(typo.role)) ||
        (indicHeading && /heading|title/i.test(typo.role));
      if (checksTamil && typo.lineHeightRatio < tamilMin) {
        return [
          {
            ruleId: 'UXA-TOK-002',
            severity: 'error',
            path: contractPath,
            pointer: '/tokens/typography/' + String(contract.tokens.typography.indexOf(typo)) + '/lineHeightRatio',
            message: `Typography role '${typo.role}' lineHeightRatio ${typo.lineHeightRatio.toFixed(2)} risks clipping Indic vowel marks.`,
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
            pointer: '/tokens/zStrata',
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
          pointer: '/tokens/allowStackedModals',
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
          pointer: screenPointer(contract, s, 'focusNotObscured'),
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
          pointer: '/tokens/reducedMotionFallback',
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
            pointer: '/mobileBottomNavCount',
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
              pointer: screenPointer(contract, screen, screen.primaryActions > contract.budgets.primaryActionsMax ? 'primaryActions' :
                screen.decisions > contract.budgets.decisionsPerScreenMax ? 'decisions' : 'formFields'),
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
                pointer: screenPointer(contract, screen, 'layouts/' + ff),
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
                pointer: screenPointer(contract, screen, 'layouts/' + ff),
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
                pointer: screenPointer(contract, screen, screen.touchTargetPx < minTarget ? 'touchTargetPx' : 'allowsAuthPaste'),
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
    const edges = new Map(flow.states.map((s) => [s.id, outgoing(s)]));
    const visited = reachableFrom([flow.initial], edges);
    const screens = new Map(contract.screens.map((s) => [s.id, s]));
    const duplicateFields = flow.states.flatMap((from) => {
      const first = from.screenId === null ? undefined : screens.get(from.screenId);
      if (!visited.has(from.id) || !first) return [];
      const known = new Set([...first.manualInputFieldIds, ...first.prefilledFieldIds]);
      if (!known.size) return [];
      const later = reachableFrom([from.id], edges);
      return flow.states.flatMap((to) => {
        const second = to.screenId === null ? undefined : screens.get(to.screenId);
        if (!second || second === first || !later.has(to.id)) return [];
        return second.manualInputFieldIds.filter((field) =>
          known.has(field) && !second.prefilledFieldIds.includes(field));
      });
    });
    const duplicatedFields = [...new Set(duplicateFields)];

    return duplicatedFields.map(
      (fieldId): RawFindingSpec => ({
        ruleId: 'UXA-LOAD-003',
        severity: 'error',
        path: contractPath,
        pointer: flowPointer(contract, flow, 'states'),
        message: `Flow '${flow.id}' requests another manual entry of '${fieldId}' after the value was available (WCAG 2.2 SC 3.3.7).`,
        observed: `duplicate unprefilled manual field '${fieldId}'`,
        expected: 'Field entered once and auto-prefilled on subsequent screens'
      })
    );
  });

  return [...navFinding, ...screenBudgetFindings, ...redundantEntryFindings];
};

// Repeatedly remove leaves. Shared subtrees are examined once per layer,
// avoiding recursive traversal of every path through a converging DAG.
const containsCycle = (nodes: readonly A2uiComponentNode[]): boolean => {
  let remaining = nodes;
  while (remaining.length > 0) {
    const ids = new Set(remaining.map((n) => n.id));
    const parents = remaining.filter((n) => n.childIds.some((id) => ids.has(id)));
    if (parents.length === remaining.length) return true;
    remaining = parents;
  }
  return false;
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
            pointer: '/a2ui/catalog/catalogId',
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
            pointer: '/a2ui/catalog/components/' + String(catalog.components.indexOf(comp)) + '/allowsRawHtmlOrScript',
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
            pointer: '/a2ui/catalog/components/' + String(catalog.components.indexOf(comp)),
            message: `Interactive A2UI component '${comp.name}' must require accessible labels and minTargetPx >= ${String(minFloor)}.`,
            observed: `requiresAccessibleLabel=${String(comp.requiresAccessibleLabel)}, minTargetPx=${String(comp.minTargetPx)}`,
            expected: `requiresAccessibleLabel=true, minTargetPx>=${String(minFloor)}`
          }
        ];
      }
      return [];
    }
  );

  const frames = contract.a2ui.streams.flatMap((s) => [...(s.earlierFrames ?? []), s]);
  const streamFindings: readonly RawFindingSpec[] = frames.flatMap(
    (stream: A2uiStreamSpec): readonly RawFindingSpec[] => {
      const streamPointer = stream.sourcePointer ?? '/a2ui/streams/' + String(contract.a2ui.streams.indexOf(stream));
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
              path: stream.sourcePath ?? contractPath,
              pointer: streamPointer,
              message: `A2UI stream '${stream.id}' has mismatched catalogId/protocolVersion or missing rootId '${stream.rootId}'.`,
              observed: `catalogId='${stream.catalogId}', version='${stream.protocolVersion}', hasRoot=${String(hasRoot)}`,
              expected: `catalogId='${catalog.catalogId}', version='1.0', valid rootId`
            }
          ]
        : [];

      const hasCycle = containsCycle(stream.components);
      const reachableIds = reachableFrom([stream.rootId], new Map(stream.components.map((n) => [n.id, n.childIds])));
      const orphanNodes = stream.components.filter((n) => !reachableIds.has(n.id));

      const topologyItems: readonly RawFindingSpec[] =
        hasCycle || orphanNodes.length > 0
          ? [
              {
                ruleId: 'UXA-A2UI-002',
                severity: 'error',
                path: stream.sourcePath ?? contractPath,
                pointer: streamPointer,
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
          const unboundPaths = stream.awaitingInitialData ? [] : node.dataPaths.filter(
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
                path: stream.sourcePath ?? contractPath,
                pointer: node.sourcePointer ?? streamPointer + '/components/' + String(stream.components.indexOf(node)),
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
                path: stream.sourcePath ?? contractPath,
                pointer: streamPointer,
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

const checkObservedSources = (
  contract: UxContract,
  files: readonly ObservedSourceFile[]
): readonly RawFindingSpec[] => {
  const webHtml = files.filter((f) => f.kind === 'web-html').map((f) => ({ ...f, content: htmlOnly(f.content) }));
  const webCss = files.filter((f) => f.kind === 'web-css');
  const webScripts = files.filter((f) => f.kind === 'web-ts' || f.kind === 'web-js');
  const composeFiles = files.filter((f) => f.kind === 'compose-kotlin');

  const externalAssetFindings: readonly RawFindingSpec[] = [...webHtml, ...webCss, ...webScripts]
    .filter((file) => externalAsset(file.kind, file.content) >= 0)
    .map(
      (file): RawFindingSpec => ({
        ruleId: 'UXA-SRC-001',
        severity: 'error',
        path: file.path,
        offset: externalAsset(file.kind, file.content),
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
    message,
    observed,
    expected
  });
  const makeComposeErr = (path: string, message: string, observed: string, expected: string): RawFindingSpec => ({
    ruleId: 'UXA-SRC-002',
    severity: 'error',
    path,
    message,
    observed,
    expected
  });

  const combinedCss = webCss.map((f) => cssOnly(f.content)).join('\n');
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
          ...(contract.formFactors.includes('web') && !breakpoint(combinedCss, 1024, Infinity)
            ? [makeSrcErr(firstCssPath, 'Web CSS lacks an expanded desktop media query.',
                'no desktop width breakpoint', 'Desktop layout at >= 1024px or equivalent')] : []),
          ...(contract.formFactors.includes('tablet') &&
          !breakpoint(combinedCss, 600, 1023.99)
            ? [
                makeSrcErr(
                  firstCssPath,
                  'Web CSS lacks responsive tablet @media (min-width: 600..1023px) breakpoint.',
                  'no tablet min-width media query',
                  'Tablet adaptive breakpoint (@media (min-width: 600px..1023px))'
                )
              ]
            : [])
        ]
      : [];

  const totalScriptBytes = webScripts.reduce((sum, f) => sum + f.byteLength, 0);
  const maxScriptBytes = contract.budgets.jsBundleKbMax * 1024;
  const combinedScript = webScripts.map((f) => codeOnly(f.content)).join('\n');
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

  const combinedCompose = composeFiles.map((f) => codeOnly(f.content)).join('\n');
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
  hash: Hasher,
  expectsA2ui = false
): StaticAnalysisOutput => {
  const paths = new Map(contract.flows.map((flow) => [flow.id,
    withinBudget(flow, contract.budgets.tapsToFirstValueMax, contract.budgets.screensToFirstValueMax)]));
  const limitedFlows = contract.flows.filter((f) => paths.get(f.id) === 'limit').map((f) => f.id);
  const rawSpecs: readonly RawFindingSpec[] = [
    ...checkFlows(contract, contractPath, paths),
    ...checkEdgeMatrix(contract, contractPath),
    ...checkTokens(contract, contractPath, files),
    ...checkLoadAndFormFactors(contract, contractPath),
    ...checkA2ui(contract, contractPath),
    ...checkObservedSources(contract, files)
  ];

  const byPath = new Map(files.map((f) => [f.path, f]));
  const materialized = rawSpecs.map((spec) =>
    materializeFinding(
      spec,
      byPath,
      contractPath,
      contract.pinnedReviewDate,
      contract.waivers,
      hash
    )
  );

  const sortedFindings = mergeSort(
    materialized,
    (left, right) =>
      compareText(left.path, right.path) ||
      left.line - right.line ||
      left.column - right.column ||
      compareText(left.ruleId, right.ruleId) ||
      compareText(left.fingerprint, right.fingerprint)
  );

  const coverage: RuleCoverage = {
    contrastPairCount: contract.tokens.pairs.length,
    typographyRoleCount: contract.tokens.typography.length,
    catalogComponentCount: contract.a2ui.catalog.components.length,
    a2uiStreamCount: contract.a2ui.streams.length
  };
  const ruleOutcomes = deriveOutcomes(files, sortedFindings, coverage, expectsA2ui);
  return { findings: sortedFindings, ruleOutcomes, coverage, limitedFlows };
};
