// The saved address book, read in one place. Ink has no read for a single
// contact, so every tool that needs one finds it here.
import type { InkClient } from '../client.js';
import { refuse } from './_shared.js';

/** A saved contact, with the fields every caller may use. Each tool narrows the rest. */
export interface SavedContact {
  id?: unknown;
  name?: unknown;
  [field: string]: unknown;
}

export interface AddressBook<C> {
  count?: unknown;
  return_address?: Record<string, unknown>;
  relationships?: Array<{ id?: unknown; title?: unknown }>;
  recipients?: C[];
}

export async function readAddressBook<C = SavedContact>(client: InkClient): Promise<AddressBook<C>> {
  return (await client.post<AddressBook<C>>('/addressbook/read')) ?? {};
}

export function contactIn<C extends { id?: unknown }>(book: AddressBook<C>, id: string): C {
  const contact = book.recipients?.find((r) => String(r.id) === id);
  if (!contact) throw refuse(`no contact with id ${id}`, 'List contacts with ink_list_address_book to find the id.');
  return contact;
}
