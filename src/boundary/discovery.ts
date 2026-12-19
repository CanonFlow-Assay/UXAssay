import { codeOnly } from '../domain/sources.js';
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import type { Pattern } from '../domain/interactions.js';
import { compareText, UXASSAY_VERSION } from '../domain/model.js';
import { canonicalJson, sha256 } from './canonical.js';
import { decodeA2uiProtocolMessages, decodeUxContractJson } from './decoder.js';
import { canonicalInput, readRegular } from './interaction-runner.js';
import { buildDigest } from './producer.js';

type Candidate = {
  readonly id: string;
  readonly pattern: Pattern;
  readonly kind: string;
};

const ignored = new Set(['node_modules', 'artifacts', 'dist', 'build', 'target']);
const adapter = (path: string) => {
  if (/\.html?$/i.test(path)) return 'html-lexical';
  if (path.endsWith('.a2ui.json')) return 'a2ui-final';
  if (basename(path) === 'ux-contract.json') return 'declared-flow';
  if (path.endsWith('.kt')) return 'compose-lexical';
  return undefined;
};

// Inventory tokens only. Never render, invoke scripts, follow links or retain entered values.
const html = (source: string): readonly Candidate[] => {
  const found: Candidate[] = [];
  const tags = /<!--[\s\S]*?(?:-->|$)|<([a-z][\w:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  for (let match = tags.exec(source); match !== null; match = tags.exec(source)) {
    const tag = match.at(1)?.toLowerCase();
    if (!tag) continue;
    if (['script', 'style', 'textarea', 'title'].includes(tag)) {
      const end = new RegExp('</' + tag + '\\s*>', 'gi');
      end.lastIndex = tags.lastIndex;
      tags.lastIndex = end.exec(source) ? end.lastIndex : source.length;
    }
    const token = match.at(0) ?? '';
    let pattern: Pattern;
    if (tag === 'a' && /\shref\s*=/i.test(token)) pattern = 'navigate';
    else if (tag === 'select') pattern = 'select';
    else if (tag === 'button') pattern = 'submit';
    else if (tag === 'textarea') pattern = 'enter';
    else if (tag === 'input') {
      const type = /\stype\s*=\s*["']?([a-z]+)/i.exec(token)?.at(1)?.toLowerCase();
      if (type === 'hidden') continue;
      pattern = type === 'submit' || type === 'button' ? 'submit' :
        type === 'radio' || type === 'checkbox' ? 'select' : 'enter';
    } else continue;
    found.push({ id: 'offset-' + String(match.index), kind: tag, pattern });
    if (found.length > 2048) throw new Error('Too many candidate controls in HTML');
  }
  return found;
};

const compose = (source: string): readonly Candidate[] => {
  const found: Candidate[] = [];
  for (const match of codeOnly(source).matchAll(/\b(Button|TextButton|IconButton|TextField|OutlinedTextField|Switch|Checkbox|RadioButton|NavigationRailItem)\s*\(/g)) {
    const kind = match.at(1) ?? '';
    found.push({ id: 'offset-' + String(match.index), kind, pattern: kind.endsWith('TextField') ? 'enter' :
      kind === 'NavigationRailItem' ? 'navigate' : kind.endsWith('Button') ? 'submit' : 'select' });
    if (found.length > 2048) throw new Error('Too many candidate controls in Kotlin');
  }
  return found;
};

const inventory = (path: string, source: string) => {
  const kind = adapter(path);
  if (kind === 'declared-flow') {
    const raw: unknown = JSON.parse(source);
    const contract = decodeUxContractJson(raw);
    if (contract.kind === 'err') throw new Error(contract.error);
    const flows = contract.value.flows.map((flow) => ({
      id: flow.id, initial: flow.initial, states: flow.states.map((s) => ({ id: s.id, kind: s.kind })),
      transitions: flow.states.flatMap((s) => [
        ...s.transitions.map((t) => ({ from: s.id, to: t.target, event: t.event })),
        ...(s.kind === 'async' && s.onFailure ? [{ from: s.id, to: s.onFailure, event: 'onFailure' }] : [])
      ])
    }));
    return { flows, candidates: [] };
  }
  if (kind === 'a2ui-final') {
    const raw: unknown = JSON.parse(source);
    const parsed = decodeA2uiProtocolMessages(raw, path);
    if (parsed.kind === 'err') throw new Error(parsed.error);
    return { surface: parsed.value.surfaceId, candidates: parsed.value.components.flatMap((node): readonly Candidate[] => {
      const type = node.component;
      const pattern = type === 'TextField' ? 'enter' : type === 'ChoicePicker' || type === 'CheckBox' ?
        'select' : type === 'Button' || node.isPrimaryAction ? 'submit' : undefined;
      return pattern ? [{ id: node.id, kind: type, pattern }] : [];
    }) };
  }
  return { candidates: kind === 'html-lexical' ? html(source) : compose(source) };
};

const discoverPaths = (root: string): readonly string[] => {
  if (realpathSync(root) !== root) throw new Error('Discovery rejects symbolic links');
  const stack = [root];
  const files: string[] = [];
  let visited = 0;
  while (stack.length) {
    const path = stack.pop();
    if (path === undefined) break;
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw new Error('Discovery rejects symbolic links');
    if (info.isDirectory()) {
      for (const name of readdirSync(path)) {
        if (name.startsWith('.') || ignored.has(name)) continue;
        visited += 1;
        if (visited > 20000) throw new Error('Discovery entry limit exceeded. Select a smaller root');
        stack.push(join(path, name));
      }
    } else if (info.isFile() && adapter(path)) {
      files.push(path);
      if (files.length > 512) throw new Error('Discovery source limit exceeded. Select a smaller root');
    }
  }
  return files.sort(compareText);
};

export const discover = (target: string, json: boolean) => {
  const root = canonicalInput(target);
  let remaining = 16 * 1024 * 1024;
  let controls = 0;
  const files = discoverPaths(root).map((file) => {
    const path = relative(root, file).split(sep).join('/') || basename(file);
    const bytes = readRegular(file, Math.min(remaining, 4 * 1024 * 1024));
    remaining -= bytes.length;
    const info = inventory(path, new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    controls += info.candidates.length;
    if (controls > 8192) throw new Error('Discovery control limit exceeded. Select a smaller root');
    return { path, adapter: adapter(path), sha256: sha256(bytes), ...info };
  });
  const result = {
    schemaVersion: 'ux-discovery/1.0', verdict: 'Inconclusive', authoritative: false,
    producer: { version: UXASSAY_VERSION, buildSha256: buildDigest(), nodeVersion: process.version },
    files, controls,
    missingEvidence: [...(files.length === 0 ? ['no-supported-files'] : []),
      'unconfirmed-intent', 'unobserved-runtime', 'unobserved-human-comprehension'],
    next: 'Review candidate actions, define a task and capability profiles, then run verify-interactions.'
  };
  const lines = [
    'UXAssay discovery · Inconclusive · ' + String(controls) + ' candidate controls',
    ...files.map((f) => f.path + ' · ' + String(f.adapter) + ' · ' + String(f.candidates.length) + ' candidates'),
    ...result.missingEvidence, result.next
  ];
  return { exitCode: 2, output: json ? canonicalJson(result) : lines.join('\n') + '\n' };
};
