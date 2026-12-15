import { McpToolError, createViewKit, minifiedResult, mintMeta, todayIso, type textResult } from '@chrischall/mcp-utils';
import { z } from 'zod';
import { redactSensitiveDeep, sanitizeDeep, stripEnvelope } from '../sanitize.js';
import { annotateEventDate } from '../holidays.js';
import { parseSubtitleDate } from '../subtitle-dates.js';

/** Today as yyyy-mm-dd, honouring MCP_USER_TZ (hosted servers run in UTC). */
export function today(): string {
  return todayIso();
}

/** A refusal the user can act on: what went wrong, and what to do about it. */
export function refuse(message: string, hint: string): McpToolError {
  return new McpToolError(`ink-mcp: ${message}`, { hint });
}

/** Ink's prices are in cents. */
export const usd = (cents: unknown): number => Number(cents) / 100;

/** An id argument. Ink returns some ids as numbers and some as text, so a tool takes either. */
export const idArg = z.union([z.string().min(1), z.number()]);

/** The same, always handed to the tool as text, so 5 and "5" compare, confirm and send alike. */
export const idText = idArg.transform(String);

// JSON tool result with no formatting whitespace — thin wrapper over
// @chrischall/mcp-utils' `minifiedResult`. Ink Cards responses are large
// catalog payloads where indentation is pure token overhead and nothing
// downstream reads it.
export function jsonResponse(data: unknown): ReturnType<typeof textResult> {
  return minifiedResult(data);
}

// A greeting-card catalog sits in the `family` context group (mcp-host's
// context-groups contract). To any other client the hint is inert.
export const familyMeta = mintMeta('family');

const DEFAULT_VIEW_NOTE = 'compact (the default) leaves out image links and extra detail; "full" keeps them.';

// The `view` argument comes from mcp-utils' createViewKit so its Zod shape (an
// OPTIONAL enum) and the handler-arg type the SDK infers (`string | undefined`)
// match the rest of the fleet exactly. We override the RESPONSE rendering below
// to run Ink's recursive sanitizer, so only `viewArg` is taken from the kit.
const kit = createViewKit(['compact', 'full'], { note: DEFAULT_VIEW_NOTE });

/** The shared `view` argument: `compact` (default) or `full`. */
export function viewArg(note?: string): ReturnType<typeof kit.viewArg> {
  return kit.viewArg(note);
}

/**
 * Render a tool response for the requested view. `full` returns the payload
 * untouched (minified only). Anything else — including the default `undefined`
 * — is compact: run the optional endpoint-specific `project`, then the
 * recursive sanitizer (drop secrets + media at every depth, parse
 * JSON-in-string), then strip the transport envelope.
 */
export function viewResponse(
  view: string | undefined,
  data: unknown,
  project?: (data: unknown) => unknown,
): ReturnType<typeof textResult> {
  if (view === 'full') return jsonResponse(data);
  const projected = project ? project(data) : data;
  return jsonResponse(stripEnvelope(sanitizeDeep(projected)));
}

/**
 * `/appsettings` is special: its payload carries Ink's debug secret, SDK keys
 * and staff user IDs, so it must NEVER pass through raw — not even in full view.
 * Full redacts only the sensitive-named fields (at every depth, inside
 * JSON-string values too) and keeps everything else, including media URLs and
 * the envelope; compact gets the normal recursive sanitize + envelope strip.
 */
export function appSettingsResponse(
  view: string | undefined,
  data: unknown,
): ReturnType<typeof textResult> {
  // appsettings is always an object; a null/absent payload is an empty one.
  const payload = data !== null && typeof data === 'object' ? data : {};
  if (view === 'full') return jsonResponse(redactSensitiveDeep(payload));
  return jsonResponse(stripEnvelope(sanitizeDeep(payload)));
}

interface CategoryList {
  categories?: Array<{
    id?: unknown;
    title?: unknown;
    subtitle?: unknown;
    hidden?: unknown;
    products?: unknown[];
    pill_option_map?: Array<{ title?: unknown }>;
  }>;
  inkgifts?: { gifts?: Array<{ categories?: Array<{ id?: unknown; section_title?: unknown }> }> };
}

/**
 * The compact category list. Live, the payload is ~740,000 characters, because
 * every filter ("pill") repeats its whole product list; this is ~1% of that.
 *
 * A category whose subtitle names a date or date range gets `ends` (ISO) and
 * `past` so a window that has already closed is visible rather than silently
 * shown as current. `includePast` (default true) keeps past categories; set it
 * false to drop them. Ink's own `hidden` flag is passed through untouched. A
 * payload without a category list is handed to the generic sanitizer.
 */
