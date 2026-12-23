# Changelog

## [0.7.1](https://github.com/chrischall/ink-mcp/compare/v0.7.0...v0.7.1) (2026-12-23)


### Bug Fixes

* **deps:** bump @chrischall/mcp-utils to 3.17.1 ([#37](https://github.com/chrischall/ink-mcp/issues/37)) ([926dfc3](https://github.com/chrischall/ink-mcp/commit/926dfc334468b401d73ba5ad90f8879ed584b7cb))
* **deps:** bump @modelcontextprotocol/server from 2.5.0 to 2.6.0 in the production-dependencies group ([#36](https://github.com/chrischall/ink-mcp/issues/36)) ([8497322](https://github.com/chrischall/ink-mcp/commit/8497322e0c23669529d68c37b39cbea334dbde33))

## [0.7.0](https://github.com/chrischall/ink-mcp/compare/v0.6.1...v0.7.0) (2026-12-18)


### Features

* **contacts:** add force option to ink_upsert_contact ([#33](https://github.com/chrischall/ink-mcp/issues/33)) ([db05f66](https://github.com/chrischall/ink-mcp/commit/db05f6647e802b8be7a444a5799536c1c64677e3))

## [0.6.1](https://github.com/chrischall/ink-mcp/compare/v0.6.0...v0.6.1) (2026-12-15)


### Bug Fixes

* accept ids as numbers or text in every tool ([#29](https://github.com/chrischall/ink-mcp/issues/29)) ([f18242f](https://github.com/chrischall/ink-mcp/commit/f18242f2e432ed5f259f16ce54f4f329ecd83e15))
* correct holiday and birthday dates, find every order, and stop resending a refused password ([#18](https://github.com/chrischall/ink-mcp/issues/18)) ([3b4f369](https://github.com/chrischall/ink-mcp/commit/3b4f3697694c2ae94f2bfe8101a1de5e33df73c7))
* limit the size of a reply, and leave payment details out of the full order views ([#25](https://github.com/chrischall/ink-mcp/issues/25)) ([37e5616](https://github.com/chrischall/ink-mcp/commit/37e561613859d935f04139918ab0eccdabe203aa))


### Performance

* make fewer requests when preparing and showing a card ([#27](https://github.com/chrischall/ink-mcp/issues/27)) ([d4cd5af](https://github.com/chrischall/ink-mcp/commit/d4cd5afb5ce4dc97501130ea0f551ba2216387f1))


### Refactor

* simplify the client and tool modules ([#30](https://github.com/chrischall/ink-mcp/issues/30)) ([683ec06](https://github.com/chrischall/ink-mcp/commit/683ec06ac916dc32f0520369a85328a362a7bcdb))


### Documentation

* list the fields the full order and account views leave out ([#31](https://github.com/chrischall/ink-mcp/issues/31)) ([c6f6e48](https://github.com/chrischall/ink-mcp/commit/c6f6e48d3140e102a239786b08ab780927a03447))

## [0.6.0](https://github.com/chrischall/ink-mcp/compare/v0.5.0...v0.6.0) (2026-12-15)


### Features

* choose a card's color and sign it ([#15](https://github.com/chrischall/ink-mcp/issues/15)) ([e96a69f](https://github.com/chrischall/ink-mcp/commit/e96a69fa951bb8ae5768637983078e8c4c4c80e6))
* fill the text fields on the front of a card ([#13](https://github.com/chrischall/ink-mcp/issues/13)) ([c01abd1](https://github.com/chrischall/ink-mcp/commit/c01abd14eda1a823a20b91d303a72688f07765fe))
* preview card messages and put finished cards in the Ink cart ([#7](https://github.com/chrischall/ink-mcp/issues/7)) ([2c5ef88](https://github.com/chrischall/ink-mcp/commit/2c5ef88284dc51c1f348dd328807c0b7888c13b7))
* price a card, confirm its recipients, and verify addresses ([#10](https://github.com/chrischall/ink-mcp/issues/10)) ([84734d1](https://github.com/chrischall/ink-mcp/commit/84734d11ba25aa09f632e5d5b6309201c7be24c7))
* save a signature and sign cards with it ([#16](https://github.com/chrischall/ink-mcp/issues/16)) ([5859e55](https://github.com/chrischall/ink-mcp/commit/5859e55efef1c248f84b2d2fbd466203ce2bcef9))
* show the Ink cart and remove a card from it ([#9](https://github.com/chrischall/ink-mcp/issues/9)) ([2f21738](https://github.com/chrischall/ink-mcp/commit/2f21738b5cf6430599172bdf4d0ce30bdea5930a))


### Bug Fixes

* pass the photo folder setting to the plugin and start from a local build ([#12](https://github.com/chrischall/ink-mcp/issues/12)) ([d1f7015](https://github.com/chrischall/ink-mcp/commit/d1f701543b5d8ea089b2e9e93721e2fbcd0e4b64))

## [0.5.0](https://github.com/chrischall/ink-mcp/compare/v0.4.0...v0.5.0) (2026-12-15)


### Features

* account tools, recursive compact sanitizer, and corrected catalog dates ([#1](https://github.com/chrischall/ink-mcp/issues/1)) ([81e4a22](https://github.com/chrischall/ink-mcp/commit/81e4a220c5350c6e98e1dc4070c049e6d52d458c))
* delete contacts, manage occasions and groups, and suggest card messages ([#5](https://github.com/chrischall/ink-mcp/issues/5)) ([7ed8c4b](https://github.com/chrischall/ink-mcp/commit/7ed8c4b4b662f2ca120dd801e000e75925973784))


### Bug Fixes

* **deps:** update @chrischall/mcp-utils to 3.14.0 ([#6](https://github.com/chrischall/ink-mcp/issues/6)) ([fe69f66](https://github.com/chrischall/ink-mcp/commit/fe69f6669dd613c7bde60322a14d416b6dd9b4bf))


### Documentation

* record how the Ink app uploads photos and fills the cart ([#4](https://github.com/chrischall/ink-mcp/issues/4)) ([19a0050](https://github.com/chrischall/ink-mcp/commit/19a00503436d8eea3abfd14f21fb0519031ee3f9))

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
