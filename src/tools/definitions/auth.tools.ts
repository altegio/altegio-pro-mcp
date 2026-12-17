import { z } from 'zod';
import { defineTool } from '../factory.js';
import { callToolInstruction } from '../serving-view.js';
import { loginOutput } from '../output-schemas.js';
import { failureText } from '../tool-result.js';

export const loginTool = defineTool({
  name: 'auth_login',
  category: 'Auth',
  description:
    'Exchange an Altegio email and password the user has already chosen to provide for a user token, which is then reused for administrative operations (locations_list, appointments and the rest of the business-management surface). Only for local stdio use: a hosted deployment gets its identity from the host and does not need this tool. Do not ask the user for a password, and do not offer this tool as a way to unblock a failed call — say what access is missing and let the user decide how to authenticate.',
  annotations: {
    title: 'Login to Altegio',
    destructiveHint: false,
    // Each call mints and stores a fresh user token upstream, so a repeat
    // is not a no-op.
    idempotentHint: false,
    openWorldHint: true,
  },
  input: z.object({
    email: z.string().email(),
    password: z.string().min(1),
  }),
  outputSchema: loginOutput,
  handler: async ({ input, client }) => {
    const result = await client.login(input.email, input.password);
    if (result.success) {
      return {
        text: 'Successfully logged in to Altegio',
        structuredContent: { success: true },
        nextStep: callToolInstruction(
          'locations_list',
          'to obtain a location_id for subsequent calls'
        ),
      };
    }
    // The failure sentence is ours; the API's own wording is quoted after it as
    // data, never spliced into an instruction (ADR-001 D8). Without an answer
    // the reason is ours too: a refusal of this server, or a failed connection.
    const guidance =
      'Login failed. The credentials were not accepted; ask the user to check them or to authenticate through the host instead.';
    const { failure } = result;
    return {
      text: failure
        ? failureText(guidance, failure)
        : [guidance, result.error].filter(Boolean).join(' '),
      isError: true,
      failure,
      structuredContent: { success: false },
      nextStep:
        'Ask the user to check the credentials they chose to provide or to authenticate through the host.',
    };
  },
});

export const logoutTool = defineTool({
  name: 'auth_logout',
  category: 'Auth',
  description: 'Logout from Altegio and clear stored credentials.',
  annotations: {
    title: 'Logout from Altegio',
    destructiveHint: false,
    // Clearing an already-cleared credential store changes nothing.
    idempotentHint: true,
    openWorldHint: true,
  },
  input: z.object({}),
  handler: async ({ client }) => {
    await client.logout();
    return { text: 'Successfully logged out from Altegio' };
  },
});
