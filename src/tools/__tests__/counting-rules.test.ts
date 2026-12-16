/**
 * `counting_rules`: every analytics tool with metric-registry entries states,
 * in its own result, what each of its numbers counts. The handlers' data
 * sources are stubbed: what is under test is that the rules arrive, on the
 * direct path and through `tools_call_read`, and that each rule's field path
 * stays in the tool's declared output contract.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer, type MCPServer } from '../../server.js';
import { ConfigLoader } from '../../config/schema.js';
import { METRIC_DEFINITIONS } from '../../capabilities/analytics/metrics-registry.js';
import * as analytics from '../../capabilities/analytics/use-cases.js';
import * as legacyAnalytics from '../../capabilities/analytics/legacy-use-cases.js';
import * as decisionAnalytics from '../../capabilities/analytics/decision-use-cases.js';
import * as reactivation from '../../capabilities/analytics/reactivation.js';
import * as serviceMix from '../../capabilities/analytics/service-mix.js';
import * as daily from '../../capabilities/analytics/daily-use-cases.js';
import * as cashReceipts from '../../capabilities/analytics/cash-receipts.js';
import * as payerCohorts from '../../capabilities/analytics/payer-cohorts.js';
import { orderedToolEntries } from '../inventory.js';
import { countingRulesFor } from '../counting-rules.js';

type Source = Record<string, unknown>;

/** Each tool with registry entries: its data source, and valid arguments. */
const TOOLS: Record<string, { source: Source; fn: string; args: Source }> = {
  analytics_get_overview: { source: analytics, fn: 'getOverview', args: {} },
  analytics_get_daily_series: {
    source: analytics,
    fn: 'getDailySeries',
    args: { metric: 'revenue' },
  },
  analytics_get_appointments_breakdown: {
    source: analytics,
    fn: 'getAppointmentsBreakdown',
    args: { group_by: 'source' },
  },
  analytics_get_receptionist_performance: {
    source: analytics,
    fn: 'getReceptionistPerformance',
    args: {},
  },
  analytics_get_forecast: { source: analytics, fn: 'getForecast', args: {} },
  analytics_get_day_end_report: {
    source: analytics,
    fn: 'getDayEndReport',
    args: {},
  },
  analytics_get_service_mix_trend: {
    source: serviceMix,
    fn: 'getServiceMixTrend',
    args: {},
  },
  analytics_get_client_service_penetration: {
    source: serviceMix,
    fn: 'getClientServicePenetration',
    args: { target_service_ids: [1] },
  },
  analytics_get_profit_and_loss_statement: {
    source: decisionAnalytics,
    fn: 'getProfitAndLossStatement',
    args: {},
  },
  analytics_get_capacity_heatmap: {
    source: decisionAnalytics,
    fn: 'getCapacityHeatmap',
    args: { granularity: 'weekday' },
  },
  analytics_get_inventory_reorder_risks: {
    source: decisionAnalytics,
    fn: 'getInventoryReorderRisks',
    args: {},
  },
  analytics_get_team_member_capacity: {
    source: legacyAnalytics,
    fn: 'getTeamMemberCapacity',
    args: {},
  },
  analytics_get_client_reactivation_candidates: {
    source: reactivation,
    fn: 'getClientReactivationCandidates',
    args: { last_visit_on_or_before: '2026-01-31' },
  },
  analytics_get_group_event_performance: {
    source: legacyAnalytics,
    fn: 'getGroupEventPerformance',
    args: {},
  },
  analytics_get_product_sales: {
    source: legacyAnalytics,
    fn: 'getProductSales',
    args: {},
  },
  analytics_get_cash_flow_breakdown: {
    source: legacyAnalytics,
    fn: 'getCashFlowBreakdown',
    args: {},
  },
  analytics_get_team_workload: {
    source: daily,
    fn: 'getTeamWorkload',
    args: {},
  },
  analytics_get_daily_summary: {
    source: daily,
    fn: 'getDailySummary',
    args: {},
  },
  analytics_get_client_cash_receipts: {
    source: cashReceipts,
    fn: 'getClientCashReceipts',
    args: { date_from: '2026-01-01', date_to: '2026-03-31' },
  },
  analytics_get_client_payer_cohorts: {
    source: payerCohorts,
    fn: 'getClientPayerCohorts',
    args: { date_from: '2026-01-01', date_to: '2026-03-31' },
  },
  analytics_get_client_retention: {
    source: legacyAnalytics,
    fn: 'getClientRetention',
    args: {},
  },
  analytics_get_team_member_sales: {
    source: legacyAnalytics,
    fn: 'getTeamMemberSales',
    args: {},
  },
  analytics_get_revenue_leakage: {
    source: decisionAnalytics,
    fn: 'getRevenueLeakage',
    args: {},
  },
};

