import { McpToolError, createViewKit, minifiedResult, mintMeta, todayIso, type textResult } from '@chrischall/mcp-utils';
import { z } from 'zod';
import { redactSensitiveDeep, sanitizeDeep, stripEnvelope } from '../sanitize.js';
import { annotateEventDate } from '../holidays.js';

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

/** Annotations of a tool that only reads, from the Ink backend. */
export const READONLY = { readOnlyHint: true, openWorldHint: true } as const;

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

/** An occasion's name and date from Ink ('' or 0 when missing), and the next dates worked out from them. */
export function readOccasion(e: { name?: unknown; month?: unknown; day?: unknown }, todayStr: string) {
  const name = typeof e.name === 'string' ? e.name : '';
  const month = typeof e.month === 'number' ? e.month : 0;
  const day = typeof e.day === 'number' ? e.day : 0;
  return { name, month, day, dates: annotateEventDate(name, month, day, todayStr) };
}
