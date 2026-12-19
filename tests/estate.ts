import { invokeCli } from '../src/boundary/cli.js';
import { canonicalJson, sha256 } from '../src/boundary/canonical.js';
import { decodeUxReceiptJson } from '../src/boundary/decoder.js';
import { exitCodeForVerdict, type VerdictTag } from '../src/domain/model.js';

const file = process.argv.at(2);
if (!file) throw new Error('Supply a fresh external receipt path');
const run = invokeCli(['verify', '.', '--json', file]);
const receipt = decodeUxReceiptJson(JSON.parse(run.output));
const replay = receipt.kind === 'ok' ? invokeCli(['verify-receipt', file, '--json']) : null;
const verdict: VerdictTag = receipt.kind === 'err' || replay?.exitCode !== 0 ||
    exitCodeForVerdict(receipt.value.verdict) !== run.exitCode ||
    (receipt.value.verdict === 'Pass' && !receipt.value.authoritative) ? 'ToolFailure' : receipt.value.verdict;
process.stdout.write(canonicalJson({
  schemaVersion: 'canonflow.assay.playground-receipt/v2', repository: 'UXAssay', verdict,
  sections: {
    workbench: { exitCode: run.exitCode, receipt: file, digest: sha256(run.output),
      verdict: receipt.kind === 'ok' ? receipt.value.verdict : 'ToolFailure' },
    replay: { exitCode: replay?.exitCode ?? null, verdict: replay?.exitCode === 0 ? 'Pass' : 'ToolFailure' }
  }
}));
process.exitCode = exitCodeForVerdict(verdict);
