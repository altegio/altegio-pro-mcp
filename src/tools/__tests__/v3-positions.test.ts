/**
 * Creating and deleting a position through API v3: what is sent, what the
 * person is told before a deletion, and the refusals Altegio answers with.
 * `positions_update` stays on the older API (`positions-update.test.ts`).
 */
import {
  createPositionTool,
  deletePositionTool,
} from '../definitions/index.js';
import type { DefinedTool } from '../factory.js';
import { callThroughGate, confirmCall } from './helpers/v3-gate.js';
import { callV3Tool, type Reply } from './helpers/v3.js';

const problem = (status: number, code: string, detail: string): Reply => ({
  status,
  body: { type: 't', title: 'x', status, code, detail },
});

describe('positions_create', () => {
  const args = { location_id: 1, title: ' Stylist ' };
  const create = (reply: Reply, extra: Record<string, unknown> = {}) =>
    callV3Tool(createPositionTool as DefinedTool, { ...args, ...extra }, [
      reply,
    ]);

  it('sends the title and returns the position', async () => {
    const { result, sent } = await create({
      status: 201,
      body: { id: 15, object: 'position', title: 'Stylist' },
    });

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST https://api.example.test/api/v3/locations/1/positions',
    ]);
    expect(sent[0]?.body).toEqual({ title: 'Stylist' });
    expect(result.structuredContent).toEqual({
      id: 15,
      title: 'Stylist',
      next_step: null,
    });
    expect(result.content[0]?.text).toContain('Created position 15');
  });

  it('says why a location outside a chain gets no position', async () => {
    const { result } = await create(
      problem(409, 'conflict', 'The location has no active chain.')
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      'Positions belong to a chain: this location has no active chain or is not in its main chain.'
    );
    expect(result.structuredContent).toMatchObject({
      error: { http_status: 409, detail: 'The location has no active chain.' },
    });
  });

  it('sends a description to positions_update instead of dropping it', async () => {
    const { result, sent } = await callV3Tool(
      createPositionTool as DefinedTool,
      { ...args, description: 'Cuts' },
      []
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      'Set it after creation with positions_update.'
    );
    expect(sent).toEqual([]);
  });

  it('may have saved the position when the answer does not hold it', async () => {
    const { result } = await create({ status: 201 });

    expect(result.structuredContent).toMatchObject({
      error: { http_status: 201, outcome: 'unknown' },
      next_step: expect.stringContaining('positions_list') as string,
    });
  });
});

describe('positions_delete', () => {
  const args = { location_id: 1, position_id: 5 };
  const READ = 'GET /locations/1/positions/5';
  const stylist: Reply = {
    body: { id: 5, object: 'position', title: 'Stylist' },
  };
  const ask = (reply: Reply) =>
    callThroughGate('positions_delete', args, [reply]);

  it('names the position, and deletes it only after the person agreed', async () => {
    const shown = await ask(stylist);

    // One read: who holds the position is for Altegio to check.
    expect(shown.sent).toEqual([READ]);
    expect(shown.text).toContain(
      'Delete position — position 5 at location 1: "Stylist".'
    );
    expect(shown.text).toContain(
      'Altegio refuses while working team members hold it'
    );

    const done = await confirmCall('positions_delete', args, shown, [
      { status: 204 },
    ]);
    expect(done.sent).toEqual(['DELETE /locations/1/positions/5']);
    expect(done.result.isError).toBeUndefined();
    expect(done.text).toContain('Deleted position 5 from location 1');
  });

  it('asks by id when the title cannot be read', async () => {
    const shown = await ask(problem(403, 'permission_denied', 'No access'));

    expect(shown.sent).toEqual([READ]);
    expect(shown.text).toContain('Delete position — position 5 at location 1.');
    expect(shown.result.structuredContent).toMatchObject({
      status: 'confirmation_required',
    });
  });

  it('says the position is gone when it disappeared before the person agreed', async () => {
    const shown = await ask(stylist);

    const done = await confirmCall('positions_delete', args, shown, [
      problem(404, 'resource_not_found', 'Resource not found.'),
    ]);

    expect(done.result.isError).toBe(true);
    expect(done.text).toContain(
      'Not found: it may have been deleted earlier, or the id is wrong.'
    );
    expect(done.result.structuredContent).toMatchObject({
      error: { http_status: 404 },
    });
  });

  it('says how to free a position that is in use', async () => {
    const shown = await ask(stylist);

    const done = await confirmCall('positions_delete', args, shown, [
      problem(409, 'conflict', 'Working team members hold the position.'),
    ]);

    expect(done.result.isError).toBe(true);
    expect(done.text).toContain('Working team members hold the position.');
    expect(done.text).toContain(
      'Change their position in the team member settings in Altegio'
    );
    // No tool here writes the position of a team member.
    expect(done.text).not.toContain('team_members_update');
  });

  it('does not take a lost answer for a refusal', async () => {
    const { result, sent } = await callV3Tool(
      deletePositionTool as DefinedTool,
      args,
      [new DOMException('deadline exceeded', 'TimeoutError')]
    );

    expect(sent).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({
      error: { outcome: 'unknown' },
    });
  });
});
