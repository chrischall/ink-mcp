import { McpServer } from '@modelcontextprotocol/server';
import { rawTextResult } from '@chrischall/mcp-utils';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { familyMeta, jsonResponse } from './_shared.js';

// `ink_login` performs the REAL onboarding (/hello + /user/login) and returns
// `{ uid, device_id }` as its ONLY output. In the hosted mcp-host flow it is the
// `capture` tool, so the flow's `capture` (no `path`) persists exactly that JSON
// blob as INK_PRINCIPAL. The password is used once and never stored.
//
// Not read-only (it registers a device with Ink Cards) and open-world (it
// reaches the backend), but NOT destructive: minting the owner's own device
// session is an undoable write — no delete, no send, nothing another person
// sees — so destructiveHint is set FALSE explicitly (left unset it defaults to
// true and the tool publishes as destructive). It takes no part in checkout.
const LOGIN_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

// `ink_begin` makes NO network call. It exists only to host the password prompt
// of the hosted flow's single STEP: the step collects the email + password (and
// a step must name a tool), and the real sign-in happens exactly once, later, in
// the flow's `capture` (ink_login). Keeping the login out of the step is what
// stops onboarding from minting a second, orphaned device session.
const BEGIN_ANNOTATIONS = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;

export function registerAuthTools(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_begin',
    {
      description:
        'Collect your Ink Cards email + password for onboarding. This makes NO network call and ' +
        'signs nothing in — it only receives the credentials; the actual sign-in happens next, ' +
        'exactly once, in the capture step (ink_login). Used by the hosted connect flow to host ' +
        'the password prompt. Both fields are required.',
      inputSchema: z.object({
        email: z.string().min(1).describe('The email you sign in to Ink Cards with.'),
        password: z
          .string()
          .min(1)
          .describe('Your Ink Cards password. Not stored by this tool; the sign-in happens next.'),
      }),
      annotations: BEGIN_ANNOTATIONS,
      _meta: familyMeta('other'),
    },
    // The non-empty check is the zod schema's; the handler never touches the
    // network and never echoes the values back.
    async () => rawTextResult('Credentials received — completing sign-in.'),
  );

  server.registerTool(
    'ink_login',
    {
      description:
        'Onboard to Ink Cards with an email + password: mints a device session and returns the ' +
        '{ uid, device_id } that becomes your stored credential. The password is used once to ' +
        'mint the session and is never stored. Run this once to connect; after that the uid + ' +
        'device_id authenticate every request. Re-run only to re-onboard (e.g. a rejected session).',
      inputSchema: z.object({
        email: z.string().min(1).describe('The email you sign in to Ink Cards with.'),
        password: z
          .string()
          .min(1)
          .describe('Your Ink Cards password. Used once to mint the session; never stored.'),
      }),
      annotations: LOGIN_ANNOTATIONS,
      _meta: familyMeta('other'),
    },
    async ({ email, password }) => jsonResponse(await client.login(email, password)),
  );
}
