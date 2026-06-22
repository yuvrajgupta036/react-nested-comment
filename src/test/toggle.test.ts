import * as assert from "assert";
import {
  neutralize,
  restore,
  wrapJsx,
  unwrapJsx,
  toggleLineComment,
  normalizeSwapChar,
  ProtectedRange,
} from "../toggle";

// Slice 1 (v3): exercise the pure transforms in isolation. No vscode, no babel.
// The oracle/extension (later slices) compose these; here we test each primitive plus the
// depth round-trips that are the riskiest part of v3.

describe("neutralize / restore — depth-encoded round-trip (SPEC v3 §7)", () => {
  it("pushes one level per call: /* -> /~ -> /~~ -> /~~~", () => {
    const base = "a /* b */ c";
    const n1 = neutralize(base);
    const n2 = neutralize(n1);
    const n3 = neutralize(n2);
    assert.strictEqual(n1, "a /~ b ~/ c");
    assert.strictEqual(n2, "a /~~ b ~~/ c");
    assert.strictEqual(n3, "a /~~~ b ~~~/ c");
  });

  it("pops exactly one level per call, byte-exact back to depth 0 (round-trip >= 3)", () => {
    const base = "a /* b */ c";
    const n3 = neutralize(neutralize(neutralize(base)));
    assert.strictEqual(n3, "a /~~~ b ~~~/ c");

    const r1 = restore(n3);
    const r2 = restore(r1);
    const r3 = restore(r2);
    assert.strictEqual(r1, "a /~~ b ~~/ c");
    assert.strictEqual(r2, "a /~ b ~/ c");
    assert.strictEqual(r3, base); // byte-exact original
  });

  it("only pushes ONE level (no double application in a single pass)", () => {
    // If the pass re-scanned its own output, /* would jump straight past /~.
    assert.strictEqual(neutralize("/*"), "/~");
    assert.strictEqual(neutralize("*/"), "~/");
    assert.strictEqual(neutralize("/~"), "/~~");
    assert.strictEqual(neutralize("~/"), "~~/");
  });
});

describe("the v2 multi-level failure now round-trips (SPEC v3 §7.4 / §10.2)", () => {
  // Reproduce the failing sequence at the STRING level using the primitives the jsx-child
  // flow composes: comment = neutralize + wrapJsx ; uncomment = unwrapJsx + restore.
  //
  // State A: inner block already commented (a REAL inner /* */).
  const stateA = ["<Route path=\"templates\">", "  {/* <Whatsapp /> */}", "</Route>"].join(
    "\n"
  );

  it("comment-outer neutralizes the inner pair exactly once, then wraps", () => {
    const commented = wrapJsx(neutralize(stateA));
    const expected = [
      "{/* <Route path=\"templates\">",
      "  {/~ <Whatsapp /> ~/}",
      "</Route> */}",
    ].join("\n");
    assert.strictEqual(commented, expected);
  });

  it("uncomment-outer pops ONE level: inner stays neutralized, not real nested comments", () => {
    const commented = wrapJsx(neutralize(stateA));
    const back = restore(unwrapJsx(commented));
    // Critically: back === State A (inner real /* */ again), NOT {/* ... {/* ... */} ... */}.
    assert.strictEqual(back, stateA);
    assert.ok(
      !back.includes("{/* <Route"),
      "outer real comment must be gone after uncomment"
    );
  });

  it("survives a second nesting level: inner stays neutralized after popping the outermost", () => {
    // Comment inner already done (stateA). Now imagine it had been pushed twice; popping once
    // must land on /~ (still neutralized), never /* (real -> corruption).
    const deeper = neutralize(neutralize("{/* x */}")); // -> {/~~ x ~~/}
    assert.strictEqual(deeper, "{/~~ x ~~/}");
    assert.strictEqual(restore(deeper), "{/~ x ~/}"); // still neutralized, not real
  });
});

describe("neutralize — protected ranges left untouched (SPEC v3 §5.3)", () => {
  it("does not mangle a literal /~/ regex inside a protected range", () => {
    const text = "x = /~/; /* c */";
    // Protect the regex literal `/~/` at offsets [4, 7).
    const protectedRanges: ProtectedRange[] = [{ start: 4, end: 7 }];
    const out = neutralize(text, protectedRanges);
    // The regex is verbatim; only the real /* */ outside it is pushed.
    assert.strictEqual(out, "x = /~/; /~ c ~/");
  });

  it("does not mangle a */ inside a protected string literal", () => {
    const text = 'const s = "a */ b"; /* real */';
    // Protect the string literal "a */ b" at offsets [10, 18).
    const start = text.indexOf('"a');
    const end = text.indexOf('b"') + 2;
    const protectedRanges: ProtectedRange[] = [{ start, end }];
    const out = neutralize(text, protectedRanges);
    assert.ok(out.includes('"a */ b"'), "string literal must be untouched");
    assert.ok(out.includes("/~ real ~/"), "the real comment outside must be pushed");
  });

  it("without protection, an unguarded /~/ would be pushed (shows protection matters)", () => {
    // Documents why protected ranges exist: same input, no protection, gets mangled.
    assert.strictEqual(neutralize("/~/"), "/~~/");
  });
});

