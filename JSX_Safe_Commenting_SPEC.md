# Build Spec — "JSX Safe Commenting" VS Code Extension

> This document is the build brief for the extension. It is vendored into the repo as the
> canonical record of intended behaviour. v1 implemented §1–§11; v2 adds the addenda in
> §14.

---

## 1. One-line summary

A VS Code extension that makes `Ctrl + /` (toggle comment) **safe inside JSX/TSX**, so that
commenting out a block that already contains JSX comments does not produce invalid syntax.

---

## 2. The problem

JSX comments are written as `{/* ... */}`. Under the hood these are JavaScript block
comments, and **JavaScript does not allow nested block comments**. So when you select a JSX
block that already contains a `{/* ... */}` comment and press `Ctrl + /`, VS Code wraps the
whole selection in another `{/* ... */}`. The inner `*/` then terminates the outer comment
early, breaking the syntax and the render.

**Before** (valid):

```jsx
<div>
  {/* <span>foo</span> */}
</div>
```

**After pressing `Ctrl + /`** (broken — the inner `*/` closes the outer comment too early):

```jsx
{/* <div>
  {/* <span>foo</span> */}
</div> */}
```

This is a long-standing, unresolved limitation in VS Code core. The goal of this extension is
to fix it for `.jsx` and `.tsx` files.

---

## 3. Goal

Replace the comment-toggle behaviour for JSX/TSX so that:

- Commenting a block that contains inner comments stays **syntactically valid**.
- Uncommenting restores the **exact original** (round-trip safe).
- Indentation and readability are preserved.
- The behaviour is predictable and bound to the user's existing muscle memory (`Ctrl + /`).

---

## 4. The approach (no AST / no Babel)

**Do NOT use `@babel/parser`, `acorn-jsx`, or any AST parser.** Reasons:

- The extension operates on the user's **text selection**, which is almost always an
  incomplete code fragment. AST parsers expect complete, parseable input and will throw on
  fragments, making the feature unreliable.
- The transformation needed is a **token-level string operation**, not a semantic one.
- A proven prior-art extension (`philsinatra.nested-comments`) solves this with simple string
  swaps and no parser.

**The core technique:** when wrapping a block in an outer `{/* ... */}`, neutralise every
comment delimiter inside the block by swapping a character, then restore it on uncomment.

| Action      | Transform inside the block        | Then                              |
|-------------|-----------------------------------|-----------------------------------|
| Comment     | `/*` → `/~`  and  `*/` → `~/`      | wrap whole block in `{/* ... */}` |
| Uncomment   | strip outer `{/*` … `*/}`          | `/~` → `/*`  and  `~/` → `*/`      |

The swap character (`~` by default) MUST be configurable (see §8). Swapping `/*` and `*/`
uniformly (rather than only the braced `{/* */}` form) is deliberate: it also protects plain
JS block comments that can appear inside JSX expression braces, e.g. `{fn(/* note */)}`.

---

## 5. Exact behaviour & worked examples

### 5.1 Commenting

**Input (selection):**

```jsx
<div>
  {/* <span>foo</span> */}
</div>
```

**Output:**

```jsx
{/* <div>
  {/~ <span>foo</span> ~/}
</div> */}
```

### 5.2 Uncommenting (toggle again on the same selection)

**Input (selection):**

```jsx
{/* <div>
  {/~ <span>foo</span> ~/}
</div> */}
```

**Output (identical to the original):**

```jsx
<div>
  {/* <span>foo</span> */}
</div>
```

### 5.3 Plain block comment inside JSX braces (must also be safe)

**Input:**

```jsx
<Button onClick={() => save(/* TODO: validate */ data)} />
```

**After commenting:**

```jsx
{/* <Button onClick={() => save(/~ TODO: validate ~/ data)} /> */}
```

### 5.4 Partial selection MUST NOT break the file (critical)

If the user's selection cuts through the middle of a tag (e.g. they selected from `<main>`
down to `</ma`, missing the trailing `in>`), the extension MUST NOT insert delimiters at those
raw character positions. Naive wrapping produces broken output (do **not** do this):

```jsx
<ma{/* in>
  {/~ <header></header> ~/}
</main> */}
```

Instead, the selection is first **expanded to whole lines** (see §6), so the delimiters always
land at line boundaries and the result is valid:

```jsx
{/* <main>
  {/~ <header></header> ~/}
</main> */}
```

---

## 6. Selection handling & toggle direction

### 6.1 Normalise the selection to whole lines (FIRST, before anything else)

This step prevents the partial-selection breakage in §5.4.

1. If the selection is **empty**, target the **current line**.
2. If the selection is **non-empty**, **expand it to full lines**: move the start to the
   beginning of its line (column 0) and the end to the end of its last line.
