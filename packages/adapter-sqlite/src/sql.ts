export interface MetadataFilter {
  kinds?: readonly string[] | undefined;
  tags?: readonly string[] | undefined;
}

export function placeholders(values: readonly unknown[]): string {
  return values.map(() => "?").join(",");
}

export function allOf(conditions: readonly string[]): string {
  return conditions.join(" AND ");
}

/** Conditions on the `pages p` table for kind (any of) and tag (all of) filters. */
export function metadataConditions(filter: MetadataFilter): {
  conditions: string[];
  parameters: string[];
} {
  const conditions: string[] = [];
  const parameters: string[] = [];
  if (filter.kinds !== undefined && filter.kinds.length > 0) {
    conditions.push(`p.kind IN (${placeholders(filter.kinds)})`);
    parameters.push(...filter.kinds);
  }
  for (const tag of filter.tags ?? []) {
    conditions.push(
      "EXISTS (SELECT 1 FROM json_each(p.tags) WHERE json_each.value = ?)",
    );
    parameters.push(tag);
  }
  return { conditions, parameters };
}
