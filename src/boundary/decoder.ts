import { decodeInteractionReceipt } from './interaction-runner.js';
import { decodeInteractionModel, objectValue, sourcePath } from './interaction-decoder.js';
import { canonicalJson } from './canonical.js';
import { UXASSAY_VERSION } from '../domain/model.js';
import type {
  A2uiCatalogComponentSpec,
  A2uiCatalogSpec,
  A2uiComponentNode,
  A2uiStreamSpec,
  AtomicOutcomeTag,
  Certainty,
  CommandFact,
  EightStateMatrix,
  EmpiricalAttestation,
  EmpiricalKind,
  ErrorTaxonomyClass,
  Finding,
  FlowState,
  FlowTransition,
  FormFactor,
  JourneyReport,
  KeyValueToken,
  RequiredCommandSpec,
  Result,
  RuleLifecycle,
  RuleOutcomeRecord,
  ScopeFileDisposition,
  ScopeObservationRecord,
  ScreenSpec,
  ScreenStateDeclaration,
  SourceFileKind,
  StudySample,
  TokenContrastPair,
  TypographyRoleSpec,
  UxBudgets,
  UxContract,
  UxFlow,
  UxLayer,
  UxPolicy,
  UxReceipt,
  VerdictTag,
  WaiverGrant,
  ZStratumSpec
} from '../domain/model.js';

const err = <T>(message: string): Result<T> => ({ kind: 'err', error: message });
const ok = <T>(value: T): Result<T> => ({ kind: 'ok', value });

const distinctNames = (values: readonly string[]): boolean =>
  values.every((v) => v.trim().length > 0) && new Set(values).size === values.length;

const calendarDate = (text: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(text);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === text;
};

const isPlainObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const prop = (obj: object, key: string): unknown => {
  for (const [k, v] of Object.entries(obj)) {
    if (k === key) return v;
  }
  return undefined;
};

const reqObj = (raw: unknown, label: string): Result<object> =>
  isPlainObject(raw) ? ok(raw) : err(`${label} must be a JSON object`);

const reqStr = (obj: object, key: string, label: string): Result<string> => {
  const v = prop(obj, key);
  return typeof v === 'string' ? ok(v) : err(`${label}.${key} must be a string`);
};

const optNullStr = (obj: object, key: string, label: string): Result<string | null> => {
  const v = prop(obj, key);
  if (v === undefined || v === null) return ok(null);
  return typeof v === 'string' ? ok(v) : err(`${label}.${key} must be string or null`);
};

const reqBool = (obj: object, key: string, label: string): Result<boolean> => {
  const v = prop(obj, key);
  return typeof v === 'boolean' ? ok(v) : err(`${label}.${key} must be a boolean`);
};

const validCount = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

const reqNum = (obj: object, key: string, label: string): Result<number> => {
  const v = prop(obj, key);
  return typeof v === 'number' && Number.isFinite(v)
    ? ok(v)
    : err(`${label}.${key} must be a finite number`);
};

const optNullNum = (obj: object, key: string, label: string): Result<number | null> => {
  const v = prop(obj, key);
  if (v === undefined || v === null) return ok(null);
  return typeof v === 'number' && Number.isFinite(v)
    ? ok(v)
    : err(`${label}.${key} must be number or null`);
};

const reqStrArray = (obj: object, key: string, label: string): Result<readonly string[]> => {
  const v = prop(obj, key);
  if (!Array.isArray(v)) return err(`${label}.${key} must be an array of strings`);
  const items: string[] = [];
  for (const item of v) {
    if (typeof item !== 'string') return err(`${label}.${key} must contain only strings`);
    items.push(item);
  }
  return ok(items);
};

const optStrArray = (obj: object, key: string, label: string): Result<readonly string[]> => {
  const v = prop(obj, key);
  if (v === undefined) return ok([]);
  return reqStrArray(obj, key, label);
};

const mapResults = <A, B>(
  items: readonly A[],
  fn: (item: A, index: number) => Result<B>
): Result<readonly B[]> => {
  const out: B[] = [];
  const errors: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items.at(i);
    if (item === undefined) continue;
    const res = fn(item, i);
    if (res.kind === 'err') {
      errors.push(res.error);
      if (errors.length >= 16) break;
    } else out.push(res.value);
  }
  return errors.length ? err(errors.join('\n').slice(0, 8192)) : ok(out);
};

const decodeEmpiricalKind = (raw: unknown, label: string): Result<EmpiricalKind> => {
  if (
    raw === 'keyboard-happy-path' ||
    raw === 'talkback-happy-path' ||
    raw === 'voiceover-happy-path' ||
    raw === 'seq-study'
  ) {
    return ok(raw);
  }
  return err(`${label} must be a valid EmpiricalKind`);
};

export const decodeJourneyReport = (raw: unknown): Result<JourneyReport> => {
  if (!isPlainObject(raw) || prop(raw, 'schemaVersion') !== 'ux-journeys/1.0') {
    return err('Expected ux-journeys/1.0 output');
  }
  const producer = prop(raw, 'producer');
  const uiClosureSha256 = prop(raw, 'uiClosureSha256');
  const runnerSha256 = prop(raw, 'runnerSha256');
  const rows = prop(raw, 'cases');
  if (typeof producer !== 'string' || !producer.trim() ||
      typeof uiClosureSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(uiClosureSha256) ||
      typeof runnerSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(runnerSha256) ||
      !Array.isArray(rows)) return err('Invalid journey report identity or case list');
  const cases = mapResults(rows, (row, i): Result<JourneyReport['cases'][number]> => {
    if (!isPlainObject(row)) return err('Expected a journey case');
    const id = prop(row, 'id');
    const status = prop(row, 'status');
    const detail = prop(row, 'detail');
    if (typeof id !== 'string' || typeof detail !== 'string' || !detail.trim() ||
        (status !== 'passed' && status !== 'failed' && status !== 'skipped')) {
      return err(`Invalid journey case at ${String(i)}`);
    }
    return ok({ id, status, detail });
  });
  if (cases.kind === 'err') return cases;
  if (!distinctNames(cases.value.map((row) => row.id))) return err('Journey IDs must be unique and non-empty');
  return ok({ schemaVersion: 'ux-journeys/1.0', producer, uiClosureSha256, runnerSha256, cases: cases.value });
};

