import { lstatSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { canonicalJson } from './canonical.js';
import { objectValue } from './interaction-decoder.js';

const schemaNames = ['policy', 'contract', 'interactions', 'trace', 'journeys', 'attestations'];
const schemaText = (name: string) =>
  readFileSync(new URL('../../../schemas/' + name + '.schema.json', import.meta.url), 'utf8');

// The runtime decoders decide admission. Supplement their failure with a
// bounded list of independent field errors from the bundled editor schemas.
export const diagnose = (name: string, raw: unknown, reason: string): string => {
  const root: unknown = JSON.parse(schemaText(name));
  if (!objectValue(root)) return reason;
  const errors: string[] = [];
  const visit = (rule: unknown, value: unknown, path: string): void => {
    if (!objectValue(rule) || errors.length >= 32) return;
    if (rule['$ref'] === '#/$defs/matrixEntry' && objectValue(root['$defs'])) {
      visit(root['$defs']['matrixEntry'], value, path);
      return;
    }
    if (Array.isArray(rule.oneOf) && objectValue(value)) {
      const variant = rule.oneOf.find((v: unknown) => objectValue(v) && objectValue(v.properties) &&
        objectValue(v.properties.kind) && v.properties.kind.const === value.kind);
      if (!variant) errors.push(path + '.kind is invalid');
      else visit(variant, value, path);
      return;
    }
    const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;
    const types: readonly unknown[] = Array.isArray(rule.type) ? rule.type : [rule.type];
    if (rule.type && !types.includes(kind) && !(types.includes('integer') && Number.isSafeInteger(value))) {
      errors.push(path + ' expected ' + types.join(' or '));
      return;
    }
    if (('const' in rule && value !== rule.const) || (Array.isArray(rule.enum) && !rule.enum.includes(value)) ||
        (typeof value === 'number' && ((typeof rule.minimum === 'number' && value < rule.minimum) ||
        (typeof rule.maximum === 'number' && value > rule.maximum)))) errors.push(path + ' has an invalid value');
    if (Array.isArray(value)) {
      if (typeof rule.minItems === 'number' && value.length < rule.minItems) errors.push(path + ' needs more entries');
      for (let i = 0; i < value.length && errors.length < 32; i++) visit(rule.items, value.at(i), path + '[' + String(i) + ']');
    }
    if (!objectValue(value)) return;
    if (Array.isArray(rule.required)) {
      for (const key of rule.required) {
        if (typeof key === 'string' && !Object.hasOwn(value, key)) errors.push(path + '.' + key + ' is required');
      }
    }
    for (const [key, item] of Object.entries(value)) {
      if (errors.length >= 32) break;
      const child = objectValue(rule.properties) && Object.hasOwn(rule.properties, key)
        ? rule.properties[key] : rule.additionalProperties;
      if (child === false) errors.push(path + '.' + key + ' is not supported');
      else visit(child, item, path + '.' + key);
    }
  };
  visit(root, raw, name);
  return [reason, ...errors.slice(0, 32)].join('\n');
};

const starter = (product: string) => {
  const names = ['firstRunEmpty', 'loading', 'partialStale', 'userError', 'systemError', 'offline',
    'authPermission', 'extremeContent'];
  return {
    $schema: './schemas/contract.schema.json', schemaVersion: 'ux-assay-contract/1.0', product,
    baselineDesignRevision: 'review-required', pinnedReviewDate: new Date().toISOString().slice(0, 10),
    formFactors: ['web'], locales: [], mobileBottomNavCount: 0,
    budgets: { primaryActionsMax: 1, decisionsPerScreenMax: 2, formFieldsMax: 4, mobileBottomNavMax: 5,
      tapsToFirstValueMax: 2, screensToFirstValueMax: 1, targetMinPx: 24, targetRecommendedPx: 48,
      tamilLineHeightMin: 1.65, jsBundleKbMax: 200 },
    tokens: { light: {}, dark: {}, pairs: [], typography: [], allowStackedModals: false, reducedMotionFallback: true,
      zStrata: [{ name: 'base', zIndex: 0 }, { name: 'menu', zIndex: 100 }, { name: 'dialog', zIndex: 200 }] },
    flows: [{ id: 'task', title: 'Replace with the user goal', initial: 'start', firstValueState: 'complete',
      states: [
        { id: 'start', screenId: 'entry', kind: 'sync', resumable: true,
          transitions: [{ event: 'continue', target: 'complete', isUserTap: true, preservesDraft: true }] },
        { id: 'complete', kind: 'terminal', resumable: false, transitions: [] }
      ] }],
    screens: [{ id: 'entry', title: 'Replace with the first screen', layouts: {
      mobile: 'Review phone layout', tablet: 'Review tablet layout', web: 'Review web layout' },
      primaryActions: 1, decisions: 1, formFields: 0, touchTargetPx: 48, focusNotObscured: true, allowsAuthPaste: true,
      states: Object.fromEntries(names.map((key) => [key, { kind: 'na', reason: 'Review this placeholder' }])) }],
    a2ui: { catalog: { catalogId: 'urn:uxassay:starter', protocolVersion: '1.0', components: [] }, streams: [] },
    waivers: []
  };
};

export const initialize = (target: string, json: boolean) => {
  const root = realpathSync(resolve(target));
  if (!lstatSync(root).isDirectory()) throw new Error('Select a project directory');
  for (const path of [join(root, 'ux'), join(root, 'ux', 'schemas')]) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw new Error('Expected a local directory: ' + path);
  }
  const policy = { $schema: './ux/schemas/policy.schema.json', schemaVersion: 'ux-assay-policy/1.0',
    policyId: 'cff-ux-strict', draft: true, requireBehavioralEvidence: true, contractPath: 'ux/ux-contract.json',
    composeGlobs: [], webHtmlGlobs: [], webCssGlobs: [], webScriptGlobs: [], a2uiGlobs: [], supportGlobs: [],
    requiredCommands: [], requireEmpiricalReleaseSignoff: true,
    requiredEmpiricalKinds: ['keyboard-happy-path', 'seq-study'], minimumStudyParticipants: 5 };
  const outputs = [
    ...schemaNames.map((name) => ({ path: 'ux/schemas/' + name + '.schema.json', body: schemaText(name) })),
    { path: policy.contractPath, body: canonicalJson(starter(basename(root) || 'project')) },
    { path: '.uxassay.json', body: canonicalJson(policy) }
  ];
  for (const file of outputs) {
    if (lstatSync(join(root, file.path), { throwIfNoEntry: false })) throw new Error('Refusing to overwrite ' + file.path);
  }
  mkdirSync(join(root, 'ux', 'schemas'), { recursive: true });
  const written: string[] = [];
  try {
    for (const file of outputs) {
      writeFileSync(join(root, file.path), file.body, { flag: 'wx' });
      written.push(file.path);
    }
  } catch (error) {
    for (const path of written) unlinkSync(join(root, path));
    throw error;
  }
  const next = 'Review the draft contract, source globs and runtime commands before removing the draft flag.';
  return { exitCode: 0, output: json ? canonicalJson({ written, draft: true, authoritative: false, next }) : next + '\n' };
};
