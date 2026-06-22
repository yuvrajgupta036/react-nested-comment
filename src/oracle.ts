// The context oracle (v3) — "the brain". This is the ONLY module that imports Babel, and it
// imports NEITHER vscode NOR the pure transforms in toggle.ts. Its single job is analysis:
// given the whole document text and a selection (as absolute offsets), decide WHAT kind of
// edit to make and WHERE, and hand back a list of EditUnits. It never mutates text and never
// prints the AST (SPEC v3 §2, §5).
//
// Why parse the whole document, not the selection? A selection is almost always an incomplete
// fragment that a parser would reject. The document is complete and parses cleanly, and
// `errorRecovery` keeps us alive through mid-edit states (SPEC v3 §5.1).

import { parse } from "@babel/parser";
import _traverse, { NodePath } from "@babel/traverse";
import * as t from "@babel/types";

// @babel/traverse is published as CommonJS with the real function under `.default`. Under
// esModuleInterop the namespace import may or may not unwrap it, so normalize defensively —
// a well-known footgun (SPEC v3 §5.1 / §11.2).
const traverse: typeof _traverse =
  (_traverse as unknown as { default?: typeof _traverse }).default ?? _traverse;

export type Context =
  | "js-statement"
  | "jsx-child"
  | "jsx-attribute"
  | "unknown";
export type Direction = "comment" | "uncomment";

export interface OffsetRange {
  start: number;
  end: number;
}

export interface EditUnit {
  range: OffsetRange; // absolute, node-aligned offsets
  context: Context;
  direction: Direction;
  protectedRanges: OffsetRange[]; // absolute; populated only for jsx-child + comment
}

// One entry in the candidate tree: an AST node we know how to comment, plus its nearest
// commentable ancestor (so non-commentable scaffolding like Program/JSXOpeningElement is
// transparently skipped).
interface Candidate {
  node: t.Node;
  start: number;
  end: number;
  context: Exclude<Context, "unknown">;
  isComment: boolean; // true if this node IS an existing {/* */} JSX comment
  parent: Candidate | null;
  children: Candidate[];
}

// ---------------------------------------------------------------------------
// Parse + cache (SPEC v3 §5.1)
// ---------------------------------------------------------------------------

// Size-1 memo keyed by document text identity. The handler calls classify() once per
// selection with the SAME document string, so a multi-cursor keypress parses the doc once.
// (This stands in for the spec's "cache by document.version"; the oracle can't see vscode.)
let astCache: { text: string; ast: t.File | null } | null = null;

function getAst(documentText: string, languageId: string): t.File | null {
  if (astCache && astCache.text === documentText) {
    return astCache.ast;
  }
  const plugins: ("jsx" | "typescript" | "flow")[] =
    languageId === "javascriptreact" ? ["jsx"] : ["jsx", "typescript"];
  let ast: t.File | null = null;
  try {
    ast = parse(documentText, {
      sourceType: "module",
      errorRecovery: true,
      plugins,
    });
  } catch {
    ast = null; // even errorRecovery can fail on truly broken input -> native fallback
  }
  astCache = { text: documentText, ast };
  return ast;
}

// ---------------------------------------------------------------------------
// Classification (SPEC v3 §5.2)
// ---------------------------------------------------------------------------

// Decide whether a node is a commentable unit and, if so, in which style. Returns null for
// scaffolding nodes (Program, JSXOpeningElement, identifiers, literals, ...).
function classifyNode(node: t.Node, parent: t.Node | null | undefined): Candidate["context"] | null {
  if (t.isJSXAttribute(node)) {
    return "jsx-attribute";
  }
  // jsx-child ONLY in children position (parent is a JSX element/fragment). A JSXElement that
  // is a return value / expression has a non-JSX parent and is handled via its enclosing
  // statement instead — wrapping it in {/* */} there would be invalid.
  if (
    (t.isJSXElement(node) ||
      t.isJSXFragment(node) ||
      t.isJSXExpressionContainer(node)) &&
    (t.isJSXElement(parent) || t.isJSXFragment(parent))
  ) {
    return "jsx-child";
  }
  if (t.isStatement(node)) {
    return "js-statement";
  }
  return null;
}

// {/* ... */} parses as JSXExpressionContainer -> JSXEmptyExpression carrying a CommentBlock.
// Its presence (with a comment attached) is how we read direction = uncomment (SPEC v3 §5.2).
function isJsxCommentNode(node: t.Node): boolean {
  if (!t.isJSXExpressionContainer(node)) {
    return false;
  }
  const expr = node.expression;
  if (!t.isJSXEmptyExpression(expr)) {
    return false;
  }
  const inner = expr.innerComments ?? [];
  return inner.length > 0;
}

// ---------------------------------------------------------------------------
// Build the candidate tree + collect protected literal ranges in ONE pass
// ---------------------------------------------------------------------------

function buildCandidates(ast: t.File): {
  roots: Candidate[];
  literals: OffsetRange[];
} {
  const roots: Candidate[] = [];
  const literals: OffsetRange[] = [];
  const stack: Candidate[] = [];

  traverse(ast, {
    enter(path: NodePath) {
      const node = path.node;
      if (node.start == null || node.end == null) {
        return;
      }
      // Record protectable literals (strings/templates/regex) — neutralize must skip these.
      if (
        t.isStringLiteral(node) ||
        t.isTemplateLiteral(node) ||
        t.isRegExpLiteral(node)
      ) {
        literals.push({ start: node.start, end: node.end });
      }

      const context = classifyNode(node, path.parent);
      if (!context) {
        return;
      }
      const parent = stack.length ? stack[stack.length - 1] : null;
      const cand: Candidate = {
        node,
        start: node.start,
        end: node.end,
        context,
        isComment: isJsxCommentNode(node),
        parent,
        children: [],
      };
      if (parent) {
        parent.children.push(cand);
      } else {
        roots.push(cand);
      }
      stack.push(cand);
    },
    exit(path: NodePath) {
      if (stack.length && stack[stack.length - 1].node === path.node) {
        stack.pop();
      }
    },
  });

  return { roots, literals };
}

