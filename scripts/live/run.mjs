/**
 * Runs Jest with a fresh session of the test user (see session.mjs). Used by
 * `.github/workflows/live.yml`; the arguments go to Jest.
 *
 * The tokens are masked in the log and never written to a file, an output or
 * the job's environment. Jest does not inherit the run's identity token or the
 * names of the secrets. That keeps them out of its output; it is no boundary
 * against hostile code in Jest, which runs as the same user.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { LiveSessionError, openSession } from './session.mjs';

const PRIVATE = /^(ACTIONS_ID_TOKEN_|LIVE_)/;

try {
  const { partnerToken, userToken } = await openSession();
  if (process.env.GITHUB_ACTIONS) {
    for (const token of [partnerToken, userToken]) {
      console.log(`::add-mask::${token}`);
    }
  }
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !PRIVATE.test(name))
  );
  const jest = createRequire(import.meta.url).resolve('jest/bin/jest');
  const { status } = spawnSync(
    process.execPath,
    [jest, ...process.argv.slice(2)],
    {
      stdio: 'inherit',
      env: {
        ...env,
        ALTEGIO_API_TOKEN: partnerToken,
        ALTEGIO_USER_TOKEN: userToken,
      },
    }
  );
  process.exitCode = status ?? 1;
} catch (error) {
  // Any other error can carry a URL or a value; the log is public.
  const reason =
    error instanceof LiveSessionError
      ? error.message
      : 'The live session could not be opened. Check its settings privately.';
  console.log(`::error::${reason}`);
  process.exitCode = 1;
}