export const decodeUxPolicyJson = (raw: unknown): Result<UxPolicy> => {
  const root = reqObj(raw, 'policy');
  if (root.kind === 'err') return root;
  const o = root.value;

  const schemaVersion = reqStr(o, 'schemaVersion', 'policy');
  if (schemaVersion.kind === 'err') return schemaVersion;
  if (schemaVersion.value !== 'ux-assay-policy/1.0') {
    return err('policy.schemaVersion must equal "ux-assay-policy/1.0"');
  }

  const draft = prop(o, 'draft');
  const behavioral = prop(o, 'requireBehavioralEvidence');
  if ((draft !== undefined && typeof draft !== 'boolean') ||
      (behavioral !== undefined && typeof behavioral !== 'boolean')) {
    return err('Expected Boolean draft and requireBehavioralEvidence flags');
  }
  const policyIdRaw = reqStr(o, 'policyId', 'policy');
  if (policyIdRaw.kind === 'err') return policyIdRaw;
  if (policyIdRaw.value !== 'cff-ux-strict' && policyIdRaw.value !== 'cff-ux-balanced') {
    return err('policy.policyId must be "cff-ux-strict" or "cff-ux-balanced"');
  }

  const contractPath = reqStr(o, 'contractPath', 'policy');
  const composeGlobs = optStrArray(o, 'composeGlobs', 'policy');
  const webHtmlGlobs = optStrArray(o, 'webHtmlGlobs', 'policy');
  const webCssGlobs = optStrArray(o, 'webCssGlobs', 'policy');
  const webScriptGlobs = optStrArray(o, 'webScriptGlobs', 'policy');
  const supportGlobs = optStrArray(o, 'supportGlobs', 'policy');
  const a2uiGlobs = optStrArray(o, 'a2uiGlobs', 'policy');
  const requireEmp = reqBool(o, 'requireEmpiricalReleaseSignoff', 'policy');

  if (contractPath.kind === 'err') return contractPath;
  if (composeGlobs.kind === 'err') return composeGlobs;
  if (webHtmlGlobs.kind === 'err') return webHtmlGlobs;
  if (webCssGlobs.kind === 'err') return webCssGlobs;
  if (webScriptGlobs.kind === 'err') return webScriptGlobs;
  if (a2uiGlobs.kind === 'err') return a2uiGlobs;
  if (requireEmp.kind === 'err') return requireEmp;

  if (supportGlobs.kind === 'err') return supportGlobs;
  const globs = [supportGlobs, composeGlobs, webHtmlGlobs, webCssGlobs, webScriptGlobs, a2uiGlobs];
  if (globs.some((group) => group.value.some((s) =>
    !s.trim() || s.length > 512 || /[{}]/.test(s.replace(/\{[\w-]+(?:,[\w-]+)+\}/g, ''))))) {
    return err('Empty, excessive or invalid source glob alternatives');
  }
  const rawCmds = prop(o, 'requiredCommands');
  if (!Array.isArray(rawCmds)) {
    return err('policy.requiredCommands must be an array');
  }
  const cmds = mapResults(rawCmds, (entry, idx): Result<RequiredCommandSpec> => {
    const co = reqObj(entry, `requiredCommands[${String(idx)}]`);
    if (co.kind === 'err') return co;
    const id = reqStr(co.value, 'id', `requiredCommands[${String(idx)}]`);
    const argv = reqStrArray(co.value, 'argv', `requiredCommands[${String(idx)}]`);
    if (id.kind === 'err') return id;
    if (argv.kind === 'err') return argv;
    if (!argv.value[0]?.trim() || argv.value.some((v) => v.includes('\0'))) {
      return err(`requiredCommands[${String(idx)}].argv needs an executable and valid arguments`);
    }
    const journeys = prop(co.value, 'journeys');
    const interaction = prop(co.value, 'interactions');
    if (interaction !== undefined) {
      if (journeys !== undefined || !objectValue(interaction) || !sourcePath(interaction.model) ||
          /[*?{}]/.test(interaction.model) || !sourcePath(interaction.runner) ||
          Object.keys(interaction).some((k) => k !== 'model' && k !== 'runner') ||
          !argv.value.includes(interaction.runner)) {
        return err('Interactions require one relative model and a project runner in argv, separate from journeys');
      }
      return ok({ id: id.value, argv: argv.value, interactions: { model: interaction.model, runner: interaction.runner } });
    }
    if (journeys === undefined) return ok({ id: id.value, argv: argv.value });
    if (!isPlainObject(journeys)) return err('Expected a journeys object');
    const runner = prop(journeys, 'runner');
    const cases = reqStrArray(journeys, 'cases', 'journeys');
    if (cases.kind === 'err') return cases;
    if (!cases.value.length || !distinctNames(cases.value) || typeof runner !== 'string' ||
        !runner.trim() || runner.startsWith('/') || runner.split('/').includes('..') ||
        !argv.value.includes(runner)) {
      return err('Journeys require unique case IDs and a project-relative runner in argv');
    }
    return ok({ id: id.value, argv: argv.value, journeys: { runner, cases: cases.value } });
  });
  if (cmds.kind === 'err') return cmds;
  if (!distinctNames(cmds.value.map((c) => c.id))) {
    return err('policy.requiredCommands needs unique, non-empty command IDs');
  }

  const rawEmpKinds = prop(o, 'requiredEmpiricalKinds');
  if (rawEmpKinds !== undefined && !Array.isArray(rawEmpKinds)) {
    return err('policy.requiredEmpiricalKinds must be an array');
  }
  const empKindsList = Array.isArray(rawEmpKinds) ? rawEmpKinds : [];
  const empKinds = mapResults(empKindsList, (item, idx) =>
    decodeEmpiricalKind(item, `requiredEmpiricalKinds[${String(idx)}]`)
  );
  if (empKinds.kind === 'err') return empKinds;
  if (!distinctNames(empKinds.value) || (requireEmp.value && empKinds.value.length === 0)) {
    return err('Empirical signoff requires at least one kind and no duplicates');
  }

  const minimum = prop(o, 'minimumStudyParticipants');
  if (minimum !== undefined && (typeof minimum !== 'number' || !Number.isSafeInteger(minimum) ||
      minimum < 5 || !requireEmp.value || !empKinds.value.includes('seq-study'))) {
    return err('minimumStudyParticipants requires a seq-study release gate and a minimum of at least five');
  }
  return ok({
    ...(minimum === undefined ? {} : { minimumStudyParticipants: minimum }),
    schemaVersion: 'ux-assay-policy/1.0',
    ...(draft === undefined ? {} : { draft }),
    ...(behavioral === undefined ? {} : { requireBehavioralEvidence: behavioral }),
    policyId: policyIdRaw.value,
    contractPath: contractPath.value,
    composeGlobs: composeGlobs.value,
    webHtmlGlobs: webHtmlGlobs.value,
    webCssGlobs: webCssGlobs.value,
    webScriptGlobs: webScriptGlobs.value,
    ...(prop(o, 'supportGlobs') === undefined ? {} : { supportGlobs: supportGlobs.value }),
    a2uiGlobs: a2uiGlobs.value,
    requiredCommands: cmds.value,
    requireEmpiricalReleaseSignoff: requireEmp.value,
    requiredEmpiricalKinds: empKinds.value
  });
};

const decodeTokenMap = (raw: unknown, label: string): Result<readonly KeyValueToken[]> => {
  const o = reqObj(raw, label);
  if (o.kind === 'err') return o;
  const out: KeyValueToken[] = [];
  for (const [k, v] of Object.entries(o.value)) {
    if (typeof v !== 'string') return err(`${label}.${k} must be a string color token`);
    out.push({ key: k, value: v });
  }
  return ok(out);
};

const decodeBudgets = (raw: unknown): Result<UxBudgets> => {
  const o = reqObj(raw, 'budgets');
  if (o.kind === 'err') return o;
  const primaryActionsMax = reqNum(o.value, 'primaryActionsMax', 'budgets');
  const decisionsPerScreenMax = reqNum(o.value, 'decisionsPerScreenMax', 'budgets');
  const formFieldsMax = reqNum(o.value, 'formFieldsMax', 'budgets');
  const mobileBottomNavMax = reqNum(o.value, 'mobileBottomNavMax', 'budgets');
  const tapsToFirstValueMax = reqNum(o.value, 'tapsToFirstValueMax', 'budgets');
  const screensToFirstValueMax = reqNum(o.value, 'screensToFirstValueMax', 'budgets');
  const targetMinPx = reqNum(o.value, 'targetMinPx', 'budgets');
  const targetRecommendedPx = reqNum(o.value, 'targetRecommendedPx', 'budgets');
  const tamilLineHeightMin = reqNum(o.value, 'tamilLineHeightMin', 'budgets');
  const jsBundleKbMax = reqNum(o.value, 'jsBundleKbMax', 'budgets');

  if (primaryActionsMax.kind === 'err') return primaryActionsMax;
  if (decisionsPerScreenMax.kind === 'err') return decisionsPerScreenMax;
  if (formFieldsMax.kind === 'err') return formFieldsMax;
  if (mobileBottomNavMax.kind === 'err') return mobileBottomNavMax;
  if (tapsToFirstValueMax.kind === 'err') return tapsToFirstValueMax;
  if (screensToFirstValueMax.kind === 'err') return screensToFirstValueMax;
  if (targetMinPx.kind === 'err') return targetMinPx;
  if (targetRecommendedPx.kind === 'err') return targetRecommendedPx;
  if (tamilLineHeightMin.kind === 'err') return tamilLineHeightMin;
  if (jsBundleKbMax.kind === 'err') return jsBundleKbMax;
  if (![primaryActionsMax.value, decisionsPerScreenMax.value, formFieldsMax.value,
      mobileBottomNavMax.value, tapsToFirstValueMax.value, screensToFirstValueMax.value].every(validCount) ||
      targetMinPx.value <= 0 || targetRecommendedPx.value < targetMinPx.value ||
      tamilLineHeightMin.value <= 0 || jsBundleKbMax.value < 0) {
    return err('Expected nonnegative count budgets, positive ordered target sizes and a positive line height');
  }

  return ok({
    primaryActionsMax: primaryActionsMax.value,
    decisionsPerScreenMax: decisionsPerScreenMax.value,
    formFieldsMax: formFieldsMax.value,
    mobileBottomNavMax: mobileBottomNavMax.value,
    tapsToFirstValueMax: tapsToFirstValueMax.value,
    screensToFirstValueMax: screensToFirstValueMax.value,
    targetMinPx: targetMinPx.value,
    targetRecommendedPx: targetRecommendedPx.value,
    tamilLineHeightMin: tamilLineHeightMin.value,
    jsBundleKbMax: jsBundleKbMax.value
  });
};

const decodeErrorClass = (
  raw: unknown,
  label: string
): Result<ErrorTaxonomyClass | null> => {
  if (raw === undefined || raw === null) return ok(null);
  if (
    raw === 'user-fixable' ||
    raw === 'retryable' ||
    raw === 'degraded' ||
    raw === 'fatal'
  ) {
    return ok(raw);
  }
  return err(`${label} must be user-fixable, retryable, degraded, fatal, or null`);
};

