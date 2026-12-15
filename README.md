# ink-mcp

An **unofficial** [Ink Cards](https://apps.apple.com/app/ink-cards) (Sincerely / PlanetArt) MCP server for Claude. It talks to the Ink Cards backend (`api-us.freeprintscards.com`) on **your own account**, reproducing the app's request-signing scheme so a headless client is accepted.

> **Developed and maintained by AI (Claude Code).** Use at your own discretion.

## Scope & safety

- **Your own account and device only.**
- **Read / prepare only — never checkout.** It can put a card in your Ink cart and no further. Checkout, payment, shipping and fraud endpoints are not implemented and never will be in this server.
- **The server never writes your password to disk.** You onboard with your email + password; the server mints a `uid` + `device_id` (the `/hello` + `/user/login` handshake) and keeps only those. Locally they go in `~/.ink-mcp/session.json` (readable only by you), so a restart does not register another device; a stored session Ink rejects is replaced with one new sign-in. A hosted install keeps them as the connector's credential, and a rejected one is fixed by reconnecting.
- **A refused sign-in is not repeated.** If Ink refuses an email + password, the server does not send that pair again until it restarts, because repeated attempts risk locking the account.
- Pinned to **Ink Cards build 8214 / v70.19.2**. An app update may change the signing keys, and then requests fail until both are replaced.

This is an own-account interoperability tool, not a fleet-grade integration. Prefer an official API if one ever appears.

## How it works

Every Ink Cards request carries three headers — `sign`, `signv2`, `sign-timestamp` — all HMAC-SHA256 (hex, uppercase). The two HMAC keys are the same for every user. Set them as `INK_SIGN_KEY` and `INK_SIGNV2_KEY`: **this repo does not include them** or a way to obtain them, and nothing works without them.

- `sign` = HMAC(keySign, `app=…uid=…timestamp=…`) — timestamp-only.
- `signv2` = HMAC(keyV2, canonical query) — empty for POSTs.

## Configuration

Set these (a gitignored `.env` for local use, or your MCP host's config). See `.env.example`.

Authenticate one of two ways: set **`INK_EMAIL` + `INK_PASSWORD`** to onboard (the server mints `uid` + `device_id` on first use), **or** set a previously-minted **`INK_UID` + `INK_DEVICE_ID`** directly. The signing keys (`INK_SIGN_KEY` / `INK_SIGNV2_KEY`) are separate, and always needed.

| Variable | Required | Purpose |
| --- | --- | --- |
| `INK_EMAIL` | one route | Email to onboard with. Used with `INK_PASSWORD` to mint a session. Set both or neither. |
| `INK_PASSWORD` | one route | Password to onboard with. Used only to mint a session; never written to disk by this server. |
| `INK_UID` | one route | A previously-minted account/device uid. Set together with `INK_DEVICE_ID` to skip the email/password mint. |
| `INK_DEVICE_ID` | one route | A previously-minted device_id, paired with `INK_UID`. |
| `INK_PRINCIPAL` | no | Hosted-capture blob: `{"uid","device_id"}` JSON the mcp-host login flow persists (one captured var). Takes precedence over `INK_UID`/`INK_DEVICE_ID`. |
| `INK_SESSION_KEY` | no | A captured legacy session_key, sent only with `INK_UID` or `INK_PRINCIPAL`. Not required — the signer authenticates with `uid` alone. |
| `INK_SIGN_KEY`, `INK_SIGNV2_KEY` | yes | The request-signing keys for build 8214. See below. |
| `INK_UX_KEY`, `INK_AMP_DEVICE_ID`, `INK_OSVERSION`, `INK_DEVICE_TYPE`, `INK_SPECIAL_CODES` | no | Optional request params, included only when set, however you sign in. |
| `INK_SESSION_CACHE` | no | `false` stops keeping the minted session on disk (default `true`). |
| `INK_SESSION_FILE` | no | Where the minted session is kept (default `~/.ink-mcp/session.json`, under `$MCP_DATA_DIR` when set). |
| `INK_REQUEST_TIMEOUT_MS` | no | Per-request timeout (default 30000). |
| `INK_UPLOAD_DIR` | no | The only folder card photos are read from on a local install (default `~/Downloads/ink-mcp`). |
| `INK_DEBUG_LOG` | no | Log requests/responses to stderr (credentials redacted). |

### Setting the signing keys

Put both in your local `.env` with single quotes: without them a `#` in a key starts a comment and cuts it short. When hosting, set them as operator secrets, quoted for the shell: `mcp-host secret set INK_SIGN_KEY --value '…'` (and `INK_SIGNV2_KEY`). Never commit or share them.

## Tools

| Tool | What it does |
| --- | --- |
| `ink_healthcheck` | Check the connector works: resolves the credential and asks Ink whether that session is signed in (`POST /hello`). |
| `ink_begin` | Collect email + password for onboarding (no network call); the sign-in happens next in `ink_login`. |
| `ink_login` | Onboard with email + password: mint a `uid` + `device_id` (the password is used once and never stored). |
| `ink_list_categories` | List card categories with their filters and product counts, plus gift categories (the top-level catalog browse). |
| `ink_list_apps` | List Ink Cards app metadata / module list. |
| `ink_get_app_settings` | Get app configuration and feature toggles, without the keys, secrets and user IDs Ink includes. |
| `ink_list_countries` | List supported countries for shipping/addressing. |
| `ink_list_event_types` | List the occasion types a contact can have (Birthday, Christmas, …), with corrected next dates. |
| `ink_list_group_types` | List the groups a contact can be in (Family, Friends, …). |
| `ink_list_message_ideas` | Ink's suggested messages to write in a card, by category and theme. |
| `ink_get_account` | Your account: profile, credit/rewards balances and address summary. Credentials are never returned, even in `view: "full"`. |
| `ink_list_address_book` | Your saved contacts with their group (Family, Friends, …) and occasions (each with a corrected next date). |
| `ink_get_contact` | One contact by id (from `ink_list_address_book`). |
| `ink_list_occasions` | Upcoming occasions/reminders across the address book, sorted by next date. |
| `ink_list_orders` | Your orders: status, recipient, estimated dates and Ink's own `can_cancel` window flag. Canceled orders only with `include_canceled`. |
| `ink_get_order` | One order by id (from `ink_list_orders`), with per-item print statuses. |
| `ink_search_cards` | Find card designs in a category (id, title, price, photo-slot count), or get search suggestions for a text query. |
| `ink_get_card` | One card design by category_id + product_id. |
| `ink_preview_message` | See a message on a card as Ink renders it, at the size Ink shrinks it to, and whether it fits. Lists the colors, photo slots and front text fields, and shows the front in your color and with your text. Changes nothing. |
| `ink_prepare_card` | Put a finished card (design, color, message, front text, photos, signature) in the Ink cart, replacing what is there. Returns a picture of every side. Confirm-gated. |
| `ink_get_cart` | Show the cards in the Ink cart: message, format, price and a picture of every side. The Ink app has no screen for this. |
| `ink_remove_from_cart` | Take a card out of the cart. Confirm-gated. |
| `ink_quote_card` | Price the card in the cart for the contacts you pick: who it would go to, the total with tax and postage, and arrival estimates. Orders nothing. |
| `ink_verify_address` | Check a typed address or a saved contact's address, and see what Ink corrects. Changes nothing. |
| `ink_list_signatures` | List the signatures saved on your account, with a picture of each. |
| `ink_save_signature` / `ink_delete_signature` | Save a PNG of your signature to sign cards with, or delete a saved one. Confirm-gated. |
| `ink_upload_slots` | Hosted connector: get a signed URL to upload a photo or signature to. |
| `ink_upsert_contact` | Create a saved contact (needs name, street, city and postal code), or update one and keep every field you leave out. Confirm-gated (preview → confirm). |
| `ink_delete_contact` | Delete a saved contact with its occasions and groups. Cannot be undone. Confirm-gated. |
| `ink_upsert_occasion` | Add an occasion (birthday, anniversary, holiday) to a contact, or move a saved one to another date. Confirm-gated. |
| `ink_delete_occasion` | Remove a saved occasion from a contact. Confirm-gated. |
| `ink_add_contact_to_group` | Add a contact to a group such as Family or Friends. Confirm-gated. |
| `ink_remove_contact_from_group` | Take a contact out of a group. Confirm-gated. |

The reads of the catalog, your account, contacts, occasions and orders take `view`: `"compact"` (default) or `"full"`. The other reads do not: `ink_healthcheck`, `ink_preview_message`, `ink_get_cart`, `ink_quote_card`, `ink_verify_address` and `ink_list_signatures`. Every id can be a number or text. The ten confirm-gated tools are the only writes: six change the address book, two change the saved signatures, and `ink_prepare_card` and `ink_remove_from_cart` change the cart. Checkout/payment/fraud endpoints are intentionally excluded; the one billing call is the price check behind `ink_quote_card`.

### Making a card

1. Find a design with `ink_search_cards`.
2. Agree the wording with `ink_preview_message`. `format` is `flat` (message on the back), `folded` (message inside) or `classic` (postcard style).
3. `ink_prepare_card` uploads the photos, has Ink draw every side, and adds the card to your cart only if Ink can draw it.
4. `ink_get_cart` shows the cart at any time, and `ink_remove_from_cart` takes a card out.
5. `ink_quote_card` confirms the recipients and the price. The cart does not keep the recipients, so they apply to that quote only.

Photos are JPEG or PNG, up to 25 MB. On a local install, put them in `INK_UPLOAD_DIR`; on a hosted one, use `ink_upload_slots`. Each is cropped evenly to fill its slot.

To sign cards, save your signature once with `ink_save_signature`, or pass a picture of it to `ink_prepare_card`. Use a PNG cropped close to the ink, ideally with a see-through background.

What it cannot do:

- **Check out.** This server stops at the cart, and the Ink app has no screen that shows it.
- **Save recipients with the card.** Ink's cart does not store them.
- **Confirm addresses outside the United States.** Ink accepts them without checking, and `ink_verify_address` says so.

## Changes since 0.1.0

**`INK_SIGN_KEY` and `INK_SIGNV2_KEY` are now required.** The server used to work without them on some machines, and no longer does. The `INK_APP_BUNDLE` setting is gone.

In 0.1.0 the six catalog tools returned exactly what Ink sent. They now return less by default:

- **Image and media URLs are left out.** Pass `view: "full"` to get them.
- **`ink_list_categories` returns a summary**: each category's name, filters and product count, plus the gift categories. For product IDs, use `ink_search_cards` with a category id. `view: "full"` has them too, but is about 750,000 characters.
- **`ink_get_app_settings` leaves out keys, secrets, tokens and user IDs**, also with `view: "full"`.

From 0.6.1, some fields are left out of `view: "full"` too:

- **`ink_list_orders` and `ink_get_order`** leave out the card type, the last four digits, the payment description that repeats them, and `thread_key`.
- **`ink_get_account`** leaves out the account's `unique_code`.

## Development

```sh
npm install
npm test            # typecheck + vitest
npm run build       # tsc + bundle to dist/
```
