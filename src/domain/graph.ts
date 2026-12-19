export const reachableFrom = (
  starts: readonly string[],
  edges: ReadonlyMap<string, readonly string[]>
): ReadonlySet<string> => {
  let frontier = starts;
  let seen = new Set(frontier);
  while (frontier.length > 0) {
    const next = frontier.flatMap((id) => edges.get(id) ?? []);
    frontier = [...new Set(next.filter((id) => !seen.has(id)))];
    seen = new Set([...seen, ...frontier]);
  }
  return seen;
};
