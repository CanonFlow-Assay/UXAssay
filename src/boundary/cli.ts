#!/usr/bin/env node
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
  runVerifyReceiptCommand
} from './runner.js';

const USAGE = `ux-assay 0.1.0 — CanonFlow Behavioral UX, Statechart, Token & A2UI Verifier

Usage:
  ux-assay doctor [target] [--json]
  ux-assay catalog [--json]
  ux-assay explain <RULE-ID>
  ux-assay scan [target] [--json [file]] [--sarif <file>]
  ux-assay check [target] [--json [file]] [--sarif <file>]
  ux-assay verify [target] [--json [file]] [--sarif <file>]
  ux-assay assess [target] [--attestations <file>] [--json [file]]
  ux-assay verify-receipt <receipt.json> [--json]

Exit codes: 0=Pass, 1=Fail, 2=Inconclusive, 3=ToolFailure, 64=UsageError
`;

interface ParsedArgs {
  readonly verb: string;
  readonly positional: readonly string[];
  readonly jsonFlag: boolean;
  readonly outJsonPath: string | null;
  readonly outSarifPath: string | null;
  readonly attestationsPath: string | null;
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

  let i = 0;
  while (i < rest.length) {
    const arg = rest.at(i);
    if (arg === undefined) break;
    if (arg === '--json') {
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
    usageError: null
  };
};

export const invokeCli = (argv: readonly string[]): { readonly exitCode: number; readonly output: string } => {
  if (argv.length === 0 || argv.includes('--help') || argv.includes('-h')) {
    return { exitCode: argv.length === 0 ? 64 : 0, output: USAGE };
  }

  const parsed = parseCliArgs(argv);
  if (parsed.usageError !== null) {
    return { exitCode: 64, output: `Usage error: ${parsed.usageError}\n\n${USAGE}` };
  }

  switch (parsed.verb) {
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
            version: '0.1.0',
            catalogSha256,
            rules: uxRuleCatalog
          })
        };
      }
      const rows = uxRuleCatalog.map(
        (r) =>
          `${r.id.padEnd(13)} ${r.axis.padEnd(9)} ${r.layer.padEnd(7)} ${r.depth}  ${r.lifecycle.padEnd(9)} ${r.title}`
      );
      return {
        exitCode: 0,
        output: `UXAssay Rule Catalogue (${String(uxRuleCatalog.length)} rules · sha256=${catalogSha256.slice(0, 16)}…)\n${rows.join('\n')}\n`
      };
    }
    case 'explain': {
      const ruleId = parsed.positional.at(0);
      if (ruleId === undefined) {
        return { exitCode: 64, output: `Usage error: explain requires a <RULE-ID>\n\n${USAGE}` };
      }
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
    case 'verify-receipt': {
      const receiptPath = parsed.positional.at(0);
      if (receiptPath === undefined) {
        return {
          exitCode: 64,
          output: `Usage error: verify-receipt requires <receipt.json>\n\n${USAGE}`
        };
      }
      const out = runVerifyReceiptCommand(receiptPath, parsed.jsonFlag);
      return { exitCode: out.exitCode, output: out.stdout };
    }
    default:
      return { exitCode: 64, output: `Unknown command '${parsed.verb}'\n\n${USAGE}` };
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
