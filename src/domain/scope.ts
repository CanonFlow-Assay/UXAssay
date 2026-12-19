import type { Hasher, ScopeFileDisposition, SourceFileKind, UxPolicy } from './model.js';

export const normalizePosix = (p: string): string => p.replaceAll('\\', '/');

const globToRegExp = (pattern: string): RegExp => {
  const norm = normalizePosix(pattern).replace(/^(?:\.\/)+/, '');
  let regex = '^';
  let i = 0;
  while (i < norm.length) {
    const ch = norm.slice(i, i + 1);
    const next = norm.slice(i + 1, i + 2);
    const after = norm.slice(i + 2, i + 3);
    if (ch === '*' && next === '*') {
      if (after === '/') {
        regex += '(?:.*/)?';
        i += 3;
      } else {
        regex += '.*';
        i += 2;
      }
    } else if (ch === '*') {
      regex += '[^/]*';
      i += 1;
    } else if (ch === '{') {
      const end = norm.indexOf('}', i + 1);
      const options = norm.slice(i + 1, end);
      if (end < 0 || !/^[\w-]+(?:,[\w-]+)+$/.test(options)) return /^(?!)/;
      regex += '(?:' + options.replaceAll(',', '|') + ')';
      i = end + 1;
    } else if (ch === '?') {
      regex += '[^/]';
      i += 1;
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regex += `\\${ch}`;
      i += 1;
    } else {
      regex += ch;
      i += 1;
    }
  }
  regex += '$';
  return new RegExp(regex);
};

interface SourceSelection {
  readonly files: readonly { readonly path: string; readonly kind: SourceFileKind }[];
  readonly unobservedCategories: readonly string[];
}

// Discovery, post-command observation and offline replay use the same selectors.
export const selectSources = (policy: UxPolicy, paths: readonly string[]): SourceSelection => {
  const groups: readonly {
    readonly name: string;
    readonly kind: SourceFileKind;
    readonly globs: readonly string[];
  }[] = [
    { name: 'interactions', kind: 'interaction-json', globs: [...new Set(policy.requiredCommands.flatMap(
      (spec) => spec.interactions ? [spec.interactions.model] : []))] },
    { name: 'supportGlobs', kind: 'support', globs: policy.supportGlobs ?? [] },
    { name: 'composeGlobs', kind: 'compose-kotlin', globs: policy.composeGlobs },
    { name: 'webHtmlGlobs', kind: 'web-html', globs: policy.webHtmlGlobs },
    { name: 'webCssGlobs', kind: 'web-css', globs: policy.webCssGlobs },
    { name: 'webScriptGlobs', kind: 'web-ts', globs: policy.webScriptGlobs },
    { name: 'a2uiGlobs', kind: 'a2ui-json', globs: policy.a2uiGlobs }
  ];

  const selections = groups.map(({ name, kind, globs }) => {
    const patterns = globs.map((glob) => ({ glob, regex: globToRegExp(glob) }));
    const matches = paths.filter((path) => patterns.some(({ regex }) => regex.test(path)));
    const missing = matches.length === 0 && globs.length > 0
      ? [name]
      : patterns.filter(({ regex }) => !matches.some((path) => regex.test(path)))
          .map(({ glob }) => `${name}:${glob}`);
    return {
      files: matches.map((path) => ({
        path,
        kind: scriptKind(kind, path)
      })),
      missing
    };
  });
  return {
    files: selections.flatMap((s) => s.files),
    unobservedCategories: selections.flatMap((s) => s.missing)
  };
};

const scriptKind = (kind: SourceFileKind, path: string): SourceFileKind =>
  kind === 'web-ts' && /\.m?js$/.test(path) ? 'web-js' : kind;

export const closureDigest = (files: readonly Pick<ScopeFileDisposition, 'path' | 'sha256'>[], hash: Hasher): string =>
  hash(files.map((d) => `${d.path}:${d.sha256}`).join('\n'));
