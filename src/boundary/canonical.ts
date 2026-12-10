import { createHash } from 'node:crypto';

export const sha256 = (content: string): string =>
  createHash('sha256').update(content, 'utf8').digest('hex');

const normalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeValue(item));
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).sort(([left], [right]) =>
      left.localeCompare(right)
    );
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      if (v !== undefined) {
        out[k] = normalizeValue(v);
      }
    }
    return out;
  }
  return value;
};

export const canonicalJson = (value: unknown): string =>
  `${JSON.stringify(normalizeValue(value), null, 2)}\n`;
