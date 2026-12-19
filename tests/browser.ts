import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { canonicalJson } from '../src/boundary/canonical.js';
import { relativeLuminance, wcagContrastRatio } from '../src/domain/contrast.js';
import { findUxRule } from '../src/domain/catalog.js';
import { beginJourneys } from '../src/boundary/sdk.js';

const target = process.argv.at(2) ?? 'workbench';
if (!['workbench', 'nalan', 'suvai'].includes(target)) throw new Error('Unknown local fixture');
const root = resolve(process.argv.at(3) ?? '.');
const folder = target === 'workbench' ? 'playground' : 'web';
const entry = pathToFileURL(join(root, folder, 'index.html')).href;
const captures = process.env['UXASSAY_CAPTURES'];
const cases: { readonly id: string; readonly status: 'passed' | 'failed'; readonly detail: string }[] = [];
const browser = await chromium.launch({ headless: true });
const run = async (id: string, width: number, check: (page: Page) => Promise<string>): Promise<void> => {
  const context = await browser.newContext({
    viewport: { width, height: 900 }, hasTouch: width < 1024, offline: true,
    colorScheme: id.endsWith('dark') ? 'dark' : 'light',
    forcedColors: id === 'forced-colors' ? 'active' : 'none', reducedMotion: 'reduce'
  });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (req) => {
    if (/^https?:/.test(req.url())) errors.push('External asset request');
  });
  try {
    if (id === 'export-recovery') {
      await page.addInitScript(() => {
        const create = URL.createObjectURL;
        URL.createObjectURL = () => {
          URL.createObjectURL = create;
          throw new DOMException('Preview unavailable', 'NotSupportedError');
        };
      });
    }
    if (id === 'storage-denial') {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', {
          get() { throw new DOMException('Storage disabled', 'SecurityError'); }
        });
      });
    }
    await page.goto(entry);
    const detail = await check(page);
    assert.deepEqual(errors, []);
    cases.push({ id, status: 'passed', detail });
  } catch (error) {
    cases.push({ id, status: 'failed', detail: String(error).slice(0, 900) });
  } finally {
    if (captures) await page.screenshot({ path: join(captures, target + '-' + id + '.png'), fullPage: false });
    await context.close();
  }
};

const focus = async (page: Page, selector: string): Promise<string> => {
  const result = await page.locator(selector).evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    const top = Math.max(0, box.top);
    const bottom = Math.min(window.innerHeight, box.bottom);
    const hit = document.elementFromPoint(box.left + box.width / 2, (top + bottom) / 2);
    return {
      current: document.activeElement === element, visible: element.matches(':focus-visible'),
      unobscured: bottom > top && element.contains(hit), width: parseFloat(style.outlineWidth),
      outline: style.outlineStyle, color: style.outlineColor
    };
  });
  assert.ok(result.current && result.visible && result.unobscured &&
    result.width >= 2 && result.outline !== 'none', selector + ' focus ' + JSON.stringify(result));
  return result.color;
};

const download = async (page: Page, selector: string): Promise<unknown> => {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator(selector).press('Enter')]);
  const raw: unknown = JSON.parse(readFileSync(await file.path(), 'utf8'));
  return raw;
};

const object = (value: unknown): Readonly<Record<string, unknown>> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) assert.fail('Expected JSON object');
  return Object.fromEntries(Object.entries(value));
};

