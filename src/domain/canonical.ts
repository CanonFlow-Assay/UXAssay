import { compareText, mergeSort } from './model.js';

const normalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (typeof value !== 'object' || value === null) return value;
  const entries = mergeSort(Object.entries(value), ([a], [b]) => compareText(a, b));
  return Object.fromEntries(entries.map(([key, item]) => [key, normalizeValue(item)]));
};

export const canonicalJson = (value: unknown): string =>
  `${JSON.stringify(normalizeValue(value), null, 2)}\n`;
