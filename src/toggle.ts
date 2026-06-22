// Pure, VS-Code-free, Babel-free transforms for JSX/TSX comment toggling (v3).
//
// This module is "the hands": it knows NOTHING about the editor or the AST. It receives
// plain strings (plus, where relevant, protected sub-ranges the oracle computed) and
// returns transformed strings. Keeping it pure makes the riskiest logic — depth-encoded
// neutralization and its byte-exact inverse — exhaustively unit-testable in isolation.
//
// Two comment styles exist in v3 (see SPEC v3 §6):
//   - // ............ for js-statement / jsx-attribute contexts  -> toggleLineComment()
//   - {/* ... */} ... for jsx-child contexts                     -> wrapJsx + neutralize
//
// The nesting machinery lives only in the {/* */} path. JS block comments cannot nest, so
// before wrapping a block in a fresh {/* */} we must neutralize every inner delimiter. v3
// makes this DEPTH-AWARE so repeated commenting round-trips exactly (SPEC v3 §7):
//
//   depth 0 (real):  /*   */     marker = *
//   depth 1:         /~   ~/     marker = ~
//   depth 2:         /~~  ~~/    marker = ~~
//   depth d:         /~×d ~×d/   marker = ~ repeated d times
//
// neutralize() pushes one level; restore() pops exactly one level. Popping one level (not
// all of them) is what fixes the v2 multi-level corruption (SPEC v3 §7.4).
//
// NOTE: never write a real /* */ block comment in THIS file whose text contains */ or /*
// — the inner */ would close it early (the exact bug this extension fixes). Use // only.

// The padding inside the wrapper: `{/* ` ... ` */}`.
const WRAP_OPEN = "{/* ";
const WRAP_CLOSE = " */}";

// The default swap character. Used as the validation fallback and, on restore, as an extra
// marker alphabet we always recognize (SPEC v3 §11.3 anti-stranding).
const DEFAULT_SWAP_CHAR = "~";

/**
 * Validate the configured swap character. Must be a single character that is not `/` or `*`
 * (those would re-create the very delimiters we are hiding). Anything invalid falls back to
 * the default `~`.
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
  return DEFAULT_SWAP_CHAR;
}

/** Escape a single character for safe use inside a RegExp (swapChar may be e.g. `.` or `$`). */
function escapeRegex(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type ProtectedRange = { start: number; end: number };

// Push ONE depth level over `text` (SPEC v3 §7.2): comment markers gain a swapChar.
// (Doc uses // not block comments: the delimiter examples below contain the very `*/` that
//  would close a JSDoc block early — the exact bug this extension fixes.)
//
//   open  slash-star    -> /~  ->  /~~  ...   (the leading `/` is kept; its marker grows)
//   close star-slash    -> ~/  ->  ~~/  ...
//
// Sub-ranges listed in `protectedRanges` (string/template/regex literals, offsets relative
// to `text`) are left BYTE-FOR-BYTE untouched, so a literal `/~/` regex or a star-slash
// inside a string is never mangled (SPEC v3 §5.3).
export function neutralize(
  text: string,
  protectedRanges: ProtectedRange[] = [],
  swapChar: string = DEFAULT_SWAP_CHAR
): string {
  const raw = normalizeSwapChar(swapChar);
  if (protectedRanges.length === 0) {
    return pushPass(text, raw);
  }

  // Walk left-to-right, pushing only the gaps between protected ranges; copy protected
  // spans verbatim. Ranges are clamped/merged defensively so overlaps can't double-count.
  const sorted = [...protectedRanges].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const r of sorted) {
    const start = Math.max(cursor, r.start);
    const end = Math.max(start, r.end);
    if (start > cursor) {
      out += pushPass(text.slice(cursor, start), raw);
    }
    out += text.slice(start, end); // protected: verbatim
    cursor = end;
  }
  if (cursor < text.length) {
    out += pushPass(text.slice(cursor), raw);
  }
  return out;
}

// One left-to-right pass that grows every delimiter marker by one swapChar. A single
// .replace with a global regex never re-scans its own output, so no marker is bumped twice.
function pushPass(s: string, raw: string): string {
  const esc = escapeRegex(raw);
  // Group 1 = open marker (after `/`); group 2 = close marker (before `/`).
  const re = new RegExp(`/(\\*|${esc}+)|(\\*|${esc}+)/`, "g");
  return s.replace(re, (_m, openMarker?: string, closeMarker?: string) => {
    if (openMarker !== undefined) {
      return "/" + bump(openMarker, raw);
    }
    return bump(closeMarker as string, raw) + "/";
  });
}

// `*` (depth 0) becomes a single swapChar; a run of swapChars grows by one.
function bump(marker: string, raw: string): string {
  return marker === "*" ? raw : marker + raw;
}

