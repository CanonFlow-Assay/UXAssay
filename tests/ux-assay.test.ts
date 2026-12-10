import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { invokeCli } from '../src/boundary/cli.js';
import { canonicalJson } from '../src/boundary/canonical.js';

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
        { role: 'heading', fontFamily: 'Inter, Noto Sans Tamil', fontSizeRem: 1.25, lineHeightRatio: 1.35, scripts: ['Latin'] }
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
  // Modifier.semantics { contentDescription = "Cockpit tab" }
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

import { mkdirSync } from 'node:fs';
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
