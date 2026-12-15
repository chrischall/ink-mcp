import { McpServer } from '@modelcontextprotocol/server';
import { McpToolError } from '@chrischall/mcp-utils';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { formatOf } from '../card-design.js';
import { readCart } from './cards.js';
import { familyMeta, jsonResponse } from './_shared.js';

// What the card in the cart would cost and who it would go to, and address
// checks. `/billing/cart/info` is the one billing call this server makes, by the
// owner's decision (2026-12-15): it prices the cart and places no order. A test
// keeps every other billing path out.

interface SavedContact {
  id?: unknown;
  name?: unknown;
  formatted_address?: unknown;
  verification_status?: unknown;
  [field: string]: unknown;
}

interface ShippingOption {
  title?: unknown;
  price?: unknown;
  min_arrival_date?: unknown;
  max_arrival_date?: unknown;
  is_tracked?: unknown;
}

interface Quote {
  recipients?: Array<{ contact_id?: unknown; delivery_estimate?: unknown }>;
  price?: Record<string, unknown>;
  shipping?: { selected?: ShippingOption; options?: ShippingOption[] };
}

interface CheckedAddress {
  verification_status?: unknown;
  verification_status_extra?: unknown;
  extras?: { suggested_addresses_subtitle?: unknown };
  analysis?: { vacant?: unknown };
  [field: string]: unknown;
}

const ADDRESS_FIELDS = ['street1', 'street2', 'city', 'state', 'postalcode'] as const;

/** Parts of Ink's price that are usually zero, shown only when they are not. */
const EXTRA_CHARGES = [
  'promo',
  'discount',
  'stored_value',
  'envelopes',
  'return_addressing',
  'international_surcharge',
  'colorado_fee',
] as const;

const refuse = (message: string, hint: string): McpToolError => new McpToolError(`ink-mcp: ${message}`, { hint });

const usd = (cents: unknown): number => Number(cents) / 100;

const text = (value: unknown): string => String(value ?? '').trim();

function arrival(option: ShippingOption | undefined): string | undefined {
  const [from, to] = [text(option?.min_arrival_date), text(option?.max_arrival_date)];
  if (!from) return undefined;
  return from === to ? from : `${from} to ${to}`;
}

async function findContacts(client: InkClient, ids: string[]): Promise<SavedContact[]> {
  const book = await client.post<{ recipients?: SavedContact[] }>('/addressbook/read');
  return ids.map((id) => {
    const contact = book?.recipients?.find((r) => String(r.id) === id);
    if (!contact) throw refuse(`no contact with id ${id}`, 'List contacts with ink_list_address_book to find the id.');
    return contact;
  });
}

/** The fields Ink changed, ignoring case and an added ZIP+4. */
function corrections(given: Record<string, unknown>, checked: CheckedAddress) {
  const changed = ADDRESS_FIELDS.filter((f) => {
    const [from, to] = [text(given[f]).toLowerCase(), text(checked[f]).toLowerCase()];
    return f === 'postalcode' ? from === '' || !to.startsWith(from) : from !== to;
  });
  return Object.fromEntries(changed.map((f) => [f, { from: text(given[f]), to: text(checked[f]) }]));
}