const decodeStateDecl = (raw: unknown, label: string): Result<ScreenStateDeclaration> => {
  const o = reqObj(raw, label);
  if (o.kind === 'err') return o;
  const kind = reqStr(o.value, 'kind', label);
  if (kind.kind === 'err') return kind;
  if (kind.value === 'na') {
    const reason = reqStr(o.value, 'reason', label);
    if (reason.kind === 'err') return reason;
    return ok({ kind: 'na', reason: reason.value });
  }
  if (kind.value === 'supported') {
    const summary = reqStr(o.value, 'summary', label);
    const draft = reqBool(o.value, 'preservesDraft', label);
    if (draft.kind === 'err') return draft;
    const errCls = decodeErrorClass(prop(o.value, 'errorClass'), `${label}.errorClass`);
    if (summary.kind === 'err') return summary;
    if (errCls.kind === 'err') return errCls;
    return ok({
      kind: 'supported',
      summary: summary.value,
      preservesDraft: draft.value,
      errorClass: errCls.value
    });
  }
  return err(`${label}.kind must be "supported" or "na"`);
};

const decodeEightStates = (raw: unknown, label: string): Result<EightStateMatrix> => {
  const o = reqObj(raw, label);
  if (o.kind === 'err') return o;
  const s1 = decodeStateDecl(prop(o.value, 'firstRunEmpty'), `${label}.firstRunEmpty`);
  const s2 = decodeStateDecl(prop(o.value, 'loading'), `${label}.loading`);
  const s3 = decodeStateDecl(prop(o.value, 'partialStale'), `${label}.partialStale`);
  const s4 = decodeStateDecl(prop(o.value, 'userError'), `${label}.userError`);
  const s5 = decodeStateDecl(prop(o.value, 'systemError'), `${label}.systemError`);
  const s6 = decodeStateDecl(prop(o.value, 'offline'), `${label}.offline`);
  const s7 = decodeStateDecl(prop(o.value, 'authPermission'), `${label}.authPermission`);
  const s8 = decodeStateDecl(prop(o.value, 'extremeContent'), `${label}.extremeContent`);

  if (s1.kind === 'err') return s1;
  if (s2.kind === 'err') return s2;
  if (s3.kind === 'err') return s3;
  if (s4.kind === 'err') return s4;
  if (s5.kind === 'err') return s5;
  if (s6.kind === 'err') return s6;
  if (s7.kind === 'err') return s7;
  if (s8.kind === 'err') return s8;

  return ok({
    firstRunEmpty: s1.value,
    loading: s2.value,
    partialStale: s3.value,
    userError: s4.value,
    systemError: s5.value,
    offline: s6.value,
    authPermission: s7.value,
    extremeContent: s8.value
  });
};

const decodeScreen = (raw: unknown, idx: number): Result<ScreenSpec> => {
  const label = `screens[${String(idx)}]`;
  const o = reqObj(raw, label);
  if (o.kind === 'err') return o;
  const id = reqStr(o.value, 'id', label);
  const title = reqStr(o.value, 'title', label);
  const layoutsObj = reqObj(prop(o.value, 'layouts'), `${label}.layouts`);
  const primaryActions = reqNum(o.value, 'primaryActions', label);
  const decisions = reqNum(o.value, 'decisions', label);
  const formFields = reqNum(o.value, 'formFields', label);
  const manualFields = optStrArray(o.value, 'manualInputFieldIds', label);
  const prefilledFields = optStrArray(o.value, 'prefilledFieldIds', label);
  const touchTargetPx = reqNum(o.value, 'touchTargetPx', label);
  const focusNotObscured = reqBool(o.value, 'focusNotObscured', label);
  const allowsAuthPaste = reqBool(o.value, 'allowsAuthPaste', label);
  const states = decodeEightStates(prop(o.value, 'states'), `${label}.states`);

  if (id.kind === 'err') return id;
  if (title.kind === 'err') return title;
  if (layoutsObj.kind === 'err') return layoutsObj;
  if (primaryActions.kind === 'err') return primaryActions;
  if (decisions.kind === 'err') return decisions;
  if (formFields.kind === 'err') return formFields;
  if (manualFields.kind === 'err') return manualFields;
  if (prefilledFields.kind === 'err') return prefilledFields;
  if (touchTargetPx.kind === 'err') return touchTargetPx;
  if (![primaryActions.value, decisions.value, formFields.value].every(validCount) || touchTargetPx.value < 0) {
    return err(label + ' requires nonnegative integer counts and a nonnegative target size');
  }
  if (focusNotObscured.kind === 'err') return focusNotObscured;
  if (allowsAuthPaste.kind === 'err') return allowsAuthPaste;
  if (states.kind === 'err') return states;

  const mobile = reqStr(layoutsObj.value, 'mobile', `${label}.layouts`);
  const tablet = reqStr(layoutsObj.value, 'tablet', `${label}.layouts`);
  const web = reqStr(layoutsObj.value, 'web', `${label}.layouts`);
  if (mobile.kind === 'err') return mobile;
  if (tablet.kind === 'err') return tablet;
  if (web.kind === 'err') return web;

  return ok({
    id: id.value,
    title: title.value,
    layouts: { mobile: mobile.value, tablet: tablet.value, web: web.value },
    primaryActions: primaryActions.value,
    decisions: decisions.value,
    formFields: formFields.value,
    manualInputFieldIds: manualFields.value,
    prefilledFieldIds: prefilledFields.value,
    touchTargetPx: touchTargetPx.value,
    focusNotObscured: focusNotObscured.value,
    allowsAuthPaste: allowsAuthPaste.value,
    states: states.value
  });
};

const decodeFlow = (raw: unknown, idx: number): Result<UxFlow> => {
  const label = `flows[${String(idx)}]`;
  const o = reqObj(raw, label);
  if (o.kind === 'err') return o;
  const id = reqStr(o.value, 'id', label);
  const title = reqStr(o.value, 'title', label);
  const initial = reqStr(o.value, 'initial', label);
  const firstValueState = reqStr(o.value, 'firstValueState', label);
  if (id.kind === 'err') return id;
  if (title.kind === 'err') return title;
  if (initial.kind === 'err') return initial;
  if (firstValueState.kind === 'err') return firstValueState;

  const rawStates = prop(o.value, 'states');
  if (!Array.isArray(rawStates)) return err(`${label}.states must be an array`);
  const states = mapResults(rawStates, (stRaw, sIdx): Result<FlowState> => {
    const sLabel = `${label}.states[${String(sIdx)}]`;
    const so = reqObj(stRaw, sLabel);
    if (so.kind === 'err') return so;
    const sid = reqStr(so.value, 'id', sLabel);
    const kindRaw = reqStr(so.value, 'kind', sLabel);
    const screenId = optNullStr(so.value, 'screenId', sLabel);
    const timeoutMs = optNullNum(so.value, 'timeoutMs', sLabel);
    const onFailure = optNullStr(so.value, 'onFailure', sLabel);
    const resumable = reqBool(so.value, 'resumable', sLabel);
    if (sid.kind === 'err') return sid;
    if (kindRaw.kind === 'err') return kindRaw;
    if (
      kindRaw.value !== 'sync' &&
      kindRaw.value !== 'async' &&
      kindRaw.value !== 'error' &&
      kindRaw.value !== 'terminal'
    ) {
      return err(`${sLabel}.kind must be sync, async, error, or terminal`);
    }
    if (screenId.kind === 'err') return screenId;
    if (timeoutMs.kind === 'err') return timeoutMs;
    if (onFailure.kind === 'err') return onFailure;
    if (resumable.kind === 'err') return resumable;

    const rawTrans = prop(so.value, 'transitions');
    if (!Array.isArray(rawTrans)) return err(`${sLabel}.transitions must be an array`);
    const transitions = mapResults(rawTrans, (trRaw, tIdx): Result<FlowTransition> => {
      const tLabel = `${sLabel}.transitions[${String(tIdx)}]`;
      const to = reqObj(trRaw, tLabel);
      if (to.kind === 'err') return to;
      const event = reqStr(to.value, 'event', tLabel);
      const target = reqStr(to.value, 'target', tLabel);
      const isUserTap = reqBool(to.value, 'isUserTap', tLabel);
      const draft = reqBool(to.value, 'preservesDraft', tLabel);
      if (draft.kind === 'err') return draft;
      if (event.kind === 'err') return event;
      if (target.kind === 'err') return target;
      if (isUserTap.kind === 'err') return isUserTap;
      return ok({
        event: event.value,
        target: target.value,
        isUserTap: isUserTap.value,
        preservesDraft: draft.value
      });
    });
    if (transitions.kind === 'err') return transitions;

    return ok({
      id: sid.value,
      kind: kindRaw.value,
      screenId: screenId.value,
      timeoutMs: timeoutMs.value,
      onFailure: onFailure.value,
      resumable: resumable.value,
      transitions: transitions.value
    });
  });
  if (states.kind === 'err') return states;

  if (!distinctNames(states.value.map((state) => state.id))) {
    return err(`Flow '${id.value}' needs unique, non-empty state IDs`);
  }
  return ok({
    id: id.value,
    title: title.value,
    initial: initial.value,
    firstValueState: firstValueState.value,
    states: states.value
  });
};

