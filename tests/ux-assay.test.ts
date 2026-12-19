import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { invokeCli } from '../src/boundary/cli.js';
import { canonicalJson } from '../src/boundary/canonical.js';
import {
  decodeA2uiProtocolMessages, decodeUxContractJson, decodeUxPolicyJson, decodeUxReceiptJson
} from '../src/boundary/decoder.js';
import { beginJourneys, beginTrace } from '../src/boundary/sdk.js';
import { analyzeUxScope, withinBudget } from '../src/domain/analyzers.js';
import { sha256 } from '../src/boundary/canonical.js';
import type { FlowState, FlowTransition, Result } from '../src/domain/model.js';
import { exitCodeForVerdict, joinVerdictTag, mergeSort, type VerdictTag } from '../src/domain/model.js';

const makeCompliantProject = (dir: string, withRequiredCommand: boolean, requireEmpirical = false): void => {
  const policy = {
    schemaVersion: 'ux-assay-policy/1.0',
    policyId: 'cff-ux-strict',
    contractPath: 'ux/ux-contract.json',
    composeGlobs: ['app/**/*.kt'],
    webHtmlGlobs: ['web/**/*.html'],
    webCssGlobs: ['web/**/*.css'],
    webScriptGlobs: ['web/**/*.js'],
    a2uiGlobs: ['a2ui/**/*.a2ui.json'],
    requiredCommands: withRequiredCommand
      ? [{ id: 'self-check', argv: [process.execPath, '-e', 'process.exit(0)'] }]
      : [],
    requireEmpiricalReleaseSignoff: requireEmpirical,
    requiredEmpiricalKinds: requireEmpirical
      ? ['keyboard-happy-path', 'talkback-happy-path', 'seq-study']
      : []
  };

  const supportedState = (summary: string, errorClass: string | null = null) => ({
    kind: 'supported',
    summary,
    preservesDraft: true,
    errorClass
  });

  const contract = {
    schemaVersion: 'ux-assay-contract/1.0',
    product: 'canonflow-specimen',
    baselineDesignRevision: '0.1.0',
    pinnedReviewDate: '2026-12-10',
    formFactors: ['mobile', 'tablet', 'web'],
    locales: ['en-IN', 'ta-IN'],
    mobileBottomNavCount: 4,
    budgets: {
      primaryActionsMax: 1,
      decisionsPerScreenMax: 1,
      formFieldsMax: 5,
      mobileBottomNavMax: 5,
      tapsToFirstValueMax: 3,
      screensToFirstValueMax: 2,
      targetMinPx: 24,
      targetRecommendedPx: 48,
      tamilLineHeightMin: 1.65,
      jsBundleKbMax: 200
    },
    tokens: {
      light: {
        canvas: '#F8FAFC',
        surface: '#FFFFFF',
        text: '#0F172A',
        textSecondary: '#475569',
        action: '#0F766E',
        actionText: '#FFFFFF',
        focus: '#0F766E',
        outline: '#475569'
      },
      dark: {
        canvas: '#0F172A',
        surface: '#1E293B',
        text: '#F1F5F9',
        textSecondary: '#CBD5E1',
        action: '#5EEAD4',
        actionText: '#0F172A',
        focus: '#5EEAD4',
        outline: '#94A3B8'
      },
      pairs: [
        { id: 'surface-body', foregroundKey: 'text', backgroundKey: 'surface', usage: 'body-text' },
        { id: 'surface-secondary', foregroundKey: 'textSecondary', backgroundKey: 'surface', usage: 'body-text' },
        { id: 'primary-cta', foregroundKey: 'actionText', backgroundKey: 'action', usage: 'ui-control' },
        { id: 'focus-indicator', foregroundKey: 'focus', backgroundKey: 'surface', usage: 'focus-ring' }
      ],
      typography: [
        { role: 'body', fontFamily: 'Inter, Noto Sans Tamil', fontSizeRem: 1.0, lineHeightRatio: 1.65, scripts: ['Latin', 'Tamil'] },
        { role: 'heading', fontFamily: 'Inter, Noto Sans Tamil', fontSizeRem: 1.25, lineHeightRatio: 1.65, scripts: ['Latin', 'Tamil'] }
      ],
      zStrata: [
        { name: 'base', zIndex: 0 },
        { name: 'sticky', zIndex: 100 },
        { name: 'drawer', zIndex: 400 },
        { name: 'modal', zIndex: 800 },
        { name: 'toast', zIndex: 1200 }
      ],
      allowStackedModals: false,
      reducedMotionFallback: true
    },
    flows: [
      {
        id: 'primary-session',
        title: 'Primary Task Execution Flow',
        initial: 'loading_pack',
        firstValueState: 'cockpit_ready',
        states: [
          {
            id: 'loading_pack',
            kind: 'async',
            screenId: 'cockpit',
            timeoutMs: 5000,
            onFailure: 'offline_degraded',
            resumable: false,
            transitions: [
              { event: 'loaded', target: 'cockpit_ready', isUserTap: false, preservesDraft: true }
            ]
          },
          {
            id: 'cockpit_ready',
            kind: 'sync',
            screenId: 'cockpit',
            timeoutMs: null,
            onFailure: null,
            resumable: true,
            transitions: [
              { event: 'open_ledger', target: 'ledger_done', isUserTap: true, preservesDraft: true },
              { event: 'network_lost', target: 'offline_degraded', isUserTap: false, preservesDraft: true }
            ]
          },
          {
            id: 'offline_degraded',
            kind: 'error',
            screenId: 'cockpit',
            timeoutMs: null,
            onFailure: null,
            resumable: true,
            transitions: [
              { event: 'continue_local', target: 'cockpit_ready', isUserTap: true, preservesDraft: true }
            ]
          },
          {
            id: 'ledger_done',
            kind: 'terminal',
            screenId: 'ledger',
            timeoutMs: null,
            onFailure: null,
            resumable: true,
            transitions: []
          }
        ]
      }
    ],
    screens: [
      {
        id: 'cockpit',
        title: 'Execution Cockpit',
        layouts: {
          mobile: 'single-pane + 4-tab bottom bar + 48dp thumb CTA',
          tablet: 'NavigationRail + two-pane timeline/cockpit split (>=600dp/840dp)',
          web: 'responsive sidebar + split workspace + keyboard shortcuts (>=1024px)'
        },
        primaryActions: 1,
        decisions: 1,
        formFields: 2,
        manualInputFieldIds: ['household.servings'],
        prefilledFieldIds: [],
        touchTargetPx: 48,
        focusNotObscured: true,
        allowsAuthPaste: true,
        states: {
          firstRunEmpty: supportedState('Starter pack preloaded with 1 primary Start action'),
          loading: supportedState('Skeleton layout cards; >3s hint; >10s offline cache fallback'),
          partialStale: supportedState('Cached snapshot shown with explicit Last observed timestamp badge'),
          userError: supportedState('Inline field guidance next to servings input; draft retained', 'user-fixable'),
          systemError: supportedState('Progress saved locally on device; Retry sync button offered', 'retryable'),
          offline: supportedState('Local-first execution continues with pending sync badge count'),
          authPermission: { kind: 'na', reason: '100% local-first app with zero cloud login gate' },
          extremeContent: supportedState('1.4x Tamil string expansion, 200% font scale, and virtualized lists verified')
        }
      },
      {
        id: 'ledger',
        title: 'Evidence Ledger',
        layouts: {
          mobile: 'single-pane virtualized ledger + export sheet',
          tablet: 'NavigationRail + master/detail fact inspector split pane',
          web: 'two-pane table + SHA-256 receipt preview workspace'
        },
        primaryActions: 1,
        decisions: 1,
        formFields: 2,
        manualInputFieldIds: ['household.servings', 'review.note'],
        prefilledFieldIds: ['household.servings'],
        touchTargetPx: 48,
        focusNotObscured: true,
        allowsAuthPaste: true,
        states: {
          firstRunEmpty: supportedState('Zero commits recorded yet; 1 link back to active cockpit'),
          loading: supportedState('Skeleton rows with zero CLS'),
          partialStale: supportedState('Local ledger revision displayed with SHA-256 digest'),
          userError: supportedState('Inline note length guidance while retaining typed review', 'user-fixable'),
          systemError: supportedState('Export write retry button while keeping session ledger intact', 'retryable'),
          offline: supportedState('Offline export writes local .cff archive with SHA-256 receipt'),
          authPermission: { kind: 'na', reason: 'Local storage export uses system document picker without login' },
          extremeContent: supportedState('10,000+ fact rows paginated/virtualized; Tamil notes wrap at 1.65 line-height')
        }
      }
    ],
    a2ui: {
      catalog: {
        catalogId: 'urn:canonflow:a2ui:specimen:1',
        protocolVersion: '1.0',
        components: [
          { name: 'Card', interactive: false, requiresAccessibleLabel: false, minTargetPx: 0, allowsRawHtmlOrScript: false },
          { name: 'Column', interactive: false, requiresAccessibleLabel: false, minTargetPx: 0, allowsRawHtmlOrScript: false },
          { name: 'Text', interactive: false, requiresAccessibleLabel: false, minTargetPx: 0, allowsRawHtmlOrScript: false },
          { name: 'Button', interactive: true, requiresAccessibleLabel: true, minTargetPx: 48, allowsRawHtmlOrScript: false }
        ]
      },
      streams: []
    },
    waivers: []
  };

  const a2uiStreamMessages = [
    {
      version: '1.0',
      createSurface: {
        surfaceId: 'specimen-brief',
        catalogId: 'urn:canonflow:a2ui:specimen:1',
        rootId: 'root'
      }
    },
    {
      version: '1.0',
      updateComponents: {
        surfaceId: 'specimen-brief',
        components: [
          { id: 'root', component: 'Card', child: 'col' },
          { id: 'col', component: 'Column', children: ['headline', 'cta'] },
          { id: 'headline', component: 'Text', text: { '@path': '/headline' } },
          {
            id: 'cta',
            component: 'Button',
            accessibleLabel: 'Open active session · செயلسமர்வு',
            variant: 'primary',
            label: { '@path': '/ctaLabel' }
          }
        ]
      }
    },
    {
      version: '1.0',
      updateDataModel: {
        surfaceId: 'specimen-brief',
        path: '/',
        value: {
          headline: 'Session Ready · தயார்',
          ctaLabel: 'Start Session'
        }
      }
    }
  ];

  const composeSample = `
package dev.specimen.app
import androidx.compose.material3.NavigationRail
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.sp

fun ScreenShell(screenWidthDp: Int) {
  val tab = rememberSaveable { "cockpit" }
  val titleSize = 18.sp
  if (screenWidthDp >= 600) { /* NavigationRail + two-pane tablet */ }
  val modifier = Modifier.semantics { contentDescription = "Cockpit tab" }
}
`;

  const webHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Specimen</title>
  <link rel="stylesheet" href="./styles.css">
</head>
<body>
  <a class="skip-link" href="#main">Skip to main content</a>
  <main id="main"><h1>Specimen</h1></main>
  <script src="./app.js"></script>
</body>
</html>`;

  const webCss = `
:root { --surface: #1E293B; --text: #F1F5F9; }
body { line-height: 1.65; scroll-padding-bottom: 72px; }
:focus-visible { outline: 2px solid #5EEAD4; outline-offset: 2px; }
@media (min-width: 600px) { .shell { display: grid; grid-template-columns: 88px 1fr; } }
@media (min-width: 1024px) { .workspace { display: grid; grid-template-columns: 1fr 1fr; } }
@media (prefers-reduced-motion: reduce) { * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }
@media (forced-colors: active) { .card, button { border: 1px solid CanvasText; } }
`;

  const webJs = `
const saved = localStorage.getItem('specimen.session');
if (!saved) { localStorage.setItem('specimen.session', JSON.stringify({ tab: 'cockpit' })); }
`;

  writeFileSync(join(dir, '.uxassay.json'), canonicalJson(policy), 'utf8');
  for (const sub of ['ux', 'app', 'web', 'a2ui']) {
    mkDirHelper(join(dir, sub));
  }
  writeFileSync(join(dir, 'ux', 'ux-contract.json'), canonicalJson(contract), 'utf8');
  writeFileSync(join(dir, 'app', 'ScreenShell.kt'), composeSample, 'utf8');
  writeFileSync(join(dir, 'web', 'index.html'), webHtml, 'utf8');
  writeFileSync(join(dir, 'web', 'styles.css'), webCss, 'utf8');
  writeFileSync(join(dir, 'web', 'app.js'), webJs, 'utf8');
  writeFileSync(join(dir, 'a2ui', 'brief.a2ui.json'), canonicalJson(a2uiStreamMessages), 'utf8');
};

const mkDirHelper = (target: string): void => {
  mkdirSync(target, { recursive: true });
};

test('CLI catalog, explain, and doctor enforce 6-verb contract', () => {
  const cat = invokeCli(['catalog', '--json']);
  assert.equal(cat.exitCode, 0);
  assert.match(cat.output, /UXA-FLOW-001/);
  assert.match(cat.output, /UXA-A2UI-002/);

  const exp = invokeCli(['explain', 'UXA-TOK-002']);
  assert.equal(exp.exitCode, 0);
  assert.match(exp.output, /Tamil/);

  const unknownExp = invokeCli(['explain', 'UXA-NOPE']);
  assert.equal(unknownExp.exitCode, 64);

  const dir = mkdtempSync(join(tmpdir(), 'ux-assay-doc-'));
  try {
    makeCompliantProject(dir, true);
    const doc = invokeCli(['doctor', dir]);
    assert.equal(doc.exitCode, 0);
    assert.match(doc.output, /READY/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scan returns Inconclusive (2) when required commands are NotRun, while verify returns Pass (0)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ux-assay-pass-'));
  try {
    makeCompliantProject(dir, true);

    const scanRes = invokeCli(['scan', dir, '--json']);
    assert.equal(scanRes.exitCode, 2);
    assert.match(scanRes.output, /"verdict": "Inconclusive"/);
    assert.match(scanRes.output, /required-command-not-run:self-check/);

    const verifyRes = invokeCli(['verify', dir, '--json']);
    assert.equal(verifyRes.exitCode, 0);
    assert.match(verifyRes.output, /"verdict": "Pass"/);
    assert.match(verifyRes.output, /"authoritative": true/);

    const receiptPath = join(dir, '.ux-assay', 'receipt.json');
    const checkReceipt = invokeCli(['verify-receipt', receiptPath]);
    assert.equal(checkReceipt.exitCode, 0);
    assert.match(checkReceipt.output, /VALID/);

    // Tamper receipt verdict and verify total-reducer catches it as ToolFailure (3)
    const tampered = readFileSync(receiptPath, 'utf8').replace(
      '"authoritative": true',
      '"authoritative": false'
    );
    const tamperedPath = join(dir, 'tampered-receipt.json');
    writeFileSync(tamperedPath, tampered, 'utf8');
    const badCheck = invokeCli(['verify-receipt', tamperedPath]);
    assert.equal(badCheck.exitCode, 3);
    assert.match(badCheck.output, /Total-reducer receipt validation failed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Gate B Preservation Law: blocking Fail (1) is never downgraded to Inconclusive (2) in scan mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ux-assay-gateb-'));
  try {
    makeCompliantProject(dir, true);
    // Inject external Google Fonts link + low-contrast token + orphan A2UI path into web HTML
    writeFileSync(
      join(dir, 'web', 'index.html'),
      `<!DOCTYPE html><html><head><link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet"></head><body><div>No main</div></body></html>`,
      'utf8'
    );

    const scanRes = invokeCli(['scan', dir, '--json']);
    assert.equal(scanRes.exitCode, 1);
    assert.match(scanRes.output, /"verdict": "Fail"/);
    assert.match(scanRes.output, /"authoritative": false/);
    assert.match(scanRes.output, /UXA-SRC-001/);
    assert.match(scanRes.output, /required-command-not-run:self-check/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('assess enforces SHA-256 UI-closure freshness on human empirical signoffs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ux-assay-assess-'));
  try {
    makeCompliantProject(dir, false, true);

    // Without empirical attestations -> Inconclusive (exit 2)
    const missingAssess = invokeCli(['assess', dir, '--json']);
    assert.equal(missingAssess.exitCode, 2);
    assert.match(missingAssess.output, /missing-empirical-attestation:talkback-happy-path/);

    // Read uiClosureSha256 from receipt and bind valid empirical attestations
    const receiptRaw: unknown = JSON.parse(
      readFileSync(join(dir, '.ux-assay', 'receipt.json'), 'utf8')
    );
    let uiClosure = '';
    if (typeof receiptRaw === 'object' && receiptRaw !== null) {
      for (const [k, v] of Object.entries(receiptRaw)) {
        if (k === 'scope' && typeof v === 'object' && v !== null) {
          for (const [sk, sv] of Object.entries(v)) {
            if (sk === 'uiClosureSha256' && typeof sv === 'string') {
              uiClosure = sv;
            }
          }
        }
      }
    }
    assert.equal(uiClosure.length, 64);

    const attestations = [
      {
        kind: 'keyboard-happy-path',
        uiClosureSha256: uiClosure,
        reviewer: 'Arun',
        recordedAt: '2026-12-10',
        passed: true,
        seqScore: null,
        taskSuccessRate: null,
        offlineDataLossCount: 0
      },
      {
        kind: 'talkback-happy-path',
        uiClosureSha256: uiClosure,
        reviewer: 'Arun',
        recordedAt: '2026-12-10',
        passed: true,
        seqScore: null,
        taskSuccessRate: null,
        offlineDataLossCount: 0
      },
      {
        kind: 'seq-study',
        uiClosureSha256: uiClosure,
        reviewer: 'Arun',
        recordedAt: '2026-12-10',
        passed: true,
        seqScore: 6.1,
        taskSuccessRate: 1.0,
        offlineDataLossCount: 0
      }
    ];
    writeFileSync(
      join(dir, 'ux', 'empirical-attestations.json'),
      canonicalJson(attestations),
      'utf8'
    );

    const passAssess = invokeCli(['assess', dir, '--json']);
    assert.equal(passAssess.exitCode, 0);
    assert.match(passAssess.output, /"verdict": "Pass"/);
    assert.match(passAssess.output, /"authoritative": true/);

    // Now edit CSS by 1 rule -> empirical signoffs automatically become STALE -> Inconclusive (2)!
    writeFileSync(
      join(dir, 'web', 'styles.css'),
      `${readFileSync(join(dir, 'web', 'styles.css'), 'utf8')}\n.extra { padding: 4px; }\n`,
      'utf8'
    );
    const staleAssess = invokeCli(['assess', dir, '--json']);
    assert.equal(staleAssess.exitCode, 2);
    assert.match(staleAssess.output, /stale-empirical-attestation:talkback-happy-path:ui-closure-mismatch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Detects statechart, token contrast, Tamil line-height, A2UI DAG, and tablet layout defects', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ux-assay-defects-'));
  try {
    makeCompliantProject(dir, false);
    // Corrupt A2UI stream with unbound @path & orphan node, plus corrupt Compose without rememberSaveable
    const brokenA2ui = [
      {
        version: '1.0',
        createSurface: {
          surfaceId: 'bad-surface',
          catalogId: 'urn:canonflow:a2ui:specimen:1',
          rootId: 'root'
        }
      },
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 'bad-surface',
          components: [
            { id: 'root', component: 'Card', child: 'btn1' },
            { id: 'btn1', component: 'Button', variant: 'primary', label: { '@path': '/missingPath' } },
            { id: 'orphan', component: 'Text', text: 'Unconnected' }
          ]
        }
      },
      {
        version: '1.0',
        updateDataModel: { surfaceId: 'bad-surface', path: '/', value: { ok: true } }
      }
    ];
    writeFileSync(join(dir, 'a2ui', 'brief.a2ui.json'), canonicalJson(brokenA2ui), 'utf8');
    writeFileSync(
      join(dir, 'app', 'ScreenShell.kt'),
      'package dev.bad\nfun PhoneOnly() { val x = 1 }\n',
      'utf8'
    );

    const res = invokeCli(['verify', dir]);
    assert.equal(res.exitCode, 1);
    assert.match(res.output, /UXA-A2UI-002/);
    assert.match(res.output, /UXA-SRC-002/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const withProject = (check: (dir: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'ux-assay-gate-'));
  try {
    makeCompliantProject(dir, true);
    check(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

const readDecoded = <T>(path: string, decode: (raw: unknown) => Result<T>): T => {
  const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
  const result = decode(raw);
  if (result.kind === 'err') assert.fail(result.error);
  return result.value;
};
const readReceipt = (dir: string) =>
  readDecoded(join(dir, '.ux-assay', 'receipt.json'), decodeUxReceiptJson);

const changePolicy = (dir: string, fields: Readonly<Record<string, unknown>>): void => {
  const path = join(dir, '.uxassay.json');
  writeFileSync(path, canonicalJson({ ...readDecoded(path, decodeUxPolicyJson), ...fields }));
};

const editFixture = (file: string, before: string, after: string, marker = ''): void => {
  const original = readFileSync(file, 'utf8');
  const start = original.indexOf(marker);
  assert.ok(start >= 0 && original.includes(before, start), before);
  writeFileSync(file, original.slice(0, start) + original.slice(start).replace(before, after));
};

test('verify-receipt rejects inconsistent evidence even if the verdict header is unchanged', () => {
  withProject((dir) => {
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    const r = readReceipt(dir);
    const { policySnapshot, scope } = r;
    const digest = '0'.repeat(64);
    const cases = {
      producer: { producer: { ...r.producer, name: 'another-tool' } },
      version: { producer: { ...r.producer, version: '9.9.9' } },
      policy: { policySnapshot: { ...policySnapshot, policySha256: digest } },
      closure: { scope: { ...scope, uiClosureSha256: digest } },
      contract: { scope: { ...scope, contractSha256: digest } },
      deletedFile: { scope: { ...scope, files: scope.files.slice(1) } },
      commands: { commands: [] },
      argv: { commands: r.commands.map((c) => ({ ...c, argv: ['other'] })) },
      exit: { commands: r.commands.map((c) => ({ ...c, exitCode: 1 })) },
      output: { commands: r.commands.map((c) => ({ ...c, outputSha256: null })) },
      outcomes: { ruleOutcomes: [] },
      duplicate: { ruleOutcomes: [...r.ruleOutcomes, ...r.ruleOutcomes.slice(0, 1)] },
      failure: { ruleOutcomes: r.ruleOutcomes.map((o) => ({ ...o, outcome: 'failed' })) }
    };
    const path = join(dir, 'edited.json');
    const accepted = Object.entries(cases).filter(([, edit]) => {
      writeFileSync(path, canonicalJson({ ...r, ...edit }));
      return invokeCli(['verify-receipt', path, '--json']).exitCode !== 3;
    });
    assert.deepEqual(accepted.map(([name]) => name), []);
  });
});

test('a valid failing receipt replays, a changed finding or deleted failure does not', () => {
  withProject((dir) => {
    writeFileSync(join(dir, 'app', 'ScreenShell.kt'), '');
    assert.equal(invokeCli(['scan', dir]).exitCode, 1);
    const r = readReceipt(dir);
    assert.ok(r.findings.length > 0);
    const path = join(dir, 'failure.json');
    writeFileSync(path, canonicalJson(r));
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 0);
    writeFileSync(path, canonicalJson({ ...r, findings: r.findings.map((f) => ({ ...f, observed: 'changed' })) }));
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 3);
    writeFileSync(path, canonicalJson({ ...r, findings: [], verdict: 'Inconclusive', reasons: r.missingEvidence }));
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 3);
  });
});

test('verify rechecks matching file membership and retains simultaneous command failure', () => {
  for (const exit of [0, 1]) {
    withProject((dir) => {
      const code = "require('node:fs').copyFileSync('a2ui/brief.a2ui.json', 'a2ui/new.a2ui.json');process.exit(" + String(exit) + ")";
      changePolicy(dir, { requiredCommands: [{ id: 'generate', argv: [process.execPath, '-e', code] }] });
      const result = invokeCli(['verify', dir]);
      assert.equal(result.exitCode, exit === 0 ? 2 : 1);
      const r = readReceipt(dir);
      assert.equal(r.authoritative, false);
      assert.equal(r.scope.inputsMutatedDuringVerify, true);
      assert.ok(r.missingEvidence.includes('input-mutated-during-verify'));
      assert.equal(r.commands.at(0)?.exitCode, exit);
    });
  }
});

test('unmatched patterns within a populated category cannot silently pass', () => {
  withProject((dir) => {
    changePolicy(dir, { a2uiGlobs: ['a2ui/*.json', 'other/*.json'] });
    assert.equal(invokeCli(['verify', dir]).exitCode, 2);
    assert.match(readReceipt(dir).missingEvidence.join(' '), /other\/\*\.json/);
  });
});

test('signoff configuration rejects an empty requirement and ambiguous command identities', () => {
  withProject((dir) => {
    changePolicy(dir, { requireEmpiricalReleaseSignoff: true, requiredEmpiricalKinds: [] });
    assert.equal(invokeCli(['assess', dir]).exitCode, 3);
    makeCompliantProject(dir, true);
    const cmd = { id: 'repeat', argv: [process.execPath, '--version'] };
    changePolicy(dir, { requiredCommands: [cmd, cmd] });
    assert.equal(invokeCli(['scan', dir]).exitCode, 3);
  });
});

test('SEQ signoff needs both measurements, preserves failures and ignores record order', () => {
  withProject((dir) => {
    changePolicy(dir, {
      requiredCommands: [], requireEmpiricalReleaseSignoff: true, requiredEmpiricalKinds: ['seq-study']
    });
    assert.equal(invokeCli(['assess', dir]).exitCode, 2);
    const study = {
      kind: 'seq-study', uiClosureSha256: readReceipt(dir).scope.uiClosureSha256,
      reviewer: 'Reviewer', recordedAt: '2026-12-10', passed: true,
      seqScore: 5.5, taskSuccessRate: 0.9, offlineDataLossCount: 0
    };
    const assess = (records: readonly unknown[]) => {
      writeFileSync(join(dir, 'ux', 'empirical-attestations.json'), canonicalJson(records));
      return invokeCli(['assess', dir, '--json']);
    };
    assert.equal(assess([study]).exitCode, 0);
    for (const missing of [{ seqScore: null }, { taskSuccessRate: null }]) {
      const incomplete = assess([{ ...study, ...missing }]);
      assert.equal(incomplete.exitCode, 2);
      assert.match(incomplete.output, /missing-seq-measurements/);
    }
    const failed = { ...study, seqScore: 5, taskSuccessRate: null };
    for (const records of [[study, failed], [failed, study]]) {
      const result = assess(records);
      assert.equal(result.exitCode, 1);
      assert.match(result.output, /missing-seq-measurements/);
      assert.match(result.output, /seq-threshold-below-floor/);
      assert.match(result.output, /"authoritative": false/);
    }
    for (const invalid of [{ reviewer: ' ' }, { taskSuccessRate: 90 }, { seqScore: 8 }, { offlineDataLossCount: -1 }]) {
      assert.equal(assess([{ ...study, ...invalid }]).exitCode, 3);
    }
  });
});

test('a valid transition cannot mask a second dangling transition', () => {
  withProject((dir) => {
    editFixture(join(dir, 'ux', 'ux-contract.json'), '"target": "offline_degraded"', '"target": "missing"');
    const result = invokeCli(['verify', dir]);
    assert.equal(result.exitCode, 1);
    assert.ok(readReceipt(dir).findings.some((f) => f.ruleId === 'UXA-FLOW-001' && f.message.includes('missing')));
  });
});

test('an error and a retry can trap the user despite a reachable terminal on another branch', () => {
  withProject((dir) => {
    const contract = join(dir, 'ux', 'ux-contract.json');
    const retry = {
      id: 'retry', kind: 'sync', screenId: 'cockpit', resumable: true,
      transitions: [{ event: 'failed', target: 'offline_degraded', isUserTap: false, preservesDraft: true }]
    };
    editFixture(contract, '"states": [', '"states": [' + canonicalJson(retry) + ',');
    editFixture(contract, '"target": "cockpit_ready"', '"target": "retry"', '"event": "continue_local"');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    assert.ok(readReceipt(dir).findings.some((f) => f.ruleId === 'UXA-FLOW-003' && f.message.includes('retry')));
  });
});

test('A2UI rejects foreign updates, malformed components and mixed versions', () => {
  for (const { before, after, marker } of [
    { before: 'specimen-brief', after: 'different', marker: '"updateDataModel": {' },
    { before: '"components": [', after: '"components": [ {"component": 42},' },
    { before: '"version": "1.0"', after: '"version": "0.9"' }
  ]) {
    withProject((dir) => {
      const file = join(dir, 'a2ui', 'brief.a2ui.json');
      editFixture(file, before, after, marker);
      assert.equal(invokeCli(['verify', dir]).exitCode, 3);
    });
  }
});

test('outputs cannot overwrite inputs or each other and a rejected pair publishes neither file', () => {
  withProject((dir) => {
    const policy = join(dir, '.uxassay.json');
    const contract = join(dir, 'ux', 'ux-contract.json');
    const before = [policy, contract].map((path) => readFileSync(path, 'utf8'));
    const sarif = join(dir, 'result.sarif');
    for (const path of [contract, policy, sarif, join(dir, 'a2ui', 'new.a2ui.json')]) {
      const result = invokeCli(['scan', dir, '--sarif', sarif, '--json', path]);
      assert.equal(result.exitCode, 3);
      assert.match(result.output, /ToolFailure/);
      assert.equal(existsSync(sarif), false);
    }
    assert.deepEqual([policy, contract].map((path) => readFileSync(path, 'utf8')), before);
    assert.equal(invokeCli(['assess', dir, '--json', join(dir, '.ux-assay', 'receipt.json')]).exitCode, 3);
  });
});

test('explicit report destinations can be external and reject redirected directories', () => {
  withProject((dir) => {
    const other = mkdtempSync(join(tmpdir(), 'ux-other-'));
    try {
      const external = join(other, 'out.json');
      assert.equal(invokeCli(['scan', dir, '--json', external]).exitCode, 2);
      assert.equal(readDecoded(external, decodeUxReceiptJson).verdict, 'Inconclusive');
      assert.ok(!existsSync(join(dir, '.ux-assay')));
      rmSync(external);
      symlinkSync(other, join(dir, '.ux-assay'), 'dir');
      assert.equal(invokeCli(['scan', dir]).exitCode, 3);
      assert.deepEqual(readdirSync(other), []);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

test('A2UI replacement updates remove stale data bindings and superseded components', () => {
  withProject((dir) => {
    const file = join(dir, 'a2ui', 'brief.a2ui.json');
    const stream: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(stream)) assert.fail('Expected a message array');
    const surfaceId = 'specimen-brief';
    const replace = { version: '1.0', updateDataModel: { surfaceId, path: '/', value: { headline: 'Updated' } } };
    writeFileSync(file, canonicalJson([...stream, replace]));
    assert.equal(invokeCli(['scan', dir]).exitCode, 1);
    assert.ok(readReceipt(dir).findings.some((f) => f.observed.includes('/ctaLabel')));
    const update = {
      version: '1.0',
      updateComponents: { surfaceId, components: [{ id: 'cta', component: 'Button', label: 'Go' }] }
    };
    writeFileSync(file, canonicalJson([...stream, replace, update]));
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
  });
});

test('empty contrast evidence and absent A2UI streams cannot count as passed checks', () => {
  withProject((dir) => {
    const contract = join(dir, 'ux', 'ux-contract.json');
    editFixture(contract, '"pairs": [', '"pairs": [], "unusedPairs": [');
    changePolicy(dir, { a2uiGlobs: [] });
    assert.equal(invokeCli(['verify', dir]).exitCode, 2);
    const r = readReceipt(dir);
    assert.ok(r.missingEvidence.includes('untested:UXA-TOK-001'));
    assert.equal(r.ruleOutcomes.find((o) => o.ruleId === 'UXA-A2UI-002')?.outcome, 'inapplicable');
    assert.equal(invokeCli(['verify-receipt', join(dir, '.ux-assay', 'receipt.json')]).exitCode, 0);
  });
});

test('waiving the only blocker cannot authorize a clean release or hide expired evidence', () => {
  withProject((dir) => {
    const file = join(dir, 'ux', 'ux-contract.json');
    editFixture(file, '"reducedMotionFallback": true', '"reducedMotionFallback": false');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    const blocker = readReceipt(dir).findings.find((f) => f.severity === 'error');
    if (!blocker) assert.fail('Expected a motion finding');
    const waiver = {
      ruleId: blocker.ruleId, fingerprint: blocker.fingerprint,
      reason: 'Pending motion review', approver: 'Reviewer', expires: '2027-01-01'
    };
    editFixture(file, '"waivers": []', '"waivers": ' + canonicalJson([waiver]));
    assert.equal(invokeCli(['verify', dir]).exitCode, 2);
    assert.equal(readReceipt(dir).authoritative, false);
    const waived = readReceipt(dir);
    assert.equal(waived.ruleOutcomes.find((r) => r.ruleId === blocker.ruleId)?.outcome, 'cantTell');
    const report = join(dir, '.ux-assay', 'receipt.json');
    assert.equal(invokeCli(['verify-receipt', report]).exitCode, 0);
    editFixture(report, waiver.expires, '2020-01-01');
    assert.equal(invokeCli(['verify-receipt', report]).exitCode, 3);
    editFixture(file, waiver.expires, '2020-01-01');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
  });
});

test('retained command results distinguish executable errors from an unsuccessful test', () => {
  withProject((dir) => {
    changePolicy(dir, { requiredCommands: [
      { id: 'failed', argv: [process.execPath, '-e', 'process.exit(1)'] },
      { id: 'absent', argv: [join(dir, 'missing-command')] }
    ] });
    assert.equal(invokeCli(['verify', dir]).exitCode, 3);
    const r = readReceipt(dir);
    assert.deepEqual(r.commands.map((c) => c.status), ['failed', 'tool-failure']);
    assert.equal(r.authoritative, false);
    assert.equal(invokeCli(['verify-receipt', join(dir, '.ux-assay', 'receipt.json')]).exitCode, 0);
  });
});

test('journey gates bind cases to a UI and reject false success, stale and partial output', () => {
  withProject((dir) => {
    const script = join(dir, 'journeys.cjs');
    changePolicy(dir, {
      requiredCommands: [{
        id: 'journeys', argv: [process.execPath, 'journeys.cjs'],
        journeys: { runner: 'journeys.cjs', cases: ['focus', 'recover'] }
      }]
    });
    const check = (statuses: readonly string[], stale = false) => {
      const cases = statuses.map((status, i) => ({
        id: i === 0 ? 'focus' : 'recover', status, detail: 'Synthetic regression fixture'
      }));
      writeFileSync(script, [
        "const runnerSha256 = require('node:crypto').createHash('sha256').update(require('node:fs').readFileSync(__filename)).digest('hex')",
        "const uiClosureSha256 = " + (stale ? "'0'.repeat(64)" : 'process.env.UXASSAY_UI_SHA256'),
        "console.log(JSON.stringify({schemaVersion:'ux-journeys/1.0',producer:'fixture',runnerSha256,uiClosureSha256,cases:" + JSON.stringify(cases) + '}))'
      ].join('\n'));
      return invokeCli(['verify', dir, '--json']);
    };
    assert.equal(check(['passed', 'failed']).exitCode, 1);
    assert.equal(check(['passed']).exitCode, 2);
    assert.equal(check(['passed', 'skipped']).exitCode, 2);
    assert.equal(check(['failed', 'skipped']).exitCode, 1);
    assert.equal(readReceipt(dir).authoritative, false);
    assert.equal(check(['passed', 'passed'], true).exitCode, 2);
    assert.equal(check(['passed', 'passed', 'passed']).exitCode, 3);
    assert.equal(check(['passed', 'passed']).exitCode, 0);
    const path = join(dir, '.ux-assay', 'receipt.json');
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 0);
    editFixture(path, 'Synthetic regression fixture', 'Changed observation');
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 3);
    writeFileSync(script, 'process.exit(0)');
    assert.equal(invokeCli(['verify', dir]).exitCode, 3);
  });
});

test('release studies require unique participants and consistent task measurements', () => {
  withProject((dir) => {
    changePolicy(dir, {
      requiredCommands: [], requireEmpiricalReleaseSignoff: true, requiredEmpiricalKinds: ['seq-study'],
      minimumStudyParticipants: 5
    });
    assert.equal(invokeCli(['assess', dir]).exitCode, 2);
    const record = {
      kind: 'seq-study', uiClosureSha256: readReceipt(dir).scope.uiClosureSha256,
      reviewer: 'Fixture', recordedAt: '2026-12-10', passed: true, seqScore: 6,
      taskSuccessRate: 1, offlineDataLossCount: 0
    };
    const samples = Array.from({ length: 5 }, (_, i) => ({ participant: String(i), score: 6, completed: true }));
    const assess = (fields: Readonly<Record<string, unknown>>) => {
      writeFileSync(join(dir, 'ux', 'empirical-attestations.json'), canonicalJson([{ ...record, ...fields }]));
      return invokeCli(['assess', dir, '--json']);
    };
    assert.equal(assess({}).exitCode, 2);
    assert.equal(assess({ samples: samples.slice(0, 4) }).exitCode, 2);
    assert.equal(assess({ samples: [...samples, ...samples] }).exitCode, 3);
    assert.equal(assess({ samples, seqScore: 7 }).exitCode, 3);
    assert.equal(assess({ samples }).exitCode, 0);
    const seven = [7, 7, 7, 6, 6, 6, 6].map((score, i) => ({ participant: String(i), score, completed: true }));
    const rounded = assess({ samples: seven, seqScore: 6.43 });
    assert.equal(rounded.exitCode, 0);
    assert.ok(rounded.output.includes(String(45 / 7)));
    const below = Array.from({ length: 199 }, (_, i) => ({ participant: String(i), score: i < 99 ? 6 : 5, completed: true }));
    assert.equal(assess({ samples: below, seqScore: 5.5 }).exitCode, 1);
    const incomplete = samples.map((s, i) => ({ ...s, completed: i !== 0 }));
    assert.equal(assess({ samples: incomplete, taskSuccessRate: 0.8 }).exitCode, 1);
  });
});

test('A2UI rejects a transient cycle even when a later update repairs the final graph', () => {
  withProject((dir) => {
    const file = join(dir, 'a2ui', 'brief.a2ui.json');
    const stream: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(stream)) assert.fail('Expected a message array');
    const frame = (child: string) => ({
      version: '1.0',
      updateComponents: { surfaceId: 'specimen-brief', components: [{ id: 'root', component: 'Card', child }] }
    });
    writeFileSync(file, canonicalJson([...stream, frame('root'), frame('col')]));
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    assert.ok(readReceipt(dir).findings.some((f) => f.ruleId === 'UXA-A2UI-002' && f.message.includes('frame')));
  });
});

test('all 512 three-node histories distinguish valid prefix graphs from repaired invalid ones', () => {
  withProject((dir) => {
    const contract = readDecoded(join(dir, 'ux', 'ux-contract.json'), decodeUxContractJson);
    const surfaceId = 'finite-model';
    const ids = ['root', 'a', 'b'];
    const create = {
      version: '1.0',
      createSurface: { surfaceId, rootId: 'root', catalogId: contract.a2ui.catalog.catalogId }
    };
    const batch = (mask: number) => ({
      version: '1.0', updateComponents: {
        surfaceId, components: ids.map((id, i) => ({
          id, component: 'Column',
          children: ids.filter((_, j) => (mask & (1 << (3 * i + j))) !== 0)
        }))
      }
    });
    let valid = 0;
    for (let mask = 0; mask < 512; mask++) {
      // Independent oracle: enumerate simple paths of length one or two,
      // plus every possible cycle (self-loop, reciprocal pair or triangle).
      const edge = (i: number, j: number) => Boolean(mask & (1 << (3 * i + j)));
      const rooted = (edge(0, 1) || (edge(0, 2) && edge(2, 1))) &&
        (edge(0, 2) || (edge(0, 1) && edge(1, 2)));
      const cyclic = [0, 1, 2].some((i) =>
        edge(i, i) || [0, 1, 2].some((j) => edge(i, j) && edge(j, i))) ||
        (edge(0, 1) && edge(1, 2) && edge(2, 0)) || (edge(0, 2) && edge(2, 1) && edge(1, 0));
      const accepted = rooted && !cyclic;
      if (accepted) valid++;
      const decoded = decodeA2uiProtocolMessages([create, batch(mask), batch(6)], 'finite');
      if (decoded.kind === 'err') assert.fail(decoded.error);
      const updated = { ...contract, a2ui: { ...contract.a2ui, streams: [decoded.value] } };
      const result = analyzeUxScope(updated, 'fixture.json', [], sha256);
      const errors = result.findings.filter((f) => f.ruleId === 'UXA-A2UI-002');
      assert.equal(errors.length === 0, accepted, 'first frame mask ' + String(mask));
    }
    assert.equal(valid, 5);
  });
});

test('assessment validation recomputes release status without rerunning commands', () => {
  withProject((dir) => {
    makeCompliantProject(dir, false, true);
    assert.equal(invokeCli(['assess', dir]).exitCode, 2);
    const path = join(dir, '.ux-assay', 'assessment.json');
    const result = invokeCli(['verify-assessment', path, '--json']);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /"verdict": "Inconclusive"/);
    editFixture(path, '"authoritative": false', '"authoritative": true');
    assert.equal(invokeCli(['verify-assessment', path]).exitCode, 3);
  });
});

test('offline authentication requires both pinned public key and a signature over the exact file', () => {
  withProject((dir) => {
    assert.equal(invokeCli(['assess', dir]).exitCode, 0);
    const keys = generateKeyPairSync('ed25519');
    const publicKey = join(dir, 'reviewer.pem');
    const signature = join(dir, 'detached.sig');
    writeFileSync(publicKey, keys.publicKey.export({ type: 'spki', format: 'pem' }));
    for (const kind of ['receipt', 'assessment']) {
      const file = join(dir, '.ux-assay', kind + '.json');
      const bytes = readFileSync(file);
      const base = ['verify-' + kind, file, '--json'];
      const authenticated = [...base, '--public-key', publicKey, '--signature', signature];
      writeFileSync(signature, sign(null, bytes, keys.privateKey));
      const result = invokeCli(authenticated);
      assert.equal(result.exitCode, 0);
      assert.match(result.output, /"signatureVerified": true/);
      assert.equal(invokeCli([...base, '--public-key', publicKey]).exitCode, 64);
      writeFileSync(signature, sign(null, bytes, generateKeyPairSync('ed25519').privateKey));
      assert.equal(invokeCli(authenticated).exitCode, 3);
      writeFileSync(signature, sign(null, bytes, keys.privateKey));
      writeFileSync(file, bytes.toString('utf8') + '\n');
      assert.equal(invokeCli(authenticated).exitCode, 3);
      assert.equal(invokeCli(base).exitCode, 0);
    }
  });
});

test('reports cannot replace a journey runner or the default human records, even under ignored paths', () => {
  withProject((dir) => {
    mkdirSync(join(dir, 'dist'));
    const runner = 'dist/run.cjs';
    const path = join(dir, runner);
    writeFileSync(path, 'process.exit(0)');
    changePolicy(dir, { requiredCommands: [{
      id: 'browser', argv: [process.execPath, runner], journeys: { runner, cases: ['focus'] }
    }] });
    assert.equal(invokeCli(['scan', dir, '--json', path]).exitCode, 3);
    assert.equal(readFileSync(path, 'utf8'), 'process.exit(0)');
    const records = join(dir, 'ux', 'empirical-attestations.json');
    writeFileSync(records, '[]');
    assert.equal(invokeCli(['assess', dir, '--attestations', join(dir, 'other.json'), '--json', records]).exitCode, 3);
    assert.equal(readFileSync(records, 'utf8'), '[]');
  });
});

test('a command cannot supply its own human review or delete a recorded failure', () => {
  withProject((dir) => {
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    const attestation = [{
      kind: 'keyboard-happy-path', uiClosureSha256: readReceipt(dir).scope.uiClosureSha256,
      reviewer: 'Fixture', recordedAt: '2026-12-10', passed: true, offlineDataLossCount: 0
    }];
    const file = 'ux/empirical-attestations.json';
    const change = "require('node:fs').writeFileSync('" + file + "'," + JSON.stringify(canonicalJson(attestation)) + ")";
    changePolicy(dir, {
      requireEmpiricalReleaseSignoff: true, requiredEmpiricalKinds: ['keyboard-happy-path'],
      requiredCommands: [{ id: 'replace', argv: [process.execPath, '-e', change] }]
    });
    const missing = invokeCli(['assess', dir]);
    assert.equal(missing.exitCode, 2);
    assert.match(missing.output, /missing-empirical-attestation:keyboard-happy-path/);
    writeFileSync(join(dir, file), canonicalJson(attestation.map((a) => ({ ...a, passed: false }))));
    const failed = invokeCli(['assess', dir]);
    assert.equal(failed.exitCode, 1);
    assert.match(failed.output, /failed-empirical-attestation:keyboard-happy-path/);
    assert.equal(readReceipt(dir).authoritative, false);
    assert.equal(invokeCli(['verify-assessment', join(dir, '.ux-assay', 'assessment.json')]).exitCode, 0);
  });
});

test('checking every command boundary detects drift even when a later command would restore the source', () => {
  for (const exit of [0, 1]) {
    withProject((dir) => {
      const file = 'web/app.js';
      const original = readFileSync(join(dir, file), 'utf8');
      const replace = (text: string) =>
        "require('node:fs').writeFileSync('" + file + "'," + JSON.stringify(text) + ')';
      changePolicy(dir, { requiredCommands: [
        { id: 'edit', argv: [process.execPath, '-e', replace('changed') + ';process.exit(' + String(exit) + ')'] },
        { id: 'restore', argv: [process.execPath, '-e', replace(original)] }
      ] });
      assert.equal(invokeCli(['verify', dir]).exitCode, exit === 0 ? 2 : 1);
      const receipt = readReceipt(dir);
      assert.equal(receipt.scope.inputsMutatedDuringVerify, true);
      assert.equal(receipt.authoritative, false);
      assert.equal(receipt.commands.at(1)?.status, 'not-run');
    });
  }
});

test('doctor detects absent tools and runners without launching policy commands', () => {
  withProject((dir) => {
    changePolicy(dir, { requiredCommands: [
      { id: 'marker', argv: [process.execPath, '-e', "require('node:fs').writeFileSync('ran','1')"] },
      { id: 'missing', argv: [join(dir, 'absent')] },
      { id: 'browser', argv: ['node', 'missing.cjs'], journeys: { runner: 'missing.cjs', cases: ['focus'] } }
    ] });
    const result = invokeCli(['doctor', dir, '--json']);
    assert.equal(result.exitCode, 2);
    assert.match(result.output, /missing-executable:missing/);
    assert.match(result.output, /missing-runner:browser/);
    assert.equal(existsSync(join(dir, 'ran')), false);
  });
});

test('CLI rejects unused options and surplus targets before running any policy', () => {
  withProject((dir) => {
    for (const argv of [
      ['verify', dir, 'second'], ['verify', dir, '--attestations', 'ignored'],
      ['assess', dir, '--sarif', 'ignored'], ['scan', dir, '--json', '--json'],
      ['doctor', dir, '--json', 'ignored'], ['catalog', dir], ['explain', 'UXA-FLOW-001', '--json']
    ]) assert.equal(invokeCli(argv).exitCode, 64, argv.join(' '));
    assert.equal(existsSync(join(dir, '.ux-assay')), false);
  });
});

test('release version and producer bytes agree across CLI, doctor and offline replay', () => {
  withProject((dir) => {
    const version = invokeCli(['--version']);
    assert.equal(version.exitCode, 0);
    assert.ok(readFileSync('package.json', 'utf8').includes('"version": "' + version.output.trim() + '"'));
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    const receipt = readReceipt(dir);
    assert.equal(receipt.producer.version, version.output.trim());
    const producer = canonicalJson(receipt.producer);
    assert.match(producer, /"buildSha256": "[0-9a-f]{64}"/);
    for (const argv of [['doctor', dir], ['catalog']]) {
      const result = invokeCli([...argv, '--json']);
      assert.ok(result.output.includes('"version": "' + receipt.producer.version + '"'));
      assert.equal(result.output.match(/"buildSha256": "[0-9a-f]{64}"/)?.at(0),
        producer.match(/"buildSha256": "[0-9a-f]{64}"/)?.at(0));
    }
    const path = join(dir, '.ux-assay', 'receipt.json');
    writeFileSync(path, canonicalJson({ ...receipt, candidateHead: 'invalid' }));
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 3);
    writeFileSync(path, canonicalJson({ ...receipt, producer: { ...receipt.producer, buildSha256: '0'.repeat(64) } }));
    assert.equal(invokeCli(['verify-receipt', path]).exitCode, 3);
  });
});

