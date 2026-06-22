# Build Spec — "JSX Safe Commenting" VS Code Extension — v3 (Parser-as-Oracle)

> This document supersedes the v1/v2 spec's **approach and architecture** while keeping the
> same user-facing promise. It is vendored into the repo as the canonical record for v3.
> Where this document and the v1/v2 spec disagree, **this document wins for v3 work.**

---

## 1. One-line summary

Make `Ctrl + /` in `.jsx`/`.tsx` files **context-correct and corruption-proof**: plain JS lines
get `//`, JSX gets `{/* */}`, attribute lines get `//`, and commenting blocks that already
contain comments stays valid through **arbitrarily many** nesting levels with byte-exact
round-trips.

---

## 2. What changed from v1/v2 (read this first)

v1/v2 made one architectural bet that turns out to be wrong for real files:

- **v1/v2:** override `Ctrl + /` for the *entire* file and *always* emit `{/* */}`.
- **Consequence:** every non-JSX line — imports, hooks, `console.log`, function bodies,
  attribute lines — got wrapped in `{/* */}`, which is wrong (and sometimes invalid) for the
  majority of lines in a production component. The flat `/*`↔`/~` swap was also depth-blind, so
  uncommenting one level of a multiply-commented block restored *all* levels at once and
  recreated the exact nested-comment corruption the extension exists to prevent.

**Two constraints are now lifted/changed for v3:**

1. **A parser is allowed.** The "no AST / no Babel" rule from v1/v2 §4 is **removed**.
2. **The extension no longer replaces commenting wholesale.** It becomes *context-aware*.

**New core idea — parser-as-oracle:**

- Parse the **whole document** (not the selection) with `@babel/parser`. The selection is a
  fragment and would throw; the document is complete and parseable, with `errorRecovery` for
  mid-edit states.
- Ask the AST *what kind of position* the selection is in, and *where the nearest complete node
  boundaries are*.
- The AST decides **what** to do and **where**. Plain, surgical **string edits at AST-derived
  offsets** do the actual editing. **The AST never prints code back** — that would reformat the
  file. Formatting preservation is a hard requirement.

---

## 3. Goals & non-negotiables

- **Context-correct comment syntax** chosen from the AST, not from a wholesale override.
- **True multi-level round-trip**: comment → comment → … → uncomment → uncomment … returns to
  byte-exact original at every level.
- **Formatting preserved exactly.** No reflow, no reindent, no AST pretty-print. Surgical edits
  only.
- **Never corrupt.** When the oracle cannot decide (unparseable document, unknown context),
  delegate to native commenting rather than guessing.
- **Muscle memory preserved.** Still bound to `Ctrl + /` (`Cmd + /`), scoped to JSX/TSX only.

---

## 4. Architecture overview

```
src/extension.ts   thin VS Code glue: registers command, reads config, gets doc + selections,
                   calls the oracle, applies edits bottom-to-top, owns the parse-failure fallback
src/oracle.ts      Babel-backed context oracle (the brain). NO edits here — pure analysis.
                   classify(documentText, languageId, range) -> EditUnit[]
src/toggle.ts      pure transforms (the hands). NO vscode import, NO babel import:
                     - neutralize(text, protectedRanges, swapChar)  // push one depth level
                     - restore(text, swapChar)                      // pop one depth level
                     - wrapJsx / unwrapJsx
                     - toggleLineComment(lines)                     // the // path
src/test/oracle.test.ts        unit: context classification on fixture documents
src/test/toggle.test.ts        unit: depth round-trip, the §10.2 sequence, protected-range skip
src/test/integration/          @vscode/test-electron: real editor, the §10 scenarios end to end
```

Separation of concerns is deliberate: **oracle = decisions, toggle = bytes.** Only the oracle
imports Babel; only `extension.ts` imports `vscode`; `toggle.ts` stays pure and exhaustively
unit-testable.

---

## 5. The context oracle (`src/oracle.ts`)

### 5.1 Parse