const decodeA2uiCatalog = (raw: unknown): Result<A2uiCatalogSpec> => {
  const o = reqObj(raw, 'a2ui.catalog');
  if (o.kind === 'err') return o;
  const catalogId = reqStr(o.value, 'catalogId', 'a2ui.catalog');
  const protocolVersion = reqStr(o.value, 'protocolVersion', 'a2ui.catalog');
  if (catalogId.kind === 'err') return catalogId;
  if (protocolVersion.kind === 'err') return protocolVersion;
  const rawComps = prop(o.value, 'components');
  if (!Array.isArray(rawComps)) return err('a2ui.catalog.components must be an array');
  const comps = mapResults(rawComps, (cRaw, idx): Result<A2uiCatalogComponentSpec> => {
    const label = `a2ui.catalog.components[${String(idx)}]`;
    const co = reqObj(cRaw, label);
    if (co.kind === 'err') return co;
    const name = reqStr(co.value, 'name', label);
    const interactive = reqBool(co.value, 'interactive', label);
    const reqLabel = reqBool(co.value, 'requiresAccessibleLabel', label);
    const minTargetPx = reqNum(co.value, 'minTargetPx', label);
    const rawHtml = reqBool(co.value, 'allowsRawHtmlOrScript', label);
    if (name.kind === 'err') return name;
    if (interactive.kind === 'err') return interactive;
    if (reqLabel.kind === 'err') return reqLabel;
    if (minTargetPx.kind === 'err') return minTargetPx;
    if (rawHtml.kind === 'err') return rawHtml;
    return ok({
      name: name.value,
      interactive: interactive.value,
      requiresAccessibleLabel: reqLabel.value,
      minTargetPx: minTargetPx.value,
      allowsRawHtmlOrScript: rawHtml.value
    });
  });
  if (comps.kind === 'err') return comps;
  if (!distinctNames(comps.value.map((entry) => entry.name))) {
    return err('A2UI catalog needs unique, non-empty component names');
  }
  return ok({
    catalogId: catalogId.value,
    protocolVersion: protocolVersion.value,
    components: comps.value
  });
};

const decodeInlineA2uiStream = (raw: unknown, idx: number): Result<A2uiStreamSpec> => {
  const label = `a2ui.streams[${String(idx)}]`;
  const o = reqObj(raw, label);
  if (o.kind === 'err') return o;
  const id = reqStr(o.value, 'id', label);
  const surfaceId = reqStr(o.value, 'surfaceId', label);
  const catalogId = reqStr(o.value, 'catalogId', label);
  const protocolVersion = reqStr(o.value, 'protocolVersion', label);
  const rootId = reqStr(o.value, 'rootId', label);
  const availableDataPaths = reqStrArray(o.value, 'availableDataPaths', label);
  if (id.kind === 'err') return id;
  if (surfaceId.kind === 'err') return surfaceId;
  if (catalogId.kind === 'err') return catalogId;
  if (protocolVersion.kind === 'err') return protocolVersion;
  if (rootId.kind === 'err') return rootId;
  if (availableDataPaths.kind === 'err') return availableDataPaths;

  const rawNodes = prop(o.value, 'components');
  if (!Array.isArray(rawNodes)) return err(`${label}.components must be an array`);
  const nodes = mapResults(rawNodes, (nRaw, nIdx): Result<A2uiComponentNode> => {
    const nLabel = `${label}.components[${String(nIdx)}]`;
    const no = reqObj(nRaw, nLabel);
    if (no.kind === 'err') return no;
    const nid = reqStr(no.value, 'id', nLabel);
    const component = reqStr(no.value, 'component', nLabel);
    const childIds = optStrArray(no.value, 'childIds', nLabel);
    const dataPaths = optStrArray(no.value, 'dataPaths', nLabel);
    const accessibleLabel = optNullStr(no.value, 'accessibleLabel', nLabel);
    const primaryRaw = prop(no.value, 'isPrimaryAction');
    const isPrimaryAction = typeof primaryRaw === 'boolean' ? primaryRaw : false;
    if (nid.kind === 'err') return nid;
    if (component.kind === 'err') return component;
    if (childIds.kind === 'err') return childIds;
    if (dataPaths.kind === 'err') return dataPaths;
    if (accessibleLabel.kind === 'err') return accessibleLabel;
    return ok({
      id: nid.value,
      component: component.value,
      childIds: childIds.value,
      dataPaths: dataPaths.value,
      accessibleLabel: accessibleLabel.value,
      isPrimaryAction
    });
  });
  if (nodes.kind === 'err') return nodes;
  if (!surfaceId.value.trim() || !distinctNames(nodes.value.map((node) => node.id))) {
    return err(`${label} needs a surface ID and unique, non-empty node IDs`);
  }

  return ok({
    id: id.value,
    surfaceId: surfaceId.value,
    catalogId: catalogId.value,
    protocolVersion: protocolVersion.value,
    rootId: rootId.value,
    components: nodes.value,
    availableDataPaths: availableDataPaths.value
  });
};

const pointer = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/') &&
  (v === '/' || !v.endsWith('/')) && !/~(?![01])/.test(v);

const entriesForData = (value: unknown, prefix: string): readonly (readonly [string, unknown])[] => {
  const entry: readonly [string, unknown] = [prefix, value];
  if (!isPlainObject(value) && !Array.isArray(value)) return [entry];
  return [entry, ...Object.entries(value).flatMap(([key, item]) => {
    const segment = key.replaceAll('~', '~0').replaceAll('/', '~1');
    return entriesForData(item, (prefix === '/' ? '' : prefix) + '/' + segment);
  })];
};

const bindLabels = (nodes: readonly A2uiComponentNode[], values: ReadonlyMap<string, unknown>) =>
  nodes.map((node) => {
    if (!node.labelPath) return node;
    const value = values.get(node.labelPath);
    return { ...node, accessibleLabel: typeof value === 'string' ? value : null };
  });

const collectBindings = (value: unknown, paths: Set<string>): boolean => {
  if (Array.isArray(value)) return value.every((item) => collectBindings(item, paths));
  if (!isPlainObject(value)) return true;
  return Object.entries(value).every(([key, item]) => {
    if (key !== '@path') return collectBindings(item, paths);
    if (!pointer(item)) return false;
    paths.add(item);
    return true;
  });
};

const decodeComponent = (raw: unknown, label: string): Result<A2uiComponentNode> => {
  if (!isPlainObject(raw)) return err(`${label} must be an object`);
  const id = prop(raw, 'id');
  const component = prop(raw, 'component');
  if (typeof id !== 'string' || !id.trim() || typeof component !== 'string' || !component.trim()) {
    return err(`${label} requires a non-empty id and component`);
  }
  const child = prop(raw, 'child');
  const children = optStrArray(raw, 'children', label);
  if (children.kind === 'err') return children;
  if (child !== undefined && typeof child !== 'string') return err(`${label}.child must be a string`);
  const bindings = new Set<string>();
  if (!collectBindings(raw, bindings)) return err(`${label} has an invalid @path binding`);
  const accessible = prop(raw, 'accessibleLabel') ?? prop(raw, 'ariaLabel') ?? prop(raw, 'label');
  const labelPath = isPlainObject(accessible) ? prop(accessible, '@path') : undefined;
  const primary = prop(raw, 'primary');
  if (primary !== undefined && typeof primary !== 'boolean') return err(`${label}.primary must be boolean`);
  return ok({
    id, component,
    childIds: child === undefined ? children.value : [child, ...children.value],
    dataPaths: [...bindings],
    ...(pointer(labelPath) ? { labelPath } : {}),
    accessibleLabel: typeof accessible === 'string' ? accessible : null,
    isPrimaryAction: prop(raw, 'variant') === 'primary' || primary === true
  });
};

