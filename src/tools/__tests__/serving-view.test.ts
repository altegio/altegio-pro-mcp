import { describe, it, expect } from '@jest/globals';
import {
  currentView,
  listedOnView,
  runOnView,
  signInInstruction,
  type ServingView,
} from '../serving-view.js';
import { describeOperation } from '../executor/describe.js';

/** A view serving only `served`; everything else lives on one other address. */
function viewServing(...served: string[]): ServingView {
  return {
    serves: (name) => served.includes(name),
    addressesServing: (name) =>
      name === 'gone_tool' ? [] : ['https://example.test/pro'],
  };
}

describe('serving view', () => {
  it('counts every tool as served outside a call', () => {
    expect(currentView().serves('anything_at_all')).toBe(true);
    expect(signInInstruction('x_list')).toBe(
      'Authentication required. Call auth_login before using x_list.'
    );
  });

  it('does not send a caller of an API v3 tool to the password login', () => {
    // It gives the old sign-in, which the same tool then refuses.
    const text = signInInstruction('resources_list');
    expect(text).toContain('Authentication required');
    expect(text).not.toContain('Call auth_login');
    expect(text).toContain('auth_login gives the old sign-in');
  });

  it('binds the view for the call only', async () => {
    const view = viewServing('x_list');
    await runOnView(view, async () => {
      await Promise.resolve();
      expect(currentView()).toBe(view);
    });
    expect(currentView()).not.toBe(view);
  });

  it('sends a signed-out caller to the host where password login is withheld', () => {
    runOnView(viewServing('x_list'), () => {
      const text = signInInstruction('x_list');
      expect(text).not.toContain('auth_login');
      expect(text).toContain('reconnect Altegio there, then retry');
    });
  });

  it('lists a spec unchanged when the view serves everything it names', () => {
    const spec = {
      name: 'x_list',
      description: 'Find the id with y_get.',
      inputSchema: {},
    };
    expect(
      listedOnView(spec, viewServing('y_get'), ['x_list', 'y_get'])
    ).toEqual(spec);
  });

  it('lists no output schema, no default hints and no additionalProperties', () => {
    const spec = {
      name: 'x_list',
      description: 'Lists x.',
      inputSchema: {
        type: 'object',
        properties: { nested: { type: 'object', additionalProperties: false } },
        additionalProperties: false,
      },
      outputSchema: { type: 'object' },
      annotations: {
        title: 'X',
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    };
    const listed = listedOnView(spec, viewServing(), ['x_list']);
    expect(listed).not.toHaveProperty('outputSchema');
    expect(listed.annotations).toEqual({ title: 'X', readOnlyHint: true });
    expect(listed.inputSchema).toEqual({
      type: 'object',
      properties: { nested: { type: 'object' } },
    });
    expect(spec.outputSchema).toEqual({ type: 'object' });
    // The definition itself is untouched.
    expect(spec.inputSchema.properties.nested).toEqual({
      type: 'object',
      additionalProperties: false,
    });
  });

  it('drops minimum 1 from integer ids and pages only, at any depth', () => {
    const int1 = { type: 'integer', minimum: 1 };
    const spec = {
      name: 'x_list',
      description: 'Lists x.',
      inputSchema: {
        type: 'object',
        properties: {
          location_id: int1,
          page: int1,
          page_size: { ...int1, maximum: 100 },
          tag_ids: { type: 'array', items: int1 },
          seats: int1,
          amount: { type: 'number', minimum: 1 },
          lines: {
            type: 'array',
            items: {
              type: 'object',
              properties: { id: int1, quantity: int1 },
            },
          },
          client_id: { anyOf: [int1, { type: 'null' }] },
        },
      },
    };
    expect(listedOnView(spec, viewServing(), ['x_list']).inputSchema).toEqual({
      type: 'object',
      properties: {
        location_id: { type: 'integer' },
        page: { type: 'integer' },
        page_size: { type: 'integer', maximum: 100 },
        tag_ids: { type: 'array', items: { type: 'integer' } },
        seats: int1,
        amount: { type: 'number', minimum: 1 },
        lines: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'integer' }, quantity: int1 },
          },
        },
        client_id: { anyOf: [{ type: 'integer' }, { type: 'null' }] },
      },
    });
  });

  it('appends where each withheld tool is served, grouped by address', () => {
    const spec = {
      name: 'x_list',
      description: 'Then change it with y_update or z_delete.',
      inputSchema: {
        properties: { id: { description: 'From gone_tool.' } },
      },
    };
    const listed = listedOnView(spec, viewServing(), [
      'x_list',
      'y_update',
      'z_delete',
      'gone_tool',
      'y_update_more',
    ]);
    expect(listed.description).toBe(
      'Then change it with y_update or z_delete. Not served on this address: ' +
        '`y_update`, `z_delete` (served on https://example.test/pro); ' +
        '`gone_tool` (not served by this deployment).'
    );
  });

  it('points a read at the executor where its curated tool is not served', () => {
    runOnView(viewServing('api_call_operation'), () => {
      const text = describeOperation(
        'chain_loyalty_membership_types_list'
      ).text;
      expect(text).toContain(
        'The curated tool `memberships_list_types` covers this, but this address does not serve it (it is served on https://example.test/pro); here, use `api_call_operation`.'
      );
      expect(text).toContain(
        'Auth: signed-in user required (the app this connection runs in signs it in).'
      );
    });
  });
});