- `@babel/parser`, `parse(documentText, { sourceType: 'module', errorRecovery: true, plugins })`.
- `plugins`: `['jsx', 'typescript']` for `.tsx`; `['jsx']` (+ `'flow'` only if needed) for `.jsx`.
- Parse **on command invocation only**, never on keystroke. Cache the AST keyed by
  `document.version` so multiple selections in one invocation parse once. A few-thousand-line
  file parses in single-digit milliseconds — acceptable for a keypress.

### 5.2 Classify

For the (line-aligned, then node-expanded — see §8) target range, walk the AST and return one of:

| Context           | Meaning                                                        | Comment syntax |
|-------------------|---------------------------------------------------------------|----------------|
| `js-statement`    | imports, statements, function bodies, hooks, anything in JS    | `//`           |
| `jsx-child`       | a JSX element / expression in children position                | `{/* */}`      |
| `jsx-attribute`   | one or more attributes on their own line(s) in an opening tag  | `//`           |
| `unknown`         | classification failed or ambiguous                             | delegate native|

`{/* */}` in JSX is parsed as a `JSXExpressionContainer` wrapping a `JSXEmptyExpression` carrying
the comment — that node's presence is how we detect an existing JSX comment (direction =
uncomment) and read its exact boundaries.

### 5.3 Protected ranges

Within a range about to be commented, the oracle returns the sub-ranges of **string literals,
template literals, and regex literals**. The transform must **not** swap delimiters inside these
(prevents the v2 false-positive class, including a literal `/~/` regex being mangled by the
tilde-run swap).

### 5.4 Output — `EditUnit[]`

The oracle returns an array (one per context region — see §8.2 for mixed selections):

```ts
type EditUnit = {
  range: { start: number; end: number };   // absolute offsets, node-aligned
  context: 'js-statement' | 'jsx-child' | 'jsx-attribute' | 'unknown';
  direction: 'comment' | 'uncomment';
  protectedRanges: Array<{ start: number; end: number }>; // empty for uncomment, see §13
};
```

---

## 6. Comment styles per context

- **`js-statement` / `jsx-attribute` → `//`.** Line comments cannot nest-corrupt, so no
  neutralization is needed. The extension toggles `// ` itself (add at the block's minimum
  indent column on each non-blank line; strip on the inverse) so output is **identical to
  native** whether the selection is pure or part of a mixed selection. (True native delegation is
  reserved for the parse-failure fallback only — see §9.)
- **`jsx-child` → `{/* */}` with depth-encoded neutralization** (§7). This is the only path that
  carries the nesting machinery.

---

## 7. Depth-encoded neutralization (true multi-level round-trip)

### 7.1 Representation

A comment delimiter is `/` + a *marker*:

| Depth        | Open  | Close | Marker          |
|--------------|-------|-------|-----------------|
| 0 (real)     | `/*`  | `*/`  | `*`             |
| 1            | `/~`  | `~/`  | `~`             |
| 2            | `/~~` | `~~/` | `~~`            |
| d            | `/`+`~`×d | `~`×d+`/` | `~`×d     |

**Depth = number of swap chars. The `*` is the depth-0 marker.** `swapChar` defaults to `~` and is
configurable (single character, not `/` or `*`).

### 7.2 Push one level (commenting)

Within each non-protected code span of the target range, replace every delimiter's marker:

- open  `/(\*|~+)`  → `*` becomes `~`; `~+` gains one `~`
- close `(\*|~+)/`  → `*` becomes `~`; `~+` gains one `~`

Single left-to-right regex pass (no double application). Then wrap the whole (transformed) range:
insert `{/* ` after the first line's leading whitespace, append ` */}` after the last line's
content. Indentation is otherwise untouched.

### 7.3 Pop one level (uncommenting)

Strip the outer `{/*`(+space) and (space+)`*/}`, then within the range:

- open  `/(~+)` → one `~` becomes `*` (back to real); `~`×k (k>1) loses one `~`
- close `(~+)/` → symmetric

### 7.4 Why this fixes the v2 multi-level failure (worked trace)

Take the failing v2 sequence (the whatsapp routes commented, then the middle block, then the
outer block, then uncomment):