test('each admitted rule has a passing control and a blocking counterexample', () => {
  withProject((dir) => {
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    const controls = readReceipt(dir).ruleOutcomes.filter((r) => r.lifecycle === 'Admitted');
    assert.equal(controls.length, 21);
    assert.ok(controls.every((r) => r.outcome === 'passed'));
    const contract = join(dir, 'ux', 'ux-contract.json');
    editFixture(contract, '"reducedMotionFallback": true', '"reducedMotionFallback": false');
    editFixture(contract, '"household.servings"', '"other"', '"prefilledFieldIds": [\n');
    editFixture(join(dir, 'a2ui', 'brief.a2ui.json'), '"/headline"', '"/missing"');
    writeFileSync(join(dir, 'app', 'ScreenShell.kt'), 'package example');
    writeFileSync(join(dir, 'web', 'index.html'), '<title>No landmark</title>');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    const defects = readReceipt(dir).findings;
    const offender = join('examples', 'chat-console-offender');
    for (const file of ['.uxassay.json', 'ux-contract.json']) {
      writeFileSync(join(dir, file), readFileSync(join(offender, file)));
    }
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    const hits = new Set([...defects, ...readReceipt(dir).findings]
      .filter((f) => f.severity === 'error' && !f.waived).map((f) => f.ruleId));
    assert.deepEqual(hits, new Set(controls.map((r) => r.ruleId)));
  });
});