// Validate each component batch and the final snapshot. Data may arrive
// after initial creation, so the first binding check waits for the model.
export const decodeA2uiProtocolMessages = (
  raw: unknown,
  streamId: string
): Result<A2uiStreamSpec> => {
  if (!Array.isArray(raw) || !raw.length) return err(`${streamId} needs a non-empty message array`);
  const nodes = new Map<string, A2uiComponentNode>();
  const earlierFrames: A2uiStreamSpec[] = [];
  const lastBatch = raw.reduce<number>((last, item: unknown, index) =>
    isPlainObject(item) && prop(item, 'updateComponents') !== undefined ? index : last, -1);
  let snapshotEntries = 0;
  let data = new Map<string, unknown>();
  let firstData: ReadonlyMap<string, unknown> | undefined;
  let header: { readonly surfaceId: string; readonly catalogId: string; readonly rootId: string } | undefined;
  for (const [index, msg] of raw.entries()) {
    const label = `${streamId}[${String(index)}]`;
    if (!isPlainObject(msg) || prop(msg, 'version') !== '1.0') {
      return err(`${label} must be a version 1.0 message`);
    }
    const operations = ['createSurface', 'updateComponents', 'updateDataModel']
      .filter((name) => prop(msg, name) !== undefined);
    const operation = operations[0];
    if (!operation || operations.length !== 1) return err(`${label} requires one supported operation`);
    const payload = prop(msg, operation);
    if (!isPlainObject(payload)) return err(`${label}.${operation} must be an object`);
    const surfaceId = prop(payload, 'surfaceId');
    if (typeof surfaceId !== 'string' || !surfaceId.trim()) return err(`${label} needs a surfaceId`);
    if (operation === 'createSurface') {
      if (header) return err(`${label} cannot create a second surface`);
      const catalogId = prop(payload, 'catalogId');
      const rootId = prop(payload, 'rootId') ?? 'root';
      if (typeof catalogId !== 'string' || !catalogId.trim() || typeof rootId !== 'string' || !rootId.trim()) {
        return err(`${label} needs valid catalogId and rootId`);
      }
      header = { surfaceId, catalogId, rootId };
      continue;
    }
    if (!header || header.surfaceId !== surfaceId) {
      return err(`${label} update must target the previously created surface`);
    }
    if (operation === 'updateComponents') {
      const components = prop(payload, 'components');
      if (!Array.isArray(components)) return err(`${label}.components must be an array`);
      const batch = new Set<string>();
      for (const [i, item] of components.entries()) {
        const node = decodeComponent(item, `${label}.components[${String(i)}]`);
        if (node.kind === 'err') return node;
        if (batch.has(node.value.id)) return err(`${label} repeats component ${node.value.id}`);
        batch.add(node.value.id);
        nodes.set(node.value.id, { ...node.value,
          sourcePointer: '/' + String(index) + '/updateComponents/components/' + String(i) });
      }
      if (index !== lastBatch) {
        snapshotEntries += nodes.size + data.size;
        if (snapshotEntries > 100_000 || earlierFrames.length >= 1000) {
          return err(`${label} exceeds the intermediate frame budget`);
        }
        earlierFrames.push({
          ...header, id: `${streamId} frame ${String(index + 1)}`, protocolVersion: '1.0',
          sourcePath: streamId, sourcePointer: '/' + String(index) + '/updateComponents',
          components: bindLabels([...nodes.values()], data), availableDataPaths: [...data.keys()],
          awaitingInitialData: data.size === 0
        });
      }
    } else {
      const path = prop(payload, 'path') ?? '/';
      const value = prop(payload, 'value');
      if (!pointer(path) || value === undefined) {
        return err(`${label} needs an absolute data path and value`);
      }
      const retained = path === '/' ? [] : [...data].filter(([p]) => p !== path && !p.startsWith(path + '/'));
      data = new Map([...retained, ...entriesForData(value, path)]);
      if (!firstData) {
        firstData = data;
        snapshotEntries += earlierFrames.length * data.size;
        if (snapshotEntries > 100_000) return err(label + ' exceeds the initial binding budget');
      }
    }
  }
  if (!header) return err(`${streamId} needs createSurface`);
  const initial = firstData ?? data;
  return ok({
    id: streamId, ...header, protocolVersion: '1.0', sourcePath: streamId,
    sourcePointer: lastBatch < 0 ? '/0/createSurface' : '/' + String(lastBatch) + '/updateComponents',
    earlierFrames: earlierFrames.map((frame) => frame.awaitingInitialData ? {
      ...frame, components: bindLabels(frame.components, initial),
      awaitingInitialData: false, availableDataPaths: [...initial.keys()]
    } : frame),
    components: bindLabels([...nodes.values()], data), availableDataPaths: [...data.keys()]
  });
};

const decodeWaivers = (rawWaivers: unknown): Result<readonly WaiverGrant[]> => {
  if (rawWaivers !== undefined && !Array.isArray(rawWaivers)) return err('waivers must be an array');
  const waiverList = Array.isArray(rawWaivers) ? rawWaivers : [];
  return mapResults(waiverList, (wRaw, idx): Result<WaiverGrant> => {
    const label = `waivers[${String(idx)}]`;
    const wo = reqObj(wRaw, label);
    if (wo.kind === 'err') return wo;
    const ruleId = reqStr(wo.value, 'ruleId', label);
    const fingerprint = reqStr(wo.value, 'fingerprint', label);
    const approver = reqStr(wo.value, 'approver', label);
    const reason = reqStr(wo.value, 'reason', label);
    const expires = reqStr(wo.value, 'expires', label);
    if (ruleId.kind === 'err') return ruleId;
    if (fingerprint.kind === 'err') return fingerprint;
    if (approver.kind === 'err') return approver;
    if (reason.kind === 'err') return reason;
    if (expires.kind === 'err') return expires;
    if (!approver.value.trim() || !reason.value.trim() || !calendarDate(expires.value) ||
        !/^[0-9a-f]{64}$/.test(fingerprint.value)) {
      return err(`${label} needs an approver, reason, expiry date and SHA-256 fingerprint`);
    }
    return ok({
      ruleId: ruleId.value,
      fingerprint: fingerprint.value,
      approver: approver.value,
      reason: reason.value,
      expires: expires.value
    });
  });
};

