import type { KeyValueToken, ObservedSourceFile } from '../domain/model.js';
import { codeOnly, cssOnly } from '../domain/sources.js';
import { objectValue } from './interaction-decoder.js';
import { jsonOffsets } from './locations.js';

type Color = { readonly value: string; readonly origin: { readonly path: string; readonly offset: number } };
type Mode = 'light' | 'dark';
type Declaration = Color & { readonly mode: Mode; readonly name: string };

// Limit the CSS import to simple :root blocks. Unsupported cascades and
// ambiguous definitions do not silently fall back to a declared hex value.
const cssDeclarations = (file: ObservedSourceFile): readonly Declaration[] => {
  const content = cssOnly(file.content);
  const stack: string[] = [];
  const declarations: Declaration[] = [];
  for (const part of content.matchAll(/([^{}]*)[{}]/g)) {
    const body = part.at(1) ?? '';
    if (part[0].endsWith('{')) {
      stack.push(body.trim());
      continue;
    }
    const selector = stack.pop();
    if (selector !== ':root') continue;
    const context = stack.join(' ');
    const mode = /^@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)$/i.test(context) ? 'dark' :
      !context || /^@media\s*\(\s*prefers-color-scheme\s*:\s*light\s*\)$/i.test(context) ? 'light' : undefined;
    if (!mode) continue;
    for (const prop of body.matchAll(/(?:^|;)\s*(--[\w-]+)\s*:\s*([^;]+)/g)) {
      const name = prop.at(1) ?? '';
      declarations.push({ mode, name, value: prop.at(2)?.trim() ?? '',
        origin: { path: file.path, offset: part.index + prop.index + prop[0].indexOf(name) } });
    }
  }
  return declarations;
};

const dtcg = (file: ObservedSourceFile) => {
  const offsets = jsonOffsets(file.content);
  const source: unknown = JSON.parse(file.content);
  const lookup = (key: string, seen: readonly string[]): Color => {
    if (seen.length > 32 || seen.includes(key)) throw new Error('Cyclic or excessive DTCG alias: ' + key);
    let node: unknown = source;
    let type: unknown;
    let path = '';
    for (const segment of key.split('.')) {
      if (!objectValue(node) || !Object.hasOwn(node, segment)) throw new Error('Missing DTCG color: ' + key);
      type = node['$type'] ?? type;
      node = node[segment];
      path += '/' + segment.replaceAll('~', '~0').replaceAll('/', '~1');
    }
    if (!objectValue(node)) throw new Error('Invalid DTCG token: ' + key);
    type = node['$type'] ?? type;
    const value = node['$value'];
    if (typeof value === 'string' && /^\{[^{}]+\}$/.test(value) && (type === undefined || type === 'color')) {
      return lookup(value.slice(1, -1), [...seen, key]);
    }
    if (type !== 'color' || !objectValue(value) || value.colorSpace !== 'srgb' ||
        (value.alpha !== undefined && value.alpha !== 1) || !Array.isArray(value.components) ||
        value.components.length !== 3 || !value.components.every((n: unknown): n is number =>
          typeof n === 'number' && n >= 0 && n <= 1)) {
      throw new Error('Expected an opaque DTCG sRGB color: ' + key);
    }
    const hex = '#' + value.components.map((n: number) => Math.round(255 * n).toString(16).padStart(2, '0')).join('');
    return { value: hex, origin: { path: file.path, offset: offsets.get(path + '/$value') ?? 0 } };
  };
  return (key: string) => lookup(key, []);
};

export const paletteReader = (files: readonly ObservedSourceFile[]) => {
  const css = files.filter((f) => f.kind === 'web-css').flatMap(cssDeclarations);
  const colors = files.filter((f) => f.kind === 'compose-kotlin').flatMap((f) =>
    [...codeOnly(f.content).matchAll(/\bval\s+(\w+)\s*=\s*Color\(\s*0xFF([0-9A-F]{6})\s*\)/gi)].map((m) => ({
      name: m.at(1), value: '#' + (m.at(2) ?? ''), origin: { path: f.path, offset: m.index }
    })));
  const libraries = new Map<string, ReturnType<typeof dtcg>>();
  const unique = (matches: readonly Color[], key: string): Color => {
    const result = matches.at(0);
    if (!result || matches.length !== 1) throw new Error('Expected one selected source declaration for ' + key);
    return result;
  };
  return (mode: Mode, palette: readonly KeyValueToken[]): readonly KeyValueToken[] => palette.map((token) => {
    const { key, value } = token;
    const property = /^css\((--[\w-]+)\)$/.exec(value)?.at(1);
    const kotlin = /^compose\((\w+)\)$/.exec(value)?.at(1);
    const library = /^dtcg\(([^#]+)#([^#]+)\)$/.exec(value);
    const path = library?.at(1);
    const name = library?.at(2);
    let color: Color;
    if (property) color = unique(css.filter((entry) => entry.name === property && entry.mode === mode), value);
    else if (kotlin) color = unique(colors.filter((entry) => entry.name === kotlin), value);
    else if (path && name) {
      const file = files.find((f) => f.kind === 'support' && f.path === path);
      if (!file) throw new Error('Select the DTCG input in supportGlobs: ' + path);
      const reader = libraries.get(path) ?? dtcg(file);
      libraries.set(path, reader);
      color = reader(name);
    } else return token;
    if (!/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color.value)) throw new Error('Unsupported source color: ' + value);
    return { key, value: color.value, origin: color.origin };
  });
};