test('all 64 verdict triples respect precedence, associativity and the four distinct exit codes', () => {
  const order: readonly VerdictTag[] = ['Pass', 'Inconclusive', 'Fail', 'ToolFailure'];
  assert.deepEqual(order.map(exitCodeForVerdict), [0, 2, 1, 3]);
  for (const a of order) for (const b of order) for (const c of order) {
    const expected = order.at(Math.max(order.indexOf(a), order.indexOf(b), order.indexOf(c)));
    assert.equal(joinVerdictTag(joinVerdictTag(a, b), c), expected);
    assert.equal(joinVerdictTag(a, joinVerdictTag(b, c)), expected);
  }
});

test('a large receipt can order 12000 facts without recursion or mutating the input', () => {
  const input = Object.freeze(Array.from({ length: 12000 }, (_, i) => 11999 - i));
  const sorted = mergeSort(input, (a, b) => a - b);
  assert.equal(sorted.length, 12000);
  assert.ok(sorted.every((n, i) => i === n));
  assert.equal(input.at(0), 11999);
});

test('malformed counts, negative budgets and missing project identity cannot authorize a receipt', () => {
  withProject((dir) => {
    const text = readFileSync(join(dir, 'ux', 'ux-contract.json'), 'utf8');
    const edits = [
      ['"mobileBottomNavCount": 4', '"mobileBottomNavCount": -1'],
      ['"primaryActions": 1', '"primaryActions": -1'],
      ['"formFields": 2', '"formFields": 0.5'],
      ['"formFieldsMax": 5', '"formFieldsMax": -1'],
      ['"targetMinPx": 24', '"targetMinPx": 52'],
      ['"baselineDesignRevision": "0.1.0"', '"baselineDesignRevision": " "']
    ];
    for (const [before, after] of edits) {
      if (!before || !after || !text.includes(before)) assert.fail('Bad edit ' + String(before));
      const raw: unknown = JSON.parse(text.replace(before, after));
      assert.equal(decodeUxContractJson(raw).kind, 'err', after);
    }
  });
});

