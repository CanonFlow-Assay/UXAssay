import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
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
  Finding,
  ObservedSourceFile,
  RequiredCommandSpec,
  Result,
  ScopeFileDisposition,
  SourceFileKind,
  UxContract,
  UxPolicy,
  UxReceipt,
  VerdictTag
} from '../domain/model.js';
import { exitCodeForVerdict } from '../domain/model.js';
import { canonicalJson, sha256 } from './canonical.js';
import {
  decodeA2uiProtocolMessages,
  decodeEmpiricalAttestationsJson,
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

const normalizePosix = (p: string): string => p.replaceAll('\\', '/');

const globToRegExp = (pattern: string): RegExp => {
  const norm = normalizePosix(pattern);
  let regex = '^';
  let i = 0;
  while (i < norm.length) {
    const ch = norm.slice(i, i + 1);
    const next = norm.slice(i + 1, i + 2);
    const after = norm.slice(i + 2, i + 3);
    if (ch === '*' && next === '*') {
      if (after === '/') {
        regex += '(?:.*/)?';
        i += 3;
      } else {
        regex += '.*';
        i += 2;
      }
    } else if (ch === '*') {
      regex += '[^/]*';
      i += 1;
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regex += `\\${ch}`;
      i += 1;
    } else {
      regex += ch;
      i += 1;
    }
  }
  regex += '$';
  return new RegExp(regex);
};

const walkFiles = (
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
    if (real !== rootReal && !real.startsWith(`${rootReal}/`)) {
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
  collected.sort((a, b) => a.localeCompare(b));
  return { kind: 'ok', value: collected };
};

const matchGlobs = (
  allRelFiles: readonly string[],
  globs: readonly string[]
): readonly string[] => {
  if (globs.length === 0) return [];
  const matchers = globs.map(globToRegExp);
  return allRelFiles.filter((rel) => matchers.some((rx) => rx.test(rel)));
};

const atomicWriteFile = (destPath: string, content: string): Result<string> => {
  try {
    const resolved = resolve(destPath);
    const parent = dirname(resolved);
    mkdirSync(parent, { recursive: true });
    if (existsSync(resolved) && lstatSync(resolved).isSymbolicLink()) {
      return { kind: 'err', error: `Refusing to write through symlink: ${resolved}` };
    }
    const stagePath = `${resolved}.tmp-${String(process.pid)}`;
    writeFileSync(stagePath, content, 'utf8');
    renameSync(stagePath, resolved);
    return { kind: 'ok', value: resolved };
  } catch (e) {
    return {
      kind: 'err',
      error: `Artifact write failed for ${destPath}: ${e instanceof Error ? e.message : String(e)}`
    };
  }
};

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

const readUtf8Strict = (absPath: string): Result<{ readonly text: string; readonly bytes: number }> => {
  try {
    const buf = readFileSync(absPath);
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(buf);
    return { kind: 'ok', value: { text, bytes: buf.byteLength } };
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

const executeRequiredCommands = (
  rootReal: string,
  specs: readonly RequiredCommandSpec[],
  shouldRun: boolean
): readonly CommandFact[] =>
  specs.map((spec): CommandFact => {
    if (!shouldRun) {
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
    const completed = spawnSync(exe, spec.argv.slice(1), {
      cwd: rootReal,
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
        outputSha256: outHash
      };
    }
    return {
      id: spec.id,
      argv: spec.argv,
      status: completed.status === 0 ? 'passed' : 'failed',
      exitCode: completed.status,
      outputSha256: outHash
    };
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
  for (const f of receipt.findings) {
    const badge = f.waived ? 'WAIVED' : f.severity.toUpperCase();
    lines.push(`  [${badge}] ${f.ruleId} (${f.path}:${String(f.line)}) ${f.message}`);
  }
  if (receipt.missingEvidence.length > 0) {
    lines.push(`Missing evidence: ${receipt.missingEvidence.join(', ')}`);
  }
  return `${lines.join('\n')}\n`;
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
      version: '0.1.0',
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
  if (polRead.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay doctor: TOOL_FAILURE (${polRead.error})\n`
    };
  }
  const polJson = parseJsonText(polRead.value.text, resolved.value.policyPath);
  if (polJson.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay doctor: TOOL_FAILURE (${polJson.error})\n`
    };
  }
  const polDecoded = decodeUxPolicyJson(polJson.value);
  if (polDecoded.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay doctor: TOOL_FAILURE (${polDecoded.error})\n`
    };
  }
  const contractAbs = resolve(resolved.value.rootReal, polDecoded.value.contractPath);
  const contractExists = existsSync(contractAbs);
  const ready = contractExists;
  const payload = {
    tool: '@canonflow/ux-assay',
    version: '0.1.0',
    nodeVersion: process.version,
    catalogSha256,
    policyPath: normalizePosix(relative(resolved.value.rootReal, resolved.value.policyPath)),
    contractPath: polDecoded.value.contractPath,
    contractPresent: contractExists,
    ready,
    authorityClaim: 'readiness-only (zero compliance authority)'
  };
  return {
    exitCode: ready ? 0 : 2,
    verdict: ready ? 'Pass' : 'Inconclusive',
    stdout: jsonOutput
      ? canonicalJson(payload)
      : `UXAssay doctor: ${ready ? 'READY' : 'INCONCLUSIVE'} · node=${process.version} · rules=${String(uxRuleCatalog.length)} · policy=${polDecoded.value.policyId}\n`
  };
};

interface CoreVerifyResult {
  readonly kind: 'ok';
  readonly receipt: UxReceipt;
  readonly rootReal: string;
}

interface CoreVerifyFailure {
  readonly kind: 'err';
  readonly error: string;
}

const executeCorePipeline = (
  targetArg: string,
  executeCommands: boolean
): CoreVerifyResult | CoreVerifyFailure => {
  const target = resolvePolicyTarget(targetArg);
  if (target.kind === 'err') return { kind: 'err', error: target.error };
  const { rootReal, policyPath } = target.value;

  const polText = readUtf8Strict(policyPath);
  if (polText.kind === 'err') return { kind: 'err', error: polText.error };
  const polRaw = parseJsonText(polText.value.text, policyPath);
  if (polRaw.kind === 'err') return { kind: 'err', error: polRaw.error };
  const polRes = decodeUxPolicyJson(polRaw.value);
  if (polRes.kind === 'err') return { kind: 'err', error: polRes.error };
  const policy: UxPolicy = polRes.value;
  const policySha256 = sha256(canonicalJson(policy));

  const contractAbs = resolve(rootReal, policy.contractPath);
  if (!existsSync(contractAbs)) {
    return { kind: 'err', error: `Declared contractPath missing: ${contractAbs}` };
  }
  if (lstatSync(contractAbs).isSymbolicLink()) {
    return { kind: 'err', error: `Contract file cannot be a symlink: ${contractAbs}` };
  }
  const contractReal = realpathSync(contractAbs);
  if (!contractReal.startsWith(`${rootReal}/`)) {
    return { kind: 'err', error: `Contract path escapes root: ${contractAbs}` };
  }

  const contractText = readUtf8Strict(contractReal);
  if (contractText.kind === 'err') return { kind: 'err', error: contractText.error };
  const contractRaw = parseJsonText(contractText.value.text, contractReal);
  if (contractRaw.kind === 'err') return { kind: 'err', error: contractRaw.error };
  const contractRes = decodeUxContractJson(contractRaw.value);
  if (contractRes.kind === 'err') return { kind: 'err', error: contractRes.error };

  const walked = walkFiles(rootReal, rootReal);
  if (walked.kind === 'err') return { kind: 'err', error: walked.error };
  const allRel = walked.value;

  const groups: readonly {
    readonly name: string;
    readonly kind: SourceFileKind;
    readonly globs: readonly string[];
  }[] = [
    { name: 'composeGlobs', kind: 'compose-kotlin', globs: policy.composeGlobs },
    { name: 'webHtmlGlobs', kind: 'web-html', globs: policy.webHtmlGlobs },
    { name: 'webCssGlobs', kind: 'web-css', globs: policy.webCssGlobs },
    { name: 'webScriptGlobs', kind: 'web-ts', globs: policy.webScriptGlobs },
    { name: 'a2uiGlobs', kind: 'a2ui-json', globs: policy.a2uiGlobs }
  ];

  const unobservedCategories: string[] = [];
  const observedFiles: ObservedSourceFile[] = [];
  const externalA2uiStreams: A2uiStreamSpec[] = [];

  const contractRel = normalizePosix(relative(rootReal, contractReal));
  const contractSha256 = sha256(contractText.value.text);
  observedFiles.push({
    path: contractRel,
    sha256: contractSha256,
    kind: 'contract-json',
    byteLength: contractText.value.bytes,
    content: contractText.value.text
  });

  for (const grp of groups) {
    if (grp.globs.length === 0) continue;
    const matched = matchGlobs(allRel, grp.globs);
    if (matched.length === 0) {
      unobservedCategories.push(grp.name);
      continue;
    }
    for (const relPath of matched) {
      if (observedFiles.some((f) => f.path === relPath)) continue;
      const absFile = join(rootReal, relPath);
      const readRes = readUtf8Strict(absFile);
      if (readRes.kind === 'err') return { kind: 'err', error: readRes.error };
      const kind: SourceFileKind =
        grp.kind === 'web-ts' && (relPath.endsWith('.js') || relPath.endsWith('.mjs'))
          ? 'web-js'
          : grp.kind;
      observedFiles.push({
        path: relPath,
        sha256: sha256(readRes.value.text),
        kind,
        byteLength: readRes.value.bytes,
        content: readRes.value.text
      });

      if (kind === 'a2ui-json') {
        const parsedA2ui = parseJsonText(readRes.value.text, relPath);
        if (parsedA2ui.kind === 'err') return { kind: 'err', error: parsedA2ui.error };
        const streamRes = decodeA2uiProtocolMessages(parsedA2ui.value, relPath);
        if (streamRes.kind === 'err') return { kind: 'err', error: streamRes.error };
        externalA2uiStreams.push(streamRes.value);
      }
    }
  }

  observedFiles.sort((a, b) => a.path.localeCompare(b.path));

  const effectiveContract: UxContract =
    externalA2uiStreams.length > 0
      ? {
          ...contractRes.value,
          a2ui: {
            catalog: contractRes.value.a2ui.catalog,
            streams: [...contractRes.value.a2ui.streams, ...externalA2uiStreams]
          }
        }
      : contractRes.value;

  const prePolicyBytesSha = sha256(polText.value.text);
  const commands = executeRequiredCommands(
    rootReal,
    policy.requiredCommands,
    executeCommands
  );

  let inputsMutated = false;
  if (executeCommands) {
    const postPol = readUtf8Strict(policyPath);
    if (postPol.kind === 'err' || sha256(postPol.value.text) !== prePolicyBytesSha) {
      inputsMutated = true;
    }
    for (const file of observedFiles) {
      const postRead = readUtf8Strict(join(rootReal, file.path));
      if (postRead.kind === 'err' || sha256(postRead.value.text) !== file.sha256) {
        inputsMutated = true;
      }
    }
  }

  const dispositions: readonly ScopeFileDisposition[] = observedFiles.map((f) => ({
    path: f.path,
    kind: f.kind,
    sha256: f.sha256,
    byteLength: f.byteLength
  }));

  const uiClosureSha256 = sha256(
    dispositions.map((d) => `${d.path}:${d.sha256}`).join('\n')
  );

  const staticOut = analyzeUxScope(
    effectiveContract,
    contractRel,
    observedFiles,
    sha256
  );

  const receipt = reduceReceipt(
    {
      candidateHead: gitHead(rootReal),
      policy,
      policySha256,
      pinnedReviewDate: effectiveContract.pinnedReviewDate,
      scope: {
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

  return { kind: 'ok', receipt: validated.value, rootReal };
};

export const runScanOrVerifyCommand = (
  targetArg: string,
  executeCommands: boolean,
  jsonFlag: boolean,
  outJsonPath: string | null,
  outSarifPath: string | null
): CliExecutionOutcome => {
  const res = executeCorePipeline(targetArg, executeCommands);
  if (res.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: jsonFlag
        ? canonicalJson({ verdict: 'ToolFailure', error: res.error })
        : `UXAssay: TOOL_FAILURE (${res.error})\n`
    };
  }

  const { receipt, rootReal } = res;
  const receiptJson = canonicalJson(receipt);
  const sarifJson = buildSarif(receipt);

  const defaultSarif = join(rootReal, '.ux-assay', 'receipt.sarif');
  const defaultReceipt = join(rootReal, '.ux-assay', 'receipt.json');

  const wSarif = atomicWriteFile(outSarifPath ?? defaultSarif, sarifJson);
  if (wSarif.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay: TOOL_FAILURE (${wSarif.error})\n`
    };
  }

  const wReceipt = atomicWriteFile(outJsonPath ?? defaultReceipt, receiptJson);
  if (wReceipt.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay: TOOL_FAILURE (${wReceipt.error})\n`
    };
  }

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
  const core = executeCorePipeline(targetArg, true);
  if (core.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: jsonFlag
        ? canonicalJson({ verdict: 'ToolFailure', error: core.error })
        : `UXAssay assess: TOOL_FAILURE (${core.error})\n`
    };
  }

  const { receipt, rootReal } = core;
  let attestationsRaw: unknown = [];
  const candidateAttPath =
    attestationsPath !== null
      ? resolve(attestationsPath)
      : join(rootReal, 'ux', 'empirical-attestations.json');

  if (existsSync(candidateAttPath)) {
    const attText = readUtf8Strict(candidateAttPath);
    if (attText.kind === 'err') {
      return {
        exitCode: 3,
        verdict: 'ToolFailure',
        stdout: `UXAssay assess: TOOL_FAILURE (${attText.error})\n`
      };
    }
    const parsed = parseJsonText(attText.value.text, candidateAttPath);
    if (parsed.kind === 'err') {
      return {
        exitCode: 3,
        verdict: 'ToolFailure',
        stdout: `UXAssay assess: TOOL_FAILURE (${parsed.error})\n`
      };
    }
    attestationsRaw = parsed.value;
  }

  const decodedAtt = decodeEmpiricalAttestationsJson(attestationsRaw);
  if (decodedAtt.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay assess: TOOL_FAILURE (${decodedAtt.error})\n`
    };
  }

  const assessmentRes = reduceAssessment(receipt, decodedAtt.value, sha256);
  if (assessmentRes.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay assess: TOOL_FAILURE (${assessmentRes.error})\n`
    };
  }

  const assessment = assessmentRes.value;
  const assessmentJson = canonicalJson(assessment);
  const receiptWrite = atomicWriteFile(
    join(rootReal, '.ux-assay', 'receipt.json'),
    canonicalJson(receipt)
  );
  if (receiptWrite.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay assess: TOOL_FAILURE (${receiptWrite.error})\n`
    };
  }
  const dest = outJsonPath ?? join(rootReal, '.ux-assay', 'assessment.json');
  const wAssess = atomicWriteFile(dest, assessmentJson);
  if (wAssess.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay assess: TOOL_FAILURE (${wAssess.error})\n`
    };
  }

  return {
    exitCode: exitCodeForVerdict(assessment.verdict),
    verdict: assessment.verdict,
    stdout: jsonFlag
      ? assessmentJson
      : `${formatHumanSummary(receipt)}Assessment verdict: ${assessment.verdict} (authoritative=${String(assessment.authoritative)})\n`
  };
};

export const runVerifyReceiptCommand = (
  receiptFilePath: string,
  jsonFlag: boolean
): CliExecutionOutcome => {
  const abs = resolve(receiptFilePath);
  const textRes = readUtf8Strict(abs);
  if (textRes.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay verify-receipt: TOOL_FAILURE (${textRes.error})\n`
    };
  }
  const parsed = parseJsonText(textRes.value.text, abs);
  if (parsed.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay verify-receipt: TOOL_FAILURE (${parsed.error})\n`
    };
  }
  const decoded = decodeUxReceiptJson(parsed.value);
  if (decoded.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: `UXAssay verify-receipt: TOOL_FAILURE (${decoded.error})\n`
    };
  }
  const validated = validateReceipt(decoded.value, sha256);
  if (validated.kind === 'err') {
    return {
      exitCode: 3,
      verdict: 'ToolFailure',
      stdout: jsonFlag
        ? canonicalJson({ valid: false, error: validated.error })
        : `UXAssay verify-receipt: TOOL_FAILURE (${validated.error})\n`
    };
  }
  const okPayload = {
    valid: true,
    verdict: validated.value.verdict,
    authoritative: validated.value.authoritative,
    uiClosureSha256: validated.value.scope.uiClosureSha256,
    catalogSha256: validated.value.producer.catalogSha256
  };
  return {
    exitCode: 0,
    verdict: 'Pass',
    stdout: jsonFlag
      ? canonicalJson(okPayload)
      : `UXAssay verify-receipt: VALID (verdict=${validated.value.verdict}, authoritative=${String(validated.value.authoritative)})\n`
  };
};
