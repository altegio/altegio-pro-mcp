/**
 * Signs the test user in for the scheduled live run and stores the sign-in in
 * Google Secret Manager. Run it on a maintainer's machine, once at setup and
 * again when the run says that the sign-in has ended (90 days at most):
 *
 *   node scripts/live/sign-in.mjs --location ID --secret projects/P/secrets/S
 *
 * It opens Altegio's consent page in the default browser: sign in there as the
 * test user and allow access to the test location. It checks that the consent
 * covers the location, and prints no token. Needs `gcloud` signed in with the
 * right to add a version to the secret.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';

import {
  ALTEGIO_ORIGIN,
  RESOURCE,
  SECRET_NAME,
  USER_AGENT,
} from './session.mjs';

const WAIT_MS = 15 * 60_000;

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function call(path, { form, json, token } = {}) {
  const response = await fetch(`${ALTEGIO_ORIGIN}${path}`, {
    method: form || json ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
    headers: {
      'User-Agent': USER_AGENT,
      ...(json ? { 'Content-Type': 'application/json' } : {}),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: form
      ? new URLSearchParams(form).toString()
      : json && JSON.stringify(json),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    fail(
      `${path} answered ${response.status} ${body.error ?? ''} ${body.error_description ?? ''}`
    );
  }
  return body;
}

/** A loopback server that takes the one redirect with our `state`. */
async function callbackServer(state) {
  let settle;
  const answer = new Promise((resolve) => (settle = resolve));
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (
      url.pathname !== '/callback' ||
      url.searchParams.get('state') !== state
    ) {
      res.writeHead(404).end();
      return;
    }
    // The address holds the one-time code: replace it in the browser history.
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<title>Signed in</title><script>history.replaceState(null,"","/")</script><p>You can close this tab.</p>'
    );
    settle(url.searchParams);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const timer = setTimeout(
    () => fail('No sign-in within 15 minutes.'),
    WAIT_MS
  );
  return {
    redirectUri: `http://127.0.0.1:${server.address().port}/callback`,
    answer: answer.finally(() => {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }),
  };
}

const { values } = parseArgs({
  options: { location: { type: 'string' }, secret: { type: 'string' } },
});
const location = Number(values.location);
if (!Number.isInteger(location) || location <= 0) fail('Name --location ID.');
if (!SECRET_NAME.test(values.secret ?? '')) {
  fail('Name --secret projects/PROJECT/secrets/NAME.');
}
const [, project, , secret] = values.secret.split('/');
const gcloud = (args, input) =>
  execFileSync('gcloud', [...args, `--project=${project}`], {
    input,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
// Before the sign-in, so that it is not lost to a wrong name or a missing right.
gcloud(['secrets', 'describe', secret, '--format=value(name)']);

const state = randomBytes(24).toString('base64url');
const verifier = randomBytes(48).toString('base64url');
const { redirectUri, answer } = await callbackServer(state);
const { client_id } = await call('/oauth/register', {
  json: {
    client_name: 'Pro nightly live tests',
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  },
});
const url = `${ALTEGIO_ORIGIN}/oauth/authorize?${new URLSearchParams({
  response_type: 'code',
  client_id,
  redirect_uri: redirectUri,
  state,
  code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  code_challenge_method: 'S256',
  resource: RESOURCE,
})}`;
console.log(`Sign in as the test user and allow access:\n${url}`);
if (process.platform === 'darwin') execFileSync('open', [url]);

const redirect = await answer;
const code = redirect.get('code');
if (!code) fail(`The sign-in was refused: ${redirect.get('error')}`);
const tokens = await call('/oauth/token', {
  form: {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id,
    code_verifier: verifier,
    resource: RESOURCE,
  },
});
if (!tokens.access_token || !tokens.refresh_token) {
  fail('Altegio issued no token pair.');
}
const resources = await call('/oauth/accessible-resources', {
  token: tokens.access_token,
});
const rows = Array.isArray(resources) ? resources : (resources.data ?? []);
const granted = rows.find(
  (row) => row.type === 'location' && Number(row.id) === location
);
if (!granted) {
  fail(
    `The consent does not cover location ${location}. Nothing was stored: sign in as the test user and choose it.`
  );
}
gcloud(
  ['secrets', 'versions', 'add', secret, '--data-file=-'],
  JSON.stringify({ client_id, refresh_token: tokens.refresh_token })
);
console.log(
  `Stored. Location ${location} is covered with ${granted.scopes?.length ?? 0} permissions; the consent names ${rows.length} resources.`
);