const original = readDecoded('ux/ux-contract.json', decodeUxContractJson);
const edge = (target: string, isUserTap = false) => ({ event: target, target, isUserTap, preservesDraft: true });
const state = (id: string, screenId: string | null, transitions: readonly FlowTransition[],
  terminal = false): FlowState => ({
  id, screenId, transitions, kind: terminal ? 'terminal' : 'sync', resumable: terminal,
  onFailure: null, timeoutMs: null
});
const findingsFor = (states: readonly FlowState[]) =>
  analyzeUxScope({ ...original, screens: ['a', 'b', 'c'].flatMap((id) =>
    original.screens.map((s) => ({ ...s, id, manualInputFieldIds: ['phone'], prefilledFieldIds: id === 'a' ? ['phone'] : [] }))),
    flows: [{ id: 'test', title: 'Flow', initial: 'start', firstValueState: 'end', states }] },
  'contract.json', [], sha256).findings.map((f) => f.ruleId);

test('the first-value budget admits a direct tap despite a cheaper detour to the same state', () => {
  const findings = findingsFor([state('start', 'a', [edge('detour'), edge('merge', true)]),
    state('detour', 'b', [edge('merge')]), state('merge', 'a', [edge('end')]), state('end', 'a', [], true)]);
  assert.ok(!findings.includes('UXA-FLOW-005'));
});

