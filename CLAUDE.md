# CLAUDE.md

Guidance for Claude Code when working in this repository. Read this first.

## What this project is

**JSX Safe Commenting** — a VS Code extension that overrides `Ctrl + /` (toggle comment)
**inside `.jsx`/`.tsx` only** so that commenting a block which already contains JSX/JS block
comments stays syntactically valid.

The problem: JSX comments `{/* ... */}` are JavaScript block comments, and JS block comments
**cannot nest**. Native `Ctrl + /` wraps a block containing `*/` in another `{/* ... */}`, and
the inner `*/` closes the outer comment early, corrupting the file. This extension fixes that.

The original build brief is `JSX_Safe_Commenting_SPEC.md` (provided to the author; treat it as
the source of truth for intended behavior). v1 is complete and verified.

## The core technique (do NOT change without good reason)

**No AST / no Babel.** The transform is a token-level string operation. The selection is almost
always an incomplete code fragment, which AST parsers choke on. This was a deliberate, decided
constraint — do not reintroduce a parser unless explicitly asked.

| Action    | Transform inside the block    | Then                            |
|-----------|-------------------------------|---------------------------------|
| Comment   | `/*` → `/~` and `*/` → `~/`    | wrap the block in `{/* ... */}` |
| Uncomment | strip outer `{/* ... */}`     | `/~` → `/*` and `~/` → `*/`     |

`~` is the default swap char and is configurable. Neutralising inner delimiters before wrapping
is what makes the outer comment impossible to close early. Uncomment is the exact inverse →
byte-for-byte round-trip.

**Uncomment tolerates a swapChar change (v2).** `uncomment()` restores placeholders made with
EITHER the current `swapChar` OR the default `~`. Without this, a block commented under `~` and
then uncommented after the setting changed (e.g. to `#`) would strand `/~ ~/` as invalid JSX.
See `DEFAULT_SWAP_CHAR` and the `pairs` loop in `toggle.ts`.

**Whole-line expansion is mandatory.** Before inserting any delimiter, the selection is expanded
to whole lines so delimiters only ever land at line boundaries. This prevents partial-selection
corruption like `<ma{/* in>` (spec §5.4). This logic lives in the handler, not the transform.

## Architecture

```
src/extension.ts      activate(); registers the command; expands selection to whole lines;
                      reads swapChar config; applies edits. THIN — VS Code glue only.
src/toggle.ts         PURE transform: toggleJsxComment(text, swapChar) + normalizeSwapChar().
                      No VS Code imports. This is where the comment/uncomment logic lives.
src/test/toggle.test.ts  Mocha unit tests for the pure function (currently 12, all passing).
src/test/integration/    @vscode/test-electron suite (runTest.ts launcher, index.ts Mocha
                         runner, partialSelection.test.ts). Drives the REAL command in a
                         real editor — covers the handler's line expansion (§5.4).
examples/sample.tsx   Manual-test scratch file for the F5 Extension Development Host.
.vscode/launch.json   "Run Extension" config so F5 launches the dev host.
.vscode/tasks.json    Default build task (npm: watch) used as F5's preLaunchTask.
```

**Key design rule:** keep `toggle.ts` pure and free of the `vscode` module so it stays unit-
testable. Anything needing the editor API (ranges, selections, config) goes in `extension.ts`.

### Public functions in `toggle.ts`
- `toggleJsxComment(text: string, swapChar = "~"): string` — detects direction (already
  commented if the trimmed text starts with `{/*` and ends with `*/}`) and applies it.
- `normalizeSwapChar(swapChar): string` — must be a single char, not `/` or `*`; else falls
  back to `~`.

### Manifest contributions (`package.json`)
- Command: `jsxSafeComment.toggle` (title "JSX Safe: Toggle Comment").
- Keybinding: `ctrl+/` / mac `cmd+/`, scoped via `when` to `javascriptreact` || `typescriptreact`
  only — native commenting in every other language is untouched. Do not widen this scope.
- Config: `jsxSafeComment.swapChar` (string, default `~`).
- Activation: `onLanguage:javascriptreact`, `onLanguage:typescriptreact`.

## Commands

