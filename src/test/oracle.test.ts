import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { classify, EditUnit, __resetCacheForTests } from "../oracle";

// Fixtures are real .tsx/.jsx documents committed under src/test/fixtures/. They are excluded
// from tsc (they are React sources, not part of the build), so we read them as RAW TEXT at
// runtime, resolving from the src path (two levels up from out/test/ or out-sliceN/test/).
function loadFixture(name: string): string {
  const p = path.join(__dirname, "..", "..", "src", "test", "fixtures", name);
  return fs.readFileSync(p, "utf8");
}

const APP = loadFixture("app.tsx");
const PLAIN = loadFixture("plain.jsx");

const TSX = "typescriptreact";
const JSX = "javascriptreact";

// Empty selection (a cursor) at the first occurrence of `needle` (+ optional intra-needle nudge).
function cursorAt(text: string, needle: string, nudge = 0): { start: number; end: number } {
  const i = text.indexOf(needle);
  assert.ok(i >= 0, `needle not found: ${needle}`);
  return { start: i + nudge, end: i + nudge };
}

function rangeOf(text: string, fromNeedle: string, toNeedle: string): { start: number; end: number } {
  const start = text.indexOf(fromNeedle);
  const end = text.indexOf(toNeedle);
  assert.ok(start >= 0 && end >= 0, `range needles not found: ${fromNeedle} / ${toNeedle}`);
  return { start, end };
}

function only(units: EditUnit[]): EditUnit {
  assert.strictEqual(units.length, 1, `expected exactly one EditUnit, got ${units.length}`);
  return units[0];
}

function sliceOf(text: string, r: { start: number; end: number }): string {
  return text.slice(r.start, r.end);
}

describe("oracle.classify — context classification (SPEC v3 §5.2)", () => {
  beforeEach(() => __resetCacheForTests());

  it("classifies an import line as js-statement", () => {
    const u = only(classify(APP, TSX, cursorAt(APP, "import Account")));
    assert.strictEqual(u.context, "js-statement");
    assert.strictEqual(u.direction, "comment");
  });

  it("classifies a console.log statement as js-statement", () => {
    const u = only(classify(APP, TSX, cursorAt(APP, "console.log")));
    assert.strictEqual(u.context, "js-statement");
  });

  it("classifies a JSX element in children position as jsx-child", () => {
    // Cursor on the <Route tag name (before its attributes).
    const u = only(classify(APP, TSX, cursorAt(APP, "<Route", 1)));
    assert.strictEqual(u.context, "jsx-child");
    assert.strictEqual(u.direction, "comment");
  });

  it("classifies an attribute on its own line as jsx-attribute", () => {
    const u = only(classify(APP, TSX, cursorAt(APP, 'path="whatsapp')));
    assert.strictEqual(u.context, "jsx-attribute");
  });

  it("classifies a JSX element in a .jsx file (jsx plugin, no typescript)", () => {
    const u = only(classify(PLAIN, JSX, cursorAt(PLAIN, "<li>", 1)));
    assert.strictEqual(u.context, "jsx-child");
  });
});

describe("oracle.classify — direction from the AST (SPEC v3 §8.4)", () => {
  beforeEach(() => __resetCacheForTests());

  it("reads an existing {/* */} JSX comment node as direction = uncomment", () => {
    const u = only(classify(APP, TSX, cursorAt(APP, "existing comment")));
    assert.strictEqual(u.context, "jsx-child");
    assert.strictEqual(u.direction, "uncomment");
  });
});

describe("oracle.classify — protected ranges (SPEC v3 §5.3)", () => {
  beforeEach(() => __resetCacheForTests());

  it("extracts string, template, and regex literals inside a jsx-child being commented", () => {
    const u = only(classify(APP, TSX, cursorAt(APP, "<div", 1)));
    assert.strictEqual(u.context, "jsx-child");
    assert.strictEqual(u.direction, "comment");

    const slices = u.protectedRanges.map((r) => sliceOf(APP, r));
    // String literal (with quotes), regex literal, and the template literal — each must be
    // present so neutralize() never swaps the */ or /~/ hiding inside them.
    assert.ok(slices.includes('"a */ b"'), `missing string literal; got ${JSON.stringify(slices)}`);
    assert.ok(slices.includes("/~/"), `missing regex literal; got ${JSON.stringify(slices)}`);
    assert.ok(
      slices.some((s) => s.startsWith("`x */ ") && s.endsWith("`")),
      `missing template literal; got ${JSON.stringify(slices)}`
    );
  });

  it("returns no protected ranges for // contexts", () => {
    const u = only(classify(APP, TSX, cursorAt(APP, 'path="whatsapp')));
    assert.deepStrictEqual(u.protectedRanges, []);
  });
});

describe("oracle.classify — node-boundary expansion (SPEC v3 §8.1, §10.6)", () => {
  beforeEach(() => __resetCacheForTests());

  it("expands a partial mid-tag selection to the whole JSX element", () => {
    // Select just "di" inside "<div" — no inner candidate is covered, so it must snap out to
    // the entire <div ...>...</div> element.
    const divStart = APP.indexOf("<div");
    const divEnd = APP.indexOf("</div>") + "</div>".length;
    const u = only(classify(APP, TSX, { start: divStart + 1, end: divStart + 3 }));
    assert.strictEqual(u.context, "jsx-child");
    assert.strictEqual(u.range.start, divStart);
    assert.strictEqual(u.range.end, divEnd);
  });
});

describe("oracle.classify — mixed selection split (SPEC v3 §8.2, §10.5)", () => {
  beforeEach(() => __resetCacheForTests());

  it("splits an import-into-JSX selection into per-context EditUnits", () => {
    const units = classify(APP, TSX, rangeOf(APP, "import Account", "</main>"));
    assert.ok(units.length >= 2, `expected >=2 units, got ${units.length}`);
    const contexts = units.map((u) => u.context);
    assert.ok(contexts.includes("js-statement"), `contexts: ${contexts.join(",")}`);
    assert.ok(contexts.includes("jsx-child"), `contexts: ${contexts.join(",")}`);
  });
});

describe("oracle.classify — unknown / never-guess fallback (SPEC v3 §9)", () => {
  beforeEach(() => __resetCacheForTests());

  it("returns a single unknown EditUnit when no node covers the selection", () => {
    // The blank line between the import and the function belongs to no commentable node.
    const blank = APP.indexOf("\n\n") + 1;
    const u = only(classify(APP, TSX, { start: blank, end: blank }));
    assert.strictEqual(u.context, "unknown");
  });

  it("degrades gracefully (one unit, no throw) on unparseable input", () => {
    const broken = "function (((  <<< === )))";
    const units = classify(broken, TSX, { start: 0, end: 3 });
    assert.ok(units.length >= 1);
  });
});
