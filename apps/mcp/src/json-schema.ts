/** Builders for the JSON Schema fragments advertised by the MCP tools. */
type Property = Readonly<Record<string, unknown>>;

function described(type: string, description?: string): Property {
  return description === undefined ? { type } : { type, description };
}

export const stringProperty = (description?: string) =>
  described("string", description);

export const numberProperty = (description?: string) =>
  described("number", description);

export const booleanProperty = (description?: string) =>
  described("boolean", description);

export const stringArrayProperty = (description: string): Property => ({
  type: "array",
  items: stringProperty(),
  description,
});

export const enumProperty = (values: readonly string[]): Property => ({
  ...stringProperty(),
  enum: values,
});

export function objectSchema(
  properties: Readonly<Record<string, Property>>,
  required?: readonly string[],
) {
  const schema = { type: "object" as const, properties };
  return required === undefined ? schema : { ...schema, required };
}
