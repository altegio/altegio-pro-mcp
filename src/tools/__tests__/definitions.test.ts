import * as defs from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { allToolEntries } from '../inventory.js';

const tools = (Object.values(defs) as unknown[]).filter(
  (t): t is DefinedTool =>
    !!t && typeof t === 'object' && 'toMcpTool' in t && 'meta' in t
);

describe('factory tool definitions', () => {
  // Includes the temporary legacy reports, five decision-ready analytics tools
  // the nine inventory tools, visits_add_product and visits_remove_product,
  // and the four tools of the curated-tool dispatcher.
  it('exposes all factory-defined tools', () => {
    expect(tools.length).toBe(175);
  });

  it('every tool produces a valid MCP spec', () => {
    for (const tool of tools) {
      const spec = tool.toMcpTool();
      expect(typeof spec.name).toBe('string');
      expect(spec.name.length).toBeGreaterThan(0);
      expect(spec.description.length).toBeGreaterThan(0);
      expect(spec.inputSchema).toMatchObject({ type: 'object' });
      // $schema is stripped so the shape matches hand-written MCP schemas
      expect(spec.inputSchema.$schema).toBeUndefined();
    }
  });

  it('read tools are marked readOnlyHint and delete tools destructiveHint', () => {
    expect(defs.getStaffTool.toMcpTool().annotations?.readOnlyHint).toBe(true);
    expect(defs.deleteStaffTool.toMcpTool().annotations?.destructiveHint).toBe(
      true
    );
    expect(
      defs.deleteAppointmentTool.toMcpTool().annotations?.destructiveHint
    ).toBe(true);
    expect(
      defs.deleteServiceCategoryTool.toMcpTool().annotations?.destructiveHint
    ).toBe(true);
    expect(
      defs.clientsDeleteTool.toMcpTool().annotations?.destructiveHint
    ).toBe(true);
    expect(
      defs.analyticsDeleteAssistantReportTool.toMcpTool().annotations
        ?.destructiveHint
    ).toBe(true);
    expect(
      defs.deleteBookingFormTool.toMcpTool().annotations?.destructiveHint
    ).toBe(true);
    expect(
      defs.removeLocationUserTool.toMcpTool().annotations?.destructiveHint
    ).toBe(true);
  });

  it('team_members_list preserves required location_id and outputSchema', () => {
    const spec = defs.getStaffTool.toMcpTool();
    expect(spec.inputSchema.properties).toHaveProperty('location_id');
    expect(spec.inputSchema.required).toContain('location_id');
    expect(spec.outputSchema).toBeDefined();
  });

  it('tool names are unique', () => {
    const names = tools.map((t) => t.meta.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('requires a string-or-null next_step in every tool output contract', () => {
    for (const { spec } of allToolEntries()) {
      expect({ name: spec.name, schema: spec.outputSchema }).toMatchObject({
        name: spec.name,
        schema: {
          type: 'object',
          properties: { next_step: { type: ['string', 'null'] } },
          required: expect.arrayContaining(['next_step']),
        },
      });
    }
  });
});
