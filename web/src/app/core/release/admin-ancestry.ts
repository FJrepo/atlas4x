/** Parent IDs in breadth-first order, including alternate hierarchies. */
export function adminAncestors(
  unit: { id: string; parents?: readonly string[] },
  units: ReadonlyMap<string, { parents?: readonly string[] }>,
): Set<string> {
  const ids = new Set(unit.parents ?? []);
  for (const id of ids) {
    for (const parent of units.get(id)?.parents ?? []) ids.add(parent);
  }
  ids.delete(unit.id);
  return ids;
}
