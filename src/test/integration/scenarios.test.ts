// Integration tests: drive the REAL `jsxSafeComment.toggle` command in a REAL editor and
// assert exact buffer contents. These cover the spec v3 acceptance scenarios §10.1–10.6 and
// the §9 never-guess fallback — the end-to-end behavior the pure unit tests cannot reach
// (offset<->position conversion, line expansion, native delegation, multi-edit application).

import * as assert from "assert";
import * as vscode from "vscode";

// A realistic component so JSX sits in children position (-> {/* */}) while imports / hooks /
// attributes take the // path. Line map (0-indexed) referenced by the tests:
//   0 import   2 function   3 console.log   5 <main>   6 <div>   7 <section>
//   8 {/* inner */}   9 <Item   10 path="p"   11 />   12 </section>
const COMP = [
  'import X from "x";',
  "",
  "function App() {",
  '  console.log("hi");',
  "  return (",
  "    <main>",
  "      <div>",
  "        <section>",
  "          {/* inner */}",
  "          <Item",
  '            path="p"',
  "          />",
  "        </section>",
  "      </div>",
  "    </main>",
  "  );",
  "}",
].join("\n");

async function open(content: string): Promise<{
  doc: vscode.TextDocument;
  editor: vscode.TextEditor;
}> {
  const doc = await vscode.workspace.openTextDocument({
    language: "typescriptreact",
    content,
  });
  const editor = await vscode.window.showTextDocument(doc);
  return { doc, editor };
}

const toggle = (): Thenable<unknown> =>
  vscode.commands.executeCommand("jsxSafeComment.toggle");

// Place an empty cursor at the first occurrence of `needle` (+ optional nudge into it).
function setCursor(
  doc: vscode.TextDocument,
  editor: vscode.TextEditor,
  needle: string,
  nudge = 0
): void {
  const i = doc.getText().indexOf(needle);
  assert.ok(i >= 0, `needle not found: ${needle}`);
  const p = doc.positionAt(i + nudge);
  editor.selection = new vscode.Selection(p, p);
}

function line(doc: vscode.TextDocument, n: number): string {
  return doc.lineAt(n).text;
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

before(async () => {
  const ext = vscode.extensions.getExtension("local-dev.jsx-safe-commenting");
  assert.ok(ext, "extension local-dev.jsx-safe-commenting should be present");
  await ext.activate();
});

describe("Integration v3 — context-aware toggling (spec §10)", () => {
  it("§10.4 non-JSX statement -> // and round-trips", async () => {
    const { doc, editor } = await open(COMP);

    setCursor(doc, editor, "import X");
    await toggle();
    assert.strictEqual(line(doc, 0), '// import X from "x";');

    setCursor(doc, editor, "import X");
    await toggle();
    assert.strictEqual(line(doc, 0), 'import X from "x";');
  });

  it("§10.3 attribute on its own line -> // (not {/* */})", async () => {
    const { doc, editor } = await open(COMP);

    setCursor(doc, editor, 'path="p"');
    await toggle();
    assert.strictEqual(line(doc, 10), '            // path="p"');
    assert.ok(!doc.getText().includes("{/*  path"), "must not wrap attribute in JSX comment");

    setCursor(doc, editor, 'path="p"');
    await toggle();
    assert.strictEqual(line(doc, 10), '            path="p"');
  });

  it("§10.1 jsx-child with an inner {/* */} -> exactly one inner pair neutralized, round-trips", async () => {
    const { doc, editor } = await open(COMP);

    setCursor(doc, editor, "<section");
    await toggle();

    const text = doc.getText();
    assert.ok(text.includes("{/* <section>"), "outer wrap present");
    assert.ok(text.includes("</section> */}"), "outer wrap closed");
    assert.ok(text.includes("{/~ inner ~/}"), "inner pair neutralized to /~ ~/");
    assert.ok(!text.includes("{/* inner */}"), "the real inner comment must be gone");
    assert.strictEqual(count(text, "{/*"), 1, "exactly one real {/* (the outer)");
    assert.strictEqual(count(text, "{/~"), 1, "exactly one neutralized inner");

    // Uncomment -> byte-exact original.
    setCursor(doc, editor, "<section");
    await toggle();
    assert.strictEqual(doc.getText(), COMP, "uncomment restores the byte-exact original");
  });

  it("§10.2 multi-level: uncomment outer leaves inner still neutralized (no nested real comments)", async () => {
    const { doc, editor } = await open(COMP);

    // Comment the inner <section> (depth 1).
    setCursor(doc, editor, "<section");
    await toggle();
    const depth1 = doc.getText();
    assert.ok(depth1.includes("{/~ inner ~/}"), "inner neutralized at depth 1");

    // Comment the enclosing <div> (pushes everything one more level).
    setCursor(doc, editor, "<div");
    await toggle();
    const depth2 = doc.getText();
    assert.ok(depth2.includes("{/~~ inner ~~/}"), "inner pushed to depth 2");
    assert.ok(depth2.includes("{/~ <section>"), "section pushed to depth 1");

    // Uncomment the outer <div> (pop ONE level).
    setCursor(doc, editor, "<div");
    await toggle();
    assert.strictEqual(
      doc.getText(),
      depth1,
      "popping one level returns to the depth-1 state, NOT nested real {/* {/* */} */}"
    );
  });

  it("§10.5 mixed selection -> import as //, JSX as {/* */}, in one action", async () => {
    const { doc, editor } = await open(COMP);

    const text = doc.getText();
    const start = text.indexOf("import X");
    const end = text.indexOf("</section>") + "</section>".length;
    editor.selection = new vscode.Selection(
      doc.positionAt(start),
      doc.positionAt(end)
    );
    await toggle();

    assert.ok(line(doc, 0).startsWith("//"), "import region commented with //");
    assert.strictEqual(line(doc, 2), "function App() {", "function header must NOT be commented");
    const out = doc.getText();
    assert.ok(out.includes("{/*"), "JSX region commented with {/* */}");
    assert.ok(out.includes("{/~ inner ~/}"), "inner comment neutralized inside the JSX wrap");
  });

  it("§10.6 partial mid-tag selection -> expands to the whole element, round-trips", async () => {
    const { doc, editor } = await open(COMP);

    // Select just "It" inside "<Item" — a mid-token partial selection.
    const i = doc.getText().indexOf("<Item");
    editor.selection = new vscode.Selection(
      doc.positionAt(i + 1),
      doc.positionAt(i + 3)
    );
    await toggle();
    assert.ok(doc.getText().includes("{/* <Item"), "expanded to wrap the whole <Item .../> element");

    setCursor(doc, editor, "<Item");
    await toggle();
    assert.strictEqual(doc.getText(), COMP, "round-trips to the original");
  });
});

describe("Integration v3 — never-guess fallback (spec §9)", () => {
  // An unterminated string makes the whole document unparseable even with errorRecovery, so the
  // oracle returns `unknown` and the handler delegates to native commenting (//), never guessing
  // a {/* */} wrap. Same code path as a parsed-but-unknown context.
  const BROKEN = [
    "function App() {",
    "  return <div>hi</div>;",
    "}",
    "",
    'const broken = "unterminated',
  ].join("\n");

  it("delegates to native // when the document cannot be parsed", async () => {
    const { doc, editor } = await open(BROKEN);

    setCursor(doc, editor, "return <div>");
    await toggle();

    assert.ok(line(doc, 1).trimStart().startsWith("//"), "native // applied");
    assert.ok(!doc.getText().includes("{/*"), "must not produce a JSX comment on unparseable input");
  });
});
