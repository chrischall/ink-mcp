// Single source of truth for the server's version. Release-please bumps the
// VERSION literal (listed in release-please-config.json `extra-files`).
// Importing this instead of package.json keeps the whole manifest — npm scripts
// included — out of dist/bundle.js.
export const VERSION = '0.6.0'; // x-release-please-version
