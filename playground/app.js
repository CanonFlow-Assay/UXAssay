(() => {
  const STORAGE_KEY = 'canonflow.uxassay.workbench.v1';

  const SPECIMENS = {
    compliant: {
      verdict: 'Pass',
      badgeText: 'Pass · 21/21 Rules Satisfied · A2UI v1.0 DAG Valid',
      isFail: false,
      summary:
        'Bundled demonstration specimen (Not an external compliance claim). Satisfies flow reachability, 8-state draft preservation, WCAG 2.2 AA contrast, Tamil 1.65 line-height, Mobile/Tablet/Web responsive adaptation, and A2UI v1.0 surface integrity.',
      items: [
        '[PASS] UXA-FLOW-001..005 — All 4 session states reachable; 0 taps / 1 screen to first value; 5000ms async timeout -> offline_degraded.',
        '[PASS] UXA-EDGE-001..004 — All 8 operational states declared per screen; preservesDraft=true on error/offline; resumable=true.',
        '[PASS] UXA-TOK-001..004 — Symmetric Light/Dark CanonFlow tokens (>=13.1:1 body contrast), Tamil line-height 1.65, reduced-motion & forced-colors active.',
        '[PASS] UXA-LOAD-001..004 — 1 primary CTA/screen, 48px minimum touch targets, distinct Mobile bottom-nav / Tablet rail+2-pane / Web split workspace.',
        '[PASS] UXA-A2UI-001..002 — urn:canonflow:a2ui:workbench:1 (v1.0) acyclic DAG with resolved @path pointers and accessible labels.'
      ]
    },
    offender: {
      verdict: 'Fail',
      badgeText: 'Fail · 5 Blocking UX & A2UI Violations Observed',
      isFail: true,
      summary:
        'Bundled negative specimen reproducing the 5 defects caught in the unverified AI-generated HTML console.',
      items: [
        '[FAIL] UXA-SRC-001 — External https://fonts.googleapis.com dependency breaks offline-first operation.',
        '[FAIL] UXA-LOAD-004 — Interactive .copy-btn (28px) and .mini-btn (30px) fall below 48px target requirement.',
        '[FAIL] UXA-TOK-001 — Faint label #5E6E92 on #0F1830 achieves 3.45:1 (< 4.5:1 WCAG 2.2 AA threshold).',
        '[FAIL] UXA-TOK-002 — Tamil typography role inherits 1.55 line-height (< 1.60 tall-glyph floor).',
        '[FAIL] UXA-A2UI-002 — Unbound @path "/missingPath" and orphan node in updateComponents stream.'
      ]
    }
  };

  const LAYOUT_DESCRIPTIONS = {
    mobile: 'Compact Mobile (<600px/dp): single-pane flow, bottom navigation bar (<=5 labeled items), 48px thumb-zone CTA.',
    tablet: 'Medium & Expanded Tablet (>=600/840px/dp): left NavigationRail + two-pane master/detail split without modal stacking.',
    web: 'Web & Desktop (>=1024px): two-pane split workspace, full keyboard focus (:focus-visible), hover states, and forced-colors borders.'
  };

  const decodeSavedState = (rawText) => {
    if (typeof rawText !== 'string' || rawText.length === 0) {
      return { specimen: 'compliant', surface: 'web' };
    }
    try {
      const parsed = JSON.parse(rawText);
      if (typeof parsed !== 'object' || parsed === null) {
        return { specimen: 'compliant', surface: 'web' };
      }
      const spec = parsed.specimen === 'offender' ? 'offender' : 'compliant';
      const surf =
        parsed.surface === 'mobile' || parsed.surface === 'tablet' || parsed.surface === 'web'
          ? parsed.surface
          : 'web';
      return { specimen: spec, surface: surf };
    } catch {
      return { specimen: 'compliant', surface: 'web' };
    }
  };

  const readPersisted = () => {
    try {
      return decodeSavedState(localStorage.getItem(STORAGE_KEY));
    } catch {
      return { specimen: 'compliant', surface: 'web' };
    }
  };

  const persistState = (next) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable in restricted private context; in-memory UI remains functional.
    }
  };

  const init = () => {
    const specimenSelect = document.getElementById('specimen-select');
    const surfaceSelect = document.getElementById('surface-select');
    const badgeEl = document.getElementById('verdict-badge');
    const summaryEl = document.getElementById('verdict-summary');
    const layoutDescEl = document.getElementById('active-layout-desc');
    const listEl = document.getElementById('findings-list');
    const downloadBtn = document.getElementById('download-receipt-btn');

    if (
      !(specimenSelect instanceof HTMLSelectElement) ||
      !(surfaceSelect instanceof HTMLSelectElement) ||
      !badgeEl ||
      !summaryEl ||
      !layoutDescEl ||
      !listEl ||
      !downloadBtn
    ) {
      return;
    }

    const initial = readPersisted();
    specimenSelect.value = initial.specimen;
    surfaceSelect.value = initial.surface;

    const render = () => {
      const specKey = specimenSelect.value === 'offender' ? 'offender' : 'compliant';
      const surfKey =
        surfaceSelect.value === 'mobile' || surfaceSelect.value === 'tablet'
          ? surfaceSelect.value
          : 'web';
      persistState({ specimen: specKey, surface: surfKey });

      const active = SPECIMENS[specKey];
      badgeEl.textContent = active.badgeText;
      badgeEl.classList.toggle('is-fail', active.isFail);
      summaryEl.textContent = active.summary;
      layoutDescEl.textContent = LAYOUT_DESCRIPTIONS[surfKey];

      const nodes = active.items.map((line) => {
        const li = document.createElement('li');
        li.className = 'finding-item';
        li.textContent = line;
        return li;
      });
      listEl.replaceChildren(...nodes);
    };

    specimenSelect.addEventListener('change', render);
    surfaceSelect.addEventListener('change', render);
    downloadBtn.addEventListener('click', () => {
      const specKey = specimenSelect.value === 'offender' ? 'offender' : 'compliant';
      const active = SPECIMENS[specKey];
      const payload = JSON.stringify(
        {
          schemaVersion: 'assay-preview/1.0',
          note: 'Bundled browser demonstration preview. Run ux-assay verify for authoritative receipt.',
          specimen: specKey,
          verdict: active.verdict,
          observations: active.items
        },
        null,
        2
      );
      const blob = new Blob([payload], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ux-assay-${specKey}-preview.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    });

    render();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
