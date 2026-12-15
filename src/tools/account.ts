import { McpServer } from '@modelcontextprotocol/server';
import {
  CONFIRM_FLOW_SENTENCE,
  CONFIRM_INJECTION_RULE,
  McpToolError,
  confirmTokenParam,
  confirmWrite,
} from '@chrischall/mcp-utils';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { annotateEventDate } from '../holidays.js';
import { redactSensitiveDeep } from '../sanitize.js';
import { familyMeta, jsonResponse, today, viewArg, viewResponse } from './_shared.js';

// The account reads, plus ink_upsert_contact at the end (the other contact
// writes are in contacts.ts). Every endpoint here was confirmed live against
// the owner's own account (docs/ENDPOINTS + a 2026-12-14 capture pass). Each read is
// a pure read: readOnlyHint, openWorldHint. Single-item tools (get_contact,
// get_order, get_card) filter a list endpoint's response — they do not call an
// unverified per-item path.
const READONLY = { readOnlyHint: true, openWorldHint: true } as const;

// ---- shared projections -------------------------------------------------

function addressSummary(a: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!a) return undefined;
  return { name: a.name, city: a.city, state: a.state, country: a.country };
}

function groupNames(r: { groups?: Array<{ name?: unknown }> }): unknown[] {
  return (r.groups ?? []).map((g) => g.name).filter((n) => n != null);
}

interface Occasion {
  id?: unknown;
  name?: unknown;
  month?: unknown;
  day?: unknown;
  is_sent?: unknown;
}

function occasions(r: { events?: Occasion[] }, todayStr: string): unknown[] {
  return (r.events ?? []).map((e) => {
    const name = typeof e.name === 'string' ? e.name : '';
    const month = typeof e.month === 'number' ? e.month : 0;
    const day = typeof e.day === 'number' ? e.day : 0;
    return { occasion_id: e.id, name, month, day, ...annotateEventDate(name, month, day, todayStr), is_sent: Boolean(e.is_sent) };
  });
}

interface Recipient {
  id?: unknown;
  salutation?: unknown;
  name?: unknown;
  city?: unknown;
  state?: unknown;
  country?: unknown;
  is_international?: unknown;
  verification_status?: unknown;
  relationship_id?: unknown;
  groups?: Array<{ name?: unknown }>;
  events?: Occasion[];
}

interface Relationship {
  id?: unknown;
  title?: unknown;
}

function contactCompact(r: Recipient, todayStr: string, relationships: Relationship[] = []): Record<string, unknown> {
  return {
    id: r.id,
    salutation: r.salutation,
    name: r.name,
    city: r.city,
    state: r.state,
    country: r.country,
    is_international: r.is_international,
    verification_status: r.verification_status,
    relationship: relationships.find((x) => String(x.id) === String(r.relationship_id))?.title,
    groups: groupNames(r),
    occasions: occasions(r, todayStr),
  };
}

interface Order {
  order_id?: unknown;
  reference_id?: unknown;
  created?: unknown;
  description?: unknown;
  quantity?: unknown;
  status_text?: unknown;
  canceled?: unknown;
  gifts_details?: {
    updates?: { can_cancel?: unknown; can_update_address?: unknown; can_update_ship_method?: unknown };
    shipping?: { address?: Record<string, unknown>; estimated_shipped?: unknown; estimated_arrival?: unknown };
  };
}

function orderCompact(o: Order): Record<string, unknown> {
  const g = o.gifts_details ?? {};
  const ship = g.shipping ?? {};
  return {
    order_id: o.order_id,
    reference_id: o.reference_id,
    created: o.created,
    description: o.description,
    quantity: o.quantity,
    status_text: o.status_text,
    canceled: o.canceled,
    // Ink's own authoritative cancellation flag (the shipment_cancellation_max_delay_minutes
    // window, ~10 min, resolved server-side) — far more reliable than re-deriving it here.
    can_cancel: g.updates?.can_cancel ?? false,
    can_update_address: g.updates?.can_update_address ?? false,
    recipient: addressSummary(ship.address),
    estimated_shipped: ship.estimated_shipped,
    estimated_arrival: ship.estimated_arrival,
  };
}

