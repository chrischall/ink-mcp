import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { READONLY, appSettingsResponse, familyMeta, idArg, idText, jsonResponse, refuse, today, viewArg, viewResponse } from './_shared.js';
import { annotateEventTypes, cardCompact, messageIdeas, summarizeCategories, summarizeCountries, type Product } from './catalog-summaries.js';

// The read/discover (🟢) surface, limited to endpoints CONFIRMED LIVE against
// the owner's session and callable with base params alone. Every
// tool here is a pure read: readOnlyHint, and openWorldHint because it reaches
// the Ink Cards backend. Checkout/payment/fraud (🔴) endpoints are deliberately
// absent — not registered, so no host setting or injected instruction can reach
// them. Endpoints whose per-endpoint params are not yet mapped are held back
// until the app's own requests show them, rather than exposed with guessed arguments.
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
          'compact summarises each category and, where a subtitle names a date, adds ends/past; ' +
            '"full" returns the whole payload with every product, about 750,000 characters, so ask ' +
            'for it only when the summary is not enough.',
        ),
        include_past: z
          .boolean()
          .default(true)
          .describe('Compact view only: keep categories whose dated window has already passed. Default true.'),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['greeting cards', 'cards', 'card categories'] }),
    },
    async ({ view, include_past }) =>
      viewResponse(view, await client.get('/category/list'), (d) =>
        summarizeCategories(d, { today: today(), includePast: include_past }),
      ),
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
    async ({ view }) => appSettingsResponse(view, await client.post('/appsettings')),
  );

  server.registerTool(
    'ink_list_countries',
    {
      description:
        'List the countries Ink Cards supports (shipping/addressing). By default a short list ' +
        '(name, code, delivery timing, whether it has states); pass a country name or ISO code to ' +
        'get that one country\'s states instead. Read-only.',
      inputSchema: z.object({
        view: viewArg(
          'compact returns the short country list (or one country\'s states when `country` is set); ' +
            '"full" returns Ink\'s whole ~30 KB payload with every state and city.',
        ),
        country: z
          .string()
          .optional()
          .describe('A country name or ISO code (e.g. "US"): return that country\'s states only.'),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup'),
    },
    async ({ view, country }) =>
      viewResponse(view, await client.post('/countries'), (d) => summarizeCountries(d, country)),
  );

  server.registerTool(
    'ink_list_event_types',
    {
      description:
        'List the occasion types a saved contact can have (Birthday, Anniversary, Christmas, …), for ' +
        'ink_upsert_occasion. To find cards, use ink_list_categories. Compact view adds a corrected next_date for each holiday (Ink hardcodes one stale ' +
        'date per holiday) and flags ink_date_suspect where Ink disagrees. Read-only.',
      inputSchema: viewInput,
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['occasion types', 'occasions'] }),
    },
    async ({ view }) =>
      viewResponse(view, await client.post('/event_type/list'), (d) => annotateEventTypes(d, today())),
  );

  server.registerTool(
    'ink_list_group_types',
    {
      description: 'List the groups a saved contact can be in (Family, Friends, …), for ink_add_contact_to_group. Read-only.',
      inputSchema: viewInput,
      annotations: READONLY,
      _meta: familyMeta('lookup'),
    },
    async ({ view }) => viewResponse(view, await client.post('/group_type/list')),
  );

  server.registerTool(
    'ink_list_message_ideas',
    {
      description:
        "Ink's suggested messages to write inside a card. Lists the categories that have some (Birthday, " +
        'Wedding, Sympathy, …); pass a category to get its messages grouped by theme. Read-only.',
      inputSchema: z.object({
        category: idText.optional().describe('A category name or id from this tool, e.g. "Birthday".'),
        view: viewArg('compact is the summary; "full" returns every message, about 40,000 characters.'),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['what to write in a card', 'card message', 'greetings'] }),
    },
    async ({ category, view }) => {
      const data = await client.get('/api/v1/sentiment/list');
      if (view === 'full') return jsonResponse(data);
      const categories = messageIdeas(data);
      if (category === undefined) {
        return jsonResponse({
          categories: categories.map(({ id, name, themes }) => ({
            id,
            name,
            themes: themes.map((t) => t.theme),
            message_count: themes.reduce((n, t) => n + t.messages.length, 0),
          })),
        });
      }
      const needle = category.trim().toLowerCase();
      const match = categories.find((c) => String(c.id) === needle || String(c.name).toLowerCase() === needle);
      if (!match) {
        throw refuse(`no message ideas for "${category}"`, 'Call ink_list_message_ideas without a category to see which ones have messages.');
      }
      return jsonResponse(match);
    },
  );
}

/** The card searches. Apart from the other catalog tools only to keep their place in tools/list, after the orders. */
export function registerCardSearchTools(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_search_cards',
    {
      description:
        'Find card designs. Pass a category_id (from ink_list_categories) to list that category\'s ' +
        'cards — id, title, price, photo-slot count — optionally narrowed by a text `query` on the ' +
        'title. With only a `query` and no category, returns search suggestions (phrase + category_id) ' +
        'to drill into. This replaces paging through ink_list_categories full (~750 KB). Read-only.',
      inputSchema: z.object({
        category_id: idArg.optional().describe('Category id from ink_list_categories.'),
        query: z.string().optional().describe('Text to match against card titles (with category_id) or to suggest (without).'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['search cards', 'find cards', 'browse cards'] }),
    },
    async ({ category_id, query, view }) => {
      if (category_id !== undefined) {
        const r = await client.post<{ products?: Product[] }>('/product/list', { category_id });
        let products = r.products ?? [];
        if (query) {
          const q = query.toLowerCase();
          products = products.filter((p) => String(p.name ?? '').toLowerCase().includes(q));
        }
        if (view === 'full') return jsonResponse({ ...r, products });
        return viewResponse('compact', { category_id, count: products.length, cards: products.map(cardCompact) });
      }
      if (query) {
        const s = await client.post<{ suggestions?: Array<{ phrase?: unknown; category_id?: unknown }> }>(
          '/search/suggest',
          { keyword: query },
        );
        return viewResponse(view, {
          query,
          note: 'Ink has no global product search; pick a category_id (from ink_list_categories) and call again.',
          suggestions: (s.suggestions ?? []).map((x) => ({ phrase: x.phrase, category_id: x.category_id })),
        });
      }
      throw refuse('ink_search_cards needs a category_id or a query.', 'Pass category_id (from ink_list_categories) to list a category, or query to get suggestions.');
    },
  );

  server.registerTool(
    'ink_get_card',
    {
      description:
        'One card design by id. Because Ink has no per-product endpoint, pass the category_id it belongs ' +
        'to (from ink_search_cards / ink_list_categories) alongside the product_id. Returns the card\'s ' +
        'title, price, photo-slot count and colour options. Read-only.',
      inputSchema: z.object({
        category_id: idArg.describe('The card\'s category id.'),
        product_id: idArg.describe('The card/product id.'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['card', 'card details', 'product'] }),
    },
    async ({ category_id, product_id, view }) => {
      const r = await client.post<{ products?: Product[] }>('/product/list', { category_id });
      const p = (r.products ?? []).find((x) => String(x.id) === String(product_id));
      if (!p) {
        throw refuse(
          `no card ${product_id} in category ${category_id}`,
          'Confirm the category_id with ink_search_cards; a card lives under one category.',
        );
      }
      return view === 'full' ? jsonResponse(p) : viewResponse('compact', cardCompact(p));
    },
  );
}
