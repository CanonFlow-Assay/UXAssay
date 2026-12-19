import { diagnose } from './onboarding.js';
import { paletteReader } from './palette.js';
import { jsonOffsets } from './locations.js';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  accessSync,
  constants,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { evaluateInteractions } from '../domain/interactions.js';
import { decodeInteractionModel, objectValue } from './interaction-decoder.js';
import { canonicalInput, readRegular, replayInteractions, decodeInteractionReceipt, traceValue } from './interaction-runner.js';
import { buildDigest } from './producer.js';
import { closureDigest, normalizePosix, selectSources } from '../domain/scope.js';
import { analyzeUxScope } from '../domain/analyzers.js';
import {
  reduceAssessment,
  reduceReceipt,
  validateReceipt
} from '../domain/authority.js';
import { computeCatalogSha256, uxRuleCatalog } from '../domain/catalog.js';
import type {
  A2uiStreamSpec,
  CommandFact,
  EmpiricalAttestation,
  Finding,
  ObservedSourceFile,
  RequiredCommandSpec,
  Result,
  ScopeFileDisposition,
  UxContract,
  UxPolicy,
  UxReceipt,
  VerdictTag
} from '../domain/model.js';
import { UXASSAY_VERSION, compareText, exitCodeForVerdict } from '../domain/model.js';
import { canonicalJson, sha256 } from './canonical.js';
import {
  decodeA2uiProtocolMessages,
  decodeEmpiricalAttestationsJson,
  decodeJourneyReport,
  decodeUxContractJson,
  decodeUxPolicyJson,
  decodeUxReceiptJson
} from './decoder.js';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.gradle',
  '.kotlin',
  '.ux-assay',
  '.ts-assay',
  '.ste-assay',
  'artifacts'
]);

export interface CliExecutionOutcome {
  readonly exitCode: number;
  readonly verdict: VerdictTag;
  readonly stdout: string;
}

export const walkFiles = (
  rootReal: string,
  currentDir: string
): Result<readonly string[]> => {
  let entries: readonly string[];
  try {
    entries = readdirSync(currentDir);
  } catch (e) {
    return {
      kind: 'err',
      error: `Failed to read directory ${currentDir}: ${e instanceof Error ? e.message : String(e)}`
    };
  }
  const collected: string[] = [];
  for (const name of entries) {
    if (IGNORED_DIRS.has(name)) continue;
    const fullPath = join(currentDir, name);
    const lstat = lstatSync(fullPath);
    if (lstat.isSymbolicLink()) {
      return { kind: 'err', error: `Symlink rejected inside observed scope: ${fullPath}` };
    }
    const real = realpathSync(fullPath);
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      return { kind: 'err', error: `Path escapes root boundary: ${fullPath}` };
    }
    if (lstat.isDirectory()) {
      const sub = walkFiles(rootReal, fullPath);
      if (sub.kind === 'err') return sub;
      collected.push(...sub.value);
    } else if (lstat.isFile()) {
      collected.push(normalizePosix(relative(rootReal, real)));
    }
  }
  collected.sort(compareText);
  return { kind: 'ok', value: collected };
};

type ReportRequest =
  | { readonly kind: 'verification'; readonly stdoutOnly: boolean; readonly json: string | null; readonly sarif: string | null }
  | { readonly kind: 'assessment'; readonly json: string | null; readonly attestations: string | null };

const runnerFor = (spec: RequiredCommandSpec): readonly string[] => {
  const name = spec.interactions?.runner ?? spec.journeys?.runner;
  return name ? [name] : [];
};

interface ReportPlan {
  readonly root: string;
  readonly policyPath: string;
  readonly assessment: boolean;
  readonly attestations: string;
  readonly destinations: readonly [string | null, string | null];
}

const planReports = (root: string, policyPath: string, request: ReportRequest): ReportPlan => {
  const receipt = join(root, '.ux-assay', 'receipt.json');
  const attestations = request.kind === 'assessment' ? request.attestations : null;
  return {
    root,
    policyPath,
    assessment: request.kind === 'assessment',
    attestations: resolve(attestations ?? join(root, 'ux', 'empirical-attestations.json')),
    destinations: request.kind === 'verification'
      ? request.stdoutOnly ? [null, null] : request.json || request.sarif
        ? [request.sarif ? resolve(request.sarif) : null, request.json ? resolve(request.json) : null]
        : [join(root, '.ux-assay', 'receipt.sarif'), receipt]
      : [request.json ? null : receipt, resolve(request.json ?? join(root, '.ux-assay', 'assessment.json'))]
  };
};

