# Changelog

## 0.4.0 (2026-12-14)


### ⚠ BREAKING CHANGES

* require INK_SIGN_KEY and INK_SIGNV2_KEY, which the server no longer finds itself
* catalog tools return less by default, pass view "full" for the rest

### Features

* host on mcp-host via provided HMAC signing keys
* ink-mcp — Ink Cards MCP server (read/prepare, signed requests)
* onboard with email/password (mint uid+device_id via /hello+login)
* trim catalog responses by default and join the family context group


### Bug Fixes

* **auth:** cache a rejected login so a bad password does not retry every request
* **auth:** send passwords exactly as set, keep the session across restarts, and report the real error
* emit %20 in signed GET queries and redact all credentials from debug logs
* leave keys, secrets and user IDs out of the app settings tool
* report a signed-out session in the healthcheck and shorten the category list
* require INK_SIGN_KEY and INK_SIGNV2_KEY, which the server no longer finds itself


### Documentation

* catalog tools return less by default, pass view "full" for the rest


### Chores

* skip to 0.4.0, because npm will not accept 0.3.0 or 0.3.1
