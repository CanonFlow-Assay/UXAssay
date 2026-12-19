import { diagnose } from './onboarding.js';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import {
  evaluateInteractions, subjectDigest, type InteractionModel, type InteractionTrace, type SubjectFile
} from '../domain/interactions.js';
import { exitCodeForVerdict } from '../domain/model.js';
import { canonicalJson, sha256 } from './canonical.js';
import { decodeInteractionModel, decodeInteractionTrace, objectValue, validManifest } from './interaction-decoder.js';
import { buildDigest } from './producer.js';

const limit = 4 * 1024 * 1024;

// Resolve the caller's workspace prefix once. Child symlinks are still rejected.
export const canonicalInput = (name: string): string => {
  const path = resolve(name);
  return resolve(realpathSync(dirname(path)), basename(path));
};

export const readRegular = (path: string, maxBytes = limit): Buffer => {
  const info = lstatSync(path);
  if (!info.isFile() || info.size > maxBytes || realpathSync(path) !== path) {
    throw new Error('Expected a bounded local file without symbolic links: ' + path);
  }
  return readFileSync(path);
};

const jsonFile = (path: string): unknown =>
  JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readRegular(path)));

const modelValue = (raw: unknown): InteractionModel => {
  const decoded = decodeInteractionModel(raw);
  if (decoded.kind === 'err') throw new Error(diagnose('interactions', raw, decoded.error));
  return decoded.value;
};

export const traceValue = (raw: unknown, profiles: readonly string[]): InteractionTrace => {
  const decoded = decodeInteractionTrace(raw);
  if (decoded.kind === 'err') throw new Error(diagnose('trace', raw, decoded.error));
  const ids = new Set(profiles);
  if (decoded.value.runs.some((row) => !ids.has(row.profile))) throw new Error('Unrecognized profile in trace');
  return decoded.value;
};

export const loadSubject = (file: string) => {
  const path = canonicalInput(file);
  const root = dirname(path);
  const model = modelValue(jsonFile(path));
  let remaining = 64 * 1024 * 1024;
  const files = model.sources.map((name): SubjectFile => {
    const selected = resolve(root, name);
    if (relative(root, selected).split(sep).join('/') !== name || selected === path) {
      throw new Error('Unsafe source path: ' + name);
    }
    const bytes = readRegular(selected, remaining);
    remaining -= bytes.length;
    return { path: name, byteLength: bytes.length, sha256: sha256(bytes) };
  });
  return { model, files, subjectSha256: subjectDigest(model, files, sha256) };
};

type Receipt = ReturnType<typeof evaluateInteractions>;

const summary = (result: Receipt): string => {
  const lines = [
    'UXAssay interactions · ' + result.verdict + ' · authoritative=' + String(result.authoritative),
    result.claimBoundary,
    'Subject SHA-256 ' + result.subjectSha256,
    'Evidence ' + result.evidenceKind,
    ...result.profileCoverage.map((p) => p.profile + ' · ' + String(p.matchingRuns) + ' matching runs · ' +
      String(p.passed) + ' passed, ' + String(p.failed) + ' failed, ' + String(p.missing) + ' missing'),
    ...result.ruleOutcomes.map((o) => o.id + ' ' + o.outcome + ' · ' + String(o.checked) + ' checked, ' +
      String(o.missing) + ' missing'),
    ...result.findings.map((f) => '[failed] ' + f.rule + ' ' + f.at + ' · ' + f.detail + ' · ' + f.remediation),
    ...result.missingEvidence.slice(0, 10).map((item) => '[missing] ' + item)
  ];
  if (result.missingEvidence.length > 10) lines.push('Use --json for all missing evidence.');
  return lines.join('\n') + '\n';
};

export const verifyInteractions = (file: string, traceFile: string | undefined, json: boolean) => {
  const { model, files } = loadSubject(file);
  const trace = traceFile === undefined ? null : traceValue(jsonFile(canonicalInput(traceFile)), model.profiles.map((p) => p.id));
  const receipt = evaluateInteractions({ model, files, trace, buildSha256: buildDigest(),
    nodeVersion: process.version }, sha256);
  return { exitCode: exitCodeForVerdict(receipt.verdict), output: json ? canonicalJson(receipt) : summary(receipt) };
};

export const decodeInteractionReceipt = (raw: unknown): Receipt => {
  if (!objectValue(raw) || !objectValue(raw.producer) || raw.producer.buildSha256 !== buildDigest() ||
      typeof raw.producer.nodeVersion !== 'string' || !/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(raw.producer.nodeVersion)) {
    throw new Error('Invalid interaction producer or build mismatch');
  }
  const model = modelValue(raw.model);
  if (!validManifest(raw.files) || raw.files.length !== model.sources.length ||
      raw.files.some((file, index) => file.path !== model.sources.at(index))) {
    throw new Error('Source manifest does not match the model');
  }
  const trace = raw.trace === null ? null : traceValue(raw.trace, model.profiles.map((p) => p.id));
  const expected = evaluateInteractions({ model, trace, files: raw.files, buildSha256: raw.producer.buildSha256,
    nodeVersion: raw.producer.nodeVersion }, sha256);
  if (canonicalJson(raw) !== canonicalJson(expected)) throw new Error('Inconsistent interaction receipt');
  return expected;
};

export const replayInteractions = (raw: unknown) => {
  const expected = decodeInteractionReceipt(raw);
  return { verdict: expected.verdict, authoritative: expected.authoritative,
    subjectSha256: expected.subjectSha256, catalogSha256: expected.producer.catalogSha256 };
};
