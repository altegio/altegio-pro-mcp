/**
 * The Altegio session of the scheduled live run. It signs in the way a customer
 * of `/pro` does: an OAuth access token of the test user, sent with the partner
 * token of the MCP platform.
 *
 * Altegio replaces the refresh token on every exchange and revokes the whole
 * sign-in when a used one comes back later. So the partner token is read before
 * the refresh token is spent, and the new refresh token is saved before the
 * access token is used. Only an exchange whose answer was lost is repeated, once
 * and at once: Altegio answers such a retry for a minute, and without it the
 * sign-in would be lost anyway. The workflow runs one job at a time, so two runs
 * never spend the same token.
 */
import assert from 'node:assert/strict';

export const ALTEGIO_ORIGIN = 'https://api.alteg.io';
export const RESOURCE = 'https://mcp.alteg.io/pro';
export const USER_AGENT = 'altegio-pro-mcp-live';
export const SECRET_NAME = /^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+$/;

const PROVIDER_NAME =
  /^projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/;
const SECRET_MANAGER = 'https://secretmanager.googleapis.com/v1/';
const SAVE_ATTEMPTS = 3;
const SAVE_DELAY_MS = 2_000;
const TIMEOUT_MS = 30_000;

/** A failure whose message is safe in a public log. */
export class LiveSessionError extends Error {}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The JSON answer and its status. A failure without an answer has status 0. */
async function ask(request, url, options = {}) {
  try {
    const response = await request(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      ...options,
    });
    const body = await response.json().catch(() => undefined);
    return { ok: response.ok, status: response.status, body: body ?? {} };
  } catch {
    // A native fetch error can name the URL; the log is public.
    return { ok: false, status: 0, body: {} };
  }
}

const isText = (value) => typeof value === 'string' && value.length > 0;

/**
 * A Google access token for the workflow's own identity; no stored key. On a
 * maintainer's machine LIVE_GOOGLE_TOKEN takes its place.
 */
async function googleToken(env, request) {
  if (env.LIVE_GOOGLE_TOKEN) return env.LIVE_GOOGLE_TOKEN;
  const provider = env.LIVE_WIF_PROVIDER;
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  assert.equal(url.protocol, 'https:');
  url.searchParams.set('audience', `https://iam.googleapis.com/${provider}`);
  const identity = await ask(request, url, {
    headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
  });
  if (!identity.ok || !isText(identity.body.value)) {
    throw new LiveSessionError('GitHub gave no identity token for this run.');
  }
  const exchange = await ask(request, 'https://sts.googleapis.com/v1/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      audience: `//iam.googleapis.com/${provider}`,
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
      subjectToken: identity.body.value,
    }),
  });
  if (!exchange.ok || !isText(exchange.body.access_token)) {
    throw new LiveSessionError(
      'Google did not accept the identity of this run.'
    );
  }
  return exchange.body.access_token;
}

async function readSecret(google, secret, what) {
  const { ok, status, body } = await google(`${secret}/versions/latest:access`);
  if (!ok || !isText(body.payload?.data)) {
    throw new LiveSessionError(`Cannot read the ${what} (HTTP ${status}).`);
  }
  return {
    version: body.name,
    value: Buffer.from(body.payload.data, 'base64').toString('utf8').trim(),
  };
}

function parseSignIn(value) {
  try {
    const { client_id, refresh_token } = JSON.parse(value);
    if (isText(client_id) && isText(refresh_token)) {
      return { client_id, refresh_token };
    }
  } catch {
    // Reported below without the value.
  }
  throw new LiveSessionError(
    'The stored sign-in is not valid. Run scripts/live/sign-in.mjs.'
  );
}

async function refresh(request, signIn) {
  const exchange = () =>
    ask(request, `${ALTEGIO_ORIGIN}/oauth/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': USER_AGENT,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: signIn.client_id,
        refresh_token: signIn.refresh_token,
        resource: RESOURCE,
      }).toString(),
    });
  let answer = await exchange();
  if (answer.status === 0 || answer.status >= 500) answer = await exchange();
  const { ok, status, body } = answer;
  if (['invalid_grant', 'invalid_client'].includes(body.error)) {
    throw new LiveSessionError(
      `The sign-in of the test user has ended (${body.error}). Run scripts/live/sign-in.mjs.`
    );
  }
  if (!ok || !isText(body.access_token) || !isText(body.refresh_token)) {
    throw new LiveSessionError(
      `Altegio did not renew the sign-in (HTTP ${status}).`
    );
  }
  return body;
}

/** The partner token and a fresh one-hour access token of the test user. */
export async function openSession({
  env = process.env,
  request = fetch,
  sleep = wait,
  warn = (message) => console.log(`::warning::${message}`),
} = {}) {
  if (!env.LIVE_GOOGLE_TOKEN) {
    assert.match(env.LIVE_WIF_PROVIDER ?? '', PROVIDER_NAME);
  }
  assert.match(env.LIVE_PARTNER_SECRET ?? '', SECRET_NAME);
  assert.match(env.LIVE_SIGN_IN_SECRET ?? '', SECRET_NAME);
  const token = await googleToken(env, request);
  const google = (path, body) =>
    ask(request, `${SECRET_MANAGER}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  const partner = await readSecret(
    google,
    env.LIVE_PARTNER_SECRET,
    'partner token'
  );
  const stored = await readSecret(
    google,
    env.LIVE_SIGN_IN_SECRET,
    'sign-in of the test user'
  );
  const signIn = parseSignIn(stored.value);
  const renewed = await refresh(request, signIn);

  const data = Buffer.from(
    JSON.stringify({
      client_id: signIn.client_id,
      refresh_token: renewed.refresh_token,
    })
  ).toString('base64');
  let saved = false;
  for (let attempt = 1; !saved && attempt <= SAVE_ATTEMPTS; attempt++) {
    if (attempt > 1) await sleep(SAVE_DELAY_MS);
    saved = (
      await google(`${env.LIVE_SIGN_IN_SECRET}:addVersion`, {
        payload: { data },
      })
    ).ok;
  }
  if (!saved) {
    throw new LiveSessionError(
      'The renewed sign-in was not saved and the stored one is spent. Run scripts/live/sign-in.mjs.'
    );
  }
  // The spent token is useless, and sending it again would end the sign-in.
  if (!(await google(`${stored.version}:destroy`, {})).ok) {
    warn('The spent version of the sign-in secret was not destroyed.');
  }
  return { partnerToken: partner.value, userToken: renewed.access_token };
}