test('dense 111-state flow exhausts neither the call stack nor the path budget', () => {
  const nodes = Array.from({ length: 109 }, (_, i) => 'n' + String(i));
  const edges = nodes.map((id) => edge(id));
  assert.ok(!findingsFor([state('start', 'a', edges), ...nodes.map((id) => state(id, 'a', [...edges, edge('end', true)])),
    state('end', 'a', [], true)]).includes('UXA-FLOW-005'));
});

test('prefilled data cannot require a second entry and mutually exclusive branches are independent', () => {
  assert.ok(findingsFor([state('start', 'a', [edge('end')]), state('end', 'b', [], true)]).includes('UXA-LOAD-003'));
  assert.ok(!findingsFor([state('start', null, [edge('left'), edge('right')]), state('left', 'b', [edge('end')]),
    state('right', 'c', [edge('end')]), state('end', null, [], true)]).includes('UXA-LOAD-003'));
});
test('terminal-only resumption cannot demonstrate process survival', () => {
  assert.ok(findingsFor([state('start', 'a', [edge('end')]), state('end', 'a', [], true)]).includes('UXA-EDGE-004'));
});

test('a forged missing observation cannot replace a deterministically passed rule', () => {
  withProject((dir) => {
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    const receipt = readReceipt(dir);
    for (const outcome of ['cantTell', 'untested']) {
      const ruleId = 'UXA-FLOW-001';
      const tag = outcome + ':' + ruleId;
      const file = join(dir, 'changed.json');
      writeFileSync(file, canonicalJson({ ...receipt, verdict: 'Inconclusive', authoritative: false,
        reasons: [tag], missingEvidence: [tag],
        ruleOutcomes: receipt.ruleOutcomes.map((r) => r.ruleId === ruleId ? { ...r, outcome, detail: 'forged' } : r) }));
      assert.equal(invokeCli(['verify-receipt', file]).exitCode, 3);
    }
  });
});
test('stdout scan leaves a read-only target untouched and failures have no authority', () => {
  withProject((dir) => {
    assert.equal(invokeCli(['scan', dir, '--json']).exitCode, 2);
    assert.ok(!existsSync(join(dir, '.ux-assay')));
    const bad = invokeCli(['scan', dir, '--json', join(dir, '.uxassay.json')]);
    assert.match(bad.output, /"authoritative": false/);
  });
});

