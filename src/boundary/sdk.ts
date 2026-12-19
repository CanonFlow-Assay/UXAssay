import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closureDigest, selectSources } from '../domain/scope.js';
import { compareText, type JourneyReport } from '../domain/model.js';
import type { InteractionTrace, Run } from '../domain/interactions.js';
import { canonicalInput, loadSubject, readRegular } from './interaction-runner.js';
import { sourcePath } from './interaction-decoder.js';
import { decodeUxPolicyJson, decodeJourneyReport } from './decoder.js';
import { walkFiles } from './runner.js';
import { sha256 } from './canonical.js';

export type { JourneyReport, InteractionTrace, Run };
export type { Step, Profile, InteractionModel } from '../domain/interactions.js';

const policyPaths = (root: string): readonly string[] => {
  const bytes = readRegular(resolve(root, '.uxassay.json'));
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const policy = decodeUxPolicyJson(raw);
  if (policy.kind === 'err') throw new Error(policy.error);
  const files = walkFiles(root, root);
  if (files.kind === 'err') throw new Error(files.error);
  const selected = selectSources(policy.value, files.value);
  if (selected.unobservedCategories.length) throw new Error('Incomplete UI scope: ' + selected.unobservedCategories.join(', '));
  return [policy.value.contractPath.replace(/^(?:\.\/)+/, ''), ...selected.files.map((f) => f.path)];
};

export interface JourneyOptions {
  readonly root?: string;
  readonly runner: string | URL;
  readonly producer: string;
  readonly paths?: readonly string[];
}

export const beginJourneys = (options: JourneyOptions) => {
  const root = realpathSync(resolve(options.root ?? '.'));
  const runner = canonicalInput(typeof options.runner === 'string' ? resolve(root, options.runner) : fileURLToPath(options.runner));
  const snapshot = () => {
    const paths = options.paths ?? policyPaths(root);
    if (!paths.length || new Set(paths).size !== paths.length || !paths.every(sourcePath)) {
      throw new Error('Expected distinct relative UI paths');
    }
    const files = paths.toSorted(compareText).map((path) => ({
      path, sha256: sha256(readRegular(resolve(root, path), 16 * 1024 * 1024))
    }));
    return { uiClosureSha256: closureDigest(files, sha256), runnerSha256: sha256(readRegular(runner, 16 * 1024 * 1024)) };
  };
  const before = snapshot();
  const expected = process.env['UXASSAY_UI_SHA256'];
  if (expected !== undefined && expected !== before.uiClosureSha256) throw new Error('UI inputs differ from the verifier');
  return (cases: JourneyReport['cases']): JourneyReport => {
    const after = snapshot();
    if (before.uiClosureSha256 !== after.uiClosureSha256 || before.runnerSha256 !== after.runnerSha256) {
      throw new Error('Journey inputs changed during the run');
    }
    const report = decodeJourneyReport({ schemaVersion: 'ux-journeys/1.0', producer: options.producer, ...before, cases });
    if (report.kind === 'err') throw new Error(report.error);
    return report.value;
  };
};

export const beginTrace = (modelPath: string, producer: string) => {
  const { subjectSha256 } = loadSubject(modelPath);
  return (runs: readonly Run[]): InteractionTrace => {
    if (loadSubject(modelPath).subjectSha256 !== subjectSha256) throw new Error('Task inputs changed during the run');
    return { schemaVersion: 'ux-trace/1.0', producer, kind: 'observation', subjectSha256, runs };
  };
};
