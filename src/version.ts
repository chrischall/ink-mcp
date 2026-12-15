// Single source of truth for the server's package name and version. Release-
// please bumps the VERSION literal (listed in release-please-config.json
// `extra-files`). Importing these instead of package.json keeps the whole
// manifest — npm scripts included — out of dist/bundle.js.
export const SERVER_NAME = 'ink-mcp';
export const VERSION = '0.6.0'; // x-release-please-version