const STUB = { text: 'Stubbed result.', structuredContent: { stub: true } };

const toolsWithRules = [...new Set(METRIC_DEFINITIONS.map((m) => m.tool))];

const registryRules = (tool: string) =>
  METRIC_DEFINITIONS.filter((m) => m.tool === tool).map((m) => ({
    field: m.field ?? m.key,
    rule: m.rule,
  }));

const declaredSchema = (tool: string) =>
  orderedToolEntries().find((entry) => entry.spec.name === tool)?.spec
    .outputSchema as Record<string, unknown> | undefined;

type Schema = Record<string, unknown>;

/** Sub-schemas reached by one path step; `[]` enters array items, `*` any key. */
function step(schemas: Schema[], segment: string): Schema[] {
  const expand = (schema: Schema): Schema[] => [
    schema,
    ...['anyOf', 'oneOf', 'allOf'].flatMap((k) =>
      Array.isArray(schema[k]) ? (schema[k] as Schema[]).flatMap(expand) : []
    ),
  ];
  const array = segment.endsWith('[]');
  const name = array ? segment.slice(0, -2) : segment;
  const found = schemas.flatMap(expand).flatMap((schema) => {
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    return name === '*'
      ? Object.values(properties)
      : Object.hasOwn(properties, name)
        ? [properties[name]!]
        : [];
  });
  if (!array) return found;
  return found
    .flatMap(expand)
    .flatMap((schema) =>
      schema.items && typeof schema.items === 'object'
        ? [schema.items as Schema]
        : []
    );
}

const resolves = (schema: Schema, path: string) =>
  path.split('.').reduce((at, segment) => step(at, segment), [schema]).length >
  0;

describe('metric registry rules', () => {
  it('gives every metric a short, unique, one-line rule', () => {
    const rules = METRIC_DEFINITIONS.map((m) => m.rule);
    for (const metric of METRIC_DEFINITIONS) {
      expect(metric.rule.length).toBeLessThanOrEqual(160);
      expect(metric.rule).toMatch(/[^.]\.$/);
      expect(metric.rule).not.toMatch(/\n/);
    }
    expect(new Set(rules).size).toBe(rules.length);
  });

  it('points every rule at a field in its tool’s declared output schema', () => {
    for (const metric of METRIC_DEFINITIONS) {
      const schema = declaredSchema(metric.tool);
      expect(schema).toBeDefined();
      const path = metric.field ?? metric.key;
      expect([metric.tool, path, resolves(schema!, path)]).toEqual([
        metric.tool,
        path,
        true,
      ]);
    }
  });

  it('declares counting_rules in the output schema of exactly those tools', () => {
    for (const entry of orderedToolEntries()) {
      const schema = entry.spec.outputSchema as Schema | undefined;
      const props = (schema?.properties ?? {}) as Schema;
      expect([entry.spec.name, Object.hasOwn(props, 'counting_rules')]).toEqual(
        [entry.spec.name, toolsWithRules.includes(entry.spec.name)]
      );
    }
  });

  it('covers every tool with registry entries in this suite', () => {
    expect(Object.keys(TOOLS).sort()).toEqual([...toolsWithRules].sort());
  });
});

