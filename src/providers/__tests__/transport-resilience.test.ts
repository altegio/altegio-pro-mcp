import { afterEach, describe, expect, it } from '@jest/globals';
import { createServer, type Server, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AltegioClient } from '../altegio-client.js';
import { failureOf } from '../../utils/errors.js';
import { httpFromClient } from '../../api/altegio-http.js';
import {
  createToolCallObservation,
  openWriteStep,
  runObservingToolCall,
} from '../../utils/tool-call-observation.js';

describe('bounded upstream transport', () => {
  const servers: Server[] = [];
  const dirs: string[] = [];
  afterEach(async () => {
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const dir of dirs.splice(0))
      rmSync(dir, { recursive: true, force: true });
  });
  const clientFor = async (handler: RequestListener) => {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    const dir = mkdtempSync(join(tmpdir(), 'altegio-deadline-'));
    dirs.push(dir);
    return new AltegioClient(
      {
        partnerToken: 'synthetic-partner',
        userToken: 'synthetic-user',
        apiBase: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        timeout: 500,
        retryConfig: { maxAttempts: 0 },
      },
      dir
    );
  };

  it.each(['headers', 'body'])(
    'bounds delayed %s and never replays a write',
    async (delay) => {
      let writes = 0;
      const client = await clientFor((_req, res) => {
        writes++;
        if (delay === 'body') {
          res.writeHead(200);
          res.write('{');
        }
        // Deliberately never finish. The client must end its own budget.
      });
      const started = performance.now();
      await expect(
        (async () => {
          const response = await httpFromClient(client).request('/auth', {
            method: 'POST',
          });
          await response.text();
        })()
      ).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(performance.now() - started).toBeLessThan(2000);
      expect(writes).toBe(1);
    }
  );

  it('honors cancellation even before admission and does not retry it', async () => {
    let requests = 0;
    const client = await clientFor((_req, res) => {
      requests++;
      res.end('{}');
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      httpFromClient(client).request('/locations', {
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(requests).toBe(0);
  });

  it('gives two requests cancelled together no answer of each other', async () => {
    const client = await clientFor((req, res) => {
      res.writeHead(req.url === '/a' ? 200 : 404);
      res.write('{');
    });
    const controller = new AbortController();
    const http = httpFromClient(client);
    const responses = await Promise.all(
      ['/a', '/b'].map((path) =>
        http.request(path, { signal: controller.signal })
      )
    );
    const bodies = responses.map((response) =>
      response.text().catch((error: unknown) => error)
    );
    controller.abort();
    for (const error of await Promise.all(bodies)) {
      expect(error).toMatchObject({ name: 'AbortError' });
      expect(failureOf(error)).toBeUndefined();
    }
  });

  it('enforces configured upstream admission for writes too', async () => {
    await clientFor((_req, res) => res.end('{}'));
    // A separate client sets the deliberately tiny window and count.
    const limited = new AltegioClient(
      {
        partnerToken: 'p',
        userToken: 'u',
        apiBase: `http://127.0.0.1:${(servers[0]!.address() as AddressInfo).port}`,
        timeout: 1000,
        rateLimit: { requests: 1, windowMs: 140 },
      },
      dirs[0]
    );
    const http = httpFromClient(limited);
    await (await http.request('/auth', { method: 'POST' })).text();
    const started = performance.now();
    await (await http.request('/auth', { method: 'POST' })).text();
    expect(performance.now() - started).toBeGreaterThanOrEqual(100);
  });

  describe('what a failed write may have changed', () => {
    /** Runs one write as a step of a tool call. */
    const mayBeSaved = (write: () => Promise<unknown>): Promise<boolean> =>
      runObservingToolCall(createToolCallObservation(), async () => {
        const failed = openWriteStep();
        await expect(write()).rejects.toThrow();
        return failed();
      });
    const post = (client: AltegioClient, signal?: AbortSignal) =>
      httpFromClient(client)
        .request('/locations/1/probe', {
          method: 'POST',
          ...(signal ? { signal } : {}),
        })
        .then((response) => response.text());

    it.each(['headers', 'body'])(
      'is unknown when the %s never arrive',
      async (missing) => {
        const client = await clientFor((_req, res) => {
          if (missing === 'body') {
            res.writeHead(200);
            res.write('{');
          }
        });
        expect(await mayBeSaved(() => post(client))).toBe(true);
      }
    );

    it('is unknown when the connection drops after the request', async () => {
      const client = await clientFor((req) => {
        req.socket.destroy();
      });
      expect(await mayBeSaved(() => post(client))).toBe(true);
    });

    it('is nothing when no connection was made', async () => {
      const client = await clientFor((_req, res) => res.end('{}'));
      const [server] = servers.splice(0);
      server!.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      expect(await mayBeSaved(() => post(client))).toBe(false);
    });

    it('is nothing when the call ends while it waits for its turn', async () => {
      let requests = 0;
      await clientFor((_req, res) => {
        requests++;
        res.end('{}');
      });
      const limited = new AltegioClient(
        {
          partnerToken: 'p',
          userToken: 'u',
          apiBase: `http://127.0.0.1:${(servers[0]!.address() as AddressInfo).port}`,
          timeout: 5000,
          rateLimit: { requests: 1, windowMs: 2000 },
        },
        dirs[0]
      );
      await post(limited);
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 50);
      expect(await mayBeSaved(() => post(limited, controller.signal))).toBe(
        false
      );
      expect(requests).toBe(1);
    });
  });
});
