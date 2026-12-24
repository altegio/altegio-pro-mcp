/**
 * `ALTEGIO_API_V3_BASE` from the environment to the address a request goes to.
 * `server.ts` copies the client's settings field by field, so one left out
 * there would be lost without an error.
 */
import type { AltegioClient } from '../providers/altegio-client.js';
import { ConfigLoader } from '../config/schema.js';
import { createServer } from '../server.js';
import { registerTools } from '../tools/registry.js';

jest.mock('../tools/registry.js', () => ({ registerTools: jest.fn() }));

const realFetch = global.fetch;

/** The address a v3 read goes to, from a client `createServer` built. */
async function v3Address(env: Record<string, string>): Promise<string> {
  Object.assign(process.env, { ALTEGIO_USER_TOKEN: 'ag_at_test', ...env });
  createServer();
  const client = jest.mocked(registerTools).mock.lastCall![1] as AltegioClient;
  const fetchMock = jest.fn(async () => new Response('{}'));
  global.fetch = fetchMock as unknown as typeof fetch;
  await client.apiV3Request('/locations/1');
  return String((fetchMock.mock.calls[0] as unknown[])[0]);
}

describe('ALTEGIO_API_V3_BASE', () => {
  beforeEach(() => ConfigLoader.getInstance().reset());

  afterEach(() => {
    global.fetch = realFetch;
    delete process.env.ALTEGIO_API_V3_BASE;
    delete process.env.ALTEGIO_USER_TOKEN;
    ConfigLoader.getInstance().reset();
  });

  it('takes the server of ALTEGIO_API_BASE when unset', async () => {
    expect(await v3Address({})).toBe('https://api.alteg.io/api/v3/locations/1');
  });

  it('reaches the client through createServer', async () => {
    expect(
      await v3Address({ ALTEGIO_API_V3_BASE: 'https://v3.example.test/api/v3' })
    ).toBe('https://v3.example.test/api/v3/locations/1');
  });
});
