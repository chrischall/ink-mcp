#!/usr/bin/env node
import { loadDotenvSafely, runMcp } from '@chrischall/mcp-utils';
import { fileURLToPath } from 'node:url';
import { client } from './client.js';
import { registerHealthcheckTools } from './tools/healthcheck.js';
import { registerAuthTools } from './tools/auth.js';
import { registerCardSearchTools, registerCatalogTools } from './tools/catalog.js';
import { registerAccountTools } from './tools/account.js';
import { registerContactTools } from './tools/contacts.js';
import { registerCardTools } from './tools/cards.js';
import { registerCartTools } from './tools/cart.js';
import { registerSignatureTools } from './tools/signatures.js';
import { registerDeliveryTools } from './tools/delivery.js';
import { VERSION } from './version.js';

// For local dev. Nothing imported above reads the environment until it is used.
await loadDotenvSafely({ path: fileURLToPath(new URL('../.env', import.meta.url)) });

// runMcp builds the McpServer, applies the registrars (with `client` threaded
// through as deps), prints the banner to stderr, wires SIGINT/SIGTERM graceful
// shutdown, and connects the stdio transport. `client` is constructed at module
// load (the signer and credential are resolved lazily on the first tool call),
// so the host's initial tools/list always succeeds before any credential or
// signing-key check runs.
await runMcp({
  name: 'ink',
  version: VERSION,
  deps: client,
  tools: [
    registerHealthcheckTools,
    registerAuthTools,
    registerCatalogTools,
    registerAccountTools,
    registerCardSearchTools,
    registerContactTools,
    registerCardTools,
    registerCartTools,
    registerSignatureTools,
    registerDeliveryTools,
  ],
  banner:
    '[ink-mcp] Unofficial Ink Cards connector, developed and maintained by AI (Claude Code). ' +
    'Own account only; read/prepare, never checkout. Pinned to app build 8214. Use at your own discretion.',
});
