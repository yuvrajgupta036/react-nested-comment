// Entry point for the JSX Safe Commenting extension (v3) — the ONLY file importing `vscode`.
//
// It is deliberately thin glue (SPEC v3 §4): it owns nothing but editor wiring. The two real
// jobs live elsewhere and are fully unit-tested without VS Code:
//   - oracle.ts  decides WHAT to do and WHERE (context + node-aligned ranges + direction).
//   - toggle.ts  does the byte-level string transforms.
//
// Per keypress the handler: classifies every selection via the oracle, then either delegates to
// native commenting (when the oracle can't decide — §9 "never guess"), or applies one surgical
// edit per EditUnit, bottom-to-top, in a single undo step (§8.3).

import * as vscode from "vscode";
import { classify, EditUnit } from "./oracle";
import {
  normalizeSwapChar,
  neutralize,
  restore,
  wrapJsx,
  unwrapJsx,
  toggleLineComment,
} from "./toggle";

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand(
    "jsxSafeComment.toggle",
    () => toggleActiveEditor()
  );
  context.subscriptions.push(disposable);
}

export function deactivate(): void {
  // Nothing to clean up; the command disposable is owned by context.subscriptions.
}

/** One computed replacement: a concrete editor range and the text to put there. */
interface PreparedEdit {
  range: vscode.Range;
  newText: string;
}

async function toggleActiveEditor(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return;
  }

  const document = editor.document;
  const text = document.getText();
  const languageId = document.languageId;
  const swapChar = normalizeSwapChar(
    vscode.workspace
      .getConfiguration("jsxSafeComment")
      .get<string>("swapChar", "~")
  );

  // Classify every selection. The oracle caches the parse by document text, so multiple
  // selections in one keypress parse the document only once (SPEC v3 §5.1).
  const units: EditUnit[] = [];
  for (const selection of editor.selections) {
    const range = {
      start: document.offsetAt(selection.start),
      end: document.offsetAt(selection.end),
    };
    units.push(...classify(text, languageId, range));
  }

  // Never guess (SPEC v3 §9): if anything is unclassifiable (or the document didn't parse),
  // delegate the whole action to native commenting and stop. Predictable, never corrupts.
  if (units.some((u) => u.context === "unknown")) {
    await vscode.commands.executeCommand("editor.action.commentLine");
    return;
  }

  const edits = units.map((unit) => prepareEdit(document, text, unit, swapChar));

  // Apply bottom-to-top so an earlier edit never shifts a later edit's offsets (SPEC v3 §8.3).
  edits.sort((a, b) => b.range.start.compareTo(a.range.start));

  await editor.edit((builder) => {
    for (const { range, newText } of edits) {
      builder.replace(range, newText);
    }
  });
}

/** Turn one EditUnit into a concrete (range, newText) replacement. */
function prepareEdit(
  document: vscode.TextDocument,
  text: string,
  unit: EditUnit,
  swapChar: string
): PreparedEdit {
  if (unit.context === "jsx-child") {
    return prepareJsxChildEdit(document, text, unit, swapChar);
  }
  // js-statement and jsx-attribute both use the // line path.
  return prepareLineEdit(document, unit);
}

// jsx-child: {/* */} with depth-encoded neutralization. The oracle's range is node-aligned, so
// delimiters land exactly on node boundaries — indentation outside the range is never touched.
function prepareJsxChildEdit(
  document: vscode.TextDocument,
  text: string,
  unit: EditUnit,
  swapChar: string
): PreparedEdit {
  const slice = text.slice(unit.range.start, unit.range.end);
  const range = new vscode.Range(
    document.positionAt(unit.range.start),
    document.positionAt(unit.range.end)
  );

  let newText: string;
  if (unit.direction === "comment") {
    // Oracle returns ABSOLUTE protected offsets; neutralize() wants them relative to the slice.
    const relProtected = unit.protectedRanges.map((r) => ({
      start: r.start - unit.range.start,
      end: r.end - unit.range.start,
    }));
    newText = wrapJsx(neutralize(slice, relProtected, swapChar));
  } else {
    newText = restore(unwrapJsx(slice), swapChar);
  }
  return { range, newText };
}

// js-statement / jsx-attribute: expand the node range to whole lines, then toggle `//` (which
// auto-detects add vs strip). Whole-line operation keeps output identical to native commenting.
function prepareLineEdit(
  document: vscode.TextDocument,
  unit: EditUnit
): PreparedEdit {
  const startLine = document.positionAt(unit.range.start).line;
  let endLine = document.positionAt(unit.range.end).line;
  const endPos = document.positionAt(unit.range.end);
  // If the range ends exactly at column 0 of a line, that line isn't really part of it.
  if (endPos.character === 0 && endLine > startLine) {
    endLine -= 1;
  }

  const range = new vscode.Range(
    new vscode.Position(startLine, 0),
    document.lineAt(endLine).range.end
  );
  const lines = document.getText(range).split("\n");
  const newText = toggleLineComment(lines).join("\n");
  return { range, newText };
}
