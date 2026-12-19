#!/usr/bin/env node
import { initialize } from './onboarding.js';
import { interactionCatalog, interactionCatalogDigest, patterns } from '../domain/interactions.js';
import { discover } from './discovery.js';
import { verifyInteractions } from './interaction-runner.js';
import { UXASSAY_VERSION } from '../domain/model.js';
import { buildDigest } from './producer.js';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  computeCatalogSha256,
  findUxRule,
  uxRuleCatalog
} from '../domain/catalog.js';
import { canonicalJson, sha256 } from './canonical.js';
import {
  runAssessCommand,
  runDoctorCommand,
  runScanOrVerifyCommand,
  runVerifyEvidenceCommand
} from './runner.js';

const USAGE = `ux-assay ${UXASSAY_VERSION} — CanonFlow Behavioral UX, Statechart, Token & A2UI Verifier

Usage:
  ux-assay --version
  ux-assay init [target] [--json]
  ux-assay discover [target] [--json]
  ux-assay verify-interactions <model.json> [--trace <observations.json>] [--json]
  ux-assay doctor [target] [--json]
  ux-assay catalog [--json]
  ux-assay explain <RULE-ID>
  ux-assay scan [target] [--json [file]] [--sarif <file>]
  ux-assay check [target] [--json [file]] [--sarif <file>]
  ux-assay verify [target] [--json [file]] [--sarif <file>]
  ux-assay assess [target] [--attestations <file>] [--json [file]]
  ux-assay verify-receipt <receipt.json> [--json] [--public-key pem --signature sig]
  ux-assay verify-assessment <assessment.json> [--json] [--public-key pem --signature sig]

Exit codes: 0=Pass, 1=Fail, 2=Inconclusive, 3=ToolFailure, 64=UsageError
`;

interface ParsedArgs {
  readonly verb: string;
  readonly positional: readonly string[];
  readonly jsonFlag: boolean;
  readonly outJsonPath: string | null;
  readonly outSarifPath: string | null;
  readonly attestationsPath: string | null;
  readonly trace?: string;
  readonly publicKey?: string;
  readonly signature?: string;
  readonly usageError: string | null;
}

const parseCliArgs = (argv: readonly string[]): ParsedArgs => {
  const verb = argv.at(0) ?? '';
  const rest = argv.slice(1);
  const positional: string[] = [];
  let jsonFlag = false;
  let outJsonPath: string | null = null;
  let outSarifPath: string | null = null;
  let attestationsPath: string | null = null;

  const auth: { publicKey?: string; signature?: string; trace?: string } = {};
  let i = 0;
  while (i < rest.length) {
    const arg = rest.at(i);
    if (arg === undefined) break;
    if ((arg === '--json' && jsonFlag) || (arg === '--sarif' && outSarifPath !== null) ||
        (arg === '--attestations' && attestationsPath !== null)) {
      return { verb, positional, jsonFlag, outJsonPath, outSarifPath, attestationsPath,
        usageError: 'Duplicate option: ' + arg };
    }
    if (arg === '--trace') {
      const value = rest.at(i + 1);
      if (verb !== 'verify-interactions' || auth.trace || !value || value.startsWith('-')) {
        return { verb, positional, jsonFlag, outJsonPath, outSarifPath, attestationsPath,
          usageError: 'Supply one trace file for verify-interactions' };
      }
      auth.trace = value;
      i += 2;
    } else if (arg === '--public-key' || arg === '--signature') {
      const field = arg === '--public-key' ? 'publicKey' : 'signature';
      const value = rest.at(i + 1);
      if (!['verify-receipt', 'verify-assessment'].includes(verb) || auth[field] || !value || value.startsWith('-')) {
        return { verb, positional, jsonFlag, outJsonPath, outSarifPath, attestationsPath,
          usageError: 'Supply each authentication option once with a file path during evidence validation' };
      }
      auth[field] = value;
      i += 2;
    } else if (arg === '--json') {
      jsonFlag = true;
      const next = rest.at(i + 1);
      if (next !== undefined && !next.startsWith('-')) {
        outJsonPath = next;
        i += 2;
      } else {
        i += 1;
      }
    } else if (arg === '--sarif') {
      const next = rest.at(i + 1);
      if (next === undefined || next.startsWith('-')) {
        return {
          verb,
          positional,
          jsonFlag,
          outJsonPath,
          outSarifPath,
          attestationsPath,
          usageError: '--sarif requires an output file path'
        };
      }
      outSarifPath = next;
      i += 2;
    } else if (arg === '--attestations') {
      const next = rest.at(i + 1);
      if (next === undefined || next.startsWith('-')) {
        return {
          verb,
          positional,
          jsonFlag,
          outJsonPath,
          outSarifPath,
          attestationsPath,
          usageError: '--attestations requires a file path'
        };
      }
      attestationsPath = next;
      i += 2;
    } else if (arg.startsWith('-')) {
      return {
        verb,
        positional,
        jsonFlag,
        outJsonPath,
        outSarifPath,
        attestationsPath,
        usageError: `Unknown option: ${arg}`
      };
    } else {
      positional.push(arg);
      i += 1;
    }
  }

  return {
    verb,
    positional,
    jsonFlag,
    outJsonPath,
    outSarifPath,
    attestationsPath,
    ...auth,
    usageError: null
  };
};

