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
export type Schema = {
  type: 'object';
  properties: Record<string, Property>;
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

function supported(rule: unknown): boolean {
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

export function isSchema(schema: unknown): schema is Schema {
  if (
    !isRecord(schema) ||
    schema.type !== 'object' ||
    schema.additionalProperties !== false
  )
    return false;
  const props = schema.properties;
  return (
    isRecord(props) &&
    !Object.hasOwn(props, 'targets') &&
    Object.values(props).every(supported) &&
    (schema.required === undefined ||
      (Array.isArray(schema.required) &&
        schema.required.every(
          (k) => typeof k === 'string' && Object.hasOwn(props, k),
        )))
  );
}

function valid(value: unknown, rule: Property): boolean {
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
