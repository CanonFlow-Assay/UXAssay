// Preserve UTF-16 offsets while excluding comments and quoted examples.
const blank = (text: string): string => text.replace(/[^\r\n]/g, ' ');

export const codeOnly = (text: string, keepStrings = false): string =>
  text.replace(/"""[\s\S]*?(?:"""|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (token) => keepStrings && !token.startsWith('/') ? token : blank(token))
    .replace(/^[ \t]*import\s+[\w.]+[ \t]*$/gm, blank);

export const cssOnly = (text: string): string => text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, blank);
export const htmlOnly = (text: string): string =>
  text.replace(/<!--[\s\S]*?(?:-->|$)|(<(script|style|textarea|title)\b[^>]*>)[\s\S]*?<\/\2\s*>/gi,
    (token, header: unknown) => typeof header === 'string' ? header + blank(token.slice(header.length)) : blank(token));

export const breakpoint = (styles: string, min: number, max: number): boolean =>
  [...styles.matchAll(/@media\s+([^{]+)\{/gi)].some((query) =>
    [...(query.at(1) ?? '').matchAll(/\(\s*(?:min-width\s*:|width\s*>=?)\s*(\d+(?:\.\d+)?)(px|rem|em)\s*\)/gi)]
      .some((part) => {
        const px = Number(part.at(1)) * (part.at(2)?.toLowerCase() === 'px' ? 1 : 16);
        return px >= min && px <= max;
      }));

export const externalAsset = (kind: string, text: string): number => {
  if (kind === 'web-html') {
    return htmlOnly(text).search(/<(?:script|link|img|source|video|audio|iframe)\b[^>]*?\s(?:src|href|srcset|poster)\s*=\s*["']?(?:https?:)?\/\//i);
  }
  if (kind === 'web-css') return cssOnly(text).search(/(?:@import\s+|url\(\s*)["']?(?:https?:)?\/\//i);
  return codeOnly(text, true).search(/(?:\b(?:import|from|fetch|importScripts|Worker)\s*\(?\s*|\.(?:src|href)\s*=\s*)["'`](?:https?:)?\/\//i);
};

export const position = (text: string, offset: number) => {
  const prefix = text.slice(0, Math.max(0, offset));
  return { line: prefix.split(/\r\n?|\n/).length, column: prefix.length - Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r')) };
};