```bash
npm install            # deps (dev-only; nothing ships at runtime except compiled JS)
npm run compile        # tsc one-off  -> out/
npm run watch          # tsc watch (used by F5)
npm test               # FAST unit tests: mocha on out/test/*.test.js (top-level ONLY)
npm run test:integration  # SLOW: downloads + launches real VS Code, runs the integration suite
```

**Unit vs integration split (important):** the unit `test` glob is `out/test/*.test.js`
(single `*`, top-level only) so it never picks up `out/test/integration/**`. Integration
tests `import "vscode"`, which only resolves inside the extension host — running them under
plain mocha would fail with `Cannot find module 'vscode'`. They have their own launcher
(`runTest.js`) and glob is intentionally avoided in `index.ts` (uses `fs.readdirSync`).

**Integration-test gotchas (Linux):**
- Needs a display. Headless/SSH/CI: `xvfb-run -a npm run test:integration`.
- First run downloads ~256 MB of VS Code into `.vscode-test/` (gitignored).
- If launched from an **Electron-based host** (this harness sets `ELECTRON_RUN_AS_NODE=1`),
  the spawned `code` would boot as Node and reject its flags ("bad option: --no-sandbox").
  `runTest.ts` defensively `delete`s that env var before launching — keep that line.

VS Code runs the **compiled** JS in `out/` (manifest `main` → `./out/extension.js`), not the
TypeScript source. Always compile before running/testing.

### Verifying changes
1. `npm test` must stay green (it's the fast feedback loop for transform logic).
2. `npm run test:integration` exercises the real command/handler in a launched VS Code (slower;
   needs a display + the one-time VS Code download). Run it when changing `extension.ts` or the
   command wiring.
3. Live check via **F5** (Extension Development Host) is a GUI action only the user can do; Claude
   cannot press F5. For changes needing live confirmation, add/adjust a test, then ask the user to
   F5-check using `examples/sample.tsx`.

## Gotchas (learned the hard way)

- **Never use `/* */` block comments in source that contain `*/` or `/*` in their text** (e.g.
  JSDoc describing the delimiters). The inner `*/` closes the comment early — the exact bug this
  extension fixes, but in our own code. Use `//` line comments for any such explanation. See the
  comment swap constants in `toggle.ts`.
- The swap uses `.split(x).join(y)` (literal replace), not regex, so an unusual `swapChar` can't
  cause regex-escaping issues.
- `expandToFullLines` intentionally does NOT pull in a trailing line when the selection ends at
  column 0 of that line (avoids commenting an extra unintended line). Empty selection → current
  line.

## Known limitations (accepted for v1 — see spec §7)

- **Multi-level nesting:** commenting an already-commented block a second time may not round-trip
  perfectly. v1 targets single-level toggling.
- **`/*` or `*/` inside string/template literals** (e.g. `<div data-x="a */ b" />`) can be swapped
  as false positives, since there's no parser. Rare; accepted risk.
- **A literal `/~` or `~/` typed in source** (extremely rare) can be converted to `/*`/`*/` on
  uncomment, because v2's uncomment always also restores the default `~` placeholder set. Same
  accepted false-positive class as the string-literal case.
- Non-JSX files are deliberately untouched.
- Inline mid-line wrapping of a single expression is out of scope (selections expand to whole lines).

## v2 roadmap (stretch goals, none started — spec §12)

In rough order of value:
1. ~~`@vscode/test-electron` integration test that drives the real command in an editor.~~
   **DONE (v2)** — see `src/test/integration/` and `npm run test:integration`.
2. Handle multi-level nesting cleanly (round-trip through repeated commenting).
3. A lightweight tokenizer to avoid the string/template-literal false-positive limitation (without
   pulling in a full AST parser).
4. Status-bar / command-palette alternative trigger.

## Working norms for this repo

- **The user manages their own git commits** (on the `v1` branch, committing per step). Do NOT
  offer to commit or branch unless explicitly asked.
- The user is **new to VS Code extension development** and prefers a step-by-step, teach-as-you-go
  style: explain non-obvious decisions in plain English, verify after each step, and prefer clear
  runnable code over cleverness.

## Environment (as built)

Linux / bash · Node 25 · npm 11 · VS Code 1.125 · `engines.vscode: ^1.85.0` · TypeScript 5,
Mocha for tests. CommonJS output, `strict: true`.