const workbench = async (): Promise<void> => {
  await run('no-script', 320, async (page) => {
    const initial = await page.context().browser()?.newPage({ javaScriptEnabled: false, offline: true });
    if (!initial) assert.fail('Missing browser');
    try {
      await initial.goto(entry);
      assert.ok(await initial.locator('#download-receipt-btn').isDisabled());
      assert.doesNotMatch(await initial.innerText('#verdict-badge'), /Pass|Authoritative/);
      assert.match(await initial.innerText('noscript'), /local verifier/i);
      return 'No premature verdict or download before script initialization';
    } finally {
      await initial.close();
    }
  });
  await run('keyboard', 1280, async (page) => {
    await page.keyboard.press('Tab');
    await focus(page, '.skip-link');
    await page.keyboard.press('Enter');
    assert.ok(await page.locator('#main:focus').count());
    await page.keyboard.press('Tab');
    await focus(page, '#download-receipt-btn');
    await page.keyboard.press('Shift+Tab');
    await focus(page, '#surface-select');
    await page.keyboard.press('Shift+Tab');
    await focus(page, '#specimen-select');
    await page.keyboard.press('End');
    assert.equal(await page.locator('#specimen-select').inputValue(), 'offender');
    assert.match(await page.getByRole('status').innerText(), /Fail/);
    return 'Skip to main, forward and reverse Tab order, visible focus and status after keyboard selection';
  });
  await run('preview-export', 1280, async (page) => {
    for (const specimen of ['compliant', 'offender']) {
      await page.selectOption('#specimen-select', specimen);
      const report = object(await download(page, '#download-receipt-btn'));
      assert.equal(report.schemaVersion, 'assay-preview/1.0');
      assert.equal(report.authoritative, false);
      assert.equal(report.specimen, specimen);
      assert.equal(report.verdict, specimen === 'offender' ? 'Fail' : 'Pass');
      const ids = await page.locator('#findings-list code').allTextContents();
      assert.equal(new Set(ids).size, 5);
      assert.ok(ids.every((id) => findUxRule(id) !== undefined));
      assert.deepEqual(report.observations, await page.locator('#findings-list li').allTextContents());
    }
    return 'Both downloaded previews match the displayed observations and disclaim authority';
  });
  await run('export-recovery', 320, async (page) => {
    await page.selectOption('#specimen-select', 'offender');
    await page.selectOption('#surface-select', 'tablet');
    const button = '#download-receipt-btn';
    await page.locator(button).press('Enter');
    assert.match(await page.innerText('#export-status'), /try again/i);
    await focus(page, button);
    const report = object(await download(page, button));
    assert.equal(report.verdict, 'Fail');
    assert.equal(report.formFactor, 'tablet');
    assert.equal(report.authoritative, false);
    assert.equal(await page.innerText('#export-status'), '');
    return 'The retry kept the example, form factor and focus after an export error';
  });
  await run('theme-switch', 1280, async (page) => {
    await page.selectOption('#specimen-select', 'offender');
    await page.selectOption('#surface-select', 'mobile');
    await page.locator('#surface-select').press('Tab');
    await focus(page, '#download-receipt-btn');
    const themes: readonly ('dark' | 'light')[] = ['dark', 'light'];
    for (const colorScheme of themes) {
      await page.emulateMedia({ colorScheme });
      await focus(page, '#download-receipt-btn');
      assert.equal(await page.inputValue('#specimen-select'), 'offender');
      assert.equal(await page.inputValue('#surface-select'), 'mobile');
      assert.equal(await page.locator('#verdict-badge').evaluate((el) => getComputedStyle(el).backgroundColor),
        colorScheme === 'dark' ? 'rgb(69, 10, 10)' : 'rgb(254, 242, 242)');
    }
    return 'System theme changes preserve both selections, outcome and keyboard focus';
  });
  await run('restoration', 768, async (page) => {
    await page.evaluate(() => localStorage.setItem('canonflow.uxassay.workbench.v1', '{broken'));
    await page.reload();
    assert.equal(await page.inputValue('#specimen-select'), 'compliant');
    await page.selectOption('#specimen-select', 'offender');
    await page.selectOption('#surface-select', 'mobile');
    await page.reload();
    assert.equal(await page.inputValue('#specimen-select'), 'offender');
    assert.equal(await page.inputValue('#surface-select'), 'mobile');
    await page.setViewportSize({ width: 320, height: 640 });
    assert.match(await page.innerText('#verdict-badge'), /Fail/);
    return 'Malformed storage recovered, both selections restored offline after reload and resize';
  });
  await run('storage-denial', 320, async (page) => {
    await page.selectOption('#specimen-select', 'offender');
    assert.match(await page.innerText('#verdict-badge'), /Fail/);
    assert.match(await page.innerText('#storage-status'), /session|reload/i);
    return 'Blocked storage surfaced to the user, selection still works in memory';
  });
  await run('forced-colors', 768, async (page) => {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    const outline = await focus(page, '#specimen-select');
    assert.ok(await page.evaluate(() => matchMedia('(forced-colors: active)').matches &&
      matchMedia('(prefers-reduced-motion: reduce)').matches));
    const status = page.getByRole('status');
    assert.equal(await status.evaluate((el) => getComputedStyle(el).borderTopStyle), 'solid');
    await page.keyboard.press('End');
    assert.match(await status.innerText(), /Fail/);
    assert.equal(await status.evaluate((el) => getComputedStyle(el).borderTopStyle), 'double');
    return 'Forced colors and reduced motion active, distinct status borders, keyboard outline ' + outline;
  });
};

const consumer = async (): Promise<void> => {
  const nalan = target === 'nalan';
  await run('offline-resume', 1280, async (page) => {
    const tab = nalan ? 'rest' : 'cook';
    const control = nalan ? '#desk-minutes-input' : '#diet-select';
    const action = nalan ? '#primary-cta-btn' : '#cockpit-primary-btn';
    const next = nalan ? '60' : 'celiac';
    if (nalan) await page.locator(control).press('End');
    else await page.selectOption(control, next);
    await page.locator('[data-tab="' + tab + '"]').press('Enter');
    await page.locator(action).press('Enter');
    await page.reload();
    assert.equal(await page.inputValue(control), next);
    assert.equal(await page.getAttribute('[aria-current="page"]', 'data-tab'), tab);
    const payload = object(await download(page, nalan ? '#export-snapshot-btn' : '#export-cff-btn'));
    const state = object(nalan ? payload.state : payload.session);
    assert.equal(state.tab, tab);
    assert.equal(nalan ? state.restActive : state.miseConfirmed, true);
    return 'Keyboard input, tab selection, task action and JSON export persisted across offline reload';
  });
};

