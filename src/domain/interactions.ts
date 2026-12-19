import { reachableFrom } from './graph.js';
import { canonicalJson } from './canonical.js';
import { compareText, joinVerdictTag, UXASSAY_VERSION, type Hasher, type VerdictTag } from './model.js';

export type StateKind = 'active' | 'error' | 'interrupted' | 'complete' | 'exit';
export type Pattern = 'inspect' | 'navigate' | 'select' | 'enter' | 'submit' |
  'monitor' | 'recover' | 'resume' | 'cancel';

export interface Profile {
  readonly id: string;
  readonly input: string;
  readonly outputs: readonly string[];
  readonly conditions: readonly string[];
  readonly maxActions?: number;
  readonly maxChoices?: number;
}
export interface Transition {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly pattern: Pattern;
  readonly consequential?: boolean;
  readonly retention?: 'keep' | 'clear';
  readonly checkUnderstanding?: boolean;
}
export interface InteractionModel {
  readonly schemaVersion: 'ux-interactions/1.0';
  readonly sources: readonly string[];
  readonly profiles: readonly Profile[];
  readonly initial: string;
  readonly states: readonly { readonly id: string; readonly kind: StateKind }[];
  readonly transitions: readonly Transition[];
}
export interface Step {
  readonly action: string;
  readonly to: string;
  readonly label?: string;
  readonly feedback?: readonly string[];
  readonly operable?: boolean;
  readonly adapted?: boolean;
  readonly confirmed?: boolean;
  readonly retained?: boolean;
  readonly choices?: number;
  readonly actions?: number;
  readonly reported?: StateKind;
  readonly review?: { readonly reviewer: string; readonly understood: boolean };
}
export interface Run {
  readonly profile: string;
  readonly input: string;
  readonly conditions: readonly string[];
  readonly steps: readonly Step[];
}
export interface InteractionTrace {
  readonly schemaVersion: 'ux-trace/1.0';
  readonly kind: 'fixture' | 'observation';
  readonly producer: string;
  readonly subjectSha256: string;
  readonly runs: readonly Run[];
}
export interface SubjectFile {
  readonly path: string;
  readonly sha256: string;
  readonly byteLength: number;
}

export const patterns: Readonly<Record<Pattern, string>> = {
  inspect: 'Inspect information and record whether a reviewer understood it.',
  navigate: 'Move to another state.',
  select: 'Choose an option.',
  enter: 'Provide or change a value.',
  submit: 'Request an operation and compare its reported status with the observed result.',
  monitor: 'Observe a status or interruption.',
  recover: 'Leave an error and return to a usable path.',
  resume: 'Continue after an interruption.',
  cancel: 'Leave the task through an explicit exit.'
};

export const invariants = {
  UX01: ['Discoverability', 'Each action has a nonempty observed name or prompt.', 'Expose the action name through the active channel.'],
  UX02: ['Understanding', 'Inspection and requested comprehension checks have a positive human observation.', 'Check the message with a user and record their interpretation.'],
  UX03: ['Predictability', 'Each observed transition starts in the current state and reaches its intended destination.', 'Check the action and the resulting state.'],
  UX04: ['Feedback', 'An acknowledgement uses at least one output available to the profile.', 'Provide feedback through a supported output.'],
  UX05: ['Reachability', 'Every state is reachable, can finish or exit, and every profile demonstrates a complete path.', 'Remove dead ends and capture a complete run.'],
  UX06: ['Recovery', 'Every error has a recovery action leading back to a route to completion.', 'Provide a usable recovery route.'],
  UX07: ['Continuity', 'Interruptions have a resume route and recorded retention matches any keep or clear requirement.', 'Test the required retention behavior after disruption.'],
  UX08: ['Error prevention', 'Consequential actions have observed confirmation.', 'Check confirmation before committing a consequential action.'],
  UX09: ['Cognitive load', 'Observed choices stay within the profile budget when declared.', 'Reduce simultaneous choices or check the measurement.'],
  UX10: ['Accessibility', 'Each action is operable with the required input mode.', 'Exercise each action with the declared input.'],
  UX11: ['Adaptability', 'The observed interface works in the required operating conditions.', 'Check the task under the exact declared conditions.'],
  UX12: ['Consistency', 'Repeated action names agree within the same profile.', 'Make the action name consistent in this context.'],
  UX13: ['Trust', 'Submission, monitoring and completion signals match the observed state kind.', 'Reconcile the reported status with the actual outcome.'],
  UX14: ['Efficiency', 'Input actions per transition stay within the declared profile budget.', 'Check unnecessary steps against the local budget.'],
  UX15: ['User control', 'A consequential choice has an explicit cancel action to an exit.', 'Offer and exercise an exit before confirmation.']
} satisfies Readonly<Record<string, readonly [string, string, string]>>;