test('dynamic A2UI labels use actual nonempty strings including the first data for early frames', () => {
  withProject((dir) => {
    const file = join(dir, 'a2ui', 'brief.a2ui.json');
    const originalText = readFileSync(file, 'utf8');
    const source = originalText.replace(/"accessibleLabel": "[^"]+"/, '"accessibleLabel": {"@path":"/ctaLabel"}');
    assert.notEqual(source, originalText);
    writeFileSync(file, source);
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    for (const invalid of ['" "', '42', 'false']) {
      writeFileSync(file, source.replace('"Start Session"', invalid));
      assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    }
    writeFileSync(file, source.replace('"path": "/"', '"path": "/user/"'));
    assert.equal(invokeCli(['verify', dir]).exitCode, 3);
    const frames: unknown = JSON.parse(source.replace('"/ctaLabel"', '"/missing"'));
    if (!Array.isArray(frames)) assert.fail('Expected array');
    const update = { version: '1.0', updateComponents: { surfaceId: 'specimen-brief',
      components: [{ id: 'cta', component: 'Button', label: 'fixed' }] } };
    writeFileSync(file, canonicalJson([frames.at(0), frames.at(1), update, frames.at(2)]));
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    assert.ok(readReceipt(dir).findings.some((f) => f.observed.includes('/missing')));
  });
});
test('no A2UI declarations leave both A2UI rules inapplicable', () => {
  const result = analyzeUxScope({ ...original, a2ui: {
    catalog: { ...original.a2ui.catalog, components: [] }, streams: [] } }, 'contract.json', [], sha256);
  assert.deepEqual(result.ruleOutcomes.filter((r) => r.ruleId.startsWith('UXA-A2UI')).map((r) => r.outcome),
    ['inapplicable', 'inapplicable']);
});

