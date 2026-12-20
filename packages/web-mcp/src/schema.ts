// The closed subset used by the direct sempods MCP read catalogue.
export type Args = Record<string, unknown>;
export type Property = {
  type: 'string' | 'boolean' | 'integer' | 'array';
  description?: string;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  items?: Property;
};
type Field = Property | { anyOf: Field[] };
export type Schema = {
  type: 'object';
  properties: Record<string, Field>;
  additionalProperties: false;
  required?: string[];
};
export type Definition = {
  name: string;
  description: string;
  inputSchema: Schema;
};

export class ReadError extends Error {}

export function define(
  name: string,
  description: string,
  properties: Schema['properties'] = {},
  required: string[] = [],
): Definition {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties,
      additionalProperties: false,
      required,
    },
  };
}

export const iri = { type: 'string', minLength: 1 } as const;
export const targets = {
  type: 'array',
  items: iri,
  description:
    'Optional Pod URLs from list_pods. Omit for all. [] selects none.',
} as const;

export function isRecord(value: unknown): value is Args {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function supported(rule: unknown): rule is Property {
  if (!isRecord(rule)) return false;
  switch (rule.type) {
    case 'string':
    case 'integer':
    case 'boolean':
      return true;
    case 'array':
      return isRecord(rule.items) && rule.items.type === 'string';
    default:
      return false;
  }
}

// Project a closed Pod schema before registration. Unknown optional fields are
// absent from both discovery and validation. Never discard an actual argument.
export function readSchema(schema: unknown): Schema | undefined {
  if (
    !isRecord(schema) ||
    schema.type !== 'object' ||
    schema.additionalProperties !== false ||
    !isRecord(schema.properties) ||
    Object.hasOwn(schema.properties, 'targets')
  )
    return;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).filter(
      (entry): entry is [string, Property] => supported(entry[1]),
    ),
  );
  const { required = [] } = schema;
  if (
    !Array.isArray(required) ||
    !required.every(
      (k) => typeof k === 'string' && Object.hasOwn(properties, k),
    )
  )
    return;
  return { type: 'object', properties, required, additionalProperties: false };
}

// A page offers one tool per name. Keep each Pod's own contract intact for
// validation immediately before dispatch, including on a targeted call.
export function pageRead(versions: Definition[]): Definition {
  const first = versions[0]!;
  const required = first.inputSchema.required?.filter((key) =>
    versions.every((tool) => tool.inputSchema.required?.includes(key)),
  );
  const fields = new Map<string, Map<string, Field>>();
  for (const { inputSchema } of versions) {
    for (const [key, rule] of Object.entries(inputSchema.properties)) {
      const choices = fields.get(key) ?? new Map<string, Field>();
      choices.set(JSON.stringify(rule), rule);
      fields.set(key, choices);
    }
  }
  const properties = Object.fromEntries(
    [...fields].map(([key, choices]) => {
      const rules = [...choices.values()];
      return [key, rules.length === 1 ? rules[0]! : { anyOf: rules }] as const;
    }),
  );
  return define(
    first.name,
    first.description,
    { ...properties, targets },
    required,
  );
}

function valid(value: unknown, rule: Field): boolean {
  if (!('type' in rule))
    return rule.anyOf.some((choice) => valid(value, choice));
  switch (rule.type) {
    case 'array':
      return (
        Array.isArray(value) &&
        value.length >= (rule.minItems ?? 0) &&
        value.every((item) => !!rule.items && valid(item, rule.items))
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= (rule.minimum ?? -Infinity) &&
        value <= (rule.maximum ?? Infinity)
      );
    case 'string':
      return (
        typeof value === 'string' &&
        !!value.trim() &&
        value.length >= (rule.minLength ?? 0)
      );
  }
}

// Validate both the registered tool and each destination's own schema.
export function validate(schema: Schema, args: Args) {
  if (
    !isRecord(args) ||
    schema.required?.some((key) => !Object.hasOwn(args, key)) ||
    Object.entries(args).some(
      ([key, value]) =>
        !Object.hasOwn(schema.properties, key) ||
        !valid(value, schema.properties[key]!),
    )
  )
    throw new ReadError('Check the arguments against the advertised schema.');
}
