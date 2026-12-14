import { join } from 'node:path';
import { defineServerBootSuite } from '@chrischall/mcp-utils/test';

// The built npm bin and the .mcpb bundle both boot and serve tools/list over
// stdio with NO credentials set (the deferred-config pattern), so a host's
// install-time probe always succeeds. Skipped when dist/ is absent; CI builds
// before the suite.
defineServerBootSuite({
  root: join(import.meta.dirname, '..'),
  minTools: 7,
  mustInclude: ['ink_healthcheck', 'ink_list_categories', 'ink_list_event_types'],
  blankEnv: ['INK_EMAIL', 'INK_PASSWORD', 'INK_UID', 'INK_SESSION_KEY', 'INK_DEVICE_ID', 'INK_PRINCIPAL', 'INK_SIGN_KEY', 'INK_SIGNV2_KEY'],
  build: 'skip-if-missing',
});