test('a stylesheet-only contrast regression locates the actual declaration in JSON and SARIF', () => {
  withProject((dir) => {
    const contract = join(dir, 'ux', 'ux-contract.json');
    const css = join(dir, 'web', 'styles.css');
    const source = readFileSync(css, 'utf8');
    const location = source.split('\n').length + 1;
    editFixture(contract, '"text": "#0F172A"', '"text": "css(--observed-ink)"');
    const apply = (color: string) => writeFileSync(css, source + ':root {\n  --observed-ink: ' + color + ';\n}\n');
    apply('#0F172A');
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    apply('#eeeeee');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    const finding = readReceipt(dir).findings.find((f) => f.ruleId === 'UXA-TOK-001');
    assert.equal(finding?.path, 'web/styles.css');
    assert.equal(finding?.line, location);
    assert.equal(finding?.column, 3);
    const sarif = readFileSync(join(dir, '.ux-assay', 'receipt.sarif'), 'utf8');
    assert.ok(sarif.includes('"startLine": ' + String(location)));
    editFixture(contract, '"allowsAuthPaste": true', '"allowsAuthPaste": false');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    const auth = readReceipt(dir).findings.find((f) => f.observed.includes('allowsAuthPaste=false'));
    const lines = readFileSync(contract, 'utf8').split('\n');
    assert.equal(auth?.line, lines.findIndex((line) => line.includes('"allowsAuthPaste": false')) + 1);
    assert.ok(auth && auth.column > 1);
  });
});

