import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  checkPackaging,
  checkManifestRoster,
  checkReleaseFiles,
  versionSyncTest,
} from '@chrischall/mcp-utils/test';
import { VERSION, SERVER_NAME } from '../src/version.js';

const root = join(import.meta.dirname, '..');

// The tools the server actually registers (healthcheck + auth + the catalog
// and account surfaces). Keep in step with manifest.json#tools and the README
// roster; the surface lint on the bundle enforces the same set.
const REGISTERED = [
  'ink_healthcheck',
  'ink_begin',
  'ink_login',
  'ink_list_categories',
  'ink_list_apps',
  'ink_get_app_settings',
  'ink_list_countries',
  'ink_list_event_types',
  'ink_list_group_types',
  'ink_get_account',
  'ink_list_address_book',
  'ink_get_contact',
  'ink_list_occasions',
  'ink_list_orders',
  'ink_get_order',
  'ink_search_cards',
  'ink_get_card',
  'ink_upsert_contact',
  'ink_list_message_ideas',
  'ink_delete_contact',
  'ink_upsert_occasion',
  'ink_delete_occasion',
  'ink_add_contact_to_group',
  'ink_remove_contact_from_group',
  'ink_preview_message',
  'ink_prepare_card',
  'ink_get_cart',
  'ink_remove_from_cart',
  'ink_quote_card',
  'ink_verify_address',
  'ink_upload_slots',
  'ink_list_signatures',
  'ink_save_signature',
  'ink_delete_signature',
];

describe('packaging', () => {
  it('publish-time invariants hold (package.json / .mcp.json / server.json / manifest.json)', () => {
    expect(
      checkPackaging({ root, requireFiles: ['.mcp.json', 'server.json', '.claude-plugin'] }),
    ).toEqual([]);
  });

  it('the plugin config passes on every setting the manifest offers', () => {
    const json = (file: string) => JSON.parse(readFileSync(join(root, file), 'utf8'));
    const passed = Object.keys(json('.mcp.json').mcpServers.ink.env);
    expect(passed).toEqual(expect.arrayContaining(Object.keys(json('manifest.json').server.mcp_config.env)));
  });

  it('manifest.json#tools names exactly the registered tools, and the README too', () => {
    expect(
      checkManifestRoster({ root, registered: REGISTERED, readme: true, prefix: 'ink_' }),
    ).toEqual([]);
  });

  it('every version-bearing file agrees and is registered with release-please', () => {
    expect(
      checkReleaseFiles({ root, versionFiles: ['src/version.ts'], initialVersion: '0.1.0' }),
    ).toEqual([]);
  });

  it('src VERSION matches package.json', () => {
    expect(versionSyncTest({ srcDir: join(root, 'src'), pkgPath: join(root, 'package.json') })).toEqual([]);
  });

  it('exports the server name and a semver version', () => {
    expect(SERVER_NAME).toBe('ink-mcp');
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