const layout = async (page: Page, scale: number): Promise<string> => {
  const initialFont = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  const isDark = await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches);
  if (scale > 1) await page.evaluate((factor) => { document.documentElement.style.fontSize = String(factor * 100) + '%'; }, scale);
  if (target === 'workbench') await page.selectOption('#specimen-select', 'offender');
  else await page.selectOption('#theme-select', isDark ? 'dark' : 'light');
  // A fixed number of animation frames can still observe the previous theme or font size.
  await page.waitForFunction((size) =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize) === size &&
    document.fonts.status === 'loaded' &&
    !document.getAnimations().some((animation) => animation instanceof CSSTransition &&
      (animation.pending || animation.playState === 'running')), initialFont * scale);
  const observed = await page.evaluate(() => {
    const controls = [...document.querySelectorAll('select,button,input')].filter((c) => c.getClientRects().length);
    const sizes = controls.map((c) => c.getBoundingClientRect());
    const body = getComputedStyle(document.body);
    const main = document.querySelector('main');
    const first = main?.children.item(0)?.getBoundingClientRect();
    const second = main?.children.item(1)?.getBoundingClientRect();
    const split = first && second ? second.left >= first.right : false;
    const pairs = [...document.querySelectorAll('#verdict-badge, .primary-btn, select, .lead-copy, .finding-item')].map((element) => {
      let surface: Element | null = element;
      while (surface && getComputedStyle(surface).backgroundColor === 'rgba(0, 0, 0, 0)') surface = surface.parentElement;
      return { text: getComputedStyle(element).color, background: getComputedStyle(surface ?? document.body).backgroundColor };
    });
    return {
      pairs, rootFont: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      width: innerWidth, extent: document.documentElement.scrollWidth,
      smallest: Math.floor(Math.min(...sizes.map((r) => Math.min(r.width, r.height)))),
      unnamed: controls.filter((c) => !c.textContent?.trim() && !c.getAttribute('aria-label') &&
        (!(c instanceof HTMLInputElement) || !c.labels?.length)).length,
      split, background: body.backgroundColor, text: body.color,
      clipping: controls.filter((c) => c instanceof HTMLButtonElement && c.scrollWidth > c.clientWidth + 1).length
    };
  });
  const rgb = (value: string) => {
    const [r, g, b] = (value.match(/\d+/g) ?? []).map(Number);
    if (r === undefined || g === undefined || b === undefined || !value.startsWith('rgb(')) {
      assert.fail('Unsupported computed color: ' + value);
    }
    return { r, g, b };
  };
  const { pairs, ...geometry } = observed;
  const contrast = Math.min(...pairs.map((pair) => wcagContrastRatio(rgb(pair.text), rgb(pair.background))));
  const summary = JSON.stringify({ ...geometry, scale, colorPairs: pairs.length, minimumContrast: contrast });
  assert.equal(observed.rootFont, initialFont * scale, summary);
  assert.equal(relativeLuminance(rgb(observed.background)) < relativeLuminance(rgb(observed.text)), isDark, summary);
  assert.ok(observed.extent <= observed.width && observed.smallest >= 44 && observed.clipping === 0 &&
    observed.unnamed === 0, summary);
  if (target === 'workbench') {
    assert.ok(pairs.length >= 9 && contrast >= 4.5, summary);
    assert.equal(await page.locator('#verdict-badge').evaluate((el) => getComputedStyle(el).backgroundColor),
      isDark ? 'rgb(69, 10, 10)' : 'rgb(254, 242, 242)');
    assert.equal(observed.split, observed.width >= 1024, summary);
    assert.equal(await page.getByRole('combobox', { name: 'Specimen' }).count(), 1);
    assert.equal(await page.getByRole('combobox', { name: 'Form factor' }).count(), 1);
    assert.equal(await page.getByRole('button', { name: /Download.*preview/i }).count(), 1);
  }
  return summary;
};

try {
  const finish = beginJourneys({ root, runner: new URL(import.meta.url), producer: 'Chromium ' + browser.version(),
    ...(target === 'workbench' ? {} : { paths: ['index.html', 'app.js', 'styles.css'].map((name) => folder + '/' + name) }) });
  if (target === 'workbench') await workbench();
  else await consumer();
  for (const width of [320, 599, 600, 840, 1023, 1024, 1440]) {
    for (const theme of ['light', 'dark']) {
      await run('layout-' + String(width) + '-' + theme, width, (page) => layout(page, 1));
    }
  }
  await run('text-200', 320, (page) => layout(page, 2));
  const report = finish(cases);
  process.stdout.write(canonicalJson(report));
  if (cases.some((c) => c.status === 'failed')) process.exitCode = 1;
} finally {
  await browser.close();
}
