// Entry point for the JSX Safe Commenting extension.
//
// Responsibilities (kept deliberately thin):
//   1. Register the `jsxSafeComment.toggle` command.
//   2. For each selection, expand it to WHOLE LINES (this is the step that prevents
//      mid-token delimiter insertion — see SPEC §5.4 / §6.1).
//   3. Hand the line-aligned text to the pure transform in toggle.ts and apply the edit.
//
// All the string logic lives in toggle.ts so it can be unit-tested without VS Code.

import * as vscode from "vscode";
import { toggleJsxComment } from "./toggle";

export function activate(context: vscode.ExtensionContext): void {
  const disposable = vscode.commands.registerCommand(
    "jsxSafeComment.toggle",
    () => toggleActiveEditor()
  );
  context.subscriptions.push(disposable);
}

export function deactivate(): void {
  // Nothing to clean up; the command disposable is handled by context.subscriptions.
}

/** Run the toggle on the active editor's selections. */
async function toggleActiveEditor(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return;
  }

  const swapChar = vscode.workspace
    .getConfiguration("jsxSafeComment")
    .get<string>("swapChar", "~");

  const document = editor.document;

  // Compute every (range, newText) pair first, then apply them in a single edit so the
  // whole toggle is one undo step.
  const edits = editor.selections.map((selection) => {
    const range = expandToFullLines(document, selection);
    const original = document.getText(range);
    const replacement = toggleJsxComment(original, swapChar);
    return { range, replacement };
  });

  await editor.edit((editBuilder) => {
    for (const { range, replacement } of edits) {
      editBuilder.replace(range, replacement);
    }
  });
}

/**
 * Expand a selection to cover whole lines.
 *
 *   - Empty selection (no highlight): target the current line.
 *   - Non-empty selection: move the start to column 0 of its first line and the end to
 *     the end of its last line.
 *
 * This guarantees delimiters are only ever inserted at line boundaries, never in the
 * middle of a tag or token.
 */
function expandToFullLines(
  document: vscode.TextDocument,
  selection: vscode.Selection
): vscode.Range {
  const startLine = selection.start.line;
  // If the selection ends exactly at column 0 of a line, that trailing line isn't really
  // part of the selection visually, so don't pull it in (unless the selection is empty).
  let endLine = selection.end.line;
  if (
    !selection.isEmpty &&
    selection.end.character === 0 &&
    endLine > startLine
  ) {
    endLine -= 1;
  }

  const start = new vscode.Position(startLine, 0);
  const end = document.lineAt(endLine).range.end;
  return new vscode.Range(start, end);
}