export const decodeUxContractJson = (raw: unknown): Result<UxContract> => {
  const root = reqObj(raw, 'contract');
  if (root.kind === 'err') return root;
  const o = root.value;

  const schemaVersion = reqStr(o, 'schemaVersion', 'contract');
  if (schemaVersion.kind === 'err') return schemaVersion;
  if (schemaVersion.value !== 'ux-assay-contract/1.0') {
    return err('contract.schemaVersion must equal "ux-assay-contract/1.0"');
  }

  const product = reqStr(o, 'product', 'contract');
  const baselineRev = reqStr(o, 'baselineDesignRevision', 'contract');
  const reviewDate = reqStr(o, 'pinnedReviewDate', 'contract');
  const locales = reqStrArray(o, 'locales', 'contract');
  const mobileBottomNavCount = reqNum(o, 'mobileBottomNavCount', 'contract');
  const budgets = decodeBudgets(prop(o, 'budgets'));

  if (product.kind === 'err') return product;
  if (baselineRev.kind === 'err') return baselineRev;
  if (reviewDate.kind === 'err') return reviewDate;
  if (!calendarDate(reviewDate.value)) return err('contract.pinnedReviewDate must be YYYY-MM-DD');
  if (locales.kind === 'err') return locales;
  if (mobileBottomNavCount.kind === 'err') return mobileBottomNavCount;
  if (budgets.kind === 'err') return budgets;
  if (!product.value.trim() || !baselineRev.value.trim() || !validCount(mobileBottomNavCount.value)) {
    return err('Expected a product, a design baseline and a nonnegative navigation count');
  }

  const rawFF = prop(o, 'formFactors');
  if (!Array.isArray(rawFF) || rawFF.length === 0) {
    return err('contract.formFactors must be a non-empty array');
  }
  const formFactors = mapResults(rawFF, (item, idx): Result<FormFactor> => {
    if (item === 'mobile' || item === 'tablet' || item === 'web') return ok(item);
    return err(`formFactors[${String(idx)}] must be mobile, tablet, or web`);
  });
  if (formFactors.kind === 'err') return formFactors;

  const tokObj = reqObj(prop(o, 'tokens'), 'tokens');
  if (tokObj.kind === 'err') return tokObj;
  const light = decodeTokenMap(prop(tokObj.value, 'light'), 'tokens.light');
  const dark = decodeTokenMap(prop(tokObj.value, 'dark'), 'tokens.dark');
  const allowStackedModals = reqBool(tokObj.value, 'allowStackedModals', 'tokens');
  const reducedMotionFallback = reqBool(tokObj.value, 'reducedMotionFallback', 'tokens');
  if (light.kind === 'err') return light;
  if (dark.kind === 'err') return dark;
  if (allowStackedModals.kind === 'err') return allowStackedModals;
  if (reducedMotionFallback.kind === 'err') return reducedMotionFallback;

  const rawPairs = prop(tokObj.value, 'pairs');
  if (!Array.isArray(rawPairs)) return err('tokens.pairs must be an array');
  const pairs = mapResults(rawPairs, (pRaw, idx): Result<TokenContrastPair> => {
    const label = `tokens.pairs[${String(idx)}]`;
    const po = reqObj(pRaw, label);
    if (po.kind === 'err') return po;
    const id = reqStr(po.value, 'id', label);
    const fg = reqStr(po.value, 'foregroundKey', label);
    const bg = reqStr(po.value, 'backgroundKey', label);
    const usage = reqStr(po.value, 'usage', label);
    if (id.kind === 'err') return id;
    if (fg.kind === 'err') return fg;
    if (bg.kind === 'err') return bg;
    if (usage.kind === 'err') return usage;
    if (
      usage.value !== 'body-text' &&
      usage.value !== 'large-text' &&
      usage.value !== 'ui-control' &&
      usage.value !== 'focus-ring'
    ) {
      return err(`${label}.usage must be body-text, large-text, ui-control, or focus-ring`);
    }
    return ok({
      id: id.value,
      foregroundKey: fg.value,
      backgroundKey: bg.value,
      usage: usage.value
    });
  });
  if (pairs.kind === 'err') return pairs;

  const rawTypo = prop(tokObj.value, 'typography');
  if (!Array.isArray(rawTypo)) return err('tokens.typography must be an array');
  const typography = mapResults(rawTypo, (tRaw, idx): Result<TypographyRoleSpec> => {
    const label = `tokens.typography[${String(idx)}]`;
    const to = reqObj(tRaw, label);
    if (to.kind === 'err') return to;
    const role = reqStr(to.value, 'role', label);
    const fontFamily = reqStr(to.value, 'fontFamily', label);
    const fontSizeRem = reqNum(to.value, 'fontSizeRem', label);
    const lineHeightRatio = reqNum(to.value, 'lineHeightRatio', label);
    const scripts = reqStrArray(to.value, 'scripts', label);
    if (role.kind === 'err') return role;
    if (fontFamily.kind === 'err') return fontFamily;
    if (fontSizeRem.kind === 'err') return fontSizeRem;
    if (lineHeightRatio.kind === 'err') return lineHeightRatio;
    if (scripts.kind === 'err') return scripts;
    return ok({
      role: role.value,
      fontFamily: fontFamily.value,
      fontSizeRem: fontSizeRem.value,
      lineHeightRatio: lineHeightRatio.value,
      scripts: scripts.value
    });
  });
  if (typography.kind === 'err') return typography;

  const rawZ = prop(tokObj.value, 'zStrata');
  if (!Array.isArray(rawZ)) return err('tokens.zStrata must be an array');
  const zStrata = mapResults(rawZ, (zRaw, idx): Result<ZStratumSpec> => {
    const label = `tokens.zStrata[${String(idx)}]`;
    const zo = reqObj(zRaw, label);
    if (zo.kind === 'err') return zo;
    const name = reqStr(zo.value, 'name', label);
    const zIndex = reqNum(zo.value, 'zIndex', label);
    if (name.kind === 'err') return name;
    if (zIndex.kind === 'err') return zIndex;
    return ok({ name: name.value, zIndex: zIndex.value });
  });
  if (zStrata.kind === 'err') return zStrata;

  const rawFlows = prop(o, 'flows');
  if (!Array.isArray(rawFlows) || rawFlows.length === 0) {
    return err('contract.flows must be a non-empty array');
  }
  const flows = mapResults(rawFlows, decodeFlow);
  if (flows.kind === 'err') return flows;

  const rawScreens = prop(o, 'screens');
  if (!Array.isArray(rawScreens) || rawScreens.length === 0) {
    return err('contract.screens must be a non-empty array');
  }
  const screens = mapResults(rawScreens, decodeScreen);
  if (screens.kind === 'err') return screens;
  if (!distinctNames(flows.value.map((flow) => flow.id)) ||
      !distinctNames(screens.value.map((screen) => screen.id))) {
    return err('Flows and screens each need unique, non-empty IDs');
  }

  const a2uiObj = reqObj(prop(o, 'a2ui'), 'a2ui');
  if (a2uiObj.kind === 'err') return a2uiObj;
  const catalog = decodeA2uiCatalog(prop(a2uiObj.value, 'catalog'));
  if (catalog.kind === 'err') return catalog;
  const rawStreams = prop(a2uiObj.value, 'streams');
  if (rawStreams !== undefined && !Array.isArray(rawStreams)) return err('a2ui.streams must be an array');
  const streamList = Array.isArray(rawStreams) ? rawStreams : [];
  const streams = mapResults(streamList, decodeInlineA2uiStream);
  if (streams.kind === 'err') return streams;

  const waivers = decodeWaivers(prop(o, 'waivers'));
  if (waivers.kind === 'err') return waivers;

  return ok({
    schemaVersion: 'ux-assay-contract/1.0',
    product: product.value,
    baselineDesignRevision: baselineRev.value,
    pinnedReviewDate: reviewDate.value,
    formFactors: formFactors.value,
    locales: locales.value,
    mobileBottomNavCount: mobileBottomNavCount.value,
    budgets: budgets.value,
    tokens: {
      light: light.value,
      dark: dark.value,
      pairs: pairs.value,
      typography: typography.value,
      zStrata: zStrata.value,
      allowStackedModals: allowStackedModals.value,
      reducedMotionFallback: reducedMotionFallback.value
    },
    flows: flows.value,
    screens: screens.value,
    a2ui: {
      catalog: catalog.value,
      streams: streams.value
    },
    waivers: waivers.value
  });
};

const decodeSamples = (raw: unknown): Result<readonly StudySample[]> => {
  if (!Array.isArray(raw)) return err('Study samples must be an array');
  const samples = mapResults(raw, (row): Result<StudySample> => {
    if (!isPlainObject(row)) return err('Invalid study sample');
    const participant = prop(row, 'participant');
    const score = prop(row, 'score');
    const completed = prop(row, 'completed');
    if (typeof participant !== 'string' || typeof score !== 'number' || !Number.isInteger(score) ||
        score < 1 || score > 7 || typeof completed !== 'boolean') return err('Invalid participant, score or completion');
    return ok({ participant: participant.trim(), score, completed });
  });
  if (samples.kind === 'err') return samples;
  if (!distinctNames(samples.value.map((s) => s.participant))) return err('Duplicate or empty participant ID');
  return samples;
};

export const decodeEmpiricalAttestationsJson = (
  raw: unknown
): Result<readonly EmpiricalAttestation[]> => {
  if (!Array.isArray(raw)) {
    return err('Empirical attestations file must contain a JSON array');
  }
  return mapResults(raw, (entry, idx): Result<EmpiricalAttestation> => {
    const label = `attestations[${String(idx)}]`;
    const o = reqObj(entry, label);
    if (o.kind === 'err') return o;
    const kind = decodeEmpiricalKind(prop(o.value, 'kind'), `${label}.kind`);
    const uiClosureSha256 = reqStr(o.value, 'uiClosureSha256', label);
    const reviewer = reqStr(o.value, 'reviewer', label);
    const recordedAt = reqStr(o.value, 'recordedAt', label);
    const passed = reqBool(o.value, 'passed', label);
    const seqScore = optNullNum(o.value, 'seqScore', label);
    const taskSuccessRate = optNullNum(o.value, 'taskSuccessRate', label);
    const offlineDataLossCount = reqNum(o.value, 'offlineDataLossCount', label);
    if (kind.kind === 'err') return kind;
    if (uiClosureSha256.kind === 'err') return uiClosureSha256;
    if (reviewer.kind === 'err') return reviewer;
    if (recordedAt.kind === 'err') return recordedAt;
    if (passed.kind === 'err') return passed;
    if (seqScore.kind === 'err') return seqScore;
    if (taskSuccessRate.kind === 'err') return taskSuccessRate;
    if (offlineDataLossCount.kind === 'err') return offlineDataLossCount;
    if (!reviewer.value.trim() || !calendarDate(recordedAt.value) ||
        !/^[0-9a-f]{64}$/.test(uiClosureSha256.value)) {
      return err(`${label} needs a reviewer, YYYY-MM-DD date and UI closure SHA-256`);
    }
    if (!Number.isSafeInteger(offlineDataLossCount.value) || offlineDataLossCount.value < 0 ||
        (seqScore.value !== null && (seqScore.value < 1 || seqScore.value > 7)) ||
        (taskSuccessRate.value !== null && (taskSuccessRate.value < 0 || taskSuccessRate.value > 1))) {
      return err(`${label} needs a nonnegative loss count, SEQ in 1..7 and success rate in 0..1`);
    }
    const rows = prop(o.value, 'samples');
    const samples = decodeSamples(rows === undefined ? [] : rows);
    if (samples.kind === 'err') return samples;
    const n = samples.value.length;
    let score = seqScore.value;
    let rate = taskSuccessRate.value;
    if (n > 0) {
      const mean = samples.value.reduce((total, s) => total + s.score, 0) / n;
      const success = samples.value.filter((s) => s.completed).length / n;
      if (kind.value !== 'seq-study' || (score !== null && Math.abs(score - mean) > 0.005) ||
          (rate !== null && Math.abs(rate - success) > 0.005)) {
        return err(`${label} summary disagrees with the participant records`);
      }
      score = mean;
      rate = success;
    }
    return ok({
      ...(rows === undefined ? {} : { samples: samples.value }),
      kind: kind.value,
      uiClosureSha256: uiClosureSha256.value,
      reviewer: reviewer.value,
      recordedAt: recordedAt.value,
      passed: passed.value,
      seqScore: score,
      taskSuccessRate: rate,
      offlineDataLossCount: offlineDataLossCount.value
    });
  });
};

