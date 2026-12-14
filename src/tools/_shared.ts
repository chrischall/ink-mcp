import { createViewKit, minifiedResult, mintMeta, stripMediaUrls, type textResult } from '@chrischall/mcp-utils';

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

// The catalog reads pass Ink's payload through, and compact is the generic media
// strip. Only the category list is big enough to need its own projection.
export const { viewArg, viewResponse } = createViewKit(['compact', 'full'], {
  note: 'compact drops image and media URLs and keeps every other field; "full" returns the payload untouched.',
});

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
 * every filter ("pill") repeats its whole product list; this is ~1% of that. A
 * payload without a category list is passed on with only its media stripped.
 */
export function summarizeCategories(data: unknown): unknown {
  const { categories, inkgifts } = (data ?? {}) as CategoryList;
  if (!Array.isArray(categories)) return stripMediaUrls(data);
  return {
    categories: categories.map((c) => ({
      id: c.id,
      title: c.title,
      ...(c.subtitle ? { subtitle: c.subtitle } : {}),
      ...(c.hidden ? { hidden: true } : {}),
      product_count: c.products?.length ?? 0,
      filters: (c.pill_option_map ?? []).map((p) => p.title),
    })),
    gift_categories: (inkgifts?.gifts ?? []).flatMap((g) =>
      (g.categories ?? []).map((c) => ({ id: c.id, title: c.section_title })),
    ),
  };
}

const SENSITIVE_SETTING = /(^|[_-])(secrets?|tokens?|keys?|credentials?|user_ids)($|[_-])/i;

/**
 * `/appsettings` without the fields Ink should not be sending: a debug secret,
 * SDK keys and a list of staff user IDs. Matched by name, so a new one of the
 * same kind is dropped as well.
 */
export function withoutSensitiveSettings(data: unknown): unknown {
  return Object.fromEntries(Object.entries(data ?? {}).filter(([name]) => !SENSITIVE_SETTING.test(name)));
}
