/** Returns references that are absent from a known inventory; unknown inventories produce no hint. */
export function unresolvedReferences(references: readonly string[], available: ReadonlySet<string> | undefined): string[] {
  return available ? references.filter(id => !available.has(id)) : []
}