test('DTCG sRGB aliases and Kotlin Color use selected input bytes and reject unknown or ambiguous sources', () => {
  withProject((dir) => {
    const tokens = join(dir, 'palette.json');
    const contract = join(dir, 'ux', 'ux-contract.json');
    const kt = join(dir, 'app', 'ScreenShell.kt');
    const ink = (amount: number) => ({ $type: 'color', $value: { colorSpace: 'srgb', components: [amount, amount, amount] } });
    editFixture(contract, '"text": "#0F172A"', '"text": "dtcg(palette.json#roles.text)"');
    editFixture(contract, '"text": "#F1F5F9"', '"text": "compose(NightInk)"');
    const originalKt = readFileSync(kt, 'utf8');
    writeFileSync(kt, originalKt + '\nval NightInk = Color(0xFFFFFFFF)\n');
    changePolicy(dir, { supportGlobs: ['palette.json'], webScriptGlobs: ['./web/**/*.{js,ts}'] });
    const palette = (amount: number) => writeFileSync(tokens, canonicalJson({ ink: ink(amount),
      roles: { text: { $type: 'color', $value: '{ink}' } } }));
    palette(0);
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    const before = readReceipt(dir).scope.uiClosureSha256;
    palette(1);
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    assert.notEqual(readReceipt(dir).scope.uiClosureSha256, before);
    assert.ok(readReceipt(dir).findings.some((f) => f.path === 'palette.json' && f.line > 1));
    palette(0);
    editFixture(kt, '0xFFFFFFFF', '0xFF000000');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    writeFileSync(kt, originalKt + '// val NightInk = Color(0xFFFFFFFF)\n');
    assert.equal(invokeCli(['verify', dir]).exitCode, 3);
    changePolicy(dir, { supportGlobs: [] });
    assert.equal(invokeCli(['verify', dir]).exitCode, 3);
  });
});

test('lexical checks ignore commented or quoted examples and recognize responsive widths and remote assets', () => {
  withProject((dir) => {
    const css = join(dir, 'web', 'styles.css');
    const kt = join(dir, 'app', 'ScreenShell.kt');
    const script = join(dir, 'web', 'app.js');
    const sheet = readFileSync(css, 'utf8');
    for (const breakpoint of ['min-width: 37.5rem', 'min-width: 48em', 'width >= 840px']) {
      writeFileSync(css, sheet.replace('min-width: 600px', breakpoint));
      assert.equal(invokeCli(['verify', dir]).exitCode, 0);
    }
    writeFileSync(css, sheet.replace('min-width: 1024px', 'min-width: 990px') + '/* @media (min-width: 1024px) {} */');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    writeFileSync(css, sheet + '\n@import "//another.example/fonts.css";');
    writeFileSync(script, '// localStorage\nimport "https://esm.sh/example";');
    writeFileSync(kt, '// Button(\n/* TextField( */\nval title = "Button("');
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    const issues = readReceipt(dir).findings;
    assert.equal(issues.filter((f) => f.observed.includes('CDN')).length, 2);
    assert.ok(issues.some((f) => f.observed.includes('persistence')));
    assert.equal(issues.filter((f) => f.ruleId === 'UXA-SRC-002').length, 4);
    assert.match(invokeCli(['discover', kt, '--json']).output, /"controls": 0/);
  });
});

test('init produces an editable, non-authoritative draft and refuses to overwrite files', () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-draft-'));
  try {
    assert.equal(invokeCli(['init', root, '--json']).exitCode, 0);
    assert.equal(readdirSync(join(root, 'ux', 'schemas')).length, 6);
    const scan = invokeCli(['scan', root, '--json']);
    assert.equal(scan.exitCode, 2);
    assert.match(scan.output, /draft-policy/);
    assert.match(scan.output, /missing-behavioral-command/);
    const policy = join(root, '.uxassay.json');
    writeFileSync(policy, '{}');
    assert.equal(invokeCli(['init', root]).exitCode, 3);
    assert.equal(readFileSync(policy, 'utf8'), '{}');
    const errors = invokeCli(['scan', root, '--json']);
    assert.equal(errors.exitCode, 3);
    for (const field of ['policyId', 'contractPath', 'requiredCommands']) assert.ok(errors.output.includes(field));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('runner helpers check original files at both boundaries', () => {
  withProject((root) => {
    const runner = 'observe.cjs';
    const file = join(root, runner);
    writeFileSync(file, 'test runner');
    const finish = beginJourneys({ root, runner, producer: 'unit-test' });
    const cases = [{ id: 'a', status: 'passed', detail: 'test' }] satisfies Parameters<typeof finish>[0];
    assert.equal(invokeCli(['verify', root]).exitCode, 0);
    assert.equal(finish(cases).uiClosureSha256, readReceipt(root).scope.uiClosureSha256);
    writeFileSync(file, 'changed runner');
    assert.throws(() => finish(cases), /changed/);
    const model = join(root, 'interaction.json');
    writeFileSync(model, readFileSync('examples/portable/interaction.json'));
    writeFileSync(join(root, 'prompts.json'), readFileSync('examples/portable/prompts.json'));
    const complete = beginTrace(model, 'test');
    writeFileSync(join(root, 'prompts.json'), 'new data');
    assert.throws(() => complete([]), /changed/);
  });
});

test('budget search agrees with simple path enumeration for 512 graphs across six budgets', () => {
  const ids = ['start', 'mid', 'end'];
  for (let mask = 0; mask < 512; mask++) {
    const states = ids.map((id, i) => state(id, i === 1 ? 'b' : 'a',
      ids.flatMap((to, j) => mask & (1 << (3 * i + j)) ? [edge(to, i === 0 && j === 2)] : [])));
    const flow = { states, id: 'task', title: 'Task', initial: 'start', firstValueState: 'end' };
    for (const taps of [0, 1]) for (const screens of [0, 1, 2]) {
      const direct = Boolean(mask & 4) && taps >= 1 && screens >= 1;
      const indirect = Boolean(mask & 2) && Boolean(mask & 32) && screens >= 2;
      assert.equal(withinBudget(flow, taps, screens), direct || indirect, String(mask));
    }
  }
});

test('a localized heading uses the Indic minimum when the HTML actually includes Indic text', () => {
  withProject((dir) => {
    const path = join(dir, 'ux', 'ux-contract.json');
    editFixture(path, '"lineHeightRatio": 1.65', '"lineHeightRatio": 1.4', '"fontSizeRem": 1.25');
    editFixture(path, '"Tamil"', '"English"', '"role": "heading"');
    const page = join(dir, 'web', 'index.html');
    const html = readFileSync(page, 'utf8');
    writeFileSync(page, html.replace('</main>', '<h1>தமிழ்</h1></main>'));
    assert.equal(invokeCli(['verify', dir]).exitCode, 1);
    assert.ok(readReceipt(dir).findings.some((f) => f.ruleId === 'UXA-TOK-002' && f.message.includes('heading')));
    writeFileSync(page, html.replace('</main>', '<h1>Latin title</h1></main>'));
    assert.equal(invokeCli(['verify', dir]).exitCode, 0);
  });
});
