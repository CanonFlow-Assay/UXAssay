(() => {
  const STORAGE_KEY = 'canonflow.uxassay.workbench.v1';

  const RULES = ['UXA-FLOW-003', 'UXA-EDGE-002', 'UXA-TOK-001', 'UXA-LOAD-004', 'UXA-A2UI-002'];

  const SPECIMENS = {
    compliant: {
      verdict: 'Pass',
      summary: 'This example shows a journey with a recovery path. Check the same behavior in a running application.',
      items: [
        'Completion · Each state has a route to the final step, including the error state.',
        'Recovery · A failed request offers a retry and retains the draft.',
        'Readability · The declared text and background colors meet the contrast budget.',
        'Interaction · The screen has one primary action with a 48 pixel target.',
        'A2UI · Each displayed component belongs to the surface and uses a known data path.'
      ]
    },
    offender: {
      verdict: 'Fail',
      summary: 'This example shows five common problems. Start with the recovery loop because it prevents completion.',
      items: [
        'Completion · Retry leads back to the same error. Add an exit to a usable state.',
        'Recovery · A validation error clears the draft. Keep the entered values while the user makes corrections.',
        'Readability · The caption has low contrast. Check the color pair in both themes.',
        'Interaction · The copy button is too small. Increase its target to the declared size.',
        'A2UI · The title refers to a missing value. Supply it before displaying the card.'
      ]
    }
  };

  const LAYOUT_DESCRIPTIONS = {
    mobile: 'Mobile · Check one-handed operation, wrapping and access to the last action.',
    tablet: 'Tablet · Check navigation and context after a change in orientation.',
    web: 'Desktop · Check keyboard order and visible focus across both panels.'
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
      return true;
    } catch {
      return false;
    }
  };

  const init = () => {
    const specimenSelect = document.getElementById('specimen-select');
    const surfaceSelect = document.getElementById('surface-select');
    const badgeEl = document.getElementById('verdict-badge');
    const summaryEl = document.getElementById('verdict-summary');
    const layoutDescEl = document.getElementById('active-layout-desc');
    const storage = document.getElementById('storage-status');
    const exportStatus = document.getElementById('export-status');
    const listEl = document.getElementById('findings-list');
    const downloadBtn = document.getElementById('download-receipt-btn');

    if (
      !(specimenSelect instanceof HTMLSelectElement) ||
      !(surfaceSelect instanceof HTMLSelectElement) ||
      !badgeEl ||
      !summaryEl ||
      !layoutDescEl ||
      !listEl ||
      !storage ||
      !exportStatus ||
      !(downloadBtn instanceof HTMLButtonElement)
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
      storage.textContent = persistState({ specimen: specKey, surface: surfKey })
        ? ''
        : 'Storage unavailable. Your selections will reset when you reload.';

      const active = SPECIMENS[specKey];
      badgeEl.textContent = active.verdict + ' · Preview only';
      badgeEl.classList.toggle('is-fail', active.verdict === 'Fail');
      summaryEl.textContent = active.summary;
      layoutDescEl.textContent = LAYOUT_DESCRIPTIONS[surfKey];

      exportStatus.textContent = '';
      const nodes = active.items.map((line, index) => {
        const li = document.createElement('li');
        li.className = 'finding-item';
        const rule = document.createElement('code');
        rule.textContent = RULES[index];
        li.append(rule, ' ' + line);
        return li;
      });
      listEl.replaceChildren(...nodes);
      downloadBtn.disabled = false;
    };

    specimenSelect.addEventListener('change', render);
    surfaceSelect.addEventListener('change', render);
    downloadBtn.addEventListener('click', () => {
      const specKey = specimenSelect.value === 'offender' ? 'offender' : 'compliant';
      const active = SPECIMENS[specKey];
      const payload = JSON.stringify(
        {
          schemaVersion: 'assay-preview/1.0',
          authoritative: false,
          note: 'Bundled examples only. Run ux-assay verify to inspect project files.',
          formFactor: surfaceSelect.value,
          specimen: specKey,
          verdict: active.verdict,
          observations: active.items.map((item, index) => RULES[index] + ' ' + item)
        },
        null,
        2
      );
      try {
        const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
        try {
          const anchor = document.createElement('a');
          anchor.href = url;
          anchor.download = `ux-assay-${specKey}-preview.json`;
          anchor.click();
          exportStatus.textContent = '';
        } finally {
          URL.revokeObjectURL(url);
        }
      } catch {
        exportStatus.textContent = 'Could not start the download. Check browser permissions and try again.';
      }
    });

    render();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
