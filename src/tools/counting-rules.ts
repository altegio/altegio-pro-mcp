/**
 * `counting_rules`: the one-line "what this number counts" of every metric an
 * analytics tool returns, carried in the tool's own result.
 *
 * Most hosts never read the glossary resource, and tool descriptions have no
 * room left in the listing budget, so the short rule of each metric in
 * `METRIC_DEFINITIONS` travels with the numbers it explains. A tool without
 * registry entries is left unchanged.
 */
import { METRIC_DEFINITIONS } from '../capabilities/analytics/metrics-registry.js';

export interface CountingRule {
  readonly field: string;
  readonly rule: string;
}

const RULES_BY_TOOL: ReadonlyMap<string, readonly CountingRule[]> = (() => {
  const byTool = new Map<string, CountingRule[]>();
  for (const metric of METRIC_DEFINITIONS) {
    const rules = byTool.get(metric.tool) ?? [];
    rules.push({ field: metric.field ?? metric.key, rule: metric.rule });
    byTool.set(metric.tool, rules);
  }
  return byTool;
})();

/** The tool's rules in registry order, or `undefined` when it has none. */
export function countingRulesFor(
  toolName: string
): readonly CountingRule[] | undefined {
  return RULES_BY_TOOL.get(toolName);
}

const countingRulesSchema = {
  type: 'array',
  description:
    'What each number of this result counts: the field path and a one-line rule. State the rule when reporting the number.',
  items: {
    type: 'object',
    properties: { field: { type: 'string' }, rule: { type: 'string' } },
    required: ['field', 'rule'],
    additionalProperties: false,
  },
};

/** Declare `counting_rules` in the success contract of a tool that has rules. */
export function withCountingRulesSchema(
  toolName: string,
  schema: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!schema || !RULES_BY_TOOL.has(toolName)) return schema;
  const properties = schema.properties;
  return {
    ...schema,
    properties: {
      ...(properties !== null && typeof properties === 'object'
        ? properties
        : {}),
      counting_rules: countingRulesSchema,
    },
    required: [
      ...(Array.isArray(schema.required) ? schema.required : []),
      'counting_rules',
    ],
  };
}

/** Add the tool's rules to a successful structured payload. */
export function withCountingRules(
  toolName: string,
  structuredContent: unknown
): unknown {
  const rules = RULES_BY_TOOL.get(toolName);
  if (
    !rules ||
    structuredContent === null ||
    typeof structuredContent !== 'object' ||
    Array.isArray(structuredContent)
  ) {
    return structuredContent;
  }
  return { ...structuredContent, counting_rules: rules };
}
