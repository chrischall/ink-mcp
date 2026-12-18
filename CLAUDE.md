# CLAUDE.md

Guidance for Claude Code when working in this repository.

## What this is

An MCP server for Ink Cards (Sincerely / PlanetArt), talking to the mobile app's API at `api-us.freeprintscards.com`. Read and prepare only, up to a filled and priced cart: checkout, payment and fraud endpoints are never registered, so nothing can reach them. Keep it that way.

## Commands

- `npm run build`: `tsc`, then the bundle.
- `npm run test:coverage`: typecheck (source and tests) plus vitest at a 100% coverage threshold. CI runs this one.
- `npx mcp-utils-skill-sections --write`: regenerate the `<!-- fleet:… -->` sections of `skills/ink/SKILL.md`. Build first.

## Request signing (`src/signer.ts`)

Every request carries HMAC `sign` and `signv2` headers. The two keys are the same for every user and come only from `INK_SIGN_KEY` + `INK_SIGNV2_KEY`.

**This repo is public: never add the keys, code that obtains them, or notes on how.** That work is in the private `ink-cards-signer-re` repo.

The scheme is pinned to **app build 8214**. The expected key lengths (20 and 40) are a tripwire: if either is wrong, the app has probably changed its keys. Do not loosen the check. Re-verify against the new build, then update the build number everywhere it appears (`git grep 8214`).

`signv2` covers the decoded query string. A POST signs an empty query, so nothing signs its body.

## Credentials (`src/config.ts`, `src/client.ts`)

The principal is a `uid` + `device_id`, resolved in this order:

1. `INK_PRINCIPAL` (JSON, what mcp-host captures), then `INK_UID` + `INK_DEVICE_ID`.
2. `INK_EMAIL` + `INK_PASSWORD`: the session in `~/.ink-mcp/session.json`, or a new one minted through `/hello` and `/user/login`.

Rules that are easy to break:

- **The password is never written, in any form.** The session file is bound to a digest of the email alone, because a digest of the password would also be a trace of it.
- **A refused email + password is never sent twice in one process.** The check lives in `InkClient.login`, so the `ink_login` tool is covered too. Overlapping sign-ins share one request. Only an explicit refusal counts: an envelope refusal, or a 401/403 that is not an edge block. Everything else stays retryable.
- **Only a session restored from disk is replaced automatically, and only once.** An envelope refusal on an ordinary call may not be about the session, so `/hello` has to say the session is not signed in as well. A freshly minted or operator-supplied one that is rejected is reported.
- `ink_login` returns only `{uid, device_id}`, because mcp-host stores that output verbatim as `INK_PRINCIPAL`.

A 200 is not success: Ink reports failures as `success: false`, or as a `result` other than `"ok"`.

## What the live API does (captured 2026-12-14)

- **`/hello` answers `success: true` to any uid, even an invented one.** Only `is_authenticated` says whether it is signed in. Use `checkSession`, never a bare `/hello`.
- **The uid alone is the credential.** A signed-in uid sent with another device id is still `is_authenticated: true`. Treat it like a password.
- **The catalog reads need no sign-in.** `/countries` answers an invented uid, so a working read proves nothing about the session.
- **A refused sign-in** is a 200 with `result: "error"`, `success: false` and "You entered an incorrect password. Please try again.", also for an email with no account.
- **`/category/list` is about 750,000 characters**, hence `summarizeCategories`. The other reads are 1,000 to 27,000.
- **`/appsettings` includes a debug secret, SDK keys and a list of staff user IDs.** `appSettingsResponse` (via `redactSensitiveDeep` in `src/sanitize.ts`) drops them by name in both views. Never pass that payload through raw, and never print or commit the values.

Address-book writes (each accepted live 2026-12-15, on a contact made for the test and deleted afterwards):