// Pop ONE depth level over `text` (SPEC v3 §7.3): comment markers lose a swapChar.
//
//   open  /~  -> slash-star (real again) ,  /~~ -> /~  ...
//   close ~/  -> star-slash              ,  ~~/ -> ~/  ...
//
// Recognizes runs of BOTH the current `swapChar` and the default `~` (SPEC v3 §11.3): a
// block commented while swapChar was `~`, then uncommented after the setting changed, still
// restores instead of stranding `/~ ~/` as invalid JSX. Runs are homogeneous; the surviving
// run keeps its own character. No protected ranges on uncomment (the whole region is one
// comment node, so the AST exposes no inner literals — SPEC v3 §13).
export function restore(
  text: string,
  swapChar: string = DEFAULT_SWAP_CHAR
): string {
  const raw = normalizeSwapChar(swapChar);
  const esc = escapeRegex(raw);
  // Marker alphabet: current swapChar runs and (if different) default `~` runs.
  const markerAlt = raw === DEFAULT_SWAP_CHAR ? "~+" : `${esc}+|~+`;
  const re = new RegExp(`/(${markerAlt})|(${markerAlt})/`, "g");
  return text.replace(re, (_m, openRun?: string, closeRun?: string) => {
    if (openRun !== undefined) {
      return "/" + pop(openRun);
    }
    return pop(closeRun as string) + "/";
  });
}

// A length-1 marker run pops to the real `*`; a longer run loses one char (keeping its own).
function pop(run: string): string {
  return run.length === 1 ? "*" : run.slice(1);
}

// Wrap a block in the outer `{/* ... */}`, preserving indentation exactly (SPEC v3 §7.2).
// The opener lands after the first line's leading whitespace; the closer after the last
// line's content. Inner delimiters must already be neutralized by the caller.
export function wrapJsx(text: string): string {
  const { lead, core, trail } = splitWhitespace(text);
  return lead + WRAP_OPEN + core + WRAP_CLOSE + trail;
}

// Strip the outer `{/* ... */}` added by wrapJsx (SPEC v3 §7.3). Removes exactly one padding
// space per side (leaving any intentional inner spacing intact). The caller guarantees, via
// the AST, that `text` is actually a wrapped block. Byte-exact inverse of wrapJsx. Inner
// markers are popped separately by restore().
export function unwrapJsx(text: string): string {
  const { lead, core, trail } = splitWhitespace(text);
  // Strip the literal `{/*` and `*/}` (3 chars each) from the trimmed core.
  let inner = core.slice(3, core.length - 3);
  if (inner.startsWith(" ")) {
    inner = inner.slice(1);
  }
  if (inner.endsWith(" ")) {
    inner = inner.slice(0, -1);
  }
  return lead + inner + trail;
}

const LINE_COMMENT = "// ";

/**
 * Toggle `//` line comments over a block of lines (SPEC v3 §6, §8.4) — the js-statement /
 * jsx-attribute path. Output matches native commenting:
 *
 *   - Direction: if EVERY non-blank line is already `//`-commented -> strip; else add.
 *   - Add:   insert `// ` at the block's MINIMUM indent column on each non-blank line, so the
 *            prefix aligns and relative indentation is preserved.
 *   - Strip: remove the leading `// ` (or `//`) at that column on each non-blank line.
 *   - Blank lines are left untouched in both directions.
 */
export function toggleLineComment(lines: string[]): string[] {
  const nonBlank = lines.filter((l) => l.trim().length > 0);
  if (nonBlank.length === 0) {
    return lines; // nothing to toggle
  }

  const allCommented = nonBlank.every((l) => l.trimStart().startsWith("//"));
  const col = Math.min(...nonBlank.map((l) => leadingWhitespaceLength(l)));

  return lines.map((line) => {
    if (line.trim().length === 0) {
      return line; // leave blank lines alone
    }
    if (allCommented) {
      const before = line.slice(0, col);
      const after = line.slice(col);
      if (after.startsWith(LINE_COMMENT)) {
        return before + after.slice(LINE_COMMENT.length);
      }
      if (after.startsWith("//")) {
        return before + after.slice(2);
      }
      return line; // defensive: shouldn't happen given allCommented
    }
    return line.slice(0, col) + LINE_COMMENT + line.slice(col);
  });
}

/** Number of leading whitespace characters (spaces/tabs) on a line. */
function leadingWhitespaceLength(line: string): number {
  return line.match(/^[ \t]*/)?.[0].length ?? 0;
}

/**
 * Split text into leading whitespace, a trimmed core, and trailing whitespace, so we can
 * operate on the core while re-attaching the whitespace to keep edits line-aligned.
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