export type Invariant = keyof typeof invariants;
export const interactionCatalog = Object.entries(invariants).map(([id, [title, predicate, remediation]]) =>
  ({ id, title, predicate, remediation, lifecycle: 'Admitted' }));
export const interactionCatalogDigest = (hash: Hasher): string =>
  hash(canonicalJson({ rules: interactionCatalog, patterns }));
export const subjectDigest = (model: InteractionModel, files: readonly SubjectFile[], hash: Hasher): string =>
  hash(canonicalJson({ model, files }));

type Observation = {
  readonly rule: Invariant;
  readonly at: string;
  readonly outcome: 'passed' | 'failed' | 'untested';
  readonly detail: string;
};

const observe = (rule: Invariant, at: string, ok: boolean | undefined, detail: string): Observation => ({
  rule, at, outcome: ok === undefined ? 'untested' : ok ? 'passed' : 'failed', detail
});

const finish = (kind: StateKind): boolean => kind === 'complete' || kind === 'exit';

// Walk forward for entry reachability and backward for viable continuations.
// One reverse traversal from every completion also detects closed retry loops.
const reachable = (starts: readonly string[], edges: readonly {
  readonly from: string; readonly to: string
}[]): ReadonlySet<string> => {
  const origins = [...new Set(edges.map((edge) => edge.from))];
  const graph = new Map(origins.map((id) =>
    [id, edges.filter((edge) => edge.from === id).map((edge) => edge.to)]));
  return reachableFrom(starts, graph);
};

const checkGraph = (model: InteractionModel): readonly Observation[] => {
  const { states, transitions, initial } = model;
  const reverse = transitions.map((t) => ({ from: t.to, to: t.from }));
  const seen = reachable([initial], transitions);
  const completed = reachable(states.filter((s) => s.kind === 'complete').map((s) => s.id), reverse);
  const viable = reachable(states.filter((s) => finish(s.kind)).map((s) => s.id), reverse);
  const kinds = new Map(states.map((s) => [s.id, s.kind]));
  return [
    observe('UX05', initial, completed.has(initial), 'initial state has a route to completion'),
    ...states.flatMap((s) => {
      const exits = transitions.filter((t) => t.from === s.id);
      const restore = (pattern: Pattern): boolean => exits.some((t) =>
        t.pattern === pattern && completed.has(t.to) &&
        (kinds.get(t.to) === 'active' || kinds.get(t.to) === 'complete'));
      return [
        observe('UX05', s.id, seen.has(s.id) && viable.has(s.id) && (!finish(s.kind) || !exits.length),
          'reachable state with a valid continuation or terminal'),
        ...(s.kind === 'error' ? [observe('UX06', s.id, restore('recover'), 'recovery route')] : []),
        ...(s.kind === 'interrupted' ? [observe('UX07', s.id, restore('resume'), 'resume route')] : []),
        ...(exits.some((t) => t.consequential) ? [observe('UX15', s.id,
          exits.some((t) => t.pattern === 'cancel' && kinds.get(t.to) === 'exit'), 'cancel before commitment')] : [])
      ];
    }),
    ...transitions.flatMap((t) => {
      const from = kinds.get(t.from);
      const to = kinds.get(t.to);
      const valid = t.pattern === 'recover' ? from === 'error' && (to === 'active' || to === 'complete') :
        t.pattern === 'resume' ? from === 'interrupted' && (to === 'active' || to === 'complete') :
        t.pattern === 'cancel' ? to === 'exit' && !t.consequential :
        from === 'active' && to !== 'exit';
      return [observe('UX03', t.id, valid, 'valid ' + t.pattern + ' transition')];
    })
  ];
};