export function summarizeCategories(
  data: unknown,
  opts: { today?: string; includePast?: boolean } = {},
): unknown {
  const { categories, inkgifts } = (data ?? {}) as CategoryList;
  if (!Array.isArray(categories)) return data;
  const todayStr = opts.today ?? today();
  const includePast = opts.includePast ?? true;
  const summarized = categories
    .map((c) => {
      const window = typeof c.subtitle === 'string' ? parseSubtitleDate(c.subtitle, todayStr) : null;
      return {
        id: c.id,
        title: c.title,
        ...(c.subtitle ? { subtitle: c.subtitle } : {}),
        ...(window ? { ends: window.ends, past: window.past } : {}),
        ...(c.hidden ? { hidden: true } : {}),
        product_count: c.products?.length ?? 0,
        filters: (c.pill_option_map ?? []).map((p) => p.title),
      };
    })
    .filter((c) => includePast || c.past !== true);
  return {
    categories: summarized,
    gift_categories: (inkgifts?.gifts ?? []).flatMap((g) =>
      (g.categories ?? []).map((c) => ({ id: c.id, title: c.section_title })),
    ),
  };
}

interface EventTypeList {
  event_types?: Array<{ name?: unknown; month?: unknown; day?: unknown } & Record<string, unknown>>;
}

/**
 * Augment each event type with a correct `next_date` (holidays computed, or a
 * fixed month/day taken from Ink), `date_source`, and `ink_date_suspect` when
 * Ink's own stale month/day disagrees with the computed date. Raw month/day are
 * kept; the full view is left untouched by the caller.
 */
export function annotateEventTypes(data: unknown, todayStr: string = today()): unknown {
  const { event_types } = (data ?? {}) as EventTypeList;
  if (!Array.isArray(event_types)) return data;
  return {
    ...(data as object),
    event_types: event_types.map((e) => {
      const name = typeof e.name === 'string' ? e.name : '';
      const month = typeof e.month === 'number' ? e.month : 0;
      const day = typeof e.day === 'number' ? e.day : 0;
      return { ...e, ...annotateEventDate(name, month, day, todayStr) };
    }),
  };
}

interface MessageIdeas {
  data?: Array<{
    category_id?: unknown;
    category_name?: unknown;
    sentiment_messages?: Array<{ sentiment_category?: unknown; messages?: Array<{ message_text?: unknown }> }>;
  }>;
}

/**
 * Ink's suggested card messages as `{id, name, themes: [{theme, messages}]}`.
 * About half the categories are placeholders with no messages; those are dropped.
 */
export function messageIdeas(
  data: unknown,
): Array<{ id: unknown; name: unknown; themes: Array<{ theme: string; messages: unknown[] }> }> {
  return ((data as MessageIdeas | null)?.data ?? [])
    .map((c) => ({
      id: c.category_id,
      name: c.category_name,
      themes: (c.sentiment_messages ?? [])
        .map((s) => ({
          theme: String(s.sentiment_category ?? '').trim(),
          messages: (s.messages ?? []).map((m) => m.message_text),
        }))
        .filter((t) => t.messages.length > 0),
    }))
    .filter((c) => c.themes.length > 0);
}

interface CountryList {
  countries?: Array<{ name?: unknown; code?: unknown; timing?: unknown; states?: unknown[] } & Record<string, unknown>>;
}

/**
 * The slimmed country list. Ink's compact payload is ~30 KB because every
 * country carries its states and their cities. By default return one line per
 * country (name, code, timing, has_states); with `country` set (a name or ISO
 * code), return just that country's states instead.
 */
export function summarizeCountries(data: unknown, country?: string): unknown {
  const { countries } = (data ?? {}) as CountryList;
  if (!Array.isArray(countries)) return data;
  if (country) {
    const needle = country.trim().toLowerCase();
    const match = countries.find(
      (c) =>
        String(c.code ?? '').toLowerCase() === needle || String(c.name ?? '').toLowerCase() === needle,
    );
    if (!match) return { country: null, states: [] };
    const states = Array.isArray(match.states) ? match.states : [];
    return {
      country: { name: match.name, code: match.code, timing: match.timing },
      states: states.map((s) => {
        const st = s as { name?: unknown; shortname?: unknown; cities?: unknown[] };
        return {
          name: st.name,
          shortname: st.shortname,
          ...(Array.isArray(st.cities) ? { cities: st.cities } : {}),
        };
      }),
    };
  }
  return {
    countries: countries.map((c) => ({
      name: c.name,
      code: c.code,
      timing: c.timing,
      has_states: Array.isArray(c.states) && c.states.length > 0,
    })),
  };
}
