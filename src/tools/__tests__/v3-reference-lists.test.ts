/**
 * The reference lists read from API v3 — positions, service categories and
 * team members: the request, the fields of a row, the continuation.
 */
import type { DefinedTool } from '../factory.js';
import {
  getPositionsTool,
  getServiceCategoriesTool,
  getStaffTool,
} from '../definitions/index.js';
import { callV3Tool } from './helpers/v3.js';

const ORIGIN = 'https://api.example.test/api/v3';
const list = (data: unknown[], next_cursor: string | null = null) => ({
  body: { object: 'list', has_more: next_cursor !== null, next_cursor, data },
});
const ann = {
  id: 7,
  object: 'team_member',
  name: 'Ann',
  specialization: 'Stylist',
  avatar_url: 'https://cdn.example.test/7.jpg',
  position_id: 3,
  online_booking_enabled: true,
  is_schedulable: true,
  dismissal_date: null,
  created_at: '2026-01-02T03:04:05Z',
};

interface Case {
  tool: DefinedTool;
  path: string;
  row: Record<string, unknown>;
  item: Record<string, unknown>;
  text: string[];
  empty: string;
}

const cases: Record<string, Case> = {
  positions_list: {
    tool: getPositionsTool as DefinedTool,
    path: 'positions',
    row: { id: 3, object: 'position', title: 'Senior' },
    item: { id: 3, title: 'Senior' },
    text: ['- Position 3', 'position 3 title: Senior'],
    empty: 'No positions found for this location.',
  },
  service_categories_list: {
    tool: getServiceCategoriesTool as DefinedTool,
    path: 'service_categories',
    row: {
      id: 4,
      object: 'service_category',
      name: 'Hair',
      chain_id: 9,
      weight: 10,
    },
    item: { id: 4, name: 'Hair', weight: 10, chain_id: 9 },
    text: [
      '- Category 4 · weight 10 · managed by chain 9',
      'category 4 name: Hair',
    ],
    empty: 'No service categories found for this location.',
  },
  team_members_list: {
    tool: getStaffTool as DefinedTool,
    path: 'team_members',
    row: ann,
    item: {
      id: 7,
      name: 'Ann',
      specialization: 'Stylist',
      position_id: 3,
      online_booking_enabled: true,
      is_schedulable: true,
      dismissal_date: null,
    },
    text: [
      '- Team member 7 · position id 3 · online booking on · in the work schedule',
      'team member 7 name: Ann',
      'team member 7 specialization: Stylist',
    ],
    empty: 'No working team members found for this location.',
  },
};

describe.each(Object.entries(cases))('%s', (name, testCase) => {
  const { tool, path, row, item, text, empty } = testCase;

  it('reads a page and names the cursor of the next one', async () => {
    const { result, sent } = await callV3Tool(tool, { location_id: 1 }, [
      list([row], 'abc'),
    ]);

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${ORIGIN}/locations/1/${path}?limit=25`,
    ]);
    expect(result.structuredContent).toEqual({
      items: [item],
      pagination: {
        page_size: 25,
        returned: 1,
        has_more: true,
        next_cursor: 'abc',
      },
      next_step: `Call ${name} with cursor=abc and the other arguments unchanged.`,
    });
    for (const line of [...text, 'more follow']) {
      expect(result.content[0]?.text).toContain(line);
    }
  });

  it('continues by cursor', async () => {
    const { result, sent } = await callV3Tool(
      tool,
      { location_id: 1, cursor: 'abc', page_size: 100 },
      [list([row])]
    );

    expect(Object.fromEntries(new URL(sent[0]!.url).searchParams)).toEqual({
      cursor: 'abc',
      limit: '100',
    });
    expect(result.structuredContent).toMatchObject({ next_step: null });
  });

  it('answers an empty list in the same shape', async () => {
    const { result } = await callV3Tool(tool, { location_id: 1 }, [list([])]);

    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toBe(empty);
    expect(result.structuredContent).toMatchObject({
      items: [],
      pagination: { returned: 0, has_more: false, next_cursor: null },
    });
  });
});

describe('service_categories_list', () => {
  it('explains that category_id is gone', async () => {
    const { result, sent } = await callV3Tool(
      getServiceCategoriesTool as DefinedTool,
      { location_id: 1, category_id: 0 },
      []
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      '"category_id" is retired: It never filtered by parent. Omit it.'
    );
    expect(sent).toEqual([]);
  });

  it('does not call a category of the location a chain one', async () => {
    const { result } = await callV3Tool(
      getServiceCategoriesTool as DefinedTool,
      { location_id: 1 },
      [list([{ ...cases.service_categories_list!.row, chain_id: null }])]
    );

    expect(result.content[0]?.text).not.toContain('chain');
    expect(result.structuredContent).toMatchObject({
      items: [{ id: 4, chain_id: null }],
    });
  });
});

describe('team_members_list', () => {
  const tool = getStaffTool as DefinedTool;
  const dismissed = {
    ...ann,
    position_id: null,
    online_booking_enabled: false,
    is_schedulable: false,
    dismissal_date: '2026-11-30',
  };

  it('says whom the list leaves out', () => {
    expect(tool.toMcpTool().description).toContain(
      'Dismissed team members are not listed; read one by team_member_id'
    );
  });

  it('reads one team member by id, a dismissed one too', async () => {
    const { result, sent } = await callV3Tool(
      tool,
      { location_id: 1, team_member_id: 7 },
      [{ body: dismissed }]
    );

    expect(sent.map(({ method, url }) => `${method} ${url}`)).toEqual([
      `GET ${ORIGIN}/locations/1/team_members/7`,
    ]);
    expect(result.structuredContent).toMatchObject({
      items: [{ id: 7, position_id: null, dismissal_date: '2026-11-30' }],
      pagination: { returned: 1, has_more: false, next_cursor: null },
      next_step: null,
    });
    expect(result.content[0]?.text).toContain(
      '- Team member 7 · online booking off · not in the work schedule · last working day 2026-11-30'
    );
  });

  it('refuses an id together with a cursor', async () => {
    const { result, sent } = await callV3Tool(
      tool,
      { location_id: 1, team_member_id: 7, cursor: 'abc' },
      []
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('team_member_id or cursor');
    expect(sent).toEqual([]);
  });

  it.each([
    ['the list', { location_id: 1 }],
    ['one team member', { location_id: 1, team_member_id: 7 }],
  ])('says that a refusal of %s will not change on retry', async (_, args) => {
    const { result, sent } = await callV3Tool(tool, args, [
      {
        status: 403,
        body: { status: 403, code: 'permission_denied', detail: 'No.' },
      },
    ]);

    expect(sent).toHaveLength(1);
    expect(result.isError).toBe(true);
    const text = result.content[0]?.text ?? '';
    expect(text).toContain('may not open the team member settings');
    expect(text).toContain('Retrying gives the same answer');
  });

  it('says what a 404 for an id means', async () => {
    const { result } = await callV3Tool(
      tool,
      { location_id: 1, team_member_id: 7 },
      [
        {
          status: 404,
          body: { status: 404, code: 'resource_not_found', detail: 'None.' },
        },
      ]
    );

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      'No such team member at this location: deleted, or the id is wrong.'
    );
  });
});
