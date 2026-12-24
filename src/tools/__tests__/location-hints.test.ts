/**
 * What the server says about finding a location. `locations_list` takes an
 * Altegio OAuth sign-in only, and shows the details of a location by id: a
 * hint that forgets either sends the agent into a refusal or an empty answer.
 */
import { DEFAULT_SERVER_INSTRUCTIONS } from '../../config/schema.js';
import { FinanceAdapter } from '../../api/v1/finance-adapter.js';
import { clearTimezoneCache } from '../../capabilities/analytics/location-timezone.js';
import { createFinancialTransaction } from '../../capabilities/finance/use-cases.js';
import { getPrompt, promptModules } from '../../prompts/index.js';
import type { AltegioClient } from '../../providers/altegio-client.js';
import { loginTool } from '../definitions/index.js';

describe('after a password login', () => {
  const login = async () => {
    const client = {
      login: async () => ({ success: true }),
    } as unknown as AltegioClient;
    return loginTool.createHandler(client)({
      email: 'someone@example.com',
      password: 'synthetic',
    });
  };

  it('asks the user for the location: the list refuses this sign-in', async () => {
    const { structuredContent } = await login();
    const { next_step } = structuredContent as { next_step: string };

    expect(next_step).toMatch(/^Ask the user for the location_id/);
    expect(next_step).not.toMatch(/Call locations_list/);
  });

  it('says in the description which tools the sign-in opens', () => {
    const { description } = loginTool.toMcpTool();

    expect(description).not.toContain('operations (locations_list');
    expect(description).toMatch(/API v3.*locations_list.*refuse/);
  });

  it('is said in the server instructions', () => {
    expect(DEFAULT_SERVER_INSTRUCTIONS).toContain(
      'then locations_list for a location_id (stdio auth_login: ask the user)'
    );
  });

  it('is said in the setup walkthrough', async () => {
    const { messages } = await getPrompt(
      promptModules,
      'onboarding_walkthrough'
    );
    const { text } = messages[0]!.content as { text: string };

    expect(text).toContain('call locations_list and let me pick one');
    expect(text).toMatch(/auth_login.*ask me for the location_id/s);
  });
});

describe('a time zone that is missing', () => {
  // Every sign-in records transactions, so the way out may not need API v3.
  const HINT =
    'The transaction was not saved. Retry once; if it repeats, ask the user to check the time zone in the location settings in Altegio.';
  const client = {
    getCompanies: async () => [],
    getLocation: async () => ({ id: 1 }),
  } as unknown as AltegioClient;

  beforeEach(clearTimezoneCache);

  it('is checked in Altegio, says the adapter', async () => {
    await expect(
      FinanceAdapter.forClient(client).createFinancialTransaction(
        1,
        {} as never
      )
    ).rejects.toThrow(HINT);
  });

  it('is checked in Altegio, says the tool', async () => {
    await expect(
      createFinancialTransaction(client, { location_id: 1 } as never)
    ).rejects.toThrow(HINT);
  });
});
