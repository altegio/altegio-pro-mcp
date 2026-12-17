import {
  MAX_SEARCH_RESULTS,
  MAX_TOTAL_MATCHES,
  queryTerms,
  searchOperations,
} from '../search.js';

/**
 * Relevance is asserted on a handful of fixed business questions. The ranking
 * is deterministic by design (ADR-001 D9), so these are real regression tests:
 * a change to the weights that breaks a question fails here.
 */
describe('api_search_operations ranking', () => {
  const cases: Array<{ query: string; expect: string }> = [
    // Since the spec named it "Get team member schedules" (2026-10), the
    // location-wide read outranks the one-team-member legacy route.
    {
      query: 'team member schedule',
      expect: 'get_team_member_schedule_list',
    },
    { query: 'staff list', expect: 'list_team_members' },
    { query: 'list of services', expect: 'list_services' },
    {
      query: 'cash register transactions',
      expect: 'get_fiscal_transaction_list',
    },
    { query: 'appointments for a day', expect: 'list_appointments' },
  ];

  for (const { query, expect: expected } of cases) {
    it(`"${query}" ranks ${expected} first`, () => {
      const { hits } = searchOperations(query);
      expect(hits[0]?.operationId).toBe(expected);
    });
  }

  it('finds an operation by its exact operationId', () => {
    const { hits } = searchOperations('get_resource_list');
    expect(hits[0]?.operationId).toBe('get_resource_list');
  });

  it('matches the canonical glossary against the legacy spec vocabulary', () => {
    // The path and some summaries still say "staff"; the query says the
    // canonical thing and must still reach the operation.
    const { hits } = searchOperations('team members of a location');
    expect(hits.map((h) => h.operationId)).toContain('list_team_members');
  });

  it('matches the legacy vocabulary against canonical summaries', () => {
    const { hits } = searchOperations('master schedule');
    expect(hits.map((h) => h.operationId)).toContain(
      'get_team_member_schedule'
    );
  });

  it('names the curated tool when one already covers the operation', () => {
    const { hits } = searchOperations('staff list');
    expect(hits[0]?.tool).toBe('team_members_list');
  });

  it('shows the canonical path, not the legacy spelling', () => {
    const { hits } = searchOperations('get_appointment');
    const hit = hits.find((h) => h.operationId === 'get_appointment');
    expect(hit?.path).toBe(
      '/locations/{location_id}/appointments/{appointment_id}'
    );
  });

  it('is deterministic — the same query twice gives the same ranking', () => {
    const first = searchOperations('client visit history');
    const second = searchOperations('client visit history');
    expect(second.hits).toEqual(first.hits);
  });

  it('never returns more than the result cap', () => {
    const { hits } = searchOperations('location');
    expect(hits.length).toBeLessThanOrEqual(MAX_SEARCH_RESULTS);
  });

  it('honours the limit', () => {
    const { hits } = searchOperations('client', { limit: 3 });
    expect(hits).toHaveLength(3);
  });

  it('excludes V3 operations by default and includes them on request', () => {
    const hidden = searchOperations('oauth token', { limit: 10 });
    expect(hidden.hits.every((h) => h.source !== 'v3')).toBe(true);

    const shown = searchOperations('oauth token', {
      includePreview: true,
      limit: 10,
    });
    expect(shown.hits.some((h) => h.source === 'v3')).toBe(true);
    expect(shown.hits.find((h) => h.source === 'v3')).toMatchObject({
      status: 'available',
      callable_by_executor: false,
    });
  });

  it('finds live V2 operations without the preview flag or a version', () => {
    const { hits } = searchOperations('event dates', {
      domain: 'events',
      limit: 10,
    });
    const hit = hits.find((h) => h.operationId === 'list_event_dates');
    expect(hit).toMatchObject({ method: 'GET', tool: 'events_list_dates' });
    expect(hit).not.toHaveProperty('source');
  });

  it('lists each capability once: a superseded twin is not searchable', () => {
    const ids = searchOperations('search events', { limit: 20 }).hits.map(
      (h) => h.operationId
    );
    expect(ids).toContain('list_events');
    expect(ids).not.toContain('search_events');
    expect(ids.filter((id) => id === 'get_event')).toHaveLength(1);
    expect(ids.some((id) => id.endsWith('_v2'))).toBe(false);
  });

  it('serves each live method and path once: the V1 twin of a V2 route is gone', () => {
    const ids = searchOperations('list appointments', { limit: 10 }).hits.map(
      (h) => h.operationId
    );
    expect(ids[0]).toBe('list_appointments');
    expect(ids).not.toContain('get_appointment_list');
    expect(ids).not.toContain('listAppointments');
  });

  it('finds the canonical operation by an older id', () => {
    const { hits } = searchOperations('get_appointment_list');
    expect(hits[0]?.operationId).toBe('list_appointments');
  });

  it('caps a broad query at the relevant matches', () => {
    const { totalMatches } = searchOperations('list appointments');
    expect(totalMatches).toBeLessThanOrEqual(MAX_TOTAL_MATCHES);
  });

  it('filters by domain and by method', () => {
    const byDomain = searchOperations('list', { domain: 'positions' });
    expect(byDomain.hits.length).toBeGreaterThan(0);
    expect(byDomain.hits.every((h) => h.domain === 'positions')).toBe(true);

    const byMethod = searchOperations('client', { method: 'DELETE' });
    expect(byMethod.hits.length).toBeGreaterThan(0);
    expect(byMethod.hits.every((h) => h.method === 'DELETE')).toBe(true);
  });

  it('returns nothing for a query with no signal', () => {
    const { hits, totalMatches } = searchOperations('zzzqqqx');
    expect(hits).toEqual([]);
    expect(totalMatches).toBe(0);
  });

  it('drops stopwords and single letters from the query', () => {
    expect(queryTerms('what is the schedule of a team member')).toEqual([
      'schedule',
      'team',
      'member',
    ]);
  });
});