export function registerDeliveryTools(server: McpServer, client: InkClient): void {
  server.registerTool(
    'ink_quote_card',
    {
      description:
        'Price the card in the Ink Cards cart for one or more saved contacts, and confirm who it would go to: each ' +
        "recipient's name, address and estimated arrival, the total with tax and postage, and the shipping options. " +
        'Ink itself checks the recipients. Orders nothing, charges nothing, and does not save the recipients: ' +
        'the Ink cart does not keep them. Put a card in the cart first with ink_prepare_card.',
      inputSchema: z.object({
        contact_ids: z
          .array(z.string().regex(/^\d+$/))
          .min(1)
          .max(100)
          .describe('Contact ids from ink_list_address_book. One card is priced for each.'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('lookup', { aliases: ['card price', 'confirm recipients', 'when will my card arrive'] }),
    },
    async ({ contact_ids }) => {
      if (new Set(contact_ids).size !== contact_ids.length) {
        throw refuse('a contact is listed more than once', 'List each contact once; Ink refuses duplicates.');
      }
      const items = await readCart(client);
      const [item] = items;
      if (!item) throw refuse('the cart is empty', 'Put a card in it with ink_prepare_card.');
      if (items.length > 1) throw refuse('this prices one card at a time, and the cart has more', 'Take one out with ink_remove_from_cart.');
      const contacts = await findContacts(client, contact_ids);

      const quote = await client.post<Quote>('/billing/cart/info', {
        subproduct_id: String(item.subproduct_id),
        template: item.template_name,
        style_id: '0',
        quantity: '1',
        addressbook_ids: JSON.stringify(contact_ids.map(Number)),
        include_return_address: '0',
        invite_code: '',
        gift_code: '',
        display_all_pids: false,
      });

      // Only what Ink itself named counts as confirmed.
      const confirmed = new Map((quote?.recipients ?? []).map((r) => [String(r.contact_id), r]));
      const price = quote?.price;
      if (!price || confirmed.size !== contact_ids.length || !contact_ids.every((id) => confirmed.has(id))) {
        throw refuse('Ink did not confirm these recipients', 'Nothing was ordered. Try again, or try one contact at a time.');
      }

      const unverified = contacts.filter((c) => c.verification_status !== 'verified').map((c) => c.name);
      const extras = EXTRA_CHARGES.filter((k) => Number(price[k] ?? 0) !== 0);
      return jsonResponse({
        card: item.title,
        format: formatOf(item.template_name) ?? item.template_name,
        recipients: contacts.map((c) => ({
          contact_id: String(c.id),
          name: c.name,
          address: c.formatted_address,
          address_status: c.verification_status,
          arrives: confirmed.get(String(c.id))!.delivery_estimate ?? arrival(quote.shipping?.selected),
        })),
        ...(unverified.length > 0
          ? { address_note: `Ink has not verified the address of ${unverified.join(', ')}. Check it with the user or with ink_verify_address.` }
          : {}),
        price_usd: {
          cards: usd(price.subtotal),
          postage: usd(price.shipping),
          tax: usd(price.tax),
          total: usd(price.total),
          ...Object.fromEntries(extras.map((k) => [k, usd(price[k])])),
        },
        ...(quote.shipping?.options
          ? {
              shipping_options: quote.shipping.options.map((o) => ({
                title: o.title,
                price_usd: usd(o.price),
                arrives: arrival(o),
                tracked: o.is_tracked === true,
              })),
            }
          : {}),
        note:
          'Nothing was ordered. Ink confirmed these recipients for this price only: the cart does not keep them, ' +
          'and the card can only be ordered by making it in the Ink app.',
      });
    },
  );

  server.registerTool(
    'ink_verify_address',
    {
      description:
        "Check whether a postal address is real and deliverable, using Ink's own address check. Pass a typed address, or " +
        'contact_id for a saved contact. Returns the standard postal form, what Ink corrected, or why it failed, such as ' +
        'a missing apartment number. Ink cannot confirm addresses outside the United States. Changes nothing: to save a ' +
        'corrected address, use ink_upsert_contact.',
      inputSchema: z.object({
        contact_id: z.string().optional().describe('Check this saved contact instead of a typed address.'),
        street1: z.string().optional(),
        street2: z.string().optional().describe('Apartment, suite or floor.'),
        city: z.string().optional(),
        state: z.string().optional().describe('State / province, e.g. "NC".'),
        postalcode: z.string().optional(),
        country: z.string().optional().describe('Country name. Default United States.'),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
      _meta: familyMeta('lookup', { aliases: ['check address', 'validate address', 'is this address right'] }),
    },
    async ({ contact_id, country, ...typed }) => {
      if (contact_id && typed.street1) throw refuse('pass a contact_id or an address, not both', 'Leave one of them out.');
      if (!contact_id && !(typed.street1 && typed.city)) {
        throw refuse('an address check needs street1, city and ideally postalcode', 'Or pass contact_id to check a saved contact.');
      }
      const [contact] = contact_id ? await findContacts(client, [contact_id]) : [];
      const given: Record<string, unknown> = contact ?? { ...typed, country: country ?? 'United States' };
      const reply = await client.post<{ address?: CheckedAddress }>('/address/dpv', {
        name: text(given.name),
        country: text(given.country),
        ...Object.fromEntries(ADDRESS_FIELDS.map((f) => [f, text(given[f])])),
      });
      const checked = reply?.address;
      if (!checked) throw refuse('Ink did not check this address', 'Try again.');

      // Ink calls every address abroad verified, and says only in the `_extra` field that it did not confirm it.
      const confirmed = checked.verification_status === 'dpv' && !checked.verification_status_extra;
      const unconfirmed = checked.verification_status === 'dpv' && !confirmed;
      const corrected = corrections(given, checked);
      return jsonResponse({
        ...(contact ? { contact: contact.name } : {}),
        status: confirmed ? 'verified' : unconfirmed ? 'not_confirmed' : 'not_deliverable',
        ...(unconfirmed ? { reason: 'Ink accepts this address but cannot confirm it, as for any address outside the United States.' } : {}),
        ...(confirmed || unconfirmed ? {} : { reason: checked.extras?.suggested_addresses_subtitle }),
        address: Object.fromEntries(ADDRESS_FIELDS.filter((f) => text(checked[f])).map((f) => [f, checked[f]])),
        ...(Object.keys(corrected).length > 0 ? { corrected } : {}),
        ...(checked.analysis?.vacant === 'Y' ? { vacant: true } : {}),
      });
    },
  );
}