const reportPathError = (plan: ReportPlan, policy: UxPolicy): string | null => {
  const { root, policyPath, destinations, attestations } = plan;
  const [first, last] = destinations;
  if (first && last && (first === last || first.startsWith(last + sep) || last.startsWith(first + sep))) {
    return 'Report destinations overlap';
  }
  const protectedPaths = [
    policyPath, resolve(root, policy.contractPath), attestations, join(root, 'ux', 'empirical-attestations.json'),
    ...policy.requiredCommands.flatMap(runnerFor).map((name) => resolve(root, name))
  ];
  for (const path of destinations) {
    if (path === null) continue;
    const inside = path.startsWith(root + sep);
    const base = inside ? root : parse(path).root;
    const parts = relative(base, path).split(sep);
    if (path === root || path === base ||
        (path === join(root, '.ux-assay', 'receipt.json') && last === path && plan.assessment)) {
      return 'Report overlaps a reserved path';
    }
    if (parts.includes('.git') || policy.requiredCommands.some((s) => s.argv.some((arg) => resolve(root, arg) === path)) ||
        protectedPaths.some((input) =>
      path === input || path.startsWith(input + sep) || input.startsWith(path + sep)) ||
        (inside && !parts.some((part) => IGNORED_DIRS.has(part)) &&
          selectSources(policy, [parts.join('/')]).files.length > 0)) {
      return `Report overlaps project inputs: ${path}`;
    }
    let current = base;
    for (const part of parts) {
      current = join(current, part);
      const info = lstatSync(current, { throwIfNoEntry: false });
      if (info === undefined) break;
      if (current === path ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()) {
        return `Unsafe report path: ${current}`;
      }
    }
  }
  return null;
};

