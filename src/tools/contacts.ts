import { McpServer } from '@modelcontextprotocol/server';
import {
  CONFIRM_FLOW_SENTENCE,
  CONFIRM_INJECTION_RULE,
  confirmTokenParam,
  confirmWrite,
} from '@chrischall/mcp-utils';
import { z } from 'zod';
import type { InkClient } from '../client.js';
import { contactIn, readAddressBook } from './address-book.js';
import { familyMeta, idArg, idText, jsonResponse, refuse, viewResponse } from './_shared.js';

// Confirm-gated writes on a saved contact: create, update or delete it, and
// manage its occasions and groups. Paths and bodies are the app's own (build
// 8214, captured 2026-12-15), and each was accepted by the live API on a
// throwaway contact. A change to a saved contact reads the address book first,
// so the preview names what will change and an id from another contact is
// refused before anything is sent.
// Prepare-only: nothing here touches a cart, checkout or payment.

const CONFIRM = `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`;
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const REMOVES = { ...ADDS, destructiveHint: true } as const;

const contactId = idText.describe('The contact id from ink_list_address_book.');

interface Named {
  id?: unknown;
  name?: unknown;
}
interface SavedOccasion extends Named {
  event_type_id?: unknown;
  month?: unknown;
  day?: unknown;
}
interface Contact extends Named {
  city?: unknown;
  state?: unknown;
  deletable?: unknown;
  groups?: Named[];
  events?: SavedOccasion[];
}
interface OccasionType extends Named {
  month?: unknown;
  day?: unknown;
  is_date_editable?: unknown;
}

const findContact = async (client: InkClient, id: string): Promise<Contact> =>
  contactIn(await readAddressBook<Contact>(client), id);

const label = (c: Contact): string => String(c.name ?? `contact ${c.id}`);

/** Find by id, or by name ignoring case. */
function pick<T extends Named>(items: T[], wanted: string): T | undefined {
  const needle = wanted.trim().toLowerCase();
  return items.find((i) => String(i.id) === needle || String(i.name).toLowerCase() === needle);
}

function findOccasion(contact: Contact, id: string): SavedOccasion {
  const occasion = contact.events?.find((e) => String(e.id) === id);
  if (!occasion) {
    throw refuse(
      `no occasion with id ${id} on ${label(contact)}`,
      'ink_get_contact lists a contact\'s occasions, each with its occasion_id.',
    );
  }
  return occasion;
}

const names = (items: Named[]): string => items.map((i) => i.name).join(', ');

// The contact fields the app sends to /addressbook/create and /addressbook/update
// (captured from build 8214, 2026-12-14). `name` is one full-name string; Ink
// splits it. The app leaves an empty street2 out.
const CONTACT_FIELDS = ['name', 'street1', 'street2', 'city', 'state', 'postalcode', 'country'] as const;

// The fields the app itself insists on before it will save a new contact.
const REQUIRED_TO_CREATE = ['name', 'street1', 'city', 'postalcode'] as const;

// Build the request body. An update starts from the `saved` record because the
// app always sends the whole contact, and Ink refuses a partial one ("Address 1
// is required.", live 2026-12-15).
// `ra_name_hidden` carries the value the app sent. `you: 0` for an ordinary
// contact was accepted live (2026-12-15). `forced` is false unless the caller
// passes `force`: it asks Ink to save an address its postal check rejects (a
// new build USPS does not list yet). Whether Ink honours `forced: true` has not
// been confirmed live.
function contactBody(args: Record<string, unknown>, saved: Record<string, unknown> = {}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (args.contact_id) body.id = args.contact_id;
  for (const f of [...CONTACT_FIELDS, 'relationship_id']) {
    const value = args[f] ?? saved[f];
    if (value !== undefined && value !== null && value !== '') body[f] = value;
  }
  body.ra_name_hidden = Boolean(saved.ra_name_hidden);
  body.you = saved.you ? 1 : 0;
  body.forced = args.force === true;
  return body;
}