const budget = (observed: number | undefined, max: number): boolean | undefined =>
  observed === undefined ? undefined : observed <= max;

const checkStep = (
  transition: Transition, profile: Profile, step: Step | undefined, at: string,
  current: string, destination: StateKind | undefined
): readonly Observation[] => {
  const { pattern, retention } = transition;
  const next = step && current === transition.from && step.to === transition.to;
  const needsStatus = pattern === 'submit' || pattern === 'monitor' || destination === 'complete';
  return [
    observe('UX01', at, step?.label === undefined ? undefined : step.label.trim().length > 0, 'action name'),
    observe('UX03', at, next, current + ' → ' + (step?.to ?? '?') + ', expected ' + transition.from + ' → ' + transition.to),
    observe('UX04', at, step?.feedback?.some((channel) => profile.outputs.includes(channel)),
      'expected ' + profile.outputs.join(' or ') + ', recorded ' +
        (step?.feedback === undefined ? '?' : step.feedback.join(', ') || 'none')),
    observe('UX10', at, step?.operable, 'operable by ' + profile.input),
    ...(profile.conditions.length ? [observe('UX11', at, step?.adapted, profile.conditions.join(', '))] : []),
    ...(pattern === 'inspect' || transition.checkUnderstanding || step?.review ?
      [observe('UX02', at, step?.review?.understood, 'human comprehension')] : []),
    ...(pattern === 'recover' ? [observe('UX06', at, next, 'recovery destination')] : []),
    ...(pattern === 'resume' ? [observe('UX07', at, next, 'resume destination')] : []),
    ...(retention ? [observe('UX07', at, step?.retained === undefined ? undefined :
      step.retained === (retention === 'keep'), retention + ' prior input')] : []),
    ...(transition.consequential ? [observe('UX08', at, step?.confirmed, 'confirmation observed')] : []),
    ...(profile.maxChoices !== undefined ? [observe('UX09', at, budget(step?.choices, profile.maxChoices),
      'choices ' + String(step?.choices ?? '?') + ' ≤ ' + String(profile.maxChoices))] : []),
    ...(needsStatus || step?.reported !== undefined ? [observe('UX13', at, step?.reported === undefined ?
      undefined : step.reported === destination, 'reported state matches observed kind')] : []),
    ...(profile.maxActions !== undefined ? [observe('UX14', at, budget(step?.actions, profile.maxActions),
      'actions ' + String(step?.actions ?? '?') + ' ≤ ' + String(profile.maxActions))] : []),
    ...(pattern === 'cancel' ? [observe('UX15', at, next, 'cancel destination')] : [])
  ];
};

const sameConditions = (expected: readonly string[], actual: readonly string[]): boolean =>
  expected.length === actual.length && expected.every((item) => actual.includes(item));

const checkProfile = (model: InteractionModel, profile: Profile, runs: readonly Run[]): readonly Observation[] => {
  const kinds = new Map(model.states.map((s) => [s.id, s.kind]));
  const actions = new Map(model.transitions.map((t) => [t.id, t]));
  const relevant = runs.map((run, index) => ({
    run, runId: profile.id + '/' + String(index),
    matches: profile.input === run.input && sameConditions(profile.conditions, run.conditions)
  })).filter(({ run }) => run.profile === profile.id);
  const measured = relevant.filter((r) => r.matches).flatMap((r) => r.run.steps);
  const seen = new Set(measured.map((step) => step.action));
  const consistency = model.transitions.flatMap((action) => {
    const repeated = measured.filter((step) => step.action === action.id);
    if (repeated.length < 2) return [];
    const names = repeated.flatMap((step) => step.label === undefined ? [] : [step.label]);
    const same = new Set(names).size <= 1;
    return [observe('UX12', profile.id + '/' + action.id,
      same && names.length !== repeated.length ? undefined : same, 'same name within profile')];
  });
  const histories = relevant.map(({ run, runId, matches }) => {
    if (!matches) return { complete: false,
      rows: [observe('UX11', runId, undefined, 'unmatched input or conditions')] };
    const steps = run.steps.flatMap((step, i): readonly Observation[] => {
      const at = runId + '/' + String(i) + '/' + step.action;
      const action = actions.get(step.action);
      const from = i === 0 ? model.initial : run.steps.at(i - 1)?.to ?? '';
      return action ? checkStep(action, profile, step, at, from, kinds.get(step.to))
        : [observe('UX03', at, false, 'unknown action')];
    });
    const end = kinds.get(run.steps.at(-1)?.to ?? '');
    return {
      complete: end === 'complete' && !steps.some((o) => o.rule === 'UX03' && o.outcome !== 'passed'),
      rows: [...steps, observe('UX05', runId, run.steps.length === 0 ? undefined : end !== undefined && finish(end), 'run reached a terminal')]
    };
  });
  const missing = model.transitions.filter((action) => !seen.has(action.id)).flatMap((action) =>
    checkStep(action, profile, undefined, profile.id + '/missing/' + action.id, action.from, kinds.get(action.to)));
  return [
    ...histories.flatMap((history) => history.rows), ...consistency, ...missing,
    observe('UX05', profile.id, histories.some((history) => history.complete) ? true : undefined, 'recorded completion from initial state')
  ];
};

