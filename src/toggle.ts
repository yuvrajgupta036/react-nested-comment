// Pure, VS-Code-free transform for JSX/TSX comment toggling.
//
// This module knows NOTHING about the editor. It receives a chunk of text that has
// already been expanded to whole lines (the handler does that in extension.ts), and
// returns the toggled text. Keeping it pure makes it trivial to unit-test.
//
// The core trick (see SPEC §4): JavaScript block comments cannot nest, so we cannot
// naively wrap a block that already contains `*/`. Instead, before wrapping we swap
// every inner delimiter to a harmless placeholder:
//
//     /*  ->  /~     and     */  ->  ~/
//
// With no real `*/` left inside, wrapping the whole block in a fresh `{/* ... */}` is
// safe. Uncommenting reverses this exactly, so the round-trip is byte-for-byte.

// The padding we add inside the wrapper: `{/* ` ... ` */}`.
// (These must be line comments, not block comments: a `*/` inside a `/* */` comment
// would close it early — the very bug this extension exists to fix.)
const WRAP_OPEN = "{/* ";
const WRAP_CLOSE = " */}";

/**
 * Validate the configured swap character. It must be a single character and must not
 * be `/` or `*` (those would re-create the very delimiters we are trying to hide).
 * Anything invalid falls back to the default `~`.
 */
export function normalizeSwapChar(swapChar: string | undefined): string {
  if (
    typeof swapChar === "string" &&
    swapChar.length === 1 &&
    swapChar !== "/" &&
    swapChar !== "*"
  ) {
    return swapChar;
  }
  return "~";
}

/**
 * Toggle JSX-safe commenting on a block of already-line-aligned text.
 *
 * @param text     The line-aligned selection text.
 * @param swapChar The placeholder character (default `~`). Invalid values fall back to `~`.
 * @returns        The commented or uncommented text.
 */
export function toggleJsxComment(text: string, swapChar: string = "~"): string {
  const sc = normalizeSwapChar(swapChar);
  // The neutralised forms of `/*` and `*/`, e.g. `/~` and `~/`.
  const open = "/" + sc; // replaces `/*`
  const close = sc + "/"; // replaces `*/`

  // Direction detection: only the trimmed core decides; leading/trailing whitespace
  // (indentation, blank lines) is irrelevant to whether this is already a wrap.
  const trimmed = text.trim();
  const isCommented = trimmed.startsWith("{/*") && trimmed.endsWith("*/}");

  return isCommented
    ? uncomment(text, open, close)
    : comment(text, open, close);
}

// Wrap a block: neutralise inner delimiters, then add the outer `{/* ... */}`.
function comment(text: string, open: string, close: string): string {
  const { lead, core, trail } = splitWhitespace(text);
  // Hide every real delimiter so the outer wrapper cannot be closed early.
  const swapped = core.split("/*").join(open).split("*/").join(close);
  return lead + WRAP_OPEN + swapped + WRAP_CLOSE + trail;
}

// Unwrap a block: strip the outer `{/* ... */}`, then restore inner delimiters.
function uncomment(text: string, open: string, close: string): string {
  const { lead, core, trail } = splitWhitespace(text);

  // Strip the literal `{/*` and `*/}` from the trimmed core.
  let inner = core.slice(3, core.length - 3);
  // Remove the single padding space we add on each side when commenting (if present),
  // so our own output round-trips exactly. We only ever remove ONE space, which leaves
  // any intentional inner spacing intact.
  if (inner.startsWith(" ")) {
    inner = inner.slice(1);
  }
  if (inner.endsWith(" ")) {
    inner = inner.slice(0, -1);
  }

  // Reverse the swap: placeholders back to real delimiters.
  const restored = inner.split(open).join("/*").split(close).join("*/");
  return lead + restored + trail;
}

/**
 * Split text into leading whitespace, a trimmed core, and trailing whitespace.
 * We operate on the core but re-attach the whitespace so indentation is preserved
 * and edits stay line-aligned.
 */
function splitWhitespace(text: string): {
  lead: string;
  core: string;
  trail: string;
} {
  const lead = text.match(/^\s*/)?.[0] ?? "";
  const trail = text.match(/\s*$/)?.[0] ?? "";
  const core = text.slice(lead.length, text.length - trail.length);
  return { lead, core, trail };
}