interface Product {
  id?: unknown;
  name?: unknown;
  price_packs_popover_subtitle?: unknown;
  is_new?: unknown;
  portrait?: unknown;
  filters?: { number_of_photos?: unknown; orientation?: unknown; color_option_map?: unknown[] };
}

function cardCompact(p: Product): Record<string, unknown> {
  const priceLine = typeof p.price_packs_popover_subtitle === 'string' ? p.price_packs_popover_subtitle.split('\n')[0] : undefined;
  return {
    id: p.id,
    name: p.name,
    price: priceLine,
    photos: p.filters?.number_of_photos,
    orientation: p.filters?.orientation ?? (p.portrait === '1' ? 'portrait' : undefined),
    color_options: Array.isArray(p.filters?.color_option_map) ? p.filters!.color_option_map!.length : undefined,
    is_new: p.is_new,
  };
}

function notFound(what: string, hint: string): McpToolError {
  return new McpToolError(`ink-mcp: ${what}`, { hint });
}

// ---- tools --------------------------------------------------------------

export function registerAccountTools(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_get_account',
    {
      description:
        'Your Ink Cards account: profile (name, email, country, member-since), credit and rewards ' +
        'balances (credit_count, fp_credits, fp_bucks), address-book size, and your mailing / return ' +
        'address summary. Payment details and session credentials are never returned. Read-only.',
      inputSchema: z.object({ view: viewArg() }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['profile', 'credits', 'rewards', 'balance'] }),
    },
    async ({ view }) => {
      const u = (await client.post<Record<string, unknown>>('/user/info')) ?? {};
      if (view === 'full') return jsonResponse(redactSensitiveDeep(u)); // never raw: holds session_key, braze_jwt, auto_login_hash
      const joined = typeof u.joined_at === 'number' ? u.joined_at : undefined;
      const profile = u.profile as { name?: unknown } | undefined;
      return viewResponse('compact', {
        id: u.id,
        email: u.email,
        name: profile?.name ?? `${u.firstname ?? ''} ${u.lastname ?? ''}`.trim(),
        firstname: u.firstname,
        lastname: u.lastname,
        country: u.country,
        member_since: joined ? new Date(joined * 1000).toISOString().slice(0, 10) : undefined,
        credits: { credit_count: u.credit_count, fp_credits: u.fp_credits, fp_bucks: u.fp_bucks },
        addressbook_count: u.addressbook_count,
        mailing_address: addressSummary(u.mailing_address as Record<string, unknown> | undefined),
        return_address: addressSummary(u.return_address as Record<string, unknown> | undefined),
      });
    },
  );

  server.registerTool(
    'ink_list_address_book',
    {
      description:
        'Your Ink Cards address book: each saved contact with their group (Family, Friends, …) and ' +
        'saved occasions (with corrected next dates). Compact summarises each contact; "full" returns ' +
        'the whole record. Read-only.',
      inputSchema: z.object({ view: viewArg() }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['contacts', 'recipients', 'address book'] }),
    },
    async ({ view }) => {
      const ab = (await client.post<{
        count?: unknown;
        return_address?: Record<string, unknown>;
        relationships?: Relationship[];
        recipients?: Recipient[];
      }>('/addressbook/read')) ?? {};
      if (view === 'full') return jsonResponse(ab);
      const todayStr = today();
      return viewResponse('compact', {
        count: ab.count,
        return_address: addressSummary(ab.return_address),
        relationships: ab.relationships?.map(({ id, title }) => ({ id, title })),
        contacts: (ab.recipients ?? []).map((r) => contactCompact(r, todayStr, ab.relationships)),
      });
    },
  );

  server.registerTool(
    'ink_get_contact',
    {
      description:
        'One Ink Cards contact by id (from ink_list_address_book): their address, group and saved ' +
        'occasions with corrected next dates. Read-only.',
      inputSchema: z.object({
        contact_id: z.string().min(1).describe('The contact id from ink_list_address_book.'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['contact', 'recipient'] }),
    },
    async ({ contact_id, view }) => {
      const ab = (await client.post<{ relationships?: Relationship[]; recipients?: Recipient[] }>('/addressbook/read')) ?? {};
      const r = (ab.recipients ?? []).find((x) => String(x.id) === contact_id);
      if (!r) throw notFound(`no contact with id ${contact_id}`, 'List contacts with ink_list_address_book to find the id.');
      return view === 'full' ? jsonResponse(r) : viewResponse('compact', contactCompact(r, today(), ab.relationships));
    },
  );

  server.registerTool(
    'ink_list_occasions',
    {
      description:
        'Upcoming occasions/reminders across your address book — each saved contact event (birthday, ' +
        'anniversary, holiday) with the contact, and a corrected next_date computed from today (Ink\'s ' +
        'own dates are unreliable). Sorted by next date. Read-only.',
      inputSchema: z.object({ view: viewArg() }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['reminders', 'events', 'birthdays', 'anniversaries'] }),
    },
    async ({ view }) => {
      const ab = (await client.post<{ recipients?: Recipient[] }>('/addressbook/read')) ?? {};
      if (view === 'full') return jsonResponse(ab);
      const todayStr = today();
      const rows = (ab.recipients ?? []).flatMap((r) =>
        (r.events ?? []).map((e) => {
          const name = typeof e.name === 'string' ? e.name : '';
          const month = typeof e.month === 'number' ? e.month : 0;
          const day = typeof e.day === 'number' ? e.day : 0;
          return {
            contact_id: r.id,
            contact: r.salutation ?? r.name,
            occasion_id: e.id,
            occasion: name,
            ...annotateEventDate(name, month, day, todayStr),
          };
        }),
      );
      rows.sort((a, b) => String(a.next_date ?? '9999').localeCompare(String(b.next_date ?? '9999')));
      return viewResponse('compact', { count: rows.length, occasions: rows });
    },
  );

  server.registerTool(
    'ink_list_orders',
    {
      description:
        'Your Ink Cards orders: status, item, quantity, recipient, estimated ship/arrival dates, and ' +
        'can_cancel (Ink\'s own cancellation-window flag — orders can be cancelled only for about 10 ' +
        'minutes after ordering). Canceled orders are left out unless you ask for them. Read-only.',
      inputSchema: z.object({
        include_canceled: z.boolean().optional().describe('Also list canceled orders.'),
        page: z.number().int().min(1).optional().describe('Page number when page_count is above 1.'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['orders', 'purchases', 'shipments'] }),
    },
    async ({ include_canceled, page, view }) => {
      const data = (await client.post<{ orders?: Order[] } & Record<string, unknown>>('/order/list', {
        ...(include_canceled ? { include_canceled: 1 } : {}),
        ...(page ? { page } : {}),
      })) ?? {};
      if (view === 'full') return jsonResponse(data);
      return viewResponse('compact', {
        order_count: data.order_count,
        order_count_canceled: data.order_count_canceled,
        page: data.page,
        page_count: data.page_count,
        orders: (data.orders ?? []).map(orderCompact),
      });
    },
  );

  server.registerTool(
    'ink_get_order',
    {
      description:
        'One Ink Cards order by id (from ink_list_orders): status, recipient, estimated dates, per-item ' +
        'print statuses, and whether it is still inside the cancellation window (can_cancel). Read-only.',
      inputSchema: z.object({
        order_id: z.string().min(1).describe('The order id from ink_list_orders.'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['order', 'tracking'] }),
    },
    async ({ order_id, view }) => {
      const data = (await client.post<{ orders?: Order[] }>('/order/list', { include_canceled: 1 })) ?? {};
      const o = (data.orders ?? []).find((x) => String(x.order_id) === order_id);
      if (!o) throw notFound(`no order with id ${order_id}`, 'List orders with ink_list_orders to find the id.');
      return view === 'full' ? jsonResponse(o) : viewResponse('compact', orderCompact(o));
    },
  );

  server.registerTool(
    'ink_search_cards',
    {
      description:
        'Find card designs. Pass a category_id (from ink_list_categories) to list that category\'s ' +
        'cards — id, title, price, photo-slot count — optionally narrowed by a text `query` on the ' +
        'title. With only a `query` and no category, returns search suggestions (phrase + category_id) ' +
        'to drill into. This replaces paging through ink_list_categories full (~750 KB). Read-only.',
      inputSchema: z.object({
        category_id: z.union([z.string(), z.number()]).optional().describe('Category id from ink_list_categories.'),
        query: z.string().optional().describe('Text to match against card titles (with category_id) or to suggest (without).'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['search cards', 'find cards', 'browse cards'] }),
    },
    async ({ category_id, query, view }) => {
      if (category_id !== undefined) {
        const r = (await client.post<{ products?: Product[] }>('/product/list', { category_id })) ?? {};
        let products = r.products ?? [];
        if (query) {
          const q = query.toLowerCase();
          products = products.filter((p) => String(p.name ?? '').toLowerCase().includes(q));
        }
        if (view === 'full') return jsonResponse({ ...r, products });
        return viewResponse('compact', { category_id, count: products.length, cards: products.map(cardCompact) });
      }
      if (query) {
        const s = (await client.post<{ suggestions?: Array<{ phrase?: unknown; category_id?: unknown }> }>(
          '/search/suggest',
          { keyword: query },
        )) ?? {};
        return viewResponse(view, {
          query,
          note: 'Ink has no global product search; pick a category_id (from ink_list_categories) and call again.',
          suggestions: (s.suggestions ?? []).map((x) => ({ phrase: x.phrase, category_id: x.category_id })),
        });
      }
      throw new McpToolError('ink-mcp: ink_search_cards needs a category_id or a query.', {
        hint: 'Pass category_id (from ink_list_categories) to list a category, or query to get suggestions.',
      });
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
        category_id: z.union([z.string(), z.number()]).describe('The card\'s category id.'),
        product_id: z.union([z.string(), z.number()]).describe('The card/product id.'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['card', 'card details', 'product'] }),
    },
    async ({ category_id, product_id, view }) => {
      const r = (await client.post<{ products?: Product[] }>('/product/list', { category_id })) ?? {};
      const p = (r.products ?? []).find((x) => String(x.id) === String(product_id));
      if (!p) {
        throw notFound(
          `no card ${product_id} in category ${category_id}`,
          'Confirm the category_id with ink_search_cards; a card lives under one category.',
        );
      }
      return view === 'full' ? jsonResponse(p) : viewResponse('compact', cardCompact(p));
    },
  );

  registerContactWrite(server, client);
}

// The contact fields the app sends to /addressbook/create and /addressbook/update
// (captured from build 8214, 2026-12-14). `name` is one full-name string; Ink
// splits it. The app leaves an empty street2 out.
const CONTACT_FIELDS = ['name', 'street1', 'street2', 'city', 'state', 'postalcode', 'country'] as const;

// The fields the app itself insists on before it will save a new contact.
const REQUIRED_TO_CREATE = ['name', 'street1', 'city', 'postalcode'] as const;

// Build the request body. An update starts from the `saved` record because the
// app always sends the whole contact, and Ink refuses a partial one ("Address 1
// is required.", live 2026-12-15).
// `forced` and `ra_name_hidden` carry the values the app sent. `you: 0` for an
// ordinary contact was accepted live (2026-12-15).
function contactBody(args: Record<string, unknown>, saved: Record<string, unknown> = {}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (args.contact_id) body.id = args.contact_id;
  for (const f of [...CONTACT_FIELDS, 'relationship_id']) {
    const value = args[f] ?? saved[f];
    if (value !== undefined && value !== null && value !== '') body[f] = value;
  }
  body.ra_name_hidden = Boolean(saved.ra_name_hidden);
  body.you = saved.you ? 1 : 0;
  body.forced = false;
  return body;
}

/**
 * `ink_upsert_contact` — confirm-gated. It creates a saved
 * contact (`/addressbook/create`) or updates one by id (`/addressbook/update`).
 * The endpoints and field names are the Ink Cards app's own (build 8214), and
 * both were accepted by the live API on 2026-12-15.
 * An update reads the saved contact first. Nothing is written until the user
 * confirms (warapp-style preview -> confirmToken -> confirm).
 * Prepare-only: it never touches checkout, payment or the order.
 */
function registerContactWrite(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_upsert_contact',
    {
      description:
        'Create a new Ink Cards contact, or update an existing one by contact_id (from ' +
        'ink_list_address_book). A new contact needs name, street1, city and postalcode; an update keeps ' +
        'every field you leave out. Prepares the address book ' +
        'only; it never places or pays for an order. Ink verifies the address server-side and may ' +
        'return suggested corrections — review the result. ' +
        CONFIRM_FLOW_SENTENCE +
        ' ' +
        CONFIRM_INJECTION_RULE,
      inputSchema: z.object({
        contact_id: z.string().optional().describe('Omit to create; pass a contact_id to update that contact.'),
        name: z.string().optional().describe('The contact\'s full name, e.g. "Ada Lovelace" or "Mom & Dad". Required when creating.'),
        street1: z.string().optional(),
        street2: z.string().optional().describe('Pass "" on an update to leave it out.'),
        city: z.string().optional(),
        state: z.string().optional().describe('State / province, e.g. "NC".'),
        postalcode: z.string().optional().describe('Postal / ZIP code.'),
        country: z.string().optional().describe('Country name, e.g. "United States".'),
        relationship_id: z
          .number()
          .int()
          .optional()
          .describe('Optional relationship id, from `relationships` in ink_list_address_book.'),
        confirmToken: confirmTokenParam,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      _meta: familyMeta('change', { aliases: ['add contact', 'edit contact', 'save address'] }),
    },
    async (args, ctx) => {
      const isUpdate = typeof args.contact_id === 'string' && args.contact_id.length > 0;
      const missing = isUpdate ? [] : REQUIRED_TO_CREATE.filter((f) => !args[f]);
      if (missing.length > 0) {
        throw new McpToolError(`ink-mcp: a new contact also needs ${missing.join(', ')}.`, {
          hint: 'To change an existing contact instead, pass its contact_id from ink_list_address_book.',
        });
      }
      let saved: Record<string, unknown> | undefined;
      if (isUpdate) {
        const ab = await client.post<{ recipients?: Recipient[] }>('/addressbook/read');
        saved = ab?.recipients?.find((r) => String(r.id) === args.contact_id) as Record<string, unknown> | undefined;
        if (!saved) {
          throw notFound(`no contact with id ${args.contact_id}`, 'List contacts with ink_list_address_book to find the id.');
        }
      }
      const body = contactBody(args, saved);
      const path = isUpdate ? '/addressbook/update' : '/addressbook/create';
      const label = String(body.name ?? args.contact_id);
      const gate = await confirmWrite(ctx, {
        tool: 'ink_upsert_contact',
        action: isUpdate ? 'ink.contact.update' : 'ink.contact.create',
        summary: `${isUpdate ? 'Update' : 'Create'} contact ${label}`,
        account: undefined,
        target: isUpdate ? String(args.contact_id) : '',
        request: { method: 'POST', path, body },
        confirmToken: args.confirmToken,
      });
      if (gate) return gate;
      const res = await client.post<Record<string, unknown>>(path, body);
      return viewResponse('compact', res);
    },
  );
}
