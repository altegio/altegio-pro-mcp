/**
 * Compares one API v3 binding with the operation the specification describes.
 * v3 refuses an unknown or a missing field with a 422, so every difference is
 * a broken tool, not a warning.
 */
import type { ApiMapping } from '../../api-mapping.js';

export interface SpecSchema {
  type?: string | string[];
  properties?: Record<string, SpecSchema>;
  required?: string[];
  enum?: unknown[];
  oneOf?: SpecSchema[];
  anyOf?: SpecSchema[];
  items?: SpecSchema;
  additionalProperties?: boolean | SpecSchema;
  patternProperties?: Record<string, SpecSchema>;
}

export interface SpecOperation {
  operationId?: string;
  parameters?: Array<{ in: string; name: string; required?: boolean }>;
  requestBody?: {
    required?: boolean;
    content?: Record<string, { schema?: SpecSchema }>;
  };
  responses?: Record<string, unknown>;
}

const BODY_TYPES = ['application/json', 'application/merge-patch+json'];

/** The object whose fields a tool fills in, and whether it sits under a key. */
function fieldsOf(
  schema: SpecSchema | undefined,
  keyed = false
): { schema: SpecSchema; keyed: boolean } | undefined {
  if (!schema) return undefined;
  if (schema.properties) return { schema, keyed };
  const variants = schema.oneOf ?? schema.anyOf;
  if (variants) {
    // The tools create simple services only; elsewhere the other variants are
    // `null` or the same object for another kind.
    const simple = variants.find((v) =>
      v.properties?.type?.enum?.includes('simple')
    );
    for (const variant of simple ? [simple] : variants) {
      const found = fieldsOf(variant, keyed);
      if (found) return found;
    }
    return undefined;
  }
  if (schema.items) return fieldsOf(schema.items, keyed);
  const value =
    Object.values(schema.patternProperties ?? {})[0] ??
    (typeof schema.additionalProperties === 'object'
      ? schema.additionalProperties
      : undefined);
  return fieldsOf(value, true);
}

/** What is wrong with the binding, one line each; empty when nothing is. */
export function bindingProblems(
  operation: SpecOperation | undefined,
  mapping: ApiMapping
): string[] {
  if (!operation) return ['the specification has no such operation'];
  const problems: string[] = [];
  if (operation.operationId !== mapping.operationId) {
    problems.push(`operationId is ${operation.operationId}`);
  }
  const named = (where: string) =>
    (operation.parameters ?? []).filter((p) => p.in === where);
  const compare = (
    kind: string,
    sent: readonly string[],
    known: readonly string[],
    required: readonly string[]
  ) => {
    for (const name of sent) {
      if (!known.includes(name)) problems.push(`unknown ${kind} ${name}`);
    }
    for (const name of required) {
      if (!sent.includes(name)) problems.push(`missing ${kind} ${name}`);
    }
  };
  for (const [kind, where, sent] of [
    ['path parameter', 'path', mapping.pathParams],
    ['query parameter', 'query', mapping.queryParams ?? []],
  ] as const) {
    const known = named(where);
    compare(
      kind,
      sent,
      known.map((p) => p.name),
      known.filter((p) => p.required).map((p) => p.name)
    );
  }

  const sent = mapping.bodyParams ?? [];
  const content = operation.requestBody?.content ?? {};
  const body = BODY_TYPES.map((type) => content[type]?.schema).find(Boolean);
  if (!body) {
    if (sent.length > 0) problems.push('the operation takes no body');
    return problems;
  }
  const fields = fieldsOf(body);
  compare(
    'body field',
    sent,
    Object.keys(fields?.schema.properties ?? {}),
    // Under a key the value may also be null, which needs no fields.
    fields?.keyed && sent.length === 0 ? [] : (fields?.schema.required ?? [])
  );
  return problems;
}
