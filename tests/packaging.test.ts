import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import {
  checkPackaging,
  checkManifestRoster,
  checkReleaseFiles,
  versionSyncTest,
} from '@chrischall/mcp-utils/test';
import { VERSION, SERVER_NAME } from '../src/version.js';

const root = join(import.meta.dirname, '..');

// The tools the server actually registers (healthcheck + the catalog surface).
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
];

describe('packaging', () => {
  it('publish-time invariants hold (package.json / .mcp.json / server.json / manifest.json)', () => {
    expect(
      checkPackaging({ root, requireFiles: ['.mcp.json', 'server.json', '.claude-plugin'] }),
    ).toEqual([]);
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