3. Only operate on this line-aligned range. Delimiters are never inserted mid-line / mid-token.

(Inline, mid-line wrapping of a single expression is intentionally out of scope for v1 — see §7.)

### 6.2 Decide direction (comment vs uncomment)

The same keystroke does both, so on the line-aligned text:

1. Take the text and `trim()` it.
2. If the trimmed text **starts with `{/*` and ends with `*/}`** → **uncomment**.
3. Otherwise → **comment**.

Apply the swaps from §4 for the chosen direction. Preserve the original indentation of each
line; only the trimmed core is inspected for the start/end check, while the actual edit keeps
the block's leading/trailing whitespace intact.

---

## 7. Scope

### In scope (v1)
- `.jsx` and `.tsx` files (language IDs `javascriptreact` and `typescriptreact`).
- Single-level toggle: comment a block, uncomment it back.
- Multi-line and single-line selections.
- No-selection case: operate on the **current line**.
- Configurable swap character.

### Out of scope (v1) — documented as known limitations in the README
- **Multi-level nesting** (commenting an already-commented block a second time). v1 may
  produce imperfect round-trips here.
- **`/*` or `*/` inside string/template literals** (e.g. `<div data-x="a */ b" />`). Because we
  do not parse the AST, these could be swapped as false positives. Accepted risk for v1.
- Non-JSX files. The extension must not alter behaviour for plain `.js`/`.ts`, CSS, HTML, etc.

---

## 8. VS Code implementation details

### 8.1 `package.json` → `contributes`
- **Command:** `jsxSafeComment.toggle`, title `JSX Safe: Toggle Comment`.
- **Keybinding:** bind `ctrl+/` (and `cmd+/` on mac) to `jsxSafeComment.toggle`, scoped with a
  `when` clause so it ONLY overrides inside JSX/TSX. (See §8 note on the `ctrl+alt+/`
  alternative.)
- **Configuration:** `jsxSafeComment.swapChar` (string, default `"~"`), validated as a single,
  non-`/`, non-`*` character; fall back to `~` if invalid.
- **Activation:** `onLanguage:javascriptreact`, `onLanguage:typescriptreact`.

### 8.2 The command handler (`src/extension.ts`)
- Get the active `TextEditor`; if none, return.
- For each selection: normalise the range to whole lines (§6.1), read the line-aligned text,
  run the detect → transform logic, apply via `editor.edit(...replace(range, newText))`.
- Keep the transform logic in a **separate, pure function** (`src/toggle.ts` exporting
  `toggleJsxComment(text, swapChar): string`) so it can be unit-tested without the VS Code API.

### 8.3 File structure
```
src/extension.ts        # activate(), registers command + reads config + line expansion
src/toggle.ts           # pure transform (comment/uncomment/detect)
src/test/toggle.test.ts # unit tests for the pure function
```

---

## 9. Testing requirements

Unit tests for the pure transform cover: §5.1 commenting, §5.2 round-trip, stable
comment→uncomment→comment, §5.3 plain block comment in braces, no-inner-comment wrap/unwrap,
custom swapChar, single-line, already-commented detection, and the §5.4 line-aligned wrap.

---

## 10–13.

Build/run/debug instructions, deliverables, and stretch goals are tracked in `README.md` and
`CLAUDE.md`.

---

## 14. v2 addenda

### 14.1 Uncomment is robust to a swapChar change (§6.2 refinement)

**Problem:** the v1 `uncomment` restored placeholders using only the *current* `swapChar`. If a
block was commented while `swapChar` was the default `~` (producing `/~ ~/`) and the user later
changed the setting (e.g. to `#`), uncommenting would fail to restore the old `/~ ~/` and leave
them **stranded as invalid JSX**.

**Behaviour (v2):** on uncomment, restore placeholders produced with **either** the current
`swapChar` **or** the default `~`. Because `~` is the default, this catches virtually every
stranded-placeholder case. The restoration order is safe: restoring a pair yields real `/* */`,
which contains neither `/~` nor `~/`, so a later pass cannot re-touch earlier output.

**Residual limitation:** a literal `/~` or `~/` typed in source (extremely rare) could be
converted to `/*`/`*/` on uncomment. This is the same accepted class of false-positive as the
string/template-literal case in §7.

### 14.2 Integration test (was stretch goal §12)

An `@vscode/test-electron` integration test opens a real `.tsx` editor, runs the actual
`jsxSafeComment.toggle` command on a **partial** selection, and asserts the handler's whole-line
expansion (§5.4) — the code path the pure-function unit tests cannot reach. It lives under
`src/test/integration/` and runs via `npm run test:integration` (separate from the fast unit
`npm test`).
