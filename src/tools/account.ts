import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { dropPaymentDeep, redactSensitiveDeep } from '../sanitize.js';
import { contactIn, readAddressBook } from './address-book.js';
import { READONLY, familyMeta, idArg, idText, jsonResponse, readOccasion, refuse, today, viewArg, viewResponse } from './_shared.js';

// The account reads; the contact writes are in contacts.ts. Every endpoint here was confirmed live against
// the owner's own account (2026-12-14). Each read is
// a pure read: readOnlyHint, openWorldHint. Single-item tools (get_contact,
// get_order) filter a list endpoint's response — they do not call an
// unverified per-item path.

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
    const { name, month, day, dates } = readOccasion(e, todayStr);
    return { occasion_id: e.id, name, month, day, ...dates, is_sent: Boolean(e.is_sent) };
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

const ORDER_VIEW_NOTE = 'compact (the default) is a summary; "full" returns the whole record except the card type and last four digits.';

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
      const u = await client.post<Record<string, unknown>>('/user/info');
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
      const ab = await readAddressBook<Recipient>(client);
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
        contact_id: idText.describe('The contact id from ink_list_address_book.'),
        view: viewArg(),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['contact', 'recipient'] }),
    },
    async ({ contact_id, view }) => {
      const ab = await readAddressBook<Recipient>(client);
      const r = contactIn(ab, contact_id);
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
      const ab = await readAddressBook<Recipient>(client);
      if (view === 'full') return jsonResponse(ab);
      const todayStr = today();
      const rows = (ab.recipients ?? []).flatMap((r) =>
        (r.events ?? []).map((e) => {
          const { name, dates } = readOccasion(e, todayStr);
          return {
            contact_id: r.id,
            contact: r.salutation ?? r.name,
            occasion_id: e.id,
            occasion: name,
            ...dates,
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
        view: viewArg(ORDER_VIEW_NOTE),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['orders', 'purchases', 'shipments'] }),
    },
    async ({ include_canceled, page, view }) => {
      const data = (await client.post<{ orders?: Order[] } & Record<string, unknown>>('/order/list', {
        ...(include_canceled ? { include_canceled: 1 } : {}),
        ...(page ? { page } : {}),
      })) ?? {};
      if (view === 'full') return jsonResponse(dropPaymentDeep(data));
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
        order_id: idArg.describe('The order id from ink_list_orders.'),
        view: viewArg(ORDER_VIEW_NOTE),
      }),
      annotations: READONLY,
      _meta: familyMeta('lookup', { aliases: ['order', 'tracking'] }),
    },
    async ({ order_id, view }) => {
      let o: Order | undefined;
      for (let page = 1, pages = 1; !o && page <= pages; page++) {
        const data = await client.post<{ orders?: Order[]; page_count?: unknown }>('/order/list', {
          include_canceled: 1,
          ...(page > 1 ? { page } : {}),
        });
        o = data?.orders?.find((x) => String(x.order_id) === String(order_id));
        pages = Number(data?.page_count ?? 1);
      }
      if (!o) throw refuse(`no order with id ${order_id}`, 'List orders with ink_list_orders to find the id.');
      return view === 'full' ? jsonResponse(dropPaymentDeep(o)) : viewResponse('compact', orderCompact(o));
    },
  );
}