// Stage both artifacts before renaming either one. The second file is the
// completion marker. This assumes a trusted local filesystem without races.
const publishReports = (
  plan: ReportPlan, policy: UxPolicy, contents: readonly [string, string]
): string | null => {
  const staged: { readonly temp: string; readonly dest: string }[] = [];
  try {
    const error = reportPathError(plan, policy);
    if (error !== null) return error;
    const stage = (dest: string, content: string): void => {
      mkdirSync(dirname(dest), { recursive: true });
      const temp = `${dest}.tmp-${randomUUID()}`;
      const fd = openSync(temp, 'wx', 0o600);
      staged.push({ temp, dest });
      try {
        writeFileSync(fd, content);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    };
    if (plan.destinations[0]) stage(plan.destinations[0], contents[0]);
    if (plan.destinations[1]) stage(plan.destinations[1], contents[1]);
    for (const { temp, dest } of staged) renameSync(temp, dest);
    return null;
  } catch (error) {
    return `Report publication failed: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    for (const { temp } of staged) {
      if (existsSync(temp)) unlinkSync(temp);
    }
  }
};

const reportFailure = (error: string, json: boolean): CliExecutionOutcome => ({
  exitCode: 3, verdict: 'ToolFailure',
  stdout: json ? canonicalJson({ verdict: 'ToolFailure', authoritative: false, error }) : `UXAssay: TOOL_FAILURE (${error})\n`
});

const resolvePolicyTarget = (
  targetArg: string
): Result<{ readonly rootReal: string; readonly policyPath: string }> => {
  const abs = resolve(targetArg);
  if (!existsSync(abs)) {
    return { kind: 'err', error: `Target path does not exist: ${abs}` };
  }
  const st = statSync(abs);
  const policyPath = st.isFile() ? abs : join(abs, '.uxassay.json');
  if (!existsSync(policyPath)) {
    return { kind: 'err', error: `Missing .uxassay.json policy at ${policyPath}` };
  }
  if (lstatSync(policyPath).isSymbolicLink()) {
    return { kind: 'err', error: `Policy file cannot be a symlink: ${policyPath}` };
  }
  const rootReal = realpathSync(dirname(policyPath));
  return { kind: 'ok', value: { rootReal, policyPath: realpathSync(policyPath) } };
};

const gitHead = (rootReal: string): string | null => {
  try {
    return execFileSync('git', ['-C', rootReal, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim();
  } catch {
    return null;
  }
};

const readUtf8Strict = (absPath: string): Result<{ readonly text: string; readonly bytes: number; readonly digest: string }> => {
  try {
    const buf = readRegular(absPath, 16 * 1024 * 1024);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(buf);
    return { kind: 'ok', value: { text, bytes: buf.byteLength, digest: sha256(buf) } };
  } catch (e) {
    return {
      kind: 'err',
      error: `Unreadable or invalid UTF-8 input ${absPath}: ${e instanceof Error ? e.message : String(e)}`
    };
  }
};

const parseJsonText = (text: string, label: string): Result<unknown> => {
  try {
    return { kind: 'ok', value: JSON.parse(text) };
  } catch (e) {
    return {
      kind: 'err',
      error: `Invalid JSON in ${label}: ${e instanceof Error ? e.message : String(e)}`
    };
  }
};

const runnerDigest = (root: string, file: string): string | null => {
  try {
    const path = resolve(root, file);
    if (!path.startsWith(root + sep) || realpathSync(path) !== path || !lstatSync(path).isFile()) return null;
    return sha256(readRegular(path, 16 * 1024 * 1024));
  } catch {
    return null;
  }
};

const readAttestations = (path: string): Result<{
  readonly records: readonly EmpiricalAttestation[]; readonly digest: string | null
}> => {
  if (!existsSync(path)) return { kind: 'ok', value: { records: [], digest: null } };
  const input = readUtf8Strict(path);
  if (input.kind === 'err') return input;
  const parsed = parseJsonText(input.value.text, path);
  if (parsed.kind === 'err') return parsed;
  const decoded = decodeEmpiricalAttestationsJson(parsed.value);
  if (decoded.kind === 'err') return { kind: 'err', error: diagnose('attestations', parsed.value, decoded.error) };
  return { kind: 'ok', value: { records: decoded.value, digest: input.value.digest } };
};

const bindTask = (file: ObservedSourceFile, selected: readonly ObservedSourceFile[]) => {
  if (file.byteLength > 4 * 1024 * 1024) throw new Error('Interaction model exceeds the file limit');
  const raw: unknown = JSON.parse(file.content);
  const decoded = decodeInteractionModel(raw);
  if (decoded.kind === 'err') throw new Error(diagnose('interactions', raw, decoded.error));
  const prefix = file.path.slice(0, file.path.lastIndexOf('/') + 1);
  const files = decoded.value.sources.map((path) => {
    const input = selected.find((f) => f.path === prefix + path);
    if (!input || input.kind === 'interaction-json') {
      throw new Error('Interaction input outside selected scope. Check source globs or supportGlobs: ' + path);
    }
    return { path, sha256: input.sha256, byteLength: input.byteLength };
  });
  if (files.reduce((sum, f) => sum + f.byteLength, 0) > 64 * 1024 * 1024) throw new Error('Interaction inputs exceed 64 MiB');
  return { modelText: file.content, model: decoded.value, files };
};

const executeRequiredCommands = (
  rootReal: string,
  specs: readonly RequiredCommandSpec[],
  shouldRun: () => boolean,
  uiClosureSha256: string,
  tasks: ReadonlyMap<string, ReturnType<typeof bindTask>>,
  buildSha256: string
): readonly CommandFact[] =>
  specs.map((spec): CommandFact => {
    if (!shouldRun()) {
      return {
        id: spec.id,
        argv: spec.argv,
        status: 'not-run',
        exitCode: null,
        outputSha256: null
      };
    }
    const exe = spec.argv.at(0);
    if (exe === undefined || exe.length === 0) {
      return {
        id: spec.id,
        argv: spec.argv,
        status: 'tool-failure',
        exitCode: null,
        outputSha256: null
      };
    }
    const file = runnerFor(spec).at(0);
    const runner = file ? runnerDigest(rootReal, file) : null;
    if (file && runner === null) {
      return { id: spec.id, argv: spec.argv, status: 'tool-failure', exitCode: null,
        outputSha256: null, error: 'Missing or invalid journey runner' };
    }
    const completed = spawnSync(exe, spec.argv.slice(1), {
      cwd: rootReal,
      ...(file ? { env: { ...process.env, UXASSAY_UI_SHA256: uiClosureSha256 } } : {}),
      shell: false,
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024
    });
    const combinedOutput = `${completed.stdout ?? ''}${completed.stderr ?? ''}`;
    const outHash = sha256(combinedOutput);
    if (completed.error !== undefined || completed.status === null) {
      return {
        id: spec.id,
        argv: spec.argv,
        status: 'tool-failure',
        exitCode: completed.status,
        error: completed.error?.message ?? 'Command terminated by ' + String(completed.signal),
        outputSha256: outHash
      };
    }
    const result: CommandFact = {
      id: spec.id,
      argv: spec.argv,
      status: completed.status === 0 ? 'passed' : 'failed',
      exitCode: completed.status,
      outputSha256: outHash
    };
    if (spec.interactions && runner) {
      try {
        const task = tasks.get(spec.interactions.model);
        if (!task || Buffer.byteLength(completed.stdout) > 4 * 1024 * 1024 || completed.status > 2) {
          throw new Error('Missing model, oversized interaction output or interaction tool error');
        }
        const raw: unknown = JSON.parse(completed.stdout);
        const observation = objectValue(raw) && raw.schemaVersion === 'ux-interaction-receipt/1.0'
          ? decodeInteractionReceipt(raw).trace : raw;
        const trace = traceValue(observation, task.model.profiles.map((p) => p.id));
        const receipt = evaluateInteractions({ ...task, trace, buildSha256, nodeVersion: process.version }, sha256);
        const interactions = { modelText: task.modelText, receipt };
        return { ...result, interactions, runnerSha256: runner, reportSha256: sha256(canonicalJson(interactions)) };
      } catch (cause) {
        return { ...result, status: 'tool-failure', error: cause instanceof Error ? cause.message : 'Invalid interaction output' };
      }
    }
    if (!spec.journeys || runner === null) return result;
    const parsed = parseJsonText(completed.stdout, spec.id);
    const report = parsed.kind === 'err' ? parsed : decodeJourneyReport(parsed.value);
    if (report.kind === 'err') {
      return { ...result, status: 'tool-failure', error: parsed.kind === 'ok' ? diagnose('journeys', parsed.value, report.error) : report.error };
    }
    return { ...result, journeys: report.value, runnerSha256: runner,
      reportSha256: sha256(canonicalJson(report.value)) };
  });

const buildSarif = (receipt: UxReceipt): string =>
  canonicalJson({
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: receipt.producer.name,
            version: receipt.producer.version,
            rules: uxRuleCatalog.map((r) => ({
              id: r.id,
              shortDescription: { text: r.title },
              help: { text: r.remediation },
              properties: {
                axis: r.axis,
                layer: r.layer,
                depth: r.depth,
                standard: r.standard
              }
            }))
          }
        },
        results: receipt.findings.map((f: Finding) => ({
          ruleId: f.ruleId,
          level: f.severity === 'error' ? 'error' : 'warning',
          message: { text: `${f.message} (observed: ${f.observed}; expected: ${f.expected})` },
          suppressions: f.waived ? [{ kind: 'external' }] : [],
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.path },
                region: { startLine: f.line, startColumn: f.column }
              }
            }
          ],
          fingerprints: { 'uxAssay/v1': f.fingerprint }
        }))
      }
    ]
  });

const formatHumanSummary = (receipt: UxReceipt): string => {
  const lines: string[] = [
    `UXAssay ${receipt.producer.version} · policy=${receipt.policySnapshot.policy.policyId} · verdict=${receipt.verdict} · authoritative=${String(receipt.authoritative)}`,
    `Scope: ${String(receipt.scope.screenCount)} screen(s), ${String(receipt.scope.files.length)} file(s), uiClosure=${receipt.scope.uiClosureSha256.slice(0, 16)}…`,
    `Findings: ${String(receipt.findings.filter((f) => f.severity === 'error' && !f.waived).length)} blocking, ${String(receipt.findings.filter((f) => f.severity === 'warning').length)} advisory, ${String(receipt.findings.filter((f) => f.waived).length)} waived`,
    `Commands: ${receipt.commands.length === 0 ? 'none configured' : receipt.commands.map((c) => `${c.id}=${c.status}`).join(', ')}`
  ];
  for (const command of receipt.commands) {
    if (command.error) lines.push(`  ${command.id} · ${command.error}`);
    if (command.interactions) {
      const result = command.interactions.receipt;
      lines.push('  ' + command.id + ' · ' + result.evidenceKind + ' · ' + result.verdict);
      for (const finding of result.findings) lines.push('  ' + finding.rule + ' ' + finding.at + ' · ' + finding.remediation);
    }
    if (command.journeys) {
      lines.push(`  ${command.journeys.producer} · ${String(command.journeys.cases.length)} journey results`);
      for (const row of command.journeys.cases) {
        if (row.status !== 'passed') lines.push(`  [${row.status}] ${row.id} · ${row.detail}`);
      }
    }
  }
  for (const f of receipt.findings) {
    const badge = f.waived ? 'WAIVED' : f.severity.toUpperCase();
    lines.push(`  [${badge}] ${f.ruleId} (${f.path}:${String(f.line)}:${String(f.column)}) ${f.message}`);
  }
  if (receipt.missingEvidence.length > 0) {
    lines.push(`Missing evidence: ${receipt.missingEvidence.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
};

const executablePresent = (root: string, file: string): boolean => {
  const dirs = isAbsolute(file) || file.includes(sep) ? ['.'] : (process.env.PATH ?? '').split(delimiter);
  return dirs.some((dir) => {
    const candidate = resolve(root, dir, file);
    try {
      accessSync(candidate, constants.X_OK);
      return statSync(candidate).isFile();
    } catch {
      return false;
    }
  });
};

export const runDoctorCommand = (
  targetArg: string,
  jsonOutput: boolean
): CliExecutionOutcome => {
  const catalogSha256 = computeCatalogSha256(sha256);
  const resolved = resolvePolicyTarget(targetArg);
  if (resolved.kind === 'err') {
    const payload = {
      tool: '@canonflow/ux-assay',
      version: UXASSAY_VERSION,
      buildSha256: buildDigest(),
      nodeVersion: process.version,
      catalogSha256,
      ready: false,
      reason: resolved.error
    };
    return {
      exitCode: 2,
      verdict: 'Inconclusive',
      stdout: jsonOutput
        ? canonicalJson(payload)
        : `UXAssay doctor: INCONCLUSIVE (${resolved.error})\n`
    };
  }
  const polRead = readUtf8Strict(resolved.value.policyPath);
  if (polRead.kind === 'err') return reportFailure(polRead.error, jsonOutput);
  const polJson = parseJsonText(polRead.value.text, resolved.value.policyPath);
  if (polJson.kind === 'err') return reportFailure(polJson.error, jsonOutput);
  const polDecoded = decodeUxPolicyJson(polJson.value);
  if (polDecoded.kind === 'err') return reportFailure(diagnose('policy', polJson.value, polDecoded.error), jsonOutput);
  const contractAbs = resolve(resolved.value.rootReal, polDecoded.value.contractPath);
  const contractExists = existsSync(contractAbs);
  const root = resolved.value.rootReal;
  const missing = [
    ...(contractExists && contractAbs.startsWith(root + sep) && realpathSync(contractAbs) === contractAbs &&
        statSync(contractAbs).isFile() ? [] : ['missing-or-unsafe-contract']),
    ...polDecoded.value.requiredCommands.flatMap((spec) => [
      ...(executablePresent(root, spec.argv.at(0) ?? '') ? [] : ['missing-executable:' + spec.id]),
      ...(runnerFor(spec).some((path) => runnerDigest(root, path) === null) ? ['missing-runner:' + spec.id] : []),
      ...(spec.interactions && runnerDigest(root, spec.interactions.model) === null ? ['missing-model:' + spec.id] : [])
    ])
  ];
  const ready = missing.length === 0;
  const payload = {
    tool: '@canonflow/ux-assay',
    version: UXASSAY_VERSION,
    buildSha256: buildDigest(),
    nodeVersion: process.version,
    catalogSha256,
    policyId: polDecoded.value.policyId,
    effectivePolicyId: 'cff-ux-strict',
    policyPath: normalizePosix(relative(resolved.value.rootReal, resolved.value.policyPath)),
    contractPath: polDecoded.value.contractPath,
    contractPresent: contractExists,
    missing,
    ready,
    authorityClaim: 'readiness-only (zero compliance authority)'
  };
  return {
    exitCode: ready ? 0 : 2,
    verdict: ready ? 'Pass' : 'Inconclusive',
    stdout: jsonOutput
      ? canonicalJson(payload)
      : `UXAssay doctor: ${ready ? 'READY' : 'INCONCLUSIVE'} · node=${process.version} · rules=${String(uxRuleCatalog.length)} · policy=${polDecoded.value.policyId} · effective=cff-ux-strict\n${missing.map((item) => '  ' + item + '\n').join('')}`
  };
};

interface CoreVerifyResult {
  readonly kind: 'ok';
  readonly receipt: UxReceipt;
  readonly reports: ReportPlan;
  readonly attestations: readonly EmpiricalAttestation[];
}

interface CoreVerifyFailure {
  readonly kind: 'err';
  readonly error: string;
}

const executeCorePipeline = (
  targetArg: string,
  executeCommands: boolean,
  request: ReportRequest
): CoreVerifyResult | CoreVerifyFailure => {
  const target = resolvePolicyTarget(targetArg);
  if (target.kind === 'err') return { kind: 'err', error: target.error };
  const { rootReal, policyPath } = target.value;

  const polText = readUtf8Strict(policyPath);
  if (polText.kind === 'err') return { kind: 'err', error: polText.error };
  const polRaw = parseJsonText(polText.value.text, policyPath);
  if (polRaw.kind === 'err') return { kind: 'err', error: polRaw.error };
  const polRes = decodeUxPolicyJson(polRaw.value);
  if (polRes.kind === 'err') return { kind: 'err', error: diagnose('policy', polRaw.value, polRes.error) };
  const policy: UxPolicy = polRes.value;
  const policySha256 = sha256(canonicalJson(policy));
  const rootIdentity = statSync(rootReal);
  const reports = planReports(rootReal, policyPath, request);
  const pathError = reportPathError(reports, policy);
  if (pathError !== null) return { kind: 'err', error: pathError };

  const contractAbs = resolve(rootReal, policy.contractPath);
  if (!existsSync(contractAbs)) {
    return { kind: 'err', error: `Declared contractPath missing: ${contractAbs}` };
  }
  if (lstatSync(contractAbs).isSymbolicLink()) {
    return { kind: 'err', error: `Contract file cannot be a symlink: ${contractAbs}` };
  }
  const contractReal = realpathSync(contractAbs);
  if (!contractReal.startsWith(rootReal + sep) || contractReal !== contractAbs) {
    return { kind: 'err', error: `Contract path escapes root: ${contractAbs}` };
  }

  const contractText = readUtf8Strict(contractReal);
  if (contractText.kind === 'err') return { kind: 'err', error: contractText.error };
  const contractRaw = parseJsonText(contractText.value.text, contractReal);
  if (contractRaw.kind === 'err') return { kind: 'err', error: contractRaw.error };
  const contractRes = decodeUxContractJson(contractRaw.value);
  if (contractRes.kind === 'err') return { kind: 'err', error: diagnose('contract', contractRaw.value, contractRes.error) };

  const walked = walkFiles(rootReal, rootReal);
  if (walked.kind === 'err') return { kind: 'err', error: walked.error };
  const allRel = walked.value;

  const { files: selected, unobservedCategories } = selectSources(policy, allRel);
  const observedFiles: ObservedSourceFile[] = [];
  const externalA2uiStreams: A2uiStreamSpec[] = [];

  const contractRel = normalizePosix(relative(rootReal, contractReal));
  const contractSha256 = contractText.value.digest;
  observedFiles.push({
    path: contractRel,
    sha256: contractSha256,
    kind: 'contract-json',
    byteLength: contractText.value.bytes,
    offsets: jsonOffsets(contractText.value.text),
    content: contractText.value.text
  });

  const seen = new Set([contractRel]);
  for (const { path: relPath, kind } of selected) {
    if (seen.has(relPath)) {
      return { kind: 'err', error: `Conflicting source categories for ${relPath}` };
    }
    seen.add(relPath);
    const readRes = readUtf8Strict(join(rootReal, relPath));
    if (readRes.kind === 'err') return readRes;
    observedFiles.push({
      path: relPath,
      sha256: readRes.value.digest,
      kind,
      byteLength: readRes.value.bytes,
      ...(kind === 'a2ui-json' ? { offsets: jsonOffsets(readRes.value.text) } : {}),
      content: readRes.value.text
    });

    if (kind === 'a2ui-json') {
      const parsedA2ui = parseJsonText(readRes.value.text, relPath);
      if (parsedA2ui.kind === 'err') return parsedA2ui;
      const streamRes = decodeA2uiProtocolMessages(parsedA2ui.value, relPath);
      if (streamRes.kind === 'err') return streamRes;
      externalA2uiStreams.push(streamRes.value);
    }
  }

  observedFiles.sort((a, b) => compareText(a.path, b.path));

  const readPalette = paletteReader(observedFiles);
  const { tokens, a2ui } = contractRes.value;
  const effectiveContract: UxContract = {
    ...contractRes.value,
    tokens: { ...tokens, light: readPalette('light', tokens.light), dark: readPalette('dark', tokens.dark) },
    a2ui: { catalog: a2ui.catalog, streams: [...a2ui.streams, ...externalA2uiStreams] }
  };

  const staticOut = analyzeUxScope(effectiveContract, contractRel, observedFiles, sha256, policy.a2uiGlobs.length > 0);
  if (staticOut.limitedFlows.length) {
    return { kind: 'err', error: 'First-value search limit exceeded: ' + staticOut.limitedFlows.join(', ') };
  }
  const candidateHead = gitHead(rootReal);
  const uiClosureSha256 = closureDigest(observedFiles, sha256);
  const buildSha256 = buildDigest();
  const human = request.kind === 'assessment' ? readAttestations(reports.attestations) : null;
  if (human?.kind === 'err') return human;
  const runners = policy.requiredCommands.flatMap(runnerFor).map((file) => ({ file, digest: runnerDigest(rootReal, file) }));
  const tasks = new Map(observedFiles.filter((f) => f.kind === 'interaction-json')
    .map((file) => [file.path, bindTask(file, observedFiles)]));

  const rootStable = (): boolean => {
    const current = lstatSync(rootReal, { throwIfNoEntry: false });
    return current?.dev === rootIdentity.dev && current.ino === rootIdentity.ino &&
      realpathSync(rootReal) === rootReal;
  };
  const sameInputs = (): boolean => {
    if (!rootStable() || buildDigest() !== buildSha256) return false;
    if (human !== null) {
      const after = readAttestations(reports.attestations);
      if (after.kind === 'err' || after.value.digest !== human.value.digest) return false;
    }
    const post = walkFiles(rootReal, rootReal);
    if (post.kind === 'err' || gitHead(rootReal) !== candidateHead) return false;
    if (runners.some(({ file, digest }) => runnerDigest(rootReal, file) !== digest)) return false;
    const after = selectSources(policy, post.value);
    if (after.files.length !== selected.length ||
        after.files.some((file, i) => file.path !== selected[i]?.path || file.kind !== selected[i]?.kind)) {
      return false;
    }
    const postPolicy = readUtf8Strict(policyPath);
    if (postPolicy.kind === 'err' || postPolicy.value.digest !== polText.value.digest) return false;
    return observedFiles.every((file) => {
      const read = readUtf8Strict(join(rootReal, file.path));
      return read.kind === 'ok' && read.value.digest === file.sha256;
    });
  };
  // Stop at the first changed boundary. Later commands cannot restore a
  // file to hide drift, or run a replacement journey script.
  let inputsMutated = false;
  const mayExecute = (): boolean => {
    if (!executeCommands || inputsMutated) return false;
    inputsMutated = !sameInputs();
    return !inputsMutated;
  };
  const commands = executeRequiredCommands(rootReal, policy.requiredCommands, mayExecute, uiClosureSha256, tasks, buildSha256);
  if (!rootStable()) return { kind: 'err', error: 'Project root changed during verification' };
  inputsMutated = inputsMutated || (executeCommands && !sameInputs());

  const dispositions: readonly ScopeFileDisposition[] = observedFiles.map((f) => ({
    path: f.path,
    kind: f.kind,
    sha256: f.sha256,
    byteLength: f.byteLength
  }));

  const receipt = reduceReceipt(
    {
      candidateHead,
      buildSha256,
      nodeVersion: process.version,
      policy,
      policySha256,
      pinnedReviewDate: effectiveContract.pinnedReviewDate,
      waivers: effectiveContract.waivers,
      scope: {
        coverage: staticOut.coverage,
        contractPath: contractRel,
        contractSha256,
        uiClosureSha256,
        screenCount: effectiveContract.screens.length,
        files: dispositions,
        unobservedCategories,
        inputsMutatedDuringVerify: inputsMutated
      },
      ruleOutcomes: staticOut.ruleOutcomes,
      findings: staticOut.findings,
      commands
    },
    sha256
  );

  const validated = validateReceipt(receipt, sha256);
  if (validated.kind === 'err') {
    return { kind: 'err', error: validated.error };
  }

  return { kind: 'ok', receipt: validated.value, reports, attestations: human?.value.records ?? [] };
};

export const runScanOrVerifyCommand = (
  targetArg: string,
  executeCommands: boolean,
  jsonFlag: boolean,
  outJsonPath: string | null,
  outSarifPath: string | null
): CliExecutionOutcome => {
  const res = executeCorePipeline(targetArg, executeCommands, {
    kind: 'verification', stdoutOnly: !executeCommands && jsonFlag && !outJsonPath && !outSarifPath,
    json: outJsonPath, sarif: outSarifPath
  });
  if (res.kind === 'err') return reportFailure(res.error, jsonFlag);
  const { receipt, reports } = res;
  const receiptJson = canonicalJson(receipt);
  const error = publishReports(reports, receipt.policySnapshot.policy, [buildSarif(receipt), receiptJson]);
  if (error !== null) return reportFailure(error, jsonFlag);
  return {
    exitCode: exitCodeForVerdict(receipt.verdict),
    verdict: receipt.verdict,
    stdout: jsonFlag ? receiptJson : formatHumanSummary(receipt)
  };
};

export const runAssessCommand = (
  targetArg: string,
  attestationsPath: string | null,
  jsonFlag: boolean,
  outJsonPath: string | null
): CliExecutionOutcome => {
  const core = executeCorePipeline(targetArg, true, {
    kind: 'assessment', json: outJsonPath, attestations: attestationsPath
  });
  if (core.kind === 'err') return reportFailure(core.error, jsonFlag);
  const { receipt, reports } = core;
  const assessmentRes = reduceAssessment(receipt, core.attestations, sha256);
  if (assessmentRes.kind === 'err') return reportFailure(assessmentRes.error, jsonFlag);

  const assessment = assessmentRes.value;
  const assessmentJson = canonicalJson(assessment);
  const reasons = assessment.reasons.filter((reason) => !receipt.reasons.includes(reason));
  const error = publishReports(reports, receipt.policySnapshot.policy, [canonicalJson(receipt), assessmentJson]);
  if (error !== null) return reportFailure(error, jsonFlag);

  return {
    exitCode: exitCodeForVerdict(assessment.verdict),
    verdict: assessment.verdict,
    stdout: jsonFlag
      ? assessmentJson
      : `${formatHumanSummary(receipt)}Assessment verdict: ${assessment.verdict} (authoritative=${String(assessment.authoritative)})\n${reasons.map((r) => '  ' + r + '\n').join('')}`
  };
};

export const runVerifyEvidenceCommand = (
  kind: 'verify-receipt' | 'verify-assessment',
  file: string,
  json: boolean,
  authentication: { readonly publicKey: string; readonly signature: string } | null
): CliExecutionOutcome => {
  const bytes = readRegular(canonicalInput(file), 64 * 1024 * 1024);
  let publicKeySha256: string | null = null;
  if (authentication !== null) {
    const pem = readRegular(canonicalInput(authentication.publicKey), 64 * 1024).toString('utf8');
    if (!pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) {
      return reportFailure('Expected a trusted public key in SPKI PEM form', json);
    }
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519' ||
        !verify(null, bytes, key, readRegular(canonicalInput(authentication.signature), 64))) {
      return reportFailure('Ed25519 signature validation failed', json);
    }
    publicKeySha256 = sha256(key.export({ type: 'spki', format: 'der' }));
  }
  const parsed = parseJsonText(new TextDecoder('utf-8', { fatal: true }).decode(bytes), file);
  if (parsed.kind === 'err') return reportFailure(parsed.error, json);
  const raw = parsed.value;
  const assessment = kind === 'verify-assessment';
  if (!raw || typeof raw !== 'object') return reportFailure('Expected an evidence object', json);
  if (!assessment && 'schemaVersion' in raw && raw.schemaVersion === 'ux-interaction-receipt/1.0') {
    const result = replayInteractions(raw);
    const payload = { ...result, valid: true, artifactSha256: sha256(bytes),
      signatureVerified: authentication !== null, publicKeySha256 };
    return { exitCode: 0, verdict: 'Pass', stdout: json ? canonicalJson(payload) :
      'UXAssay verify-receipt: VALID (' + result.verdict + ', ' +
      (authentication ? 'signature verified' : 'consistency only') + ')\n' };
  }
  const decoded = decodeUxReceiptJson(assessment && 'receipt' in raw ? raw.receipt : raw);
  if (decoded.kind === 'err') return reportFailure(decoded.error, json);
  const recorded = decoded.value;
  if (recorded.producer.buildSha256 !== buildDigest()) {
    return reportFailure('Receipt producer build differs from this verifier', json);
  }
  const rows = decodeEmpiricalAttestationsJson(
    assessment && 'empiricalAttestations' in raw ? raw.empiricalAttestations : []
  );
  if (rows.kind === 'err') return reportFailure(rows.error, json);
  const checked = assessment
    ? reduceAssessment(recorded, rows.value, sha256)
    : validateReceipt(recorded, sha256);
  if (checked.kind === 'err') return reportFailure(checked.error, json);
  if (canonicalJson(checked.value) !== canonicalJson(raw)) {
    return reportFailure('Evidence contradicts the recomputed result or includes unsupported fields', json);
  }
  const { verdict, authoritative } = checked.value;
  const payload = {
    valid: true, verdict, authoritative,
    signatureVerified: authentication !== null, publicKeySha256, artifactSha256: sha256(bytes),
    uiClosureSha256: recorded.scope.uiClosureSha256, catalogSha256: recorded.producer.catalogSha256
  };
  const trust = authentication ? 'signature verified' : 'consistency only';
  return {
    exitCode: 0,
    verdict: 'Pass',
    stdout: json ? canonicalJson(payload)
      : `UXAssay ${kind}: VALID (verdict=${verdict}, authoritative=${String(authoritative)}, ${trust})\n`
  };
};
