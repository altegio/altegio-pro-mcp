/** All identities, tokens and secret names here are synthetic. */
import { spawnSync } from 'node:child_process';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(__dirname, '../../..');
const MODULE = JSON.stringify(
  pathToFileURL(path.join(ROOT, 'scripts/live/session.mjs')).href
);

function run(code: string) {
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', code],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 20_000,
      env: { PATH: process.env.PATH },
    }
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
}

/** Google and Altegio in memory; `fail` maps a step to the answer it gives. */
const fixture = `
import assert from 'node:assert/strict';
import { LiveSessionError, openSession } from ${MODULE};
const provider = 'projects/123/locations/global/workloadIdentityPools/live/providers/github';
const PARTNER = 'projects/fixture/secrets/partner';
const SIGN_IN = 'projects/fixture/secrets/sign-in';
const env = {
  LIVE_WIF_PROVIDER: provider, LIVE_PARTNER_SECRET: PARTNER, LIVE_SIGN_IN_SECRET: SIGN_IN,
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://fixture.actions.githubusercontent.com/token?v=2',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture-runner',
};
const base64 = (text) => Buffer.from(text).toString('base64');
let signIn = JSON.stringify({client_id: 'fixture-client', refresh_token: 'fixture-old'});
const steps = [], saved = [], warnings = [], fail = {};
let google = 'fixture-google';
const request = async (address, options) => {
  assert.equal(options.redirect, 'error');
  const url = new URL(address);
  const path = url.pathname.replace('/v1/', '');
  const step =
    url.hostname === 'fixture.actions.githubusercontent.com' ? 'identity' :
    url.hostname === 'sts.googleapis.com' ? 'exchange' :
    url.href === 'https://api.alteg.io/oauth/token' ? 'refresh' :
    url.hostname !== 'secretmanager.googleapis.com' ? assert.fail(url.href) :
    path === PARTNER + '/versions/latest:access' ? 'partner' :
    path === SIGN_IN + '/versions/latest:access' ? 'sign-in' :
    path === SIGN_IN + ':addVersion' ? 'save' :
    path === SIGN_IN + '/versions/7:destroy' ? 'destroy' : assert.fail(path);
  steps.push(step);
  const answer = fail[step]?.(steps.filter((name) => name === step).length);
  if (answer) return answer;
  if (step === 'identity') {
    assert.equal(url.searchParams.get('audience'), 'https://iam.googleapis.com/' + provider);
    assert.equal(options.headers.Authorization, 'Bearer fixture-runner');
    return Response.json({value: 'fixture-oidc'});
  }
  if (step === 'exchange') {
    const body = JSON.parse(options.body);
    assert.equal(body.subjectToken, 'fixture-oidc');
    assert.equal(body.audience, '//iam.googleapis.com/' + provider);
    return Response.json({access_token: 'fixture-google'});
  }
  if (step === 'refresh') {
    assert.equal(options.headers.Authorization, undefined);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(options.body)), {
      grant_type: 'refresh_token', client_id: 'fixture-client',
      refresh_token: 'fixture-old', resource: 'https://mcp.alteg.io/pro',
    });
    return Response.json({access_token: 'fixture-access', refresh_token: 'fixture-new'});
  }
  assert.equal(options.headers.Authorization, 'Bearer ' + google);
  if (step === 'partner') return Response.json({name: PARTNER + '/versions/1', payload: {data: base64('fixture-partner\\n')}});
  if (step === 'sign-in') return Response.json({name: SIGN_IN + '/versions/7', payload: {data: base64(signIn)}});
  if (step === 'save') saved.push(JSON.parse(Buffer.from(JSON.parse(options.body).payload.data, 'base64').toString()));
  return Response.json({});
};
const open = () => openSession({env, request, sleep: async () => {}, warn: (message) => warnings.push(message)});
`;