describe("wrapJsx / unwrapJsx — outer wrapper, indentation preserved", () => {
  it("wraps and unwraps a single line, byte-exact round-trip", () => {
    const input = "<span>foo</span>";
    const wrapped = wrapJsx(input);
    assert.strictEqual(wrapped, "{/* <span>foo</span> */}");
    assert.strictEqual(unwrapJsx(wrapped), input);
  });

  it("preserves leading indentation and trailing whitespace", () => {
    const input = ["    <div>", "      x", "    </div>"].join("\n");
    const wrapped = wrapJsx(input);
    assert.strictEqual(
      wrapped,
      ["    {/* <div>", "      x", "    </div> */}"].join("\n")
    );
    assert.strictEqual(unwrapJsx(wrapped), input);
  });
});

describe("toggleLineComment — the // path (SPEC v3 §6, §8.4)", () => {
  it("adds // at the block minimum-indent column, preserving relative indentation", () => {
    const input = ["  <Route", "    path=\"x\"", "  />"];
    const out = toggleLineComment(input);
    assert.deepStrictEqual(out, [
      "  // <Route",
      "  //   path=\"x\"",
      "  // />",
    ]);
  });

  it("strips // back to the exact original (round-trip)", () => {
    const input = ["import a from \"a\";", "console.log(a);"];
    const commented = toggleLineComment(input);
    assert.deepStrictEqual(commented, [
      "// import a from \"a\";",
      "// console.log(a);",
    ]);
    assert.deepStrictEqual(toggleLineComment(commented), input);
  });

  it("leaves blank lines untouched and ignores them for direction/indent", () => {
    const input = ["  a();", "", "  b();"];
    const out = toggleLineComment(input);
    assert.deepStrictEqual(out, ["  // a();", "", "  // b();"]);
    assert.deepStrictEqual(toggleLineComment(out), input);
  });

  it("toggles to uncommented only when EVERY non-blank line is commented", () => {
    // Mixed: one commented, one not -> direction is ADD (comment all).
    const input = ["// a();", "b();"];
    const out = toggleLineComment(input);
    assert.deepStrictEqual(out, ["// // a();", "// b();"]);
  });
});

describe("custom swapChar (SPEC v3 §7.1, §11.3)", () => {
  it("neutralizes and restores with a custom char end-to-end", () => {
    const base = "a /* b */ c";
    const n = neutralize(base, [], "#");
    assert.strictEqual(n, "a /# b #/ c");
    assert.strictEqual(restore(n, "#"), base);
  });

  it("grows custom-char runs by one per push", () => {
    assert.strictEqual(neutralize("/#", [], "#"), "/##");
    assert.strictEqual(restore("/##", "#"), "/#");
  });

  it("restore still recognizes default ~ runs after a swapChar change (anti-stranding)", () => {
    // Commented while swapChar was ~, then the setting changed to #. Uncomment must still
    // restore the ~ placeholders rather than stranding /~ ~/ as invalid JSX.
    const commentedWithTilde = neutralize("a /* b */ c"); // -> /~ ~/
    assert.strictEqual(commentedWithTilde, "a /~ b ~/ c");
    const out = restore(commentedWithTilde, "#");
    assert.strictEqual(out, "a /* b */ c");
    assert.ok(!out.includes("/~") && !out.includes("~/"), "no ~ placeholders stranded");
  });
});

describe("normalizeSwapChar — validation/fallback (carried from v2)", () => {
  it("falls back to ~ for invalid values, accepts a single safe char", () => {
    assert.strictEqual(normalizeSwapChar("/"), "~");
    assert.strictEqual(normalizeSwapChar("*"), "~");
    assert.strictEqual(normalizeSwapChar("ab"), "~");
    assert.strictEqual(normalizeSwapChar(""), "~");
    assert.strictEqual(normalizeSwapChar(undefined), "~");
    assert.strictEqual(normalizeSwapChar("#"), "#");
  });
});

describe("edge — adjacent delimiters /**/ (documented limitation)", () => {
  // An EMPTY block comment /**/ has no content between its delimiters, so push produces the
  // ambiguous run /~~/, which a greedy single-pass pop cannot disambiguate. Real JSX comments
  // always have content (/* x */), so this never arises in practice. Pinned here so the
  // behavior is intentional and visible, not an accidental regression.
  it("push of /**/ yields the ambiguous /~~/", () => {
    assert.strictEqual(neutralize("/**/"), "/~~/");
  });

  it("pop of /~~/ does NOT byte-restore /**/ (greedy ambiguity — accepted edge)", () => {
    assert.strictEqual(restore("/~~/"), "/~/");
  });

  it("a NON-empty comment round-trips fine (the realistic case)", () => {
    const base = "/* x */";
    assert.strictEqual(restore(neutralize(base)), base);
  });
});