1. Comment middle block → whatsapp `/*` → `/~` (depth 1).
2. Comment outer block → middle `/*` → `/~`, whatsapp `/~` → `/~~` (depth 2).
3. **Uncomment outer block (−1 level)** → middle `/~` → `/*` (real again), whatsapp `/~~` → `/~`
   (**still neutralized**).

Step 3 is exactly where the flat v2 swap corrupted: it popped whatsapp all the way to `/*`,
producing real nested `{/* … {/* … */} … */}`. Depth-encoding pops exactly one level, so the
inner comment stays neutralized and the file stays valid. Round-trip continues to be exact on
the next uncomment.

---

## 8. Selection handling

### 8.1 Node-boundary expansion (replaces v1 whole-line expansion)

The selection is expanded to the **smallest set of complete AST nodes** covering it. This is
strictly better than v1's column-0/end-of-line expansion: delimiters land on real node
boundaries, so the §5.4-style partial-selection breakage (`<ma{/* in>`) is impossible by
construction. An empty selection targets the node under the cursor.

### 8.2 Mixed selections — per-node resolution

If a selection spans multiple contexts (e.g. an `import` line down into the JSX `return`), the
oracle splits it at context boundaries and emits **one `EditUnit` per region**, each classified
independently. Each region is commented in **its own** correct style — some `//`, some `{/* */}`
— in a single user action.

### 8.3 Offset-stable application

The handler applies all `EditUnit`s **from the last offset to the first** (bottom-to-top) within
one `editor.edit(...)`, so earlier edits never shift the offsets of later ones.

### 8.4 Direction

Direction comes from the AST, not string-sniffing: a target that *is* an existing JSX comment
node (or sits inside the outer comment of an already-commented region) → `uncomment` (pop one
level); otherwise → `comment` (push one level). For `//` contexts, direction is standard
line-comment toggle (all targeted non-blank lines already `//` → strip; else add).

---

## 9. Parse failure & fallback (never guess)

- `errorRecovery: true` prevents throws in almost all mid-edit states.
- If the document still cannot be parsed, **or** a unit classifies as `unknown`, the handler
  **delegates that action to native** `editor.action.commentLine` and stops. Predictable, never
  corrupts.
- **Honest consequence:** while a file is unparseable, JSX nesting safety is temporarily *not*
  guaranteed for that keystroke (you get native behavior, which is the original bug). This is the
  accepted price of "never guess." Full safety returns the moment the file parses again.
- Fallback is **silent** (optional debug log). No notifications, no nagging.

---

## 10. Worked examples (acceptance criteria)

### 10.1 `jsx-child`, single inner comment → one swap, round-trips

**Before**

```jsx
<Route element={<ProtectedRoute permission={"templates"} />}>
  <Route path="templates">
    {/* <Route path="whatsapp-template" element={<WhatsappTemplate />} /> */}
  </Route>
</Route>
```

**After commenting the whole block** (exactly **one** inner pair is neutralized; nothing else):

```jsx
{/* <Route element={<ProtectedRoute permission={"templates"} />}>
  <Route path="templates">
    {/~ <Route path="whatsapp-template" element={<WhatsappTemplate />} /> ~/}
  </Route>
</Route> */}
```

Uncomment returns the **byte-exact** Before. (Note: v1/v2's output here showed a spurious second
`{/~`; v3 must produce exactly one.)

### 10.2 Multi-level round-trip (the v2 failure)

The §7.4 sequence must round-trip exactly at every level. Specifically: comment inner → comment
outer → uncomment outer must yield the "inner still commented" state, **not** nested real
`{/* … {/* … */} … */}`.

### 10.3 `jsx-attribute` → `//` (Test 3)

**Before** (cursor on the attribute line)

```jsx
<Route
  path="whatsapp-template"
  element={<WhatsappTemplate />}
/>
```

**After** — `//`, *not* `{/* */}`:

```jsx
<Route
  // path="whatsapp-template"
  element={<WhatsappTemplate />}
/>
```

