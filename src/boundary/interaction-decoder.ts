import {
  patterns, type InteractionModel, type InteractionTrace, type Pattern, type Profile,
  type Run, type StateKind, type Step, type SubjectFile, type Transition
} from '../domain/interactions.js';
import type { Result } from '../domain/model.js';

type Fields = Readonly<Record<string, unknown>>;
export const objectValue = (v: unknown): v is Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const shape = (v: unknown, keys: readonly string[]): v is Fields =>
  objectValue(v) && Object.keys(v).every((key) => keys.includes(key));

const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= 256;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export const digestValue = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const distinct = (values: readonly string[]): boolean => new Set(values).size === values.length;
const arrayOf = <T>(v: unknown, guard: (item: unknown) => item is T, max: number, min = 1): v is readonly T[] =>
  Array.isArray(v) && v.length >= min && v.length <= max && v.every(guard);
const names = (v: unknown, min = 1): v is readonly string[] => arrayOf(v, id, 32, min) && distinct(v);
const optional = (v: unknown, guard: (item: unknown) => boolean): boolean => v === undefined || guard(v);
const flag = (v: unknown): boolean => typeof v === 'boolean';
const stateKind = (v: unknown): v is StateKind =>
  v === 'active' || v === 'error' || v === 'interrupted' || v === 'complete' || v === 'exit';
const pattern = (v: unknown): v is Pattern => typeof v === 'string' && Object.hasOwn(patterns, v);
export const sourcePath = (v: unknown): v is string =>
  text(v) && !/[\\:\u0000-\u001f]/.test(v) &&
  v.split('/').every((part) => part.length > 0 && !['.', '..', '.git'].includes(part));

const profile = (v: unknown): v is Profile =>
  shape(v, ['id', 'input', 'outputs', 'conditions', 'maxChoices', 'maxActions']) &&
  id(v.id) && id(v.input) && names(v.outputs) && names(v.conditions, 0) &&
  optional(v.maxChoices, count) && optional(v.maxActions, count);

const state = (v: unknown): v is InteractionModel['states'][number] =>
  shape(v, ['id', 'kind']) && id(v.id) && stateKind(v.kind);

const transition = (v: unknown): v is Transition =>
  shape(v, ['id', 'from', 'to', 'pattern', 'consequential', 'retention', 'checkUnderstanding']) &&
  id(v.id) && id(v.from) && id(v.to) && pattern(v.pattern) && optional(v.consequential, flag) &&
  optional(v.checkUnderstanding, flag) &&
  (v.retention === undefined || v.retention === 'keep' || v.retention === 'clear');

const error = (message: string): { readonly kind: 'err'; readonly error: string } =>
  ({ kind: 'err', error: message });

export const decodeInteractionModel = (raw: unknown): Result<InteractionModel> => {
  if (!shape(raw, ['$schema', 'schemaVersion', 'sources', 'profiles', 'states', 'initial', 'transitions']) ||
      !optional(raw['$schema'], text) || raw.schemaVersion !== 'ux-interactions/1.0') return error('Expected ux-interactions/1.0 with supported fields');
  const { sources, profiles, states, initial, transitions } = raw;
  if (!arrayOf(sources, sourcePath, 256) || !distinct(sources)) return error('Expected distinct relative source paths');
  if (!arrayOf(profiles, profile, 32) || !distinct(profiles.map((p) => p.id))) {
    return error('Invalid or duplicate profile. Supply input, outputs and conditions for each profile');
  }
  if (!arrayOf(states, state, 512) || !distinct(states.map((s) => s.id)) ||
      !id(initial) || !states.some((s) => s.id === initial && s.kind === 'active')) {
    return error('Expected unique states and an active initial state');
  }
  if (!arrayOf(transitions, transition, 512) || !distinct(transitions.map((t) => t.id)) ||
      profiles.length * transitions.length > 4096) return error('Invalid, duplicate or excessive transitions');
  const ids = new Set(states.map((s) => s.id));
  if (transitions.some((t) => !ids.has(t.from) || !ids.has(t.to))) return error('Unknown transition endpoint');
  return { kind: 'ok', value: { schemaVersion: raw.schemaVersion, sources, profiles, states, initial, transitions } };
};

const review = (v: unknown): boolean =>
  shape(v, ['reviewer', 'understood']) && text(v.reviewer) && flag(v.understood);

const step = (v: unknown): v is Step =>
  shape(v, ['action', 'to', 'label', 'feedback', 'operable', 'adapted', 'confirmed', 'retained',
    'choices', 'actions', 'reported', 'review']) &&
  id(v.action) && id(v.to) && optional(v.label, (s) => typeof s === 'string' && s.length <= 256) &&
  optional(v.feedback, (channels) => names(channels, 0)) && optional(v.operable, flag) &&
  optional(v.adapted, flag) && optional(v.confirmed, flag) && optional(v.retained, flag) &&
  optional(v.choices, count) && optional(v.actions, count) && optional(v.reported, stateKind) &&
  optional(v.review, review);

const run = (v: unknown): v is Run =>
  shape(v, ['profile', 'input', 'conditions', 'steps']) && id(v.profile) && id(v.input) &&
  names(v.conditions, 0) && arrayOf(v.steps, step, 512, 0);

export const decodeInteractionTrace = (raw: unknown): Result<InteractionTrace> => {
  if (!shape(raw, ['$schema', 'schemaVersion', 'kind', 'producer', 'subjectSha256', 'runs']) ||
      !optional(raw['$schema'], text) || raw.schemaVersion !== 'ux-trace/1.0' || (raw.kind !== 'fixture' && raw.kind !== 'observation') ||
      !text(raw.producer) || !digestValue(raw.subjectSha256)) {
    return error('Expected ux-trace/1.0 with kind, producer and subjectSha256');
  }
  if (!arrayOf(raw.runs, run, 512, 0) || raw.runs.reduce((n, r) => n + r.steps.length, 0) > 4096) {
    return error('Invalid trace run, step or measurement, or trace exceeds the observation limit');
  }
  return { kind: 'ok', value: {
    schemaVersion: raw.schemaVersion, kind: raw.kind, producer: raw.producer, subjectSha256: raw.subjectSha256, runs: raw.runs
  } };
};

const file = (v: unknown): v is SubjectFile =>
  shape(v, ['path', 'sha256', 'byteLength']) && sourcePath(v.path) && digestValue(v.sha256) && count(v.byteLength);

export const validManifest = (v: unknown): v is readonly SubjectFile[] =>
  arrayOf(v, file, 256) && v.reduce((size, f) => size + f.byteLength, 0) <= 64 * 1024 * 1024;