- **`forced: true` on `/addressbook/create` and `/update` is meant to save an address the postal check rejects** (`ink_upsert_contact`'s `force`). The app sends `forced: false`; that Ink honours `true` is still an assumption.
- **`/addressbook/update` refuses a partial contact** ("Address 1 is required."), so an update sends the whole saved record.
- **`/addressbook/event/delete` and `/addressbook/group/delete` need both `addressbook_id` and the entry's own `id`.** For a group that is the membership's id, not `group_type_id`.
- **One birthday per contact, several anniversaries** (`is_multiple` in `/event_type/list`). Ink refuses a second birthday and an impossible date.
- **`/order/list` leaves canceled orders out** unless `include_canceled: 1`. Page 0 and page 1 are the same page.
- **`/address/dpv` calls every address abroad verified** (`dpv`), and only `verification_status_extra: "unconfirm"` says it was not checked. `/address/verify_suggest` gives a bare `verified: true` for the same address, so do not use it. `dpv` also corrects silently: a wrong ZIP comes back fixed.

The compact view drops every `*_id` field that is not in `ALLOW_NAMES` (`src/sanitize.ts`). A new tool argument that comes from a read needs its name added there.

Still assumptions: what Ink answers for a locked account, and whether an expired session looks like one that never signed in (`is_authenticated: false`).

### Making a card (`src/card-design.ts`, `src/tools/cards.ts`; live 2026-12-15)

- **The cart accepts anything.** `file_data` of `not json`, or none, is "added to the cart" at full price. So `ink_prepare_card` has Ink draw every side with `/design.uucd_preview` from the same string first, and stops if it cannot. Keep that order.
- **`/design.uucd_preview` needs `design_id`** (from `ucd_config`) and `side`, which is the side's caption.
- **`template` is checked**; an unknown name is a 500. Valid: `ink_premium_` and `ink_folded_` + `portrait`/`landscape`, and plain `ink_classic`.
- **Ink cuts off a long message without saying so.** It shrinks the text through `auto_size_setting`, then drops what is left at the smallest size. `isCutOff` compares with a render that has no height limit.
- **`POST /photo` returns the stored size but Ink prints by EXIF orientation**, so `uprightImageSize` reads the file itself.
- **`POST /cart` sends `clear_cart: true`**, as the app does, so it replaces the cart. The cart belongs to the account, not the device. `clear_cart: false` replaced it too, so the cart holds one card.
- **`GET /cart` does not return `file_data`.** `ink_get_cart` rebuilds it from the message, the template and each photo's `placement` (`front_<n>`, `i_i_0`). Read a photo's size from the original (`.0.0.0.jpg` or `.png`): the `.1680.0.0` copy that the reply links to has lost its EXIF orientation. A card from the app may have crops that the reply leaves out.
- **`DELETE /cart` takes `item_id` in the signed query**; an unknown one is a 400.
- **`POST /photo` calls some valid JPEGs "corrupted"**: smooth generated gradients, at any size or encoding, while noisy images pass. Use a detailed image for tests.
- **The app never shows the server cart**: no cart screen, and no cart request at launch with a card waiting. Its drafts are only on the device.
- **`ucd_config` includes an `authToken`.** Never return that reply.
- **`POST /billing/cart/info` prices the cart and is the only `/billing` call allowed** (the owner's decision, 2026-12-15). It orders nothing and leaves the cart unchanged. `tests/delivery.test.ts` fails if another billing, checkout, payment or order path appears. The reply also has billing fields, so return only chosen ones.
- **Only the price check confirms recipients.** It refuses an unknown, empty or duplicate `addressbook_ids` (a JSON array sent as a string). `POST` and `PUT /cart` accept anything there, even `nope`, and `GET /cart` shows no trace, so no tool claims to save recipients.
- One recipient gets `shipping.options`; several get a `delivery_estimate` each instead. The price is per recipient; `quantity` changes nothing.
- **`PUT /cart` needs the whole card**; one with only `item_id` and `addressbook_ids` is refused.

- **A front text field is filled by setting `txt` on its layer** (live 2026-12-15); Ink draws it at the design's size and never shrinks it. 64 of 160 cards have 1 to 5 fields, nearly all with the hint "Personalize!", hence the place in `front_text_fields`.
- **Ink prints one line per front field and silently drops the rest.** `frontTextProbes` draws the text twice, the second time with a larger `max_w`: the pictures are identical only if nothing was dropped. Change only `max_w`; changing `w` or the alignment moves the text slightly, so the pictures always differ. A line break defeats the check, so `front_text` refuses one.
- `front_messages` comes back from `GET /cart` as `frontmessage_<n>`, without the empty fields.

- **`raster_objects` has one entry per color**, in the same order on every side, and the front's `text_color` goes to its text fields (live 2026-12-15). Over half of 301 cards have 2 to 5. Names can be blank, repeated, or a wording ("Merry Christmas").
- **`style_id` carries the color**: the entry's `subproduct_option_id`, or `0` for the default. `GET /cart` returns it as `subproduct_option_id`, but Ink accepts any value there. The color that prints comes from `file_data`.
- **A signature is a photo in the message side's `is_signature` asset**: `file` is the photo id, and `signed_url` must go, or Ink draws the "Tap to sign" prompt. Ink scales it to the box's width and cuts off the rest, so `placeSignature` makes the box fit the picture. `signature_photo_id` is what makes `GET /cart` return it, as `sign`.
- **Saved signatures are `POST /api/v1/signature/list`, `/create` and `/delete`** (live 2026-12-15, with an invented one, deleted afterwards). `create` needs only `photo_id`; `delete` needs `signature_id`. An entry's `photo_id` and `photo_url` (the original) are all a card needs, so using one uploads nothing. The app also sends `pen_color` and `pen_size`, and has an `/update` that is not used here.

Every card sampled (61) had the same formats, one message box per format, and its first color as the default. Unknown: whether the app sends more than `txt` for front text; how the app itself sends a color or signature; whether a card that previews well also prints well, because nothing was ever ordered.

## Releases

npm 0.3.0 and 0.3.1 belonged to an unrelated package that had the name `ink-mcp` before this one. npm never accepts a used version number again, so the releases go from 0.1.0 to 0.4.0.
