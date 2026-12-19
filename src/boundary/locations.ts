// Index keys and array entries in already parsed JSON. Escaped strings and
// duplicate property names in different objects retain their own offsets.
export const jsonOffsets = (text: string): ReadonlyMap<string, number> => {
  const offsets = new Map<string, number>();
  const tokens = text.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}[\],:]|[^"\s{}[\],:]+/g);
  const parseValue = (path: string, token: RegExpExecArray, depth: number): void => {
    if (depth > 128 || offsets.size > 250_000) throw new Error('JSON location budget exceeded');
    const object = token[0] === '{';
    if (!object && token[0] !== '[') return;
    let index = 0;
    for (let t = tokens.next(); !t.done; t = tokens.next()) {
      if (t.value[0] === '}' || t.value[0] === ']') return;
      if (t.value[0] === ',') continue;
      const key: unknown = object ? JSON.parse(t.value[0]) : String(index++);
      if (typeof key !== 'string') throw new Error('Expected a JSON key');
      const child = path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
      offsets.set(child, t.value.index);
      if (object) tokens.next();
      const value = object ? tokens.next() : t;
      if (!value.done) parseValue(child, value.value, depth + 1);
    }
  };
  const first = tokens.next();
  if (!first.done) parseValue('', first.value, 0);
  return offsets;
};