// ---------------------------------------------------------------------------
// Node-boundary expansion + mixed-selection split (SPEC v3 §8.1, §8.2)
// ---------------------------------------------------------------------------

function intersects(c: Candidate, s: number, e: number): boolean {
  if (s === e) {
    return c.start <= s && c.end >= s; // empty selection: candidate contains the cursor
  }
  return c.start < e && c.end > s; // range: genuine overlap (touching does not count)
}

// Smallest set of complete candidates covering [s, e):
//   - a candidate fully inside the selection is emitted whole (no descent);
//   - a partially-covered candidate descends to its covered children;
//   - a partially-covered candidate with no covered children expands to the whole node.
// This is what makes a mid-tag selection snap to a whole JSX node (SPEC v3 §8.1, §10.6).
function collect(c: Candidate, s: number, e: number): Candidate[] {
  const fullyInside = c.start >= s && c.end <= e;
  if (fullyInside) {
    return [c];
  }
  const kids = c.children.filter((k) => intersects(k, s, e));
  const sub = kids.flatMap((k) => collect(k, s, e));
  if (sub.length > 0) {
    return sub;
  }
  return [c];
}

interface Region {
  context: Candidate["context"];
  start: number;
  end: number;
  allComment: boolean;
}

// Group consecutive same-context candidates into regions -> one EditUnit per region.
function groupRegions(units: Candidate[]): Region[] {
  const sorted = [...units].sort((a, b) => a.start - b.start || a.end - b.end);
  const regions: Region[] = [];
  for (const u of sorted) {
    const last = regions[regions.length - 1];
    if (last && last.context === u.context && u.start >= last.start) {
      last.end = Math.max(last.end, u.end);
      last.start = Math.min(last.start, u.start);
      last.allComment = last.allComment && u.isComment;
    } else {
      regions.push({
        context: u.context,
        start: u.start,
        end: u.end,
        allComment: u.isComment,
      });
    }
  }
  return regions;
}

// ---------------------------------------------------------------------------
// Direction + protected ranges per region (SPEC v3 §5.3, §8.4)
// ---------------------------------------------------------------------------

function lineDirection(text: string, start: number, end: number): Direction {
  const lines = text.slice(start, end).split("\n").filter((l) => l.trim().length > 0);
  if (lines.length > 0 && lines.every((l) => l.trimStart().startsWith("//"))) {
    return "uncomment";
  }
  return "comment";
}

function toEditUnit(
  region: Region,
  text: string,
  literals: OffsetRange[]
): EditUnit {
  const direction: Direction =
    region.context === "jsx-child"
      ? region.allComment
        ? "uncomment"
        : "comment"
      : lineDirection(text, region.start, region.end);

  const protectedRanges =
    region.context === "jsx-child" && direction === "comment"
      ? literals.filter((l) => l.start >= region.start && l.end <= region.end)
      : [];

  return {
    range: { start: region.start, end: region.end },
    context: region.context,
    direction,
    protectedRanges,
  };
}

// ---------------------------------------------------------------------------
// Already-commented JS (// or bare /* */) has no AST node — fall back to the comment list
// so the handler can still uncomment it via the line toggle (SPEC v3 §8.4). {/* */} JSX
// comments are real nodes and are handled by the main path, so they never reach here.
// ---------------------------------------------------------------------------

function commentUnits(
  ast: t.File,
  range: OffsetRange
): EditUnit[] {
  const comments = ast.comments ?? [];
  const hits = comments.filter(
    (c) =>
      c.start != null &&
      c.end != null &&
      intersects(
        { start: c.start, end: c.end } as Candidate,
        range.start,
        range.end
      )
  );
  if (hits.length === 0) {
    return [];
  }
  const start = Math.min(...hits.map((c) => c.start as number));
  const end = Math.max(...hits.map((c) => c.end as number));
  return [
    {
      range: { start, end },
      context: "js-statement",
      direction: "uncomment",
      protectedRanges: [],
    },
  ];
}

function unknownUnit(range: OffsetRange): EditUnit {
  return {
    range: { start: range.start, end: range.end },
    context: "unknown",
    direction: "comment",
    protectedRanges: [],
  };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export function classify(
  documentText: string,
  languageId: string,
  range: OffsetRange
): EditUnit[] {
  const ast = getAst(documentText, languageId);
  if (!ast) {
    return [unknownUnit(range)]; // unparseable -> handler delegates to native (SPEC v3 §9)
  }

  const { roots, literals } = buildCandidates(ast);
  const units = roots
    .filter((r) => intersects(r, range.start, range.end))
    .flatMap((r) => collect(r, range.start, range.end));

  if (units.length === 0) {
    const viaComments = commentUnits(ast, range);
    return viaComments.length > 0 ? viaComments : [unknownUnit(range)];
  }

  return groupRegions(units).map((region) =>
    toEditUnit(region, documentText, literals)
  );
}

// Test-only: reset the parse cache between unit tests so each starts clean.
export function __resetCacheForTests(): void {
  astCache = null;
}
