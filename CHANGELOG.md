# Changelog

## [0.6.0](https://github.com/chrischall/ink-mcp/compare/v0.5.0...v0.6.0) (2026-12-15)


### Features

* choose a card's color and sign it ([#15](https://github.com/chrischall/ink-mcp/issues/15)) ([19cd7ee](https://github.com/chrischall/ink-mcp/commit/19cd7eeccfb4b630c455687706f421dcbb84b054))
* fill the text fields on the front of a card ([#13](https://github.com/chrischall/ink-mcp/issues/13)) ([62953ac](https://github.com/chrischall/ink-mcp/commit/62953accac718ef389e961b051653daa1514b827))
* preview card messages and put finished cards in the Ink cart ([#7](https://github.com/chrischall/ink-mcp/issues/7)) ([6ebfffb](https://github.com/chrischall/ink-mcp/commit/6ebfffbac257825de4624c94944106a1e87b51d9))
* price a card, confirm its recipients, and verify addresses ([#10](https://github.com/chrischall/ink-mcp/issues/10)) ([6896a56](https://github.com/chrischall/ink-mcp/commit/6896a5682447e8b3766f4e38f8ab0868b0202773))
* save a signature and sign cards with it ([#16](https://github.com/chrischall/ink-mcp/issues/16)) ([736b874](https://github.com/chrischall/ink-mcp/commit/736b87493ea4f3afcdb0b63d922ee8f575bae877))
* show the Ink cart and remove a card from it ([#9](https://github.com/chrischall/ink-mcp/issues/9)) ([01274c5](https://github.com/chrischall/ink-mcp/commit/01274c5d976ba0cd167ecd2cb182695ab0dbc816))


### Bug Fixes

* pass the photo folder setting to the plugin and start from a local build ([#12](https://github.com/chrischall/ink-mcp/issues/12)) ([d2b9958](https://github.com/chrischall/ink-mcp/commit/d2b99584377501dbccf777de1a134c3f10884fa8))

## [0.5.0](https://github.com/chrischall/ink-mcp/compare/v0.4.0...v0.5.0) (2026-12-15)


### Features

* account tools, recursive compact sanitizer, and corrected catalog dates ([#1](https://github.com/chrischall/ink-mcp/issues/1)) ([a2c8b48](https://github.com/chrischall/ink-mcp/commit/a2c8b482e59e34a69c868663b4bd56a00b295e68))
* delete contacts, manage occasions and groups, and suggest card messages ([#5](https://github.com/chrischall/ink-mcp/issues/5)) ([9696ace](https://github.com/chrischall/ink-mcp/commit/9696ace7f5f6019e707844200164b114e52a4a9b))


### Bug Fixes

* **deps:** update @chrischall/mcp-utils to 3.14.0 ([#6](https://github.com/chrischall/ink-mcp/issues/6)) ([5014b54](https://github.com/chrischall/ink-mcp/commit/5014b547c6ca43ddb8572afe76dfd16fc84db209))


### Documentation

* record how the Ink app uploads photos and fills the cart ([#4](https://github.com/chrischall/ink-mcp/issues/4)) ([192bde0](https://github.com/chrischall/ink-mcp/commit/192bde073fcca7853cfc00fb98414c2260e018dd))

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
