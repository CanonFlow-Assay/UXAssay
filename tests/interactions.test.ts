import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { invokeCli } from '../src/boundary/cli.js';
import { canonicalJson, sha256 } from '../src/boundary/canonical.js';
import { loadSubject } from '../src/boundary/interaction-runner.js';
import { decodeInteractionTrace } from '../src/boundary/interaction-decoder.js';
import { evaluateInteractions, interactionCatalog, subjectDigest, type InteractionModel, type InteractionTrace, type Run, type Step, type Transition } from '../src/domain/interactions.js';

const fixture = (check: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'ux-model-'));
  try { check(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const example = 'examples/portable/interaction.json';
const verify = (path: string, trace?: string) =>
  invokeCli(['verify-interactions', path, '--json', ...(trace ? ['--trace', trace] : [])]);

test('discover starts without a policy, script execution or a business assumption', () => {
  fixture((dir) => {
    writeFileSync(join(dir, 'index.html'), '<!-- <button>fake</button> --><button id="go">Continue</button>' +
      '<script>throw new Error("Do not execute <button>this</button>")</script><input value="private">');
    const result = invokeCli(['discover', dir, '--json']);
    assert.equal(result.exitCode, 2);
    assert.match(result.output, /"authoritative": false/);
    assert.match(result.output, /"controls": 2/);
    assert.doesNotMatch(result.output, /private|Do not execute/);
    assert.match(result.output, /"pattern": "enter"/);
  });
});

test('a structural model cannot vouch for its own execution', () => {
  const result = verify(example);
  assert.equal(result.exitCode, 2);
  assert.match(result.output, /missing-trace/);
  assert.match(result.output, /"subjectSha256": "[a-f0-9]{64}"/);
  assert.equal(invokeCli(['explain', 'UX04']).exitCode, 0);
});

test('unknown files, empty inventory and unsafe paths never produce Pass', () => {
  fixture((dir) => {
    assert.equal(invokeCli(['discover', dir]).exitCode, 2);
    symlinkSync(example, join(dir, 'external.html'));
    assert.equal(invokeCli(['discover', dir]).exitCode, 3);
    const file = join(dir, 'bad.json');
    writeFileSync(file, readFileSync(example, 'utf8').replace('prompts.json', '../other.json'));
    assert.equal(verify(file).exitCode, 3);
  });
});

const portable = loadSubject(example);
const tracePath = 'examples/portable/trace.json';
const readTrace = (): InteractionTrace => {
  const raw: unknown = JSON.parse(readFileSync(tracePath, 'utf8'));
  const decoded = decodeInteractionTrace(raw);
  if (decoded.kind === 'err') assert.fail(decoded.error);
  return decoded.value;
};

const evaluate = (model: InteractionModel, runs: readonly Run[]) => {
  const { files } = portable;
  const trace: InteractionTrace = { schemaVersion: 'ux-trace/1.0', kind: 'fixture', producer: 'test fixture',
    subjectSha256: subjectDigest(model, files, sha256), runs };
  return evaluateInteractions({ model, trace, files, buildSha256: 'a'.repeat(64), nodeVersion: process.version }, sha256);
};

test('portable trace covers voice and keyboard with no screen or industry schema', () => {
  const trace = readTrace();
  assert.equal(verify(example, tracePath).exitCode, 0);
  assert.equal(trace.subjectSha256, portable.subjectSha256);
  assert.equal(evaluate(portable.model, trace.runs.toReversed()).verdict, 'Pass');
  const voice = trace.runs.find((r) => r.profile === 'hands-free');
  if (!voice) assert.fail('Missing example profile');
  const missing = evaluate(portable.model, [voice, voice]);
  assert.equal(missing.verdict, 'Inconclusive');
  assert.ok(missing.missingEvidence.some((item) => item.includes('terminal')));
  const wrongChannel = { ...voice, steps: voice.steps.map((s) => ({ ...s, feedback: ['visual'] })) };
  const failed = evaluate(portable.model, [wrongChannel, voice]);
  assert.equal(failed.verdict, 'Fail');
  assert.equal(failed.authoritative, false);
  assert.ok(failed.findings.some((f) => f.rule === 'UX04'));
  for (const changed of [{ input: 'keyboard' }, { conditions: [] }, { steps: [] }]) {
    const result = evaluate(portable.model, [...trace.runs, { ...voice, ...changed }]);
    assert.equal(result.verdict, 'Inconclusive');
    assert.equal(result.authoritative, false);
  }
});

test('offline interaction replay checks the model, subject, trace, rule outcomes and decision', () => {
  fixture((dir) => {
    const model = join(dir, 'model.json');
    const source = join(dir, 'prompts.json');
    writeFileSync(model, readFileSync(example));
    writeFileSync(source, readFileSync('examples/portable/prompts.json'));
    const file = join(dir, 'receipt.json');
    const receipt = verify(model, tracePath);
    assert.equal(receipt.exitCode, 0);
    const replay = (body: string) => {
      writeFileSync(file, body);
      return invokeCli(['verify-receipt', file, '--json']);
    };
    assert.equal(replay(receipt.output).exitCode, 0);
    for (const [before, after] of [
      ['"maxChoices": 3', '"maxChoices": 4'], ['"retained": true', '"retained": false'],
      ['"authoritative": true', '"authoritative": false'], ['"outcome": "passed"', '"outcome": "failed"'],
      ['"byteLength": ', '"byteLength": 1'], ['"verdict": "Pass"', '"verdict": "Fail"']
    ]) {
      if (!before || !after || !receipt.output.includes(before)) assert.fail('Missing test input');
      assert.equal(replay(receipt.output.replace(before, after)).exitCode, 3, before);
    }
    writeFileSync(source, 'changed');
    const stale = verify(model, tracePath);
    assert.equal(stale.exitCode, 2);
    assert.match(stale.output, /stale-trace/);
    assert.equal(replay(stale.output).exitCode, 0);
    assert.equal(replay(receipt.output).exitCode, 0);
  });
});

test('invalid declarations, duplicate identities and malformed traces stop at the decoder', () => {
  fixture((dir) => {
    const model = join(dir, 'model.json');
    const trace = join(dir, 'steps.json');
    const original = readTrace();
    const base = portable.model;
    writeFileSync(join(dir, 'prompts.json'), readFileSync('examples/portable/prompts.json'));
    for (const edit of [
      { sources: [] }, { profiles: [] }, { initial: 'done' }, { unknown: 1 },
      { states: [...base.states, ...base.states] },
      { profiles: base.profiles.map((p) => ({ ...p, outputs: [] })) },
      { profiles: base.profiles.map((p) => ({ ...p, maxActions: -1 })) },
      { transitions: base.transitions.map((t) => ({ ...t, to: 'absent' })) },
      { transitions: base.transitions.map((t) => ({ ...t, pattern: 'toString' })) }
    ]) {
      writeFileSync(model, canonicalJson({ ...base, ...edit }));
      assert.equal(verify(model).exitCode, 3);
    }
    for (const edit of [
      { runs: original.runs.map((r) => ({ ...r, profile: 'other' })) },
      { runs: original.runs.map((r) => ({ ...r, steps: [{ action: 'go', to: 'end', operable: 'yes' }] })) },
      { producer: ' ' }, { subjectSha256: 'old' }, { verdict: 'Pass' }
    ]) {
      writeFileSync(trace, canonicalJson({ ...original, ...edit }));
      assert.equal(verify(example, trace).exitCode, 3);
    }
    assert.equal(invokeCli(['verify-interactions', example, '--trace', trace, '--trace', trace]).exitCode, 64);
    assert.equal(invokeCli(['discover', '--trace', trace]).exitCode, 64);
  });
});

test('all 15 invariants have positive and negative controls across the nine interaction patterns', () => {
  const edges: readonly Transition[] = [
    { id: 'read', from: 'start', to: 'ready', pattern: 'inspect' },
    { id: 'go', from: 'ready', to: 'edit', pattern: 'navigate' },
    { id: 'pick', from: 'edit', to: 'edit', pattern: 'select' },
    { id: 'type', from: 'edit', to: 'edit', pattern: 'enter' },
    { id: 'pause', from: 'edit', to: 'paused', pattern: 'monitor' },
    { id: 'continue', from: 'paused', to: 'edit', pattern: 'resume', retention: 'clear' },
    { id: 'attempt', from: 'edit', to: 'error', pattern: 'submit' },
    { id: 'retry', from: 'error', to: 'edit', pattern: 'recover' },
    { id: 'commit', from: 'edit', to: 'end', pattern: 'submit', consequential: true },
    { id: 'leave', from: 'edit', to: 'exit', pattern: 'cancel' }
  ];
  const model: InteractionModel = {
    ...portable.model, initial: 'start',
    states: [
      { id: 'start', kind: 'active' }, { id: 'ready', kind: 'active' }, { id: 'edit', kind: 'active' },
      { id: 'paused', kind: 'interrupted' }, { id: 'error', kind: 'error' },
      { id: 'end', kind: 'complete' }, { id: 'exit', kind: 'exit' }
    ],
    profiles: [{ id: 'switch', input: 'switch', outputs: ['haptic'], conditions: ['moving'],
      maxChoices: 3, maxActions: 2 }], transitions: edges
  };
  const run = (path: readonly Transition[]): Run => ({
    profile: 'switch', input: 'switch', conditions: ['moving'],
    steps: path.map((edge) => ({
      action: edge.id, to: edge.to, feedback: ['haptic'], label: edge.id, actions: 2, choices: 3,
      operable: true, adapted: true, confirmed: true, retained: false,
      ...(edge.id === 'read' ? { review: { reviewer: 'synthetic', understood: true } } : {}),
      ...(edge.id === 'pause' ? { reported: 'interrupted' } : edge.id === 'attempt' ?
        { reported: 'error' } : edge.id === 'commit' ? { reported: 'complete' } : {})
    }))
  });
  const first = run(edges.slice(0, -1));
  const second = run([...edges.slice(0, 2), ...edges.slice(-1)]);
  const pass = evaluate(model, [first, second]);
  assert.equal(pass.verdict, 'Pass');
  assert.equal(pass.ruleOutcomes.length, 15);
  assert.ok(pass.ruleOutcomes.every((r) => r.outcome === 'passed'));
  const change = (id: string, patch: Partial<Step>): Run =>
    ({ ...first, steps: first.steps.map((s) => s.action === id ? { ...s, ...patch } : s) });
  const defects: readonly [string, string, Partial<Step>][] = [
    ['UX01', 'go', { label: ' ' }], ['UX02', 'read', { review: { reviewer: 'test', understood: false } }],
    ['UX03', 'go', { to: 'start' }], ['UX04', 'go', { feedback: [] }],
    ['UX06', 'retry', { to: 'error' }], ['UX07', 'continue', { retained: true }],
    ['UX08', 'commit', { confirmed: false }], ['UX09', 'type', { choices: 4 }],
    ['UX10', 'pick', { operable: false }], ['UX11', 'pick', { adapted: false }],
    ['UX12', 'go', { label: 'unexpected' }], ['UX13', 'attempt', { reported: 'complete' }],
    ['UX14', 'pick', { actions: 3 }]
  ];
  const failures = defects.map(([rule, id, patch]) => {
    const result = evaluate(model, [change(id, patch), second, first]);
    assert.equal(result.verdict, 'Fail', rule);
    assert.ok(result.findings.some((f) => f.rule === rule), rule);
    return rule;
  });
  for (const [rule, id] of [['UX05', 'go'], ['UX15', 'leave']]) {
    if (!rule || !id) assert.fail('Missing graph control');
    const result = evaluate({ ...model, transitions: edges.filter((t) => t.id !== id) }, []);
    assert.equal(result.verdict, 'Fail');
    assert.equal(result.authoritative, false);
    assert.ok(result.findings.some((f) => f.rule === rule));
    failures.push(rule);
  }
  assert.deepEqual(new Set(failures), new Set(interactionCatalog.map((r) => r.id)));
  const noReview = { ...first, steps: first.steps.map(({ review: _review, ...step }) => step) };
  assert.equal(evaluate(model, [noReview, second]).verdict, 'Inconclusive');
});

test('all 64 channel combinations respect the selected input, evidence gaps and failure priority', () => {
  const model: InteractionModel = { ...portable.model,
    profiles: [{ id: 'adaptive', input: 'remote', outputs: ['audio', 'haptic'], conditions: [] }],
    states: [{ id: 'ready', kind: 'active' }, { id: 'done', kind: 'complete' }],
    transitions: [{ id: 'start', pattern: 'select', from: 'ready', to: 'done' }]
  };
  const observe = (mask: number): Run => ({
    profile: 'adaptive', input: 'remote', conditions: [],
    steps: [{ action: 'start', to: 'done', label: 'Start', operable: true, reported: 'complete',
      feedback: ['visual', 'audio', 'haptic'].filter((_, i) => (mask & (1 << i)) !== 0) }]
  });
  for (let a = 0; a < 8; a++) for (let b = 0; b < 8; b++) {
    const expected = (a & 6) && (b & 6) ? 'Pass' : 'Fail';
    assert.equal(evaluate(model, [observe(a), observe(b)]).verdict, expected);
    const incomplete = evaluate(model, [observe(a), observe(b), { ...observe(2), steps: [] }]);
    assert.equal(incomplete.verdict, expected === 'Fail' ? 'Fail' : 'Inconclusive');
    assert.equal(incomplete.authoritative, false);
  }
});

test('discovery reuses declared flow and surface decoders and inventories Compose hints', () => {
  const contract = invokeCli(['discover', 'ux/ux-contract.json', '--json']);
  assert.equal(contract.exitCode, 2);
  assert.match(contract.output, /"event": "onFailure"/);
  const surface = invokeCli(['discover', 'a2ui', '--json']);
  assert.equal(surface.exitCode, 2);
  assert.match(surface.output, /"id": "cta"/);
  fixture((dir) => {
    writeFileSync(join(dir, 'Main.kt'), 'Button(onClick=send)\nTextField(value=field)\nSwitch(checked=true)');
    const result = invokeCli(['discover', dir, '--json']);
    assert.equal(result.exitCode, 2);
    assert.match(result.output, /"controls": 3/);
    writeFileSync(join(dir, 'bad.a2ui.json'), '[{"version":"0"}]');
    assert.equal(invokeCli(['discover', dir]).exitCode, 3);
  });
});

test('an empty subject cannot turn a matching trace into evidence of execution', () => {
  const model = portable.model;
  const files = portable.files.map((f) => ({ ...f, byteLength: 0, sha256: sha256('') }));
  const trace = { ...readTrace(), subjectSha256: subjectDigest(model, files, sha256) };
  const result = evaluateInteractions({ model, files, trace, buildSha256: 'a'.repeat(64), nodeVersion: process.version }, sha256);
  assert.equal(result.verdict, 'Inconclusive');
  assert.equal(result.authoritative, false);
});

test('an observed run ending in interruption fails even when another run completes', () => {
  const trace = readTrace();
  const first = trace.runs.at(0);
  if (!first) assert.fail('missing trace');
  const failed = evaluate(portable.model, [...trace.runs, { ...first, steps: first.steps.slice(0, 1) }]);
  assert.equal(failed.verdict, 'Fail');
  assert.ok(failed.findings.some((f) => f.rule === 'UX05'));
});
test('symlinked parent directories work and linked inputs remain disallowed', () => {
  fixture((dir) => {
    const parent = join(dir, 'workspace');
    symlinkSync(process.cwd(), parent, 'dir');
    assert.equal(invokeCli(['discover', join(parent, 'playground')]).exitCode, 2);
    assert.equal(verify(join(parent, example), join(parent, tracePath)).exitCode, 0);
    symlinkSync(join(parent, example), join(dir, 'model.json'));
    assert.equal(verify(join(dir, 'model.json')).exitCode, 3);
  });
});

test('verify and assess bind the selected model, trace evidence, runner and nested decision', () => {
  fixture((dir) => {
    for (const name of ['prompts.json', 'interaction.json']) {
      writeFileSync(join(dir, name), readFileSync(join('examples/portable', name)));
    }
    writeFileSync(join(dir, 'contract.json'), readFileSync('ux/ux-contract.json'));
    writeFileSync(join(dir, 'workbench.css'), readFileSync('playground/styles.css'));
    const runner = 'observe.cjs';
    const command = { id: 'observer', argv: [process.execPath, runner], interactions: { model: 'interaction.json', runner } };
    const policy = { schemaVersion: 'ux-assay-policy/1.0', policyId: 'cff-ux-strict', contractPath: 'contract.json',
      requireEmpiricalReleaseSignoff: false, webCssGlobs: ['workbench.css'], supportGlobs: ['prompts.json'], requiredCommands: [command] };
    writeFileSync(join(dir, '.uxassay.json'), canonicalJson(policy));
    const trace = readTrace();
    const drive = (record: unknown, verb = 'verify', status = 0) => {
      writeFileSync(join(dir, runner), 'process.stdout.write(' + JSON.stringify(canonicalJson(record)) +
        ');process.exitCode=' + String(status));
      return invokeCli([verb, dir, '--json']);
    };
    const observed = { ...trace, kind: 'observation' };
    assert.equal(drive(trace).exitCode, 2, 'fixtures cannot meet an observation obligation');
    assert.equal(drive(observed).exitCode, 0);
    const report = join(dir, '.ux-assay', 'receipt.json');
    assert.equal(invokeCli(['verify-receipt', report]).exitCode, 0);
    const before = readFileSync(report, 'utf8');
    assert.ok(before.includes('"evidenceKind": "observation"'));
    writeFileSync(report, before.replace('"evidenceKind": "observation"', '"evidenceKind": "fixture"'));
    assert.equal(invokeCli(['verify-receipt', report]).exitCode, 3);
    assert.equal(drive({ ...observed, runs: [] }, 'verify', 2).exitCode, 2);
    assert.equal(drive({ ...observed, subjectSha256: '0'.repeat(64) }).exitCode, 2);
    assert.equal(drive({ ...observed, runs: 'invalid' }).exitCode, 3);
    const bad = { ...observed, runs: trace.runs.map((r) => ({
      ...r, steps: r.steps.map((s) => ({ ...s, feedback: [] })) })) };
    assert.equal(drive(bad, 'assess').exitCode, 1);
    const assessment = join(dir, '.ux-assay', 'assessment.json');
    assert.equal(invokeCli(['verify-assessment', assessment]).exitCode, 0);
    assert.equal(drive(observed, 'assess').exitCode, 0);
    assert.equal(invokeCli(['scan', dir, '--json']).exitCode, 2);
    assert.equal(invokeCli(['verify', dir, '--json', join(dir, runner)]).exitCode, 3);
    writeFileSync(join(dir, '.uxassay.json'), canonicalJson({ ...policy, supportGlobs: [] }));
    assert.equal(drive(observed).exitCode, 3);
  });
});
