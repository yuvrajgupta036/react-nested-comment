// Integration test: runs the REAL `jsxSafeComment.toggle` command in a REAL editor.
//
// This covers the one path the pure-function unit tests cannot: the handler's whole-line
// expansion of a PARTIAL selection (spec §5.4). We deliberately make a selection that
// starts and ends mid-token and assert the result is a clean, line-aligned wrap — never
// `<ma{/* in>`-style breakage.

import * as assert from "assert";
import * as vscode from "vscode";

const ORIGINAL = ["<main>", "  <header></header>", "</main>"].join("\n");
const COMMENTED = ["{/* <main>", "  <header></header>", "</main> */}"].join("\n");

describe("Integration: whole-line expansion on a partial selection (§5.4)", () => {
  it("toggles a mid-token partial selection into a valid line-aligned wrap", async () => {
    // Make sure our extension is active so the command is registered.
    const ext = vscode.extensions.getExtension("local-dev.jsx-safe-commenting");
    assert.ok(ext, "extension local-dev.jsx-safe-commenting should be present");
    await ext.activate();

    // Open a real TSX document and show it.
    const doc = await vscode.workspace.openTextDocument({
      language: "typescriptreact",
      content: ORIGINAL,
    });
    const editor = await vscode.window.showTextDocument(doc);

    // PARTIAL selection: from the middle of `<main>` (line 0, col 2) to the middle of
    // `</main>` (line 2, col 4). Raw-position wrapping here would corrupt the tags; the
    // handler must expand to whole lines first.
    editor.selection = new vscode.Selection(
      new vscode.Position(0, 2),
      new vscode.Position(2, 4)
    );

    await vscode.commands.executeCommand("jsxSafeComment.toggle");

    assert.strictEqual(
      doc.getText(),
      COMMENTED,
      "partial selection should produce a line-aligned wrap, not mid-token breakage"
    );

    // Round-trip: select the whole (now-commented) block and toggle again -> original.
    const lastLine = doc.lineCount - 1;
    editor.selection = new vscode.Selection(
      new vscode.Position(0, 0),
      doc.lineAt(lastLine).range.end
    );
    await vscode.commands.executeCommand("jsxSafeComment.toggle");

    assert.strictEqual(doc.getText(), ORIGINAL, "toggling again should restore the original");
  });
});
