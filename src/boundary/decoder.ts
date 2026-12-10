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
  for (let i = 0; i < items.length; i += 1) {
    const item = items.at(i);
    if (item === undefined) continue;
    const res = fn(item, i);
    if (res.kind === 'err') return res;
    out.push(res.value);
  }
  return ok(out);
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

export const decodeUxPolicyJson = (raw: unknown): Result<UxPolicy> => {
  const root = reqObj(raw, 'policy');
  if (root.kind === 'err') return root;
  const o = root.value;

  const schemaVersion = reqStr(o, 'schemaVersion', 'policy');
  if (schemaVersion.kind === 'err') return schemaVersion;
  if (schemaVersion.value !== 'ux-assay-policy/1.0') {
    return err('policy.schemaVersion must equal "ux-assay-policy/1.0"');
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
  const a2uiGlobs = optStrArray(o, 'a2uiGlobs', 'policy');
  const requireEmp = reqBool(o, 'requireEmpiricalReleaseSignoff', 'policy');

  if (contractPath.kind === 'err') return contractPath;
  if (composeGlobs.kind === 'err') return composeGlobs;
  if (webHtmlGlobs.kind === 'err') return webHtmlGlobs;
  if (webCssGlobs.kind === 'err') return webCssGlobs;
  if (webScriptGlobs.kind === 'err') return webScriptGlobs;
  if (a2uiGlobs.kind === 'err') return a2uiGlobs;
  if (requireEmp.kind === 'err') return requireEmp;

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
    if (argv.value.length === 0) {
      return err(`requiredCommands[${String(idx)}].argv must be non-empty`);
    }
    return ok({ id: id.value, argv: argv.value });
  });
  if (cmds.kind === 'err') return cmds;

  const rawEmpKinds = prop(o, 'requiredEmpiricalKinds');
  const empKindsList = Array.isArray(rawEmpKinds) ? rawEmpKinds : [];
  const empKinds = mapResults(empKindsList, (item, idx) =>
    decodeEmpiricalKind(item, `requiredEmpiricalKinds[${String(idx)}]`)
  );
  if (empKinds.kind === 'err') return empKinds;

  return ok({
    schemaVersion: 'ux-assay-policy/1.0',
    policyId: policyIdRaw.value,
    contractPath: contractPath.value,
    composeGlobs: composeGlobs.value,
    webHtmlGlobs: webHtmlGlobs.value,
    webCssGlobs: webCssGlobs.value,
    webScriptGlobs: webScriptGlobs.value,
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
    const preservesRaw = prop(o.value, 'preservesDraft');
    const preservesDraft = typeof preservesRaw === 'boolean' ? preservesRaw : true;
    const errCls = decodeErrorClass(prop(o.value, 'errorClass'), `${label}.errorClass`);
    if (summary.kind === 'err') return summary;
    if (errCls.kind === 'err') return errCls;
    return ok({
      kind: 'supported',
      summary: summary.value,
      preservesDraft,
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
      const presRaw = prop(to.value, 'preservesDraft');
      const preservesDraft = typeof presRaw === 'boolean' ? presRaw : true;
      if (event.kind === 'err') return event;
      if (target.kind === 'err') return target;
      if (isUserTap.kind === 'err') return isUserTap;
      return ok({
        event: event.value,
        target: target.value,
        isUserTap: isUserTap.value,
        preservesDraft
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

const extractDataModelPaths = (value: unknown, prefix: string): readonly string[] => {
  if (!isPlainObject(value)) {
    return prefix.length > 0 ? [prefix] : ['/'];
  }
  const paths: string[] = prefix.length > 0 ? [prefix] : ['/'];
  for (const [k, v] of Object.entries(value)) {
    const childPath = prefix === '/' || prefix === '' ? `/${k}` : `${prefix}/${k}`;
    for (const sub of extractDataModelPaths(v, childPath)) {
      if (!paths.includes(sub)) paths.push(sub);
    }
  }
  return paths;
};

const extractAtPathsFromObject = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) {
    return value.flatMap((v) => extractAtPathsFromObject(v));
  }
  if (!isPlainObject(value)) return [];
  const direct = prop(value, '@path');
  const found: string[] = typeof direct === 'string' ? [direct] : [];
  for (const [k, v] of Object.entries(value)) {
    if (k !== '@path') {
      for (const sub of extractAtPathsFromObject(v)) {
        if (!found.includes(sub)) found.push(sub);
      }
    }
  }
  return found;
};

/**
 * Decodes an actual A2UI v1.0 protocol message array file:
 * [ { version: "1.0", createSurface: {...} }, { version: "1.0", updateComponents: {...} }, { version: "1.0", updateDataModel: {...} } ]
 */
export const decodeA2uiProtocolMessages = (
  raw: unknown,
  streamId: string
): Result<A2uiStreamSpec> => {
  if (!Array.isArray(raw)) {
    return err(`A2UI message file '${streamId}' must contain a JSON array of A2UI v1.0 messages`);
  }
  let surfaceId = '';
  let catalogId = '';
  let protocolVersion = '1.0';
  let rootId = 'root';
  const nodes: A2uiComponentNode[] = [];
  const dataPaths: string[] = [];

  for (const msg of raw) {
    if (!isPlainObject(msg)) continue;
    const ver = prop(msg, 'version');
    if (typeof ver === 'string') protocolVersion = ver;

    const createSurface = prop(msg, 'createSurface');
    if (isPlainObject(createSurface)) {
      const sid = prop(createSurface, 'surfaceId');
      const cid = prop(createSurface, 'catalogId');
      const rid = prop(createSurface, 'rootId');
      if (typeof sid === 'string') surfaceId = sid;
      if (typeof cid === 'string') catalogId = cid;
      if (typeof rid === 'string') rootId = rid;
    }

    const updateComponents = prop(msg, 'updateComponents');
    if (isPlainObject(updateComponents)) {
      const comps = prop(updateComponents, 'components');
      if (Array.isArray(comps)) {
        for (const comp of comps) {
          if (!isPlainObject(comp)) continue;
          const id = prop(comp, 'id');
          const component = prop(comp, 'component');
          if (typeof id !== 'string' || typeof component !== 'string') continue;
          const child = prop(comp, 'child');
          const children = prop(comp, 'children');
          const childIds: string[] = [];
          if (typeof child === 'string') childIds.push(child);
          if (Array.isArray(children)) {
            for (const ch of children) {
              if (typeof ch === 'string') childIds.push(ch);
            }
          }
          const labelVal = prop(comp, 'accessibleLabel') ?? prop(comp, 'ariaLabel') ?? prop(comp, 'label');
          const accessibleLabel = typeof labelVal === 'string' ? labelVal : null;
          const variantVal = prop(comp, 'variant');
          const primaryVal = prop(comp, 'primary');
          const isPrimaryAction = variantVal === 'primary' || primaryVal === true;
          const boundPaths = extractAtPathsFromObject(comp);
          nodes.push({
            id,
            component,
            childIds,
            dataPaths: boundPaths,
            accessibleLabel,
            isPrimaryAction
          });
        }
      }
    }

    const updateDataModel = prop(msg, 'updateDataModel');
    if (isPlainObject(updateDataModel)) {
      const basePathRaw = prop(updateDataModel, 'path');
      const basePath = typeof basePathRaw === 'string' ? basePathRaw : '/';
      const val = prop(updateDataModel, 'value');
      for (const p of extractDataModelPaths(val, basePath === '/' ? '' : basePath)) {
        if (!dataPaths.includes(p)) dataPaths.push(p);
      }
    }
  }

  return ok({
    id: streamId,
    surfaceId,
    catalogId,
    protocolVersion,
    rootId,
    components: nodes,
    availableDataPaths: dataPaths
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
  if (locales.kind === 'err') return locales;
  if (mobileBottomNavCount.kind === 'err') return mobileBottomNavCount;
  if (budgets.kind === 'err') return budgets;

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

  const a2uiObj = reqObj(prop(o, 'a2ui'), 'a2ui');
  if (a2uiObj.kind === 'err') return a2uiObj;
  const catalog = decodeA2uiCatalog(prop(a2uiObj.value, 'catalog'));
  if (catalog.kind === 'err') return catalog;
  const rawStreams = prop(a2uiObj.value, 'streams');
  const streamList = Array.isArray(rawStreams) ? rawStreams : [];
  const streams = mapResults(streamList, decodeInlineA2uiStream);
  if (streams.kind === 'err') return streams;

  const rawWaivers = prop(o, 'waivers');
  const waiverList = Array.isArray(rawWaivers) ? rawWaivers : [];
  const waivers = mapResults(waiverList, (wRaw, idx): Result<WaiverGrant> => {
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
    return ok({
      ruleId: ruleId.value,
      fingerprint: fingerprint.value,
      approver: approver.value,
      reason: reason.value,
      expires: expires.value
    });
  });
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
    return ok({
      kind: kind.value,
      uiClosureSha256: uiClosureSha256.value,
      reviewer: reviewer.value,
      recordedAt: recordedAt.value,
      passed: passed.value,
      seqScore: seqScore.value,
      taskSuccessRate: taskSuccessRate.value,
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

  const catalogSha256 = reqStr(prodObj.value, 'catalogSha256', 'receipt.producer');
  const candidateHead = optNullStr(o, 'candidateHead', 'receipt');
  const policy = decodeUxPolicyJson(prop(polSnapObj.value, 'policy'));
  const policySha256 = reqStr(polSnapObj.value, 'policySha256', 'receipt.policySnapshot');
  const pinnedReviewDate = reqStr(
    polSnapObj.value,
    'pinnedReviewDate',
    'receipt.policySnapshot'
  );
  if (catalogSha256.kind === 'err') return catalogSha256;
  if (candidateHead.kind === 'err') return candidateHead;
  if (policy.kind === 'err') return policy;
  if (policySha256.kind === 'err') return policySha256;
  if (pinnedReviewDate.kind === 'err') return pinnedReviewDate;

  const contractPath = reqStr(scopeObj.value, 'contractPath', 'receipt.scope');
  const contractSha256 = reqStr(scopeObj.value, 'contractSha256', 'receipt.scope');
  const uiClosureSha256 = reqStr(scopeObj.value, 'uiClosureSha256', 'receipt.scope');
  const screenCount = reqNum(scopeObj.value, 'screenCount', 'receipt.scope');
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
    return ok({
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
      version: '0.1.0',
      catalogSha256: catalogSha256.value
    },
    candidateHead: candidateHead.value,
    policySnapshot: {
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
