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
import { familyMeta, jsonResponse, viewResponse } from './_shared.js';

// Confirm-gated writes on a saved contact: delete it, and manage its occasions
// and groups. Paths and bodies are the app's own (build 8214, captured
// 2026-12-15), and each was accepted by the live API on a throwaway contact.
// Every tool reads the address book first, so the preview names what will
// change and an id from another contact is refused before anything is sent.
// Prepare-only: nothing here touches a cart, checkout or payment.

const CONFIRM = `${CONFIRM_FLOW_SENTENCE} ${CONFIRM_INJECTION_RULE}`;
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const REMOVES = { ...ADDS, destructiveHint: true } as const;

const contactId = z.string().min(1).describe('The contact id from ink_list_address_book.');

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

function fail(message: string, hint: string): McpToolError {
  return new McpToolError(`ink-mcp: ${message}`, { hint });
}

async function findContact(client: InkClient, id: string): Promise<Contact> {
  const book = await client.post<{ recipients?: Contact[] }>('/addressbook/read');
  const contact = book?.recipients?.find((r) => String(r.id) === id);
  if (!contact) throw fail(`no contact with id ${id}`, 'List contacts with ink_list_address_book to find the id.');
  return contact;
}

const label = (c: Contact): string => String(c.name ?? `contact ${c.id}`);

/** Find by id, or by name ignoring case. */
function pick<T extends Named>(items: T[], wanted: string): T | undefined {
  const needle = wanted.trim().toLowerCase();
  return items.find((i) => String(i.id) === needle || String(i.name).toLowerCase() === needle);
}

function findOccasion(contact: Contact, id: string): SavedOccasion {
  const occasion = contact.events?.find((e) => String(e.id) === id);
  if (!occasion) {
    throw fail(
      `no occasion with id ${id} on ${label(contact)}`,
      'ink_get_contact lists a contact\'s occasions, each with its occasion_id.',
    );
  }
  return occasion;
}

const names = (items: Named[]): string => items.map((i) => i.name).join(', ');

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
        throw fail(`${label(contact)} cannot be deleted`, 'Ink marks this contact as not deletable.');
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
        occasion_id: z.string().optional().describe('Omit to add; pass an occasion_id from ink_get_contact to change its date.'),
        occasion: z
          .string()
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
        throw fail('cannot change what kind of occasion this is', 'Delete it with ink_delete_occasion and add the new one.');
      }
      if (saved && month === undefined && day === undefined) {
        throw fail('nothing to change', 'Pass a new month, day or both.');
      }
      const wanted = saved ? String(saved.event_type_id) : occasion;
      if (!wanted) throw fail('a new entry needs an occasion', 'Pass occasion, e.g. "Birthday".');

      const types = (await client.post<{ event_types?: OccasionType[] }>('/event_type/list'))?.event_types ?? [];
      const type = pick(types, wanted);
      if (!type) throw fail(`no occasion type "${wanted}"`, `Ink's occasion types: ${names(types)}.`);

      const fixed = type.is_date_editable === false;
      if (fixed && (month !== undefined || day !== undefined)) {
        throw fail(`${type.name} has a fixed date`, 'Leave month and day out; Ink sets them.');
      }
      const from = fixed ? type : saved;
      const date = { month: month ?? from?.month, day: day ?? from?.day };
      if (!date.month || !date.day) {
        throw fail(`${type.name} needs a month and a day`, 'Pass both month and day.');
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
        occasion_id: z.string().min(1).describe('The occasion_id from ink_get_contact or ink_list_occasions.'),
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
      const types = (await client.post<{ group_types?: Named[] }>('/group_type/list'))?.group_types ?? [];
      const type = pick(types, group);
      if (!type) throw fail(`no group "${group}"`, `Ink's groups: ${names(types)}.`);
      if (contact.groups?.some((g) => g.name === type.name)) {
        throw fail(`${label(contact)} is already in ${type.name}`, 'Nothing needs changing.');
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
        throw fail(`${label(contact)} is not in a group "${group}"`, 'ink_get_contact lists the groups a contact is in.');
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