### 10.4 Non-JSX code → `//` (Test 4)

Imports, `console.log`, function bodies must comment as `//`:

```jsx
// import AccountDetailTemp from "./components/pages/admin/AccountDetailTemp";
...
function ErrorFallback({ error, resetErrorBoundary }) {
  // console.error("App Error:", error);
```

An already-`//`-commented line toggles back to uncommented — never `{/* // import … */}`.

### 10.5 Mixed selection → per-node styles

Selecting from an `import` (JS) down into the JSX `return` comments the import region as `//` and
the JSX region as `{/* */}`, in one action.

### 10.6 Partial selection → node-boundary expansion

A selection cutting mid-tag (`<main>` … `</ma`) expands to whole nodes; delimiters never land
mid-token. Result is always valid.

---

## 11. VS Code implementation details

### 11.1 `package.json` → `contributes`
- **Command:** `jsxSafeComment.toggle`, title `JSX Safe: Toggle Comment`.
- **Keybinding:** `ctrl+/` and `cmd+/` → `jsxSafeComment.toggle`, `when` clause limited to
  `editorTextFocus && (editorLangId == javascriptreact || editorLangId == typescriptreact)`.
  Native commenting in every other language stays untouched.
- **Configuration:** `jsxSafeComment.swapChar` — string, default `"~"`, validated as a single
  character that is not `/` or `*`; invalid values fall back to `~`.
- **Activation:** `onLanguage:javascriptreact`, `onLanguage:typescriptreact`.

### 11.2 Dependencies & bundling
- `@babel/parser` (parse), `@babel/traverse` (walk) — or a hand-rolled walk to keep the bundle
  small. No `@babel/generator`/`recast`: **we never print.**
- Bundle with esbuild/webpack so the parser ships with the extension.

### 11.3 swapChar robustness
- On uncomment, recognize tilde-runs of **both** the current `swapChar` **and** the default `~`
  (carries v2's anti-stranding behavior forward). Custom→different-custom drift remains
  unrecoverable (no record of the original char) — documented in §13.

---

## 12. Testing requirements

- **`oracle.test.ts` (unit):** classification of `js-statement`, `jsx-child`, `jsx-attribute`,
  `unknown` against fixture documents; protected-range extraction (string/template/regex);
  node-boundary expansion; mixed-selection split.
- **`toggle.test.ts` (unit):** push/pop depth round-trip to depth ≥ 3; the §10.2 sequence;
  protected-range skipping (including a `/~/` regex literal left untouched); `//` toggle add/strip
  including blank-line handling; custom swapChar.
- **Integration (`@vscode/test-electron`):** real editor runs of §10.1–10.6, asserting exact
  buffer contents, including the mixed selection and the parse-failure fallback path.

---

## 13. Residual limitations (accepted, documented)

- **`~`-runs inside string/template literals of already-commented code.** On *uncomment* the
  whole region is one comment node, so the AST gives no inner protected ranges; a literal `/~`
  or `~/` that was itself inside a commented-out string could be misread. Extremely rare; same
  false-positive class as before.
- **swapChar custom→different-custom drift.** Comment with one custom char, switch to another,
  and old placeholders can't be recovered. The common path (default `~`, or `~`→custom) is
  handled via §11.3.
- **Unparseable document.** Temporary native behavior per §9.
- **Pathological tag-splitting selections** are resolved by expanding to safe node boundaries;
  genuinely ambiguous cases fall back to native.

---

## 14. Out of scope (v3)

- Languages other than `javascriptreact` / `typescriptreact`.
- Reflowing or reformatting code (we only insert/remove comment delimiters).
- A standalone formatter or linter integration.

---

## 15. Stretch / later

- Command-palette and status-bar alternative triggers (carry over if not already landed in v2).
- A "comment as `/* */` (no braces) between inline attributes on a single line" mode, for
  `<Foo a /* x */ b />` style — currently attribute commenting operates per whole line.
- Marketplace positioning vs `philsinatra.nested-comments` (differentiation: context-awareness +
  true multi-level round-trip + parser-backed safety).
