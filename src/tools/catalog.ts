import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { familyMeta, summarizeCategories, viewArg, viewResponse, withoutSensitiveSettings } from './_shared.js';

// The read/discover (🟢) surface, limited to endpoints CONFIRMED LIVE against
// the owner's session and callable with base params alone (ENDPOINTS.md). Every
// tool here is a pure read: readOnlyHint, and openWorldHint because it reaches
// the Ink Cards backend. Checkout/payment/fraud (🔴) endpoints are deliberately
// absent — not registered, so no host setting or injected instruction can reach
// them. Endpoints whose per-endpoint params are not yet mapped are held back
// until a capture pass pins them, rather than exposed with guessed arguments.
const READONLY = { readOnlyHint: true, openWorldHint: true } as const;
const viewInput = z.object({ view: viewArg() });

export function registerCatalogTools(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_list_categories',
    {
      description:
        'List Ink Cards card categories with their filters and product counts, plus the gift ' +
        'categories. The top-level catalog browse — start here to discover what kinds of cards ' +
        'exist. `hidden` marks a category Ink flags as hidden. Read-only.',
      inputSchema: z.object({
        view: viewArg(
          'compact summarises each category; "full" returns the whole payload with every product, ' +
            'about 750,000 characters, so ask for it only when the summary is not enough.',
        ),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['greeting cards', 'cards', 'card categories'] }),
    },
    async ({ view }) => viewResponse(view, await client.get('/category/list'), summarizeCategories),
  );

  server.registerTool(
    'ink_list_apps',
    {
      description:
        'List Ink Cards app metadata / module list (the app/list endpoint). Read-only.',
      inputSchema: viewInput,
      annotations: READONLY,
      _meta: familyMeta('lookup'),
    },
    async ({ view }) => viewResponse(view, await client.post('/app/list')),
  );

  server.registerTool(
    'ink_get_app_settings',
    {
      description:
        'Get Ink Cards app configuration (the appsettings endpoint): feature toggles and ' +
        'client settings. Fields named as keys, secrets, tokens or user IDs are left out. Read-only.',
      inputSchema: z.object({
        view: viewArg(
          'compact drops image and media URLs; "full" keeps them. Both leave out sensitive fields.',
        ),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup'),
    },
    async ({ view }) => viewResponse(view, withoutSensitiveSettings(await client.post('/appsettings'))),
  );

  server.registerTool(
    'ink_list_countries',
    {
      description: 'List the countries Ink Cards supports (shipping/addressing). Read-only.',
      inputSchema: viewInput,
      annotations: READONLY,
      _meta: familyMeta('lookup'),
    },
    async ({ view }) => viewResponse(view, await client.post('/countries')),
  );

  server.registerTool(
    'ink_list_event_types',
    {
      description:
        'List Ink Cards event types (birthday, holiday, thank-you, …) used to tag and filter ' +
        'cards. Read-only.',
      inputSchema: viewInput,
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['card occasions', 'occasions'] }),
    },
    async ({ view }) => viewResponse(view, await client.post('/event_type/list')),
  );

  server.registerTool(
    'ink_list_group_types',
    {
      description: 'List Ink Cards group types used to organize card products. Read-only.',
      inputSchema: viewInput,
      annotations: READONLY,
      _meta: familyMeta('lookup'),
    },
    async ({ view }) => viewResponse(view, await client.post('/group_type/list')),
  );
}
