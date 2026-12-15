// Suite-wide hermeticity guard.
//
// The one file ink-mcp writes at runtime is the minted-session cache under
// $HOME/.ink-mcp. We pin HOME into a throwaway temp dir, empty that cache, and
// clear the INK_* / MCP_* variables before each test, so a developer shell that
// happens to export a real session key cannot change a test outcome or reach a
// real credential, and no test sees a session another one minted.
import { beforeEach, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TEST_HOME = mkdtempSync(join(tmpdir(), 'ink-test-home-'));
const PREV_HOME = process.env.HOME;
const PREV_USERPROFILE = process.env.USERPROFILE;
process.env.HOME = TEST_HOME;
process.env.USERPROFILE = TEST_HOME;

const INK_VARS = [
  'INK_SESSION_KEY',
  'INK_UID',
  'INK_DEVICE_ID',
  'INK_PRINCIPAL',
  'INK_EMAIL',
  'INK_PASSWORD',
  'INK_SIGN_KEY',
  'INK_SIGNV2_KEY',
  'INK_UX_KEY',
  'INK_AMP_DEVICE_ID',
  'INK_OSVERSION',
  'INK_DEVICE_TYPE',
  'INK_SPECIAL_CODES',
  'INK_DEBUG_LOG',
  'INK_REQUEST_TIMEOUT_MS',
  'INK_SESSION_CACHE',
  'INK_SESSION_FILE',
  'INK_UPLOAD_DIR',
];

beforeEach(() => {
  for (const v of INK_VARS) delete process.env[v];
  rmSync(join(TEST_HOME, '.ink-mcp'), { recursive: true, force: true });
  delete process.env.MCP_DATA_DIR;
  delete process.env.MCP_CONFIRM_MODE;
  delete process.env.MCP_CONFIRM_TTL_SECONDS;
  delete process.env.MCP_CONFIRM_SECRET;
});

afterAll(() => {
  rmSync(TEST_HOME, { recursive: true, force: true });
  if (PREV_HOME === undefined) delete process.env.HOME;
  else process.env.HOME = PREV_HOME;
  if (PREV_USERPROFILE === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = PREV_USERPROFILE;
});