const summarize = (observations: readonly Observation[]) => interactionCatalog.map((rule) => {
  const matches = observations.filter((row) => row.rule === rule.id);
  const failed = matches.filter((row) => row.outcome === 'failed').length;
  const missing = matches.filter((row) => row.outcome === 'untested').length;
  return {
    id: rule.id, checked: matches.length - missing, failed, missing,
    outcome: failed ? 'failed' : missing ? 'untested' : matches.length ? 'passed' : 'inapplicable'
  };
});

export interface InteractionInputs {
  readonly model: InteractionModel;
  readonly files: readonly SubjectFile[];
  readonly trace: InteractionTrace | null;
  readonly buildSha256: string;
  readonly nodeVersion: string;
}

export const evaluateInteractions = (
  { model, files, trace, buildSha256, nodeVersion }: InteractionInputs, hash: Hasher
) => {
  const subjectSha256 = subjectDigest(model, files, hash);
  const current = trace?.subjectSha256 === subjectSha256;
  const runs = current && trace ? trace.runs : [];
  const profiles = model.profiles.map((profile) => {
    const rows = checkProfile(model, profile, runs);
    return { rows, coverage: {
      profile: profile.id,
      matchingRuns: runs.filter((r) => r.profile === profile.id && r.input === profile.input &&
        sameConditions(profile.conditions, r.conditions)).length,
      passed: rows.filter((o) => o.outcome === 'passed').length,
      failed: rows.filter((o) => o.outcome === 'failed').length,
      missing: rows.filter((o) => o.outcome === 'untested').length
    } };
  });
  const observations = [
    ...checkGraph(model),
    ...profiles.flatMap((p) => p.rows)
  ];
  const missingEvidence = [
    ...(files.some((file) => file.byteLength > 0) ? [] : ['empty-subject']),
    ...(trace === null ? ['missing-trace'] : current ? [] : ['stale-trace']),
    ...observations.filter((o) => o.outcome === 'untested').map((o) => o.rule + ':' + o.at + ':' + o.detail)
  ].toSorted(compareText);
  const findings = observations.filter((o) => o.outcome === 'failed').map((o) => ({
    ...o, remediation: interactionCatalog.find((rule) => rule.id === o.rule)?.remediation ?? 'Check the recorded observation.'
  }));
  const verdict: VerdictTag = joinVerdictTag(findings.length ? 'Fail' : 'Pass',
    missingEvidence.length ? 'Inconclusive' : 'Pass');
  return {
    schemaVersion: 'ux-interaction-receipt/1.0',
    producer: { name: '@canonflow/ux-assay', version: UXASSAY_VERSION, buildSha256, nodeVersion,
      catalogSha256: interactionCatalogDigest(hash) },
    subjectSha256, model, files, trace,
    evidenceKind: trace?.kind ?? 'model-only',
    profileCoverage: profiles.map((p) => p.coverage),
    traceSha256: trace === null ? null : hash(canonicalJson(trace)),
    verdict, authoritative: missingEvidence.length === 0,
    ruleOutcomes: summarize(observations), observations, findings, missingEvidence,
    claimBoundary: trace?.kind === 'fixture'
      ? 'Synthetic fixture only. No application execution or human study is established.'
      : 'Model structure and supplied observations only. No independent execution, business correctness or general usability claim.'
  };
};
