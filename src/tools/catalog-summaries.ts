// The compact forms of the catalog replies, most of which are far too long to return whole.
import { parseSubtitleDate } from '../subtitle-dates.js';
import { readOccasion, today } from './_shared.js';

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
  const { categories, inkgifts } = data as CategoryList;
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
  const { event_types } = data as EventTypeList;
  if (!Array.isArray(event_types)) return data;
  return {
    ...(data as object),
    event_types: event_types.map((e) => ({ ...e, ...readOccasion(e, todayStr).dates })),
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
  return ((data as MessageIdeas).data ?? [])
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
  const { countries } = data as CountryList;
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

export interface Product {
  id?: unknown;
  name?: unknown;
  price_packs_popover_subtitle?: unknown;
  is_new?: unknown;
  portrait?: unknown;
  filters?: { number_of_photos?: unknown; orientation?: unknown; color_option_map?: unknown[] };
}

/** One card design, without its artwork and filters. */
export function cardCompact(p: Product): Record<string, unknown> {
  const priceLine = typeof p.price_packs_popover_subtitle === 'string' ? p.price_packs_popover_subtitle.split('\n')[0] : undefined;
  return {
    id: p.id,
    name: p.name,
    price: priceLine,
    photos: p.filters?.number_of_photos,
    orientation: p.filters?.orientation ?? (p.portrait === '1' ? 'portrait' : undefined),
    color_options: Array.isArray(p.filters?.color_option_map) ? p.filters!.color_option_map!.length : undefined,
    is_new: p.is_new,
  };
}