describe('counting_rules in tool results', () => {
  let credentialsDir: string;
  let server: MCPServer;
  let client: Client;
  let priorDir: string | undefined;
  let priorToken: string | undefined;

  beforeEach(async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('Unexpected network request in test'));
    priorDir = process.env.CREDENTIALS_DIR;
    priorToken = process.env.ALTEGIO_USER_TOKEN;
    credentialsDir = mkdtempSync(join(tmpdir(), 'altegio-counting-rules-'));
    process.env.CREDENTIALS_DIR = credentialsDir;
    process.env.ALTEGIO_USER_TOKEN = 'synthetic-token';
    ConfigLoader.getInstance().reset();
    server = createServer();
    client = new Client({ name: 'counting-rules-test', version: '1' });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterEach(async () => {
    await client.close();
    await server.close();
    jest.restoreAllMocks();
    if (priorDir === undefined) delete process.env.CREDENTIALS_DIR;
    else process.env.CREDENTIALS_DIR = priorDir;
    if (priorToken === undefined) delete process.env.ALTEGIO_USER_TOKEN;
    else process.env.ALTEGIO_USER_TOKEN = priorToken;
    ConfigLoader.getInstance().reset();
    rmSync(credentialsDir, { recursive: true, force: true });
  });

  const stub = (tool: string, impl: () => Promise<unknown>) => {
    const { source, fn } = TOOLS[tool]!;
    return jest
      .spyOn(source as Record<string, () => Promise<unknown>>, fn)
      .mockImplementation(impl);
  };

  const args = (tool: string) => ({ location_id: 1, ...TOOLS[tool]!.args });

  const structured = (result: Awaited<ReturnType<Client['callTool']>>) =>
    result.structuredContent as Record<string, unknown> | undefined;

  it.each(toolsWithRules)(
    '%s carries its rules when called directly',
    async (tool) => {
      const source = stub(tool, async () => STUB);
      const result = await client.callTool({
        name: tool,
        arguments: args(tool),
      });
      expect(source).toHaveBeenCalledTimes(1);
      expect(result.isError).toBeFalsy();
      expect(structured(result)).toEqual({
        stub: true,
        counting_rules: registryRules(tool),
        next_step: null,
      });
      expect(countingRulesFor(tool)).toEqual(registryRules(tool));
    }
  );

  // The dispatcher runs only what the view does not list; the overview is
  // listed wherever the dispatcher is, so it is always called directly.
  const dispatched = toolsWithRules.filter(
    (tool) => tool !== 'analytics_get_overview'
  );

  it.each(dispatched)(
    '%s carries its rules through tools_call_read',
    async (tool) => {
      const source = stub(tool, async () => STUB);
      const result = await client.callTool({
        name: 'tools_call_read',
        arguments: { tool, arguments: args(tool) },
      });
      expect(source).toHaveBeenCalledTimes(1);
      expect(result.isError).toBeFalsy();
      expect(structured(result)).toEqual({
        stub: true,
        counting_rules: registryRules(tool),
        next_step: null,
      });
    }
  );

  it('refuses the listed overview through tools_call_read, without rules', async () => {
    const tool = 'analytics_get_overview';
    const source = stub(tool, async () => STUB);
    const result = await client.callTool({
      name: 'tools_call_read',
      arguments: { tool, arguments: args(tool) },
    });
    expect(source).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(structured(result)).not.toHaveProperty('counting_rules');
  });

  it('leaves them out of an error result', async () => {
    const tool = 'analytics_get_overview';
    stub(tool, async () => {
      throw new Error('synthetic failure');
    });
    const result = await client.callTool({ name: tool, arguments: args(tool) });
    expect(result.isError).toBe(true);
    expect(structured(result)).not.toHaveProperty('counting_rules');
  });

  it('leaves them out of a partial result the handler marks as an error', async () => {
    const tool = 'analytics_get_overview';
    stub(tool, async () => ({ ...STUB, isError: true }));
    const result = await client.callTool({ name: tool, arguments: args(tool) });
    expect(result.isError).toBe(true);
    expect(structured(result)).not.toHaveProperty('counting_rules');
  });

  it('leaves a tool without registry entries unchanged', async () => {
    const tool = 'analytics_get_client_sales';
    expect(countingRulesFor(tool)).toBeUndefined();
    const source = jest
      .spyOn(legacyAnalytics, 'getClientSales')
      .mockResolvedValue(STUB as never);
    const result = await client.callTool({
      name: tool,
      arguments: { location_id: 1 },
    });
    expect(source).toHaveBeenCalledTimes(1);
    expect(result.isError).toBeFalsy();
    expect(structured(result)).not.toHaveProperty('counting_rules');
  });
});
