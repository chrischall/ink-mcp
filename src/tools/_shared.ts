import { createViewKit, minifiedResult, mintMeta, type textResult } from '@chrischall/mcp-utils';
import { redactSensitiveDeep, sanitizeDeep, stripEnvelope } from '../sanitize.js';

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

const DEFAULT_VIEW_NOTE =
  'compact (the default) drops image/media URLs and credential-shaped fields at every depth, ' +
  'parses JSON-in-string values into structured data, and removes the transport envelope; ' +
  '"full" returns the payload untouched.';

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
 * every filter ("pill") repeats its whole product list; this is ~1% of that. A
 * payload without a category list is passed on for the generic sanitizer to
 * handle.
 */
export function summarizeCategories(data: unknown): unknown {
  const { categories, inkgifts } = (data ?? {}) as CategoryList;
  if (!Array.isArray(categories)) return data;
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