const dispatchCli = (argv: readonly string[]): { readonly exitCode: number; readonly output: string } => {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return { exitCode: argv.length === 0 ? 64 : 0, output: USAGE };
  }

  if (argv.length === 1 && argv.at(0) === '--version') {
    return { exitCode: 0, output: UXASSAY_VERSION + '\n' };
  }
  const parsed = parseCliArgs(argv);
  if (parsed.usageError !== null) {
    return { exitCode: 64, output: `Usage error: ${parsed.usageError}\n\n${USAGE}` };
  }

  const verification = ['scan', 'check', 'verify'].includes(parsed.verb);
  if (parsed.positional.length > (parsed.verb === 'catalog' ? 0 : 1) ||
      (parsed.outJsonPath !== null && !verification && parsed.verb !== 'assess') ||
      (parsed.outSarifPath !== null && !verification) ||
      (parsed.attestationsPath !== null && parsed.verb !== 'assess') ||
      (parsed.verb === 'explain' && parsed.jsonFlag)) {
    return { exitCode: 64, output: 'Unexpected argument or option for ' + parsed.verb + '\n' + USAGE };
  }

  switch (parsed.verb) {
    case 'init':
      return initialize(parsed.positional.at(0) ?? '.', parsed.jsonFlag);
    case 'discover':
      return discover(parsed.positional.at(0) ?? '.', parsed.jsonFlag);
    case 'verify-interactions': {
      const model = parsed.positional.at(0);
      return model ? verifyInteractions(model, parsed.trace, parsed.jsonFlag) : { exitCode: 64, output: USAGE };
    }
    case 'doctor': {
      const target = parsed.positional.at(0) ?? '.';
      const out = runDoctorCommand(target, parsed.jsonFlag);
      return { exitCode: out.exitCode, output: out.stdout };
    }
    case 'catalog': {
      const catalogSha256 = computeCatalogSha256(sha256);
      if (parsed.jsonFlag) {
        return {
          exitCode: 0,
          output: canonicalJson({
            producer: '@canonflow/ux-assay',
            version: UXASSAY_VERSION,
            buildSha256: buildDigest(),
            catalogSha256,
            interactionCatalogSha256: interactionCatalogDigest(sha256),
            interactionRules: interactionCatalog,
            patterns,
            rules: uxRuleCatalog
          })
        };
      }
      const generic = interactionCatalog.map((rule) => rule.id + '  ' + rule.title);
      const rows = uxRuleCatalog.map(
        (r) =>
          `${r.id.padEnd(13)} ${r.axis.padEnd(9)} ${r.layer.padEnd(7)} ${r.depth}  ${r.lifecycle.padEnd(9)} ${r.title}`
      );
      return {
        exitCode: 0,
        output: `UXAssay Rule Catalogue (${String(uxRuleCatalog.length)} rules · sha256=${catalogSha256.slice(0, 16)}…)\n${rows.join('\n')}\nInteraction invariants\n${generic.join('\n')}\n`
      };
    }
    case 'explain': {
      const ruleId = parsed.positional.at(0);
      if (ruleId === undefined) {
        return { exitCode: 64, output: `Usage error: explain requires a <RULE-ID>\n\n${USAGE}` };
      }
      const invariant = interactionCatalog.find((row) => row.id === ruleId);
      if (invariant) return { exitCode: 0,
        output: [ruleId + ' — ' + invariant.title, invariant.predicate, invariant.remediation, ''].join('\n') };
      const rule = findUxRule(ruleId);
      if (rule === undefined) {
        return { exitCode: 64, output: `Unknown rule ID: ${ruleId}\n` };
      }
      const text = [
        `${rule.id} — ${rule.title}`,
        `Axis:      ${rule.axis} | Layer: ${rule.layer} | Depth: ${rule.depth} | Certainty: ${rule.certainty} | Lifecycle: ${rule.lifecycle}`,
        `Standard:  ${rule.standard}`,
        `Predicate: ${rule.predicate}`,
        `Compliant: ${rule.compliantSpecimen}`,
        `Violating: ${rule.violatingSpecimen}`,
        `Fix:       ${rule.remediation}`
      ].join('\n');
      return { exitCode: 0, output: `${text}\n` };
    }
    case 'scan':
    case 'check': {
      const target = parsed.positional.at(0) ?? '.';
      const out = runScanOrVerifyCommand(
        target,
        false,
        parsed.jsonFlag,
        parsed.outJsonPath,
        parsed.outSarifPath
      );
      return { exitCode: out.exitCode, output: out.stdout };
    }
    case 'verify': {
      const target = parsed.positional.at(0) ?? '.';
      const out = runScanOrVerifyCommand(
        target,
        true,
        parsed.jsonFlag,
        parsed.outJsonPath,
        parsed.outSarifPath
      );
      return { exitCode: out.exitCode, output: out.stdout };
    }
    case 'assess': {
      const target = parsed.positional.at(0) ?? '.';
      const out = runAssessCommand(
        target,
        parsed.attestationsPath,
        parsed.jsonFlag,
        parsed.outJsonPath
      );
      return { exitCode: out.exitCode, output: out.stdout };
    }
    case 'verify-assessment':
    case 'verify-receipt': {
      const file = parsed.positional.at(0);
      const { publicKey, signature } = parsed;
      if (!file || parsed.positional.length !== 1 || parsed.outSarifPath || parsed.outJsonPath ||
          parsed.attestationsPath || Boolean(publicKey) !== Boolean(signature)) {
        return { exitCode: 64, output: `Supply one artifact and either both authentication options or neither.\n${USAGE}` };
      }
      const authentication = publicKey && signature ? { publicKey, signature } : null;
      const out = runVerifyEvidenceCommand(parsed.verb, file, parsed.jsonFlag, authentication);
      return { exitCode: out.exitCode, output: out.stdout };
    }
    default:
      return { exitCode: 64, output: `Unknown command '${parsed.verb}'\n\n${USAGE}` };
  }
};

export const invokeCli = (argv: readonly string[]): { readonly exitCode: number; readonly output: string } => {
  try {
    return dispatchCli(argv);
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    return {
      exitCode: 3,
      output: argv.includes('--json')
        ? canonicalJson({ verdict: 'ToolFailure', authoritative: false, error })
        : `UXAssay: TOOL_FAILURE (${error})\n`
    };
  }
};

const isDirectEntry = (): boolean => {
  const argv1 = process.argv.at(1);
  if (argv1 === undefined) return false;
  try {
    return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
};

if (isDirectEntry()) {
  const result = invokeCli(process.argv.slice(2));
  process.stdout.write(result.output);
  process.exitCode = result.exitCode;
}