describe('the session of the scheduled live run', () => {
  it('reads both secrets, renews the sign-in and saves it before use', () => {
    run(`${fixture}
      assert.deepEqual(await open(), {partnerToken: 'fixture-partner', userToken: 'fixture-access'});
      assert.deepEqual(steps, ['identity', 'exchange', 'partner', 'sign-in', 'refresh', 'save', 'destroy']);
      assert.deepEqual(saved, [{client_id: 'fixture-client', refresh_token: 'fixture-new'}]);
      assert.deepEqual(warnings, []);
    `);
  });

  it.each(['identity', 'exchange', 'partner', 'sign-in'])(
    'does not spend the refresh token when %s fails',
    (step) => {
      run(`${fixture}
        fail[${JSON.stringify(step)}] = () => Response.json({error: 'denied'}, {status: 403});
        await assert.rejects(open(), LiveSessionError);
        assert.equal(steps.includes('refresh'), false);
      `);
    }
  );

  it.each([
    [
      'the sign-in has ended',
      `Response.json({error: 'invalid_grant'}, {status: 400})`,
      'has ended (invalid_grant)',
      1,
    ],
    [
      'Altegio answers with a page',
      `new Response('<html>', {status: 503})`,
      'HTTP 503',
      2,
    ],
    [
      'the connection breaks',
      `(() => { throw new Error('https://private.invalid') })()`,
      'HTTP 0',
      2,
    ],
    [
      'too many requests were sent',
      `Response.json({}, {status: 429})`,
      'HTTP 429',
      1,
    ],
    [
      'no new refresh token comes',
      `Response.json({access_token: 'fixture-access'})`,
      'HTTP 200',
      1,
    ],
  ])('fails and saves nothing when %s', (_case, answer, message, asked) => {
    run(`${fixture}
      fail.refresh = () => ${answer};
      await assert.rejects(open(), (error) =>
        error instanceof LiveSessionError && error.message.includes(${JSON.stringify(message)})
        && !/fixture-|private/.test(error.message));
      assert.equal(steps.filter((name) => name === 'refresh').length, ${asked});
      assert.equal(steps.includes('save'), false);
      assert.equal(steps.includes('destroy'), false);
    `);
  });

  it('repeats an exchange whose answer was lost', () => {
    run(`${fixture}
      fail.refresh = (attempt) => { if (attempt === 1) throw new Error('reset'); };
      assert.equal((await open()).userToken, 'fixture-access');
      assert.deepEqual(saved, [{client_id: 'fixture-client', refresh_token: 'fixture-new'}]);
    `);
  });

  it('takes a Google token from a maintainer instead of the run identity', () => {
    run(`${fixture}
      google = env.LIVE_GOOGLE_TOKEN = 'fixture-maintainer';
      for (const name of ['LIVE_WIF_PROVIDER', 'ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN']) delete env[name];
      await open();
      assert.deepEqual(steps, ['partner', 'sign-in', 'refresh', 'save', 'destroy']);
    `);
  });

  it('repeats a failed save and keeps the old version until one works', () => {
    run(`${fixture}
      fail.save = (attempt) => attempt < 3 && Response.json({}, {status: 503});
      await open();
      assert.deepEqual(steps.slice(-4), ['save', 'save', 'save', 'destroy']);
      assert.equal(saved.length, 1);
    `);
  });

  it('says to sign in again when the renewed sign-in cannot be saved', () => {
    run(`${fixture}
      fail.save = () => Response.json({}, {status: 403});
      await assert.rejects(open(), /was not saved/);
      assert.equal(steps.filter((name) => name === 'save').length, 3);
      assert.equal(steps.includes('destroy'), false);
    `);
  });

  it('goes on with a warning when the spent version stays', () => {
    run(`${fixture}
      fail.destroy = () => Response.json({}, {status: 403});
      assert.equal((await open()).userToken, 'fixture-access');
      assert.equal(warnings.length, 1);
    `);
  });

  it.each(['not json', '{}', '{"client_id":"fixture-client"}'])(
    'refuses a stored sign-in of %j without showing it',
    (stored) => {
      run(`${fixture}
        signIn = ${JSON.stringify(stored)};
        await assert.rejects(open(), (error) =>
          error instanceof LiveSessionError && !error.message.includes('fixture-client'));
        assert.equal(steps.includes('refresh'), false);
      `);
    }
  );

  it.each([
    ['LIVE_WIF_PROVIDER', 'projects/x/providers/github'],
    ['LIVE_PARTNER_SECRET', 'projects/fixture/secrets/../other'],
    ['LIVE_SIGN_IN_SECRET', ''],
  ])('refuses a wrong %s before any request', (name, value) => {
    run(`${fixture}
      env[${JSON.stringify(name)}] = ${JSON.stringify(value)};
      await assert.rejects(open());
      assert.deepEqual(steps, []);
    `);
  });
});