const decodeVerdictTag = (raw: unknown, label: string): Result<VerdictTag> =>
  raw === 'Pass' || raw === 'Inconclusive' || raw === 'Fail' || raw === 'ToolFailure'
    ? ok(raw)
    : err(`${label} must be Pass, Inconclusive, Fail, or ToolFailure`);

const decodeLifecycle = (raw: unknown, label: string): Result<RuleLifecycle> =>
  raw === 'Admitted' || raw === 'Advisory'
    ? ok(raw)
    : err(`${label} must be Admitted or Advisory`);

const decodeAtomicTag = (raw: unknown, label: string): Result<AtomicOutcomeTag> =>
  raw === 'passed' ||
  raw === 'failed' ||
  raw === 'inapplicable' ||
  raw === 'cantTell' ||
  raw === 'untested'
    ? ok(raw)
    : err(`${label} must be a valid AtomicOutcomeTag`);

const decodeSourceKind = (raw: unknown, label: string): Result<SourceFileKind> =>
  raw === 'compose-kotlin' ||
  raw === 'web-html' ||
  raw === 'web-css' ||
  raw === 'web-ts' ||
  raw === 'web-js' ||
  raw === 'interaction-json' || raw === 'support' ||
  raw === 'a2ui-json' ||
  raw === 'contract-json'
    ? ok(raw)
    : err(`${label} must be a valid SourceFileKind`);

const decodeUxLayer = (raw: unknown, label: string): Result<UxLayer> =>
  raw === 'Flows' ||
  raw === 'Edge' ||
  raw === 'Tokens' ||
  raw === 'Load' ||
  raw === 'A2UI' ||
  raw === 'Source'
    ? ok(raw)
    : err(`${label} must be a valid UxLayer`);

const decodeCertainty = (raw: unknown, label: string): Result<Certainty> =>
  raw === 'Deterministic' || raw === 'Heuristic'
    ? ok(raw)
    : err(`${label} must be Deterministic or Heuristic`);

