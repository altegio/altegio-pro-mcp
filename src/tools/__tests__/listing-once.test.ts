/**
 * The tool list is built once and shared by all sessions. Building it turns
 * every Zod schema into JSON Schema, which takes about 0.1 s of CPU. Done for
 * each `initialize`, it kept the hosted server at its CPU limit for minutes.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { createServer } from '../../server.js';
import { getStaffTool } from '../definitions/index.js';
import { COMPACT_VIEW, DEFAULT_FACET, VIEW_KEYS } from '../facets.js';
import { allToolEntries, orderedToolEntries } from '../inventory.js';
import { listView } from '../listing.js';

describe('the tool list is built once', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('a later session converts no tool schema', async () => {
    await createServer({ http: true }).close();
    const convert = jest.spyOn(getStaffTool, 'toMcpTool');

    for (const facet of VIEW_KEYS) {
      await createServer({ http: true, facet }).close();
    }

    expect(convert).not.toHaveBeenCalled();
  });

  it('shares one listing per view and deployment options', () => {
    expect(allToolEntries()).toBe(allToolEntries());
    expect(orderedToolEntries()).toBe(orderedToolEntries());
    for (const view of VIEW_KEYS) expect(listView(view)).toBe(listView(view));

    const full = listView(DEFAULT_FACET, { defaultListing: 'full' });
    const compact = listView(DEFAULT_FACET, { defaultListing: COMPACT_VIEW });
    expect(full.tools.length).toBeGreaterThan(compact.tools.length);

    const elsewhere = { publicBaseUrl: 'https://elsewhere.example/mcp' };
    expect(JSON.stringify(listView('readonly', elsewhere).tools)).toContain(
      'https://elsewhere.example/mcp'
    );
    expect(JSON.stringify(listView('readonly').tools)).not.toContain(
      'elsewhere.example'
    );
  });

  it('serves the same list as a fresh build', () => {
    for (const view of VIEW_KEYS) {
      expect(listView(view).tools).toEqual(
        listView(view, {}, [...orderedToolEntries()]).tools
      );
    }
  });
});