export function registerContactTools(server: McpServer, client: InkClient): void {
  /** Ask for confirmation, then send. Returns the gate's answer, or `undefined` once sent. */
  const send = async (
    ctx: Parameters<typeof confirmWrite>[0],
    write: { tool: string; action: string; summary: string; target: string; path: string; body: object; confirmToken: string | undefined },
  ) => {
    const { path, body, ...rest } = write;
    const gate = await confirmWrite(ctx, { ...rest, account: undefined, request: { method: 'POST', path, body } });
    return gate ? { gate } : { result: await client.post<unknown>(path, body as Record<string, unknown>) };
  };

  server.registerTool(
    'ink_upsert_contact',
    {
      description:
        'Create a new Ink Cards contact, or update an existing one by contact_id (from ' +
        'ink_list_address_book). A new contact needs name, street1, city and postalcode; an update keeps ' +
        'every field you leave out. Prepares the address book ' +
        'only; it never places or pays for an order. Ink verifies the address server-side and may ' +
        'return suggested corrections — review the result. If Ink refuses an address its postal check ' +
        'cannot find (often a newly built home), and the user confirms the address is right, call again ' +
        'with force: true to save it as given. ' +
        CONFIRM,
      inputSchema: z.object({
        contact_id: idText.optional().describe('Omit to create; pass a contact_id to update that contact.'),
        name: z.string().optional().describe('The contact\'s full name, e.g. "Ada Lovelace" or "Mom & Dad". Required when creating.'),
        street1: z.string().optional(),
        street2: z.string().optional().describe('Pass "" on an update to leave it out.'),
        city: z.string().optional(),
        state: z.string().optional().describe('State / province, e.g. "NC".'),
        postalcode: z.string().optional().describe('Postal / ZIP code.'),
        country: z.string().optional().describe('Country name, e.g. "United States".'),
        relationship_id: idArg
          .transform(Number)
          .pipe(z.number().int()) // Ink is sent a number
          .optional()
          .describe('Optional relationship id, from `relationships` in ink_list_address_book.'),
        force: z
          .boolean()
          .optional()
          .describe(
            'Save the address even though Ink\'s postal check rejects it (sends forced: true). Only after ' +
              'Ink refused it and the user confirmed the address is correct; ink_verify_address shows Ink\'s reason.',
          ),
        confirmToken: confirmTokenParam,
      }),
      annotations: ADDS,
      _meta: familyMeta('change', { aliases: ['add contact', 'edit contact', 'save address', 'override address'] }),
    },
    async (args, ctx) => {
      const isUpdate = typeof args.contact_id === 'string' && args.contact_id.length > 0;
      const missing = isUpdate ? [] : REQUIRED_TO_CREATE.filter((f) => !args[f]);
      if (missing.length > 0) {
        throw refuse(`a new contact also needs ${missing.join(', ')}.`, 'To change an existing contact instead, pass its contact_id from ink_list_address_book.');
      }
      const saved = isUpdate ? contactIn(await readAddressBook(client), args.contact_id!) : undefined;
      const body = contactBody(args, saved);
      const { gate, result } = await send(ctx, {
        tool: 'ink_upsert_contact',
        action: isUpdate ? 'ink.contact.update' : 'ink.contact.create',
        summary:
          `${isUpdate ? 'Update' : 'Create'} contact ${body.name ?? args.contact_id}` +
          (body.forced ? ', saving the address as given even if Ink\'s postal check rejects it' : ''),
        target: isUpdate ? String(args.contact_id) : '',
        path: isUpdate ? '/addressbook/update' : '/addressbook/create',
        body,
        confirmToken: args.confirmToken,
      });
      return gate ?? viewResponse('compact', result);
    },
  );

  server.registerTool(
    'ink_delete_contact',
    {
      description:
        'Delete a saved Ink Cards contact, with its occasions and groups. This cannot be undone. ' + CONFIRM,
      inputSchema: z.object({ contact_id: contactId, confirmToken: confirmTokenParam }),
      annotations: REMOVES,
      _meta: familyMeta('change', { aliases: ['remove contact', 'delete address'] }),
    },
    async ({ contact_id, confirmToken }, ctx) => {
      const contact = await findContact(client, contact_id);
      if (contact.deletable === false) {
        throw refuse(`${label(contact)} cannot be deleted`, 'Ink marks this contact as not deletable.');
      }
      const place = [contact.city, contact.state].filter(Boolean).join(', ');
      const { gate } = await send(ctx, {
        tool: 'ink_delete_contact',
        action: 'ink.contact.delete',
        summary: `Permanently delete ${label(contact)}${place ? ` (${place})` : ''} from the address book`,
        target: contact_id,
        path: '/addressbook/delete',
        body: { id: contact_id },
        confirmToken,
      });
      return gate ?? jsonResponse({ deleted: true, contact_id });
    },
  );

  server.registerTool(
    'ink_upsert_occasion',
    {
      description:
        'Save an occasion (birthday, anniversary, holiday) on an Ink Cards contact, or move a saved one ' +
        'to another date by passing its occasion_id. A fixed holiday such as Christmas takes its date ' +
        'from Ink, so leave month and day out. ' + CONFIRM,
      inputSchema: z.object({
        contact_id: contactId,
        occasion_id: idText.optional().describe('Omit to add; pass an occasion_id from ink_get_contact to change its date.'),
        occasion: idText
          .optional()
          .describe('What to add: an occasion type name or id from ink_list_event_types, e.g. "Birthday".'),
        month: z.number().int().min(1).max(12).optional(),
        day: z.number().int().min(1).max(31).optional(),
        confirmToken: confirmTokenParam,
      }),
      annotations: ADDS,
      _meta: familyMeta('change', { aliases: ['add birthday', 'add reminder', 'change occasion date'] }),
    },
    async ({ contact_id, occasion_id, occasion, month, day, confirmToken }, ctx) => {
      const contact = await findContact(client, contact_id);
      const saved = occasion_id ? findOccasion(contact, occasion_id) : undefined;
      if (saved && occasion) {
        throw refuse('cannot change what kind of occasion this is', 'Delete it with ink_delete_occasion and add the new one.');
      }
      if (saved && month === undefined && day === undefined) {
        throw refuse('nothing to change', 'Pass a new month, day or both.');
      }
      const wanted = saved ? String(saved.event_type_id) : occasion;
      if (!wanted) throw refuse('a new entry needs an occasion', 'Pass occasion, e.g. "Birthday".');

      const types = (await client.post<{ event_types?: OccasionType[] }>('/event_type/list')).event_types ?? [];
      const type = pick(types, wanted);
      if (!type) throw refuse(`no occasion type "${wanted}"`, `Ink's occasion types: ${names(types)}.`);

      const fixed = type.is_date_editable === false;
      if (fixed && (month !== undefined || day !== undefined)) {
        throw refuse(`${type.name} has a fixed date`, 'Leave month and day out; Ink sets them.');
      }
      const from = fixed ? type : saved;
      const date = { month: month ?? from?.month, day: day ?? from?.day };
      if (!date.month || !date.day) {
        throw refuse(`${type.name} needs a month and a day`, 'Pass both month and day.');
      }
      const { gate, result } = await send(ctx, {
        tool: 'ink_upsert_occasion',
        action: saved ? 'ink.occasion.update' : 'ink.occasion.create',
        summary: `${saved ? 'Move' : 'Add'} ${type.name} for ${label(contact)}: month ${date.month}, day ${date.day}`,
        target: occasion_id ?? contact_id,
        path: saved ? '/addressbook/event/update' : '/addressbook/event/create',
        body: { ...(saved ? { id: occasion_id } : {}), addressbook_id: contact_id, event_type_id: type.id, ...date },
        confirmToken,
      });
      return gate ?? viewResponse('compact', result);
    },
  );

  server.registerTool(
    'ink_delete_occasion',
    {
      description: 'Remove one saved occasion from an Ink Cards contact. The contact stays. ' + CONFIRM,
      inputSchema: z.object({
        contact_id: contactId,
        occasion_id: idText.describe('The occasion_id from ink_get_contact or ink_list_occasions.'),
        confirmToken: confirmTokenParam,
      }),
      annotations: REMOVES,
      _meta: familyMeta('change', { aliases: ['remove birthday', 'remove reminder'] }),
    },
    async ({ contact_id, occasion_id, confirmToken }, ctx) => {
      const contact = await findContact(client, contact_id);
      const occasion = findOccasion(contact, occasion_id);
      const { gate } = await send(ctx, {
        tool: 'ink_delete_occasion',
        action: 'ink.occasion.delete',
        summary: `Remove ${occasion.name} from ${label(contact)}`,
        target: occasion_id,
        path: '/addressbook/event/delete',
        body: { addressbook_id: contact_id, id: occasion_id },
        confirmToken,
      });
      return gate ?? jsonResponse({ deleted: true, contact_id, occasion_id });
    },
  );

  const groupInput = z.object({
    contact_id: contactId,
    group: z.string().min(1).describe('The group name, e.g. "Family". ink_list_group_types lists them.'),
    confirmToken: confirmTokenParam,
  });

  server.registerTool(
    'ink_add_contact_to_group',
    {
      description:
        'Add an Ink Cards contact to a group (Friends, Family, Co-workers, …). A contact can be in several. ' + CONFIRM,
      inputSchema: groupInput,
      annotations: ADDS,
      _meta: familyMeta('change', { aliases: ['group contact', 'tag contact'] }),
    },
    async ({ contact_id, group, confirmToken }, ctx) => {
      const contact = await findContact(client, contact_id);
      const types = (await client.post<{ group_types?: Named[] }>('/group_type/list')).group_types ?? [];
      const type = pick(types, group);
      if (!type) throw refuse(`no group "${group}"`, `Ink's groups: ${names(types)}.`);
      if (contact.groups?.some((g) => g.name === type.name)) {
        throw refuse(`${label(contact)} is already in ${type.name}`, 'Nothing needs changing.');
      }
      const { gate } = await send(ctx, {
        tool: 'ink_add_contact_to_group',
        action: 'ink.group.add',
        summary: `Add ${label(contact)} to ${type.name}`,
        target: contact_id,
        path: '/addressbook/group/create',
        body: { addressbook_id: contact_id, group_type_id: type.id },
        confirmToken,
      });
      return gate ?? jsonResponse({ added: true, contact_id, group: type.name });
    },
  );

  server.registerTool(
    'ink_remove_contact_from_group',
    {
      description: 'Take an Ink Cards contact out of a group. The contact stays in the address book. ' + CONFIRM,
      inputSchema: groupInput,
      annotations: REMOVES,
      _meta: familyMeta('change', { aliases: ['ungroup contact'] }),
    },
    async ({ contact_id, group, confirmToken }, ctx) => {
      const contact = await findContact(client, contact_id);
      // The id Ink wants is this membership's own id, not the group type's, so
      // only a name may select it.
      const member = contact.groups?.find((g) => String(g.name).toLowerCase() === group.trim().toLowerCase());
      if (!member) {
        throw refuse(`${label(contact)} is not in a group "${group}"`, 'ink_get_contact lists the groups a contact is in.');
      }
      const { gate } = await send(ctx, {
        tool: 'ink_remove_contact_from_group',
        action: 'ink.group.remove',
        summary: `Take ${label(contact)} out of ${member.name}`,
        target: String(member.id),
        path: '/addressbook/group/delete',
        body: { addressbook_id: contact_id, id: member.id },
        confirmToken,
      });
      return gate ?? jsonResponse({ removed: true, contact_id, group: member.name });
    },
  );
}