export const decodeUxReceiptJson = (raw: unknown): Result<UxReceipt> => {
  const root = reqObj(raw, 'receipt');
  if (root.kind === 'err') return root;
  const o = root.value;
  const schemaVersion = reqStr(o, 'schemaVersion', 'receipt');
  if (schemaVersion.kind === 'err') return schemaVersion;
  if (schemaVersion.value !== 'assay-receipt/1.0') {
    return err('receipt.schemaVersion must equal "assay-receipt/1.0"');
  }

  const prodObj = reqObj(prop(o, 'producer'), 'receipt.producer');
  const polSnapObj = reqObj(prop(o, 'policySnapshot'), 'receipt.policySnapshot');
  const scopeObj = reqObj(prop(o, 'scope'), 'receipt.scope');
  if (prodObj.kind === 'err') return prodObj;
  if (polSnapObj.kind === 'err') return polSnapObj;
  if (scopeObj.kind === 'err') return scopeObj;
  if (prop(prodObj.value, 'name') !== '@canonflow/ux-assay' || prop(prodObj.value, 'version') !== UXASSAY_VERSION) {
    return err('Unsupported receipt producer name or version');
  }

  const build = prop(prodObj.value, 'buildSha256');
  const node = prop(prodObj.value, 'nodeVersion');
  if (typeof build !== 'string' || !/^[a-f0-9]{64}$/.test(build) ||
      typeof node !== 'string' || !/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(node)) {
    return err('Invalid producer build or Node version');
  }
  const catalogSha256 = reqStr(prodObj.value, 'catalogSha256', 'receipt.producer');
  const candidateHead = optNullStr(o, 'candidateHead', 'receipt');
  const waivers = decodeWaivers(prop(polSnapObj.value, 'waivers'));
  if (waivers.kind === 'err') return waivers;
  const policy = decodeUxPolicyJson(prop(polSnapObj.value, 'policy'));
  const policySha256 = reqStr(polSnapObj.value, 'policySha256', 'receipt.policySnapshot');
  const pinnedReviewDate = reqStr(
    polSnapObj.value,
    'pinnedReviewDate',
    'receipt.policySnapshot'
  );
  if (catalogSha256.kind === 'err') return catalogSha256;
  if (candidateHead.kind === 'err') return candidateHead;
  if (candidateHead.value !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidateHead.value)) {
    return err('Expected a full Git revision or null');
  }
  if (policy.kind === 'err') return policy;
  if (policySha256.kind === 'err') return policySha256;
  if (pinnedReviewDate.kind === 'err') return pinnedReviewDate;
  if (!calendarDate(pinnedReviewDate.value)) return err('Invalid receipt review date');

  const contractPath = reqStr(scopeObj.value, 'contractPath', 'receipt.scope');
  const contractSha256 = reqStr(scopeObj.value, 'contractSha256', 'receipt.scope');
  const uiClosureSha256 = reqStr(scopeObj.value, 'uiClosureSha256', 'receipt.scope');
  const screenCount = reqNum(scopeObj.value, 'screenCount', 'receipt.scope');
  const coverage = reqObj(prop(scopeObj.value, 'coverage'), 'receipt.scope.coverage');
  if (coverage.kind === 'err') return coverage;
  const contrast = reqNum(coverage.value, 'contrastPairCount', 'receipt.scope.coverage');
  const typography = reqNum(coverage.value, 'typographyRoleCount', 'receipt.scope.coverage');
  const components = reqNum(coverage.value, 'catalogComponentCount', 'receipt.scope.coverage');
  const streams = reqNum(coverage.value, 'a2uiStreamCount', 'receipt.scope.coverage');
  if (contrast.kind === 'err') return contrast;
  if (typography.kind === 'err') return typography;
  if (components.kind === 'err') return components;
  if (streams.kind === 'err') return streams;
  const unobservedCategories = reqStrArray(
    scopeObj.value,
    'unobservedCategories',
    'receipt.scope'
  );
  const inputsMutated = reqBool(
    scopeObj.value,
    'inputsMutatedDuringVerify',
    'receipt.scope'
  );
  if (contractPath.kind === 'err') return contractPath;
  if (contractSha256.kind === 'err') return contractSha256;
  if (uiClosureSha256.kind === 'err') return uiClosureSha256;
  if (screenCount.kind === 'err') return screenCount;
  if (unobservedCategories.kind === 'err') return unobservedCategories;
  if (inputsMutated.kind === 'err') return inputsMutated;

  const rawFiles = prop(scopeObj.value, 'files');
  if (!Array.isArray(rawFiles)) return err('receipt.scope.files must be an array');
  const files = mapResults(rawFiles, (fRaw, idx): Result<ScopeFileDisposition> => {
    const label = `receipt.scope.files[${String(idx)}]`;
    const fo = reqObj(fRaw, label);
    if (fo.kind === 'err') return fo;
    const p = reqStr(fo.value, 'path', label);
    const k = decodeSourceKind(prop(fo.value, 'kind'), `${label}.kind`);
    const s = reqStr(fo.value, 'sha256', label);
    const b = reqNum(fo.value, 'byteLength', label);
    if (p.kind === 'err') return p;
    if (k.kind === 'err') return k;
    if (s.kind === 'err') return s;
    if (b.kind === 'err') return b;
    return ok({ path: p.value, kind: k.value, sha256: s.value, byteLength: b.value });
  });
  if (files.kind === 'err') return files;

  const scope: ScopeObservationRecord = {
    coverage: {
      contrastPairCount: contrast.value,
      typographyRoleCount: typography.value,
      catalogComponentCount: components.value,
      a2uiStreamCount: streams.value
    },
    contractPath: contractPath.value,
    contractSha256: contractSha256.value,
    uiClosureSha256: uiClosureSha256.value,
    screenCount: screenCount.value,
    files: files.value,
    unobservedCategories: unobservedCategories.value,
    inputsMutatedDuringVerify: inputsMutated.value
  };

  const rawOutcomes = prop(o, 'ruleOutcomes');
  if (!Array.isArray(rawOutcomes)) return err('receipt.ruleOutcomes must be an array');
  const ruleOutcomes = mapResults(
    rawOutcomes,
    (roRaw, idx): Result<RuleOutcomeRecord> => {
      const label = `receipt.ruleOutcomes[${String(idx)}]`;
      const roo = reqObj(roRaw, label);
      if (roo.kind === 'err') return roo;
      const ruleId = reqStr(roo.value, 'ruleId', label);
      const lifecycle = decodeLifecycle(prop(roo.value, 'lifecycle'), `${label}.lifecycle`);
      const outcome = decodeAtomicTag(prop(roo.value, 'outcome'), `${label}.outcome`);
      const detail = reqStr(roo.value, 'detail', label);
      if (ruleId.kind === 'err') return ruleId;
      if (lifecycle.kind === 'err') return lifecycle;
      if (outcome.kind === 'err') return outcome;
      if (detail.kind === 'err') return detail;
      return ok({
        ruleId: ruleId.value,
        lifecycle: lifecycle.value,
        outcome: outcome.value,
        detail: detail.value
      });
    }
  );
  if (ruleOutcomes.kind === 'err') return ruleOutcomes;

  const rawFindings = prop(o, 'findings');
  if (!Array.isArray(rawFindings)) return err('receipt.findings must be an array');
  const findings = mapResults(rawFindings, (fnRaw, idx): Result<Finding> => {
    const label = `receipt.findings[${String(idx)}]`;
    const fno = reqObj(fnRaw, label);
    if (fno.kind === 'err') return fno;
    const ruleId = reqStr(fno.value, 'ruleId', label);
    const layer = decodeUxLayer(prop(fno.value, 'layer'), `${label}.layer`);
    const sevRaw = reqStr(fno.value, 'severity', label);
    const lifecycle = decodeLifecycle(prop(fno.value, 'lifecycle'), `${label}.lifecycle`);
    const certainty = decodeCertainty(prop(fno.value, 'certainty'), `${label}.certainty`);
    const path = reqStr(fno.value, 'path', label);
    const line = reqNum(fno.value, 'line', label);
    const column = reqNum(fno.value, 'column', label);
    const message = reqStr(fno.value, 'message', label);
    const observed = reqStr(fno.value, 'observed', label);
    const expected = reqStr(fno.value, 'expected', label);
    const remediation = reqStr(fno.value, 'remediation', label);
    const fingerprint = reqStr(fno.value, 'fingerprint', label);
    const waived = reqBool(fno.value, 'waived', label);
    if (ruleId.kind === 'err') return ruleId;
    if (layer.kind === 'err') return layer;
    if (sevRaw.kind === 'err') return sevRaw;
    if (sevRaw.value !== 'error' && sevRaw.value !== 'warning') {
      return err(`${label}.severity must be error or warning`);
    }
    if (lifecycle.kind === 'err') return lifecycle;
    if (certainty.kind === 'err') return certainty;
    if (path.kind === 'err') return path;
    if (line.kind === 'err') return line;
    if (column.kind === 'err') return column;
    if (message.kind === 'err') return message;
    if (observed.kind === 'err') return observed;
    if (expected.kind === 'err') return expected;
    if (remediation.kind === 'err') return remediation;
    if (fingerprint.kind === 'err') return fingerprint;
    if (waived.kind === 'err') return waived;
    return ok({
      ruleId: ruleId.value,
      layer: layer.value,
      severity: sevRaw.value,
      lifecycle: lifecycle.value,
      certainty: certainty.value,
      path: path.value,
      line: line.value,
      column: column.value,
      message: message.value,
      observed: observed.value,
      expected: expected.value,
      remediation: remediation.value,
      fingerprint: fingerprint.value,
      waived: waived.value
    });
  });
  if (findings.kind === 'err') return findings;

  const rawCommands = prop(o, 'commands');
  if (!Array.isArray(rawCommands)) return err('receipt.commands must be an array');
  const commands = mapResults(rawCommands, (cRaw, idx): Result<CommandFact> => {
    const label = `receipt.commands[${String(idx)}]`;
    const co = reqObj(cRaw, label);
    if (co.kind === 'err') return co;
    const id = reqStr(co.value, 'id', label);
    const argv = reqStrArray(co.value, 'argv', label);
    const st = reqStr(co.value, 'status', label);
    const exitCode = optNullNum(co.value, 'exitCode', label);
    const outputSha256 = optNullStr(co.value, 'outputSha256', label);
    if (id.kind === 'err') return id;
    if (argv.kind === 'err') return argv;
    if (st.kind === 'err') return st;
    if (
      st.value !== 'passed' &&
      st.value !== 'failed' &&
      st.value !== 'not-run' &&
      st.value !== 'tool-failure'
    ) {
      return err(`${label}.status invalid`);
    }
    if (exitCode.kind === 'err') return exitCode;
    if (outputSha256.kind === 'err') return outputSha256;
    const rawReport = prop(co.value, 'journeys');
    const report = rawReport === undefined ? undefined : decodeJourneyReport(rawReport);
    if (report?.kind === 'err') return report;
    const embedded = prop(co.value, 'interactions');
    let interactions: CommandFact['interactions'];
    if (embedded !== undefined) {
      if (!objectValue(embedded) || typeof embedded.modelText !== 'string' || report) return err(label + ' invalid trace');
      try {
        const model = decodeInteractionModel(JSON.parse(embedded.modelText));
        const receipt = decodeInteractionReceipt(embedded.receipt);
        if (model.kind !== 'ok' || canonicalJson(model.value) !== canonicalJson(receipt.model) || receipt.trace === null) {
          return err(label + ' trace does not match model');
        }
        interactions = { modelText: embedded.modelText, receipt };
      } catch {
        return err(label + ' invalid embedded interaction receipt');
      }
    }
    const reportSha = prop(co.value, 'reportSha256');
    const runnerSha = prop(co.value, 'runnerSha256');
    const error = prop(co.value, 'error');
    if ((report || interactions) && (typeof reportSha !== 'string' || typeof runnerSha !== 'string')) {
      return err(`${label} missing journey digests`);
    }
    if (!report && !interactions && (reportSha !== undefined || runnerSha !== undefined)) {
      return err(`${label} unexpected journey digests`);
    }
    if (error !== undefined && (typeof error !== 'string' || st.value !== 'tool-failure')) {
      return err(`${label} unexpected command error`);
    }
    return ok({
      ...(interactions ? { interactions } : {}),
      ...(report === undefined ? {} : { journeys: report.value }),
      ...(typeof reportSha === 'string' ? { reportSha256: reportSha } : {}),
      ...(typeof runnerSha === 'string' ? { runnerSha256: runnerSha } : {}),
      ...(error === undefined ? {} : { error }),
      id: id.value,
      argv: argv.value,
      status: st.value,
      exitCode: exitCode.value,
      outputSha256: outputSha256.value
    });
  });
  if (commands.kind === 'err') return commands;

  const missingEvidence = reqStrArray(o, 'missingEvidence', 'receipt');
  const verdict = decodeVerdictTag(prop(o, 'verdict'), 'receipt.verdict');
  const authoritative = reqBool(o, 'authoritative', 'receipt');
  const reasons = reqStrArray(o, 'reasons', 'receipt');
  if (missingEvidence.kind === 'err') return missingEvidence;
  if (verdict.kind === 'err') return verdict;
  if (authoritative.kind === 'err') return authoritative;
  if (reasons.kind === 'err') return reasons;

  return ok({
    schemaVersion: 'assay-receipt/1.0',
    producer: {
      name: '@canonflow/ux-assay',
      version: UXASSAY_VERSION,
      buildSha256: build,
      nodeVersion: node,
      catalogSha256: catalogSha256.value
    },
    candidateHead: candidateHead.value,
    policySnapshot: {
      waivers: waivers.value,
      policy: policy.value,
      policySha256: policySha256.value,
      pinnedReviewDate: pinnedReviewDate.value
    },
    scope,
    ruleOutcomes: ruleOutcomes.value,
    findings: findings.value,
    commands: commands.value,
    missingEvidence: missingEvidence.value,
    verdict: verdict.value,
    authoritative: authoritative.value,
    reasons: reasons.value
  });
};
