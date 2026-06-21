import * as assert from "assert";
import { toggleJsxComment, normalizeSwapChar } from "../toggle";

// Worked examples from the spec (§5). Defined as plain strings so the tests read
// exactly like the spec's before/after blocks.

// §5.1 input
const ORIGINAL_51 = ["<div>", "  {/* <span>foo</span> */}", "</div>"].join("\n");
// §5.1 output
const COMMENTED_51 = [
  "{/* <div>",
  "  {/~ <span>foo</span> ~/}",
  "</div> */}",
].join("\n");

// §5.4 input, already expanded to whole lines (the handler does the expansion)
const ORIGINAL_54 = [
  "<main>",
  "  {/* <header></header> */}",
  "</main>",
].join("\n");
const COMMENTED_54 = [
  "{/* <main>",
  "  {/~ <header></header> ~/}",
  "</main> */}",
].join("\n");

describe("toggleJsxComment", () => {
  // (1) Comment a block with an inner {/* */} -> matches §5.1 output.
  it("comments a block containing an inner JSX comment (§5.1)", () => {
    assert.strictEqual(toggleJsxComment(ORIGINAL_51, "~"), COMMENTED_51);
  });

  // (2) Uncomment that output -> returns the original (round-trip).
  it("uncomments back to the exact original (§5.2 round-trip)", () => {
    assert.strictEqual(toggleJsxComment(COMMENTED_51, "~"), ORIGINAL_51);
  });

  // (3) comment -> uncomment -> comment is stable.
  it("is stable across comment -> uncomment -> comment", () => {
    const once = toggleJsxComment(ORIGINAL_51, "~");
    const back = toggleJsxComment(once, "~");
    const again = toggleJsxComment(back, "~");
    assert.strictEqual(once, COMMENTED_51);
    assert.strictEqual(back, ORIGINAL_51);
    assert.strictEqual(again, COMMENTED_51);
  });

  // (4) A plain /* */ comment inside braces (§5.3).
  it("neutralises a plain block comment inside JSX braces (§5.3)", () => {
    const input =
      "<Button onClick={() => save(/* TODO: validate */ data)} />";
    const expected =
      "{/* <Button onClick={() => save(/~ TODO: validate ~/ data)} /> */}";
    assert.strictEqual(toggleJsxComment(input, "~"), expected);
    // round-trip
    assert.strictEqual(toggleJsxComment(expected, "~"), input);
  });

  // (5) A block with NO inner comments (simple wrap/unwrap).
  it("wraps and unwraps a block with no inner comments", () => {
    const input = ["<div>", "  hello", "</div>"].join("\n");
    const expected = ["{/* <div>", "  hello", "</div> */}"].join("\n");
    assert.strictEqual(toggleJsxComment(input, "~"), expected);
    assert.strictEqual(toggleJsxComment(expected, "~"), input);
  });

  // (6) Custom swapChar (e.g. "#") works end-to-end.
  it("honours a custom swapChar end-to-end", () => {
    const expectedHash = [
      "{/* <div>",
      "  {/# <span>foo</span> #/}",
      "</div> */}",
    ].join("\n");
    const commented = toggleJsxComment(ORIGINAL_51, "#");
    assert.strictEqual(commented, expectedHash);
    assert.strictEqual(toggleJsxComment(commented, "#"), ORIGINAL_51);
  });

  // (7) Single-line selection.
  it("handles a single-line selection", () => {
    const input = "<span>foo</span>";
    const expected = "{/* <span>foo</span> */}";
    assert.strictEqual(toggleJsxComment(input, "~"), expected);
    assert.strictEqual(toggleJsxComment(expected, "~"), input);
  });

  // (8) Already-commented input is detected as "uncomment".
  it("detects already-commented input and uncomments it", () => {
    assert.strictEqual(toggleJsxComment(COMMENTED_51, "~"), ORIGINAL_51);
  });

  // (9) Partial / mid-token selection (§5.4): given already-line-expanded text,
  // the wrap is line-aligned (delimiters only at line boundaries) and round-trips.
  it("produces a line-aligned wrap for the §5.4 expanded selection", () => {
    const commented = toggleJsxComment(ORIGINAL_54, "~");
    assert.strictEqual(commented, COMMENTED_54);

    // Sanity: never any `<ma{/*`-style mid-token breakage. Every delimiter sits at a
    // line boundary, so each line is independently well-formed.
    assert.ok(commented.startsWith("{/* "), "wrap must start at column 0");
    assert.ok(commented.endsWith(" */}"), "wrap must end the block cleanly");
    assert.strictEqual(
      commented.split("\n").length,
      ORIGINAL_54.split("\n").length,
      "line count is preserved (line-aligned)"
    );

    // round-trip
    assert.strictEqual(toggleJsxComment(commented, "~"), ORIGINAL_54);
  });

  // Extra: indentation is preserved (handler may pass indented blocks).
  it("preserves leading indentation of the block", () => {
    const input = ["    <div>", "      x", "    </div>"].join("\n");
    const expected = ["    {/* <div>", "      x", "    </div> */}"].join("\n");
    assert.strictEqual(toggleJsxComment(input, "~"), expected);
    assert.strictEqual(toggleJsxComment(expected, "~"), input);
  });

  // Change 1: uncomment is robust to a swapChar change. A block commented while swapChar
  // was "~" must still uncomment cleanly after the setting is changed to "#", with no
  // stranded /~ ~/ placeholders left as invalid JSX.
  it("uncomments cleanly even after swapChar changed (no stranded placeholders)", () => {
    const commentedWithTilde = toggleJsxComment(ORIGINAL_51, "~");
    assert.strictEqual(commentedWithTilde, COMMENTED_51); // sanity: made with ~

    // Setting later changed to "#"; uncomment must still fully restore.
    const result = toggleJsxComment(commentedWithTilde, "#");
    assert.strictEqual(result, ORIGINAL_51);
    assert.ok(
      !result.includes("/~") && !result.includes("~/"),
      "no default-swapChar placeholders should remain"
    );
  });

  // Extra: invalid swapChar falls back to "~".
  it("falls back to ~ for invalid swapChar values", () => {
    assert.strictEqual(normalizeSwapChar("/"), "~");
    assert.strictEqual(normalizeSwapChar("*"), "~");
    assert.strictEqual(normalizeSwapChar("ab"), "~");
    assert.strictEqual(normalizeSwapChar(""), "~");
    assert.strictEqual(normalizeSwapChar(undefined), "~");
    assert.strictEqual(normalizeSwapChar("#"), "#");
    // and the toggle itself uses the fallback
    assert.strictEqual(toggleJsxComment(ORIGINAL_51, "*"), COMMENTED_51);
  });
});
