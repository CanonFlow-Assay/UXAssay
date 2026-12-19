import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from 'playwright-core';
import { beginTrace } from '../src/boundary/sdk.js';
import { loadSubject } from '../src/boundary/interaction-runner.js';
import { buildDigest } from '../src/boundary/producer.js';
import { canonicalJson, sha256 } from '../src/boundary/canonical.js';
import { evaluateInteractions, type Run, type Step } from '../src/domain/interactions.js';
import { exitCodeForVerdict } from '../src/domain/model.js';

const modelPath = 'workbench.ux.json';
const browser = await chromium.launch({ headless: true });
const button = '#download-receipt-btn';
const status = '#export-status';

const measure = async (page: Page, input: 'keyboard' | 'touch'): Promise<Run> => {
  const keyboard = input === 'keyboard';
  const control = page.locator(button);
  await page.addInitScript(() => {
    const create = URL.createObjectURL;
    URL.createObjectURL = () => {
      URL.createObjectURL = create;
      throw new DOMException('Synthetic export failure', 'NotSupportedError');
    };
  });
  await page.goto(pathToFileURL(resolve('playground/index.html')).href);
  if (keyboard) {
    for (let i = 0; i < 5 && !(await control.evaluate((el) => document.activeElement === el)); i++) {
      await page.keyboard.press('Tab');
    }
  }
  const activate = () => keyboard ? page.keyboard.press('Enter') : control.tap();
  const adapted = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
    Array.from(document.querySelectorAll('button')).every((el) => el.scrollWidth <= el.clientWidth + 1));
  await activate();
  const message = await page.innerText(status);
  const notified = await page.locator(status).isVisible() && /try again/i.test(message);
  const first: Step = {
    action: 'export', label: await control.innerText(), to: notified ? 'blocked' : 'unknown',
    feedback: notified ? ['visual'] : [], reported: notified ? 'error' : 'active',
    operable: notified, adapted: await adapted()
  };
  const [download] = await Promise.all([page.waitForEvent('download'), activate()]);
  const payload: unknown = JSON.parse(readFileSync(await download.path(), 'utf8'));
  const received = typeof payload === 'object' && payload !== null &&
    'schemaVersion' in payload && payload.schemaVersion === 'assay-preview/1.0' &&
    'authoritative' in payload && payload.authoritative === false &&
    'specimen' in payload && payload.specimen === await page.inputValue('#specimen-select');
  const cleared = !(await page.innerText(status));
  const retry: Step = {
    action: 'retry', label: await control.innerText(), to: received ? 'downloaded' : 'unknown',
    feedback: cleared ? ['visual'] : [], reported: cleared ? 'complete' : 'error',
    operable: received, adapted: await adapted()
  };
  return { profile: keyboard ? 'wide' : 'narrow', input,
    conditions: ['offline', keyboard ? 'wide' : 'narrow'], steps: [first, retry] };
};

const capture = async (input: 'keyboard' | 'touch'): Promise<Run> => {
  const touch = input === 'touch';
  const context = await browser.newContext({ offline: true, hasTouch: touch,
    viewport: { width: touch ? 320 : 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    return await measure(page, input);
  } finally {
    await context.close();
  }
};

try {
  const finish = beginTrace(modelPath, 'Chromium ' + browser.version() + ' capture.js ' +
    sha256(readFileSync(new URL(import.meta.url))));
  const trace = finish([await capture('keyboard'), await capture('touch')]);
  const after = loadSubject(modelPath);
  const result = evaluateInteractions({ ...after, trace, nodeVersion: process.version, buildSha256: buildDigest() }, sha256);
  process.stdout.write(canonicalJson(trace));
  process.exitCode = exitCodeForVerdict(result.verdict);
} finally {
  await browser.close();
}
