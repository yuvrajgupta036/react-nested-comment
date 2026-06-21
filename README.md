# JSX Safe Commenting

A VS Code extension that makes **`Ctrl + /`** (toggle comment) **safe inside JSX/TSX**.
Commenting out a block that already contains JSX comments no longer produces invalid
syntax.

---

## The problem it fixes

JSX comments are written as `{/* ... */}`. Under the hood these are JavaScript block
comments, and **JavaScript does not allow nested block comments**. So when you select a
JSX block that already contains a `{/* ... */}` comment and press `Ctrl + /`, VS Code
wraps the whole thing in another `{/* ... */}`. The inner `*/` then terminates the outer
comment early, breaking the file.

**Before** (valid):

```jsx
<div>
  {/* <span>foo</span> */}
</div>
```

**Native `Ctrl + /`** (broken — the inner `*/` closes the outer comment too early):

```jsx
{/* <div>
  {/* <span>foo</span> */}
</div> */}
```

**With this extension:**

```jsx
{/* <div>
  {/~ <span>foo</span> ~/}
</div> */}
```

Toggle again and you get the **exact original** back.

---

## How it works

No AST, no Babel — just a token-level string transform:

| Action    | Transform inside the block      | Then                               |
|-----------|---------------------------------|------------------------------------|
| Comment   | `/*` → `/~` and `*/` → `~/`      | wrap the block in `{/* ... */}`    |
| Uncomment | strip the outer `{/* ... */}`   | `/~` → `/*` and `~/` → `*/`        |

Because the inner delimiters are neutralised before wrapping, the outer comment can never
be closed early. Uncommenting is the exact inverse, so the round-trip is byte-for-byte.

The selection is always **expanded to whole lines first**, so delimiters only ever land at
line boundaries — a partial selection through the middle of a tag can never corrupt the
file.

---

## Settings

| Setting                    | Default | Description                                                                                             |
|----------------------------|---------|---------------------------------------------------------------------------------------------------------|
| `jsxSafeComment.swapChar`  | `~`     | Single character used to build the placeholder delimiters (`/` + char and char + `/`). Cannot be `/` or `*`; invalid values fall back to `~`. |

> **Changing `swapChar` is safe.** Uncommenting restores placeholders made with **either** the
> current `swapChar` **or** the default `~`. So if you commented a block, then changed the
> setting, toggling it back still works — it won't leave stranded `/~ ~/` markers in your file.

---

## Keybinding

`Ctrl + /` (macOS `Cmd + /`) is overridden **only** inside `.jsx` / `.tsx` files. In every
other language, VS Code's default comment behaviour is untouched.

If you would rather keep native `Ctrl + /` everywhere and use a separate shortcut, change
the keybinding in `package.json` to e.g. `"key": "ctrl+alt+/"` (you can then drop the
language `when` scope). The command id is `jsxSafeComment.toggle`.

---

## Build, run, and debug (first-time extension authors)

This project was built and tested on **Linux** with Node 25 / npm 11. The commands are the
same on macOS; on Windows use a comparable shell.

### 1. Install dependencies

```bash
npm install
```

### 2. Compile

```bash
npm run compile      # one-off build
npm run watch        # rebuild on every save (handy while developing)
```

### 3. Launch the Extension Development Host (try it live)

1. Open this folder in VS Code (`code .`).
2. Press **F5**. A second VS Code window titled **[Extension Development Host]** opens with
   the extension loaded.
3. In that window, open a `.tsx` file, paste a JSX block that contains an inner comment:

   ```tsx
   <div>
     {/* <span>foo</span> */}
   </div>
   ```

4. Select the block and press **Ctrl + /**. It should become:

   ```tsx
   {/* <div>
     {/~ <span>foo</span> ~/}
   </div> */}
   ```

5. Press **Ctrl + /** again → it round-trips back to the original.

### 4. Run the tests

**Unit tests** (fast — pure transform logic, no editor needed):

```bash
npm test
```

This compiles the project and runs the Mocha tests for the pure transform
(`src/toggle.ts`). You should see `12 passing`.

**Integration test** (slower — launches a real VS Code and runs the actual `Ctrl + /`
command on a partial selection):

```bash
npm run test:integration
```

The first run downloads a VS Code build (~256 MB) into `.vscode-test/` (gitignored). It needs
a display; on a headless machine (SSH/CI) run it under a virtual display:

```bash
xvfb-run -a npm run test:integration
```

### 5. (Optional) Package a local `.vsix`

```bash
npm install -g @vscode/vsce
vsce package
```

This produces a `jsx-safe-commenting-0.0.1.vsix` you can install via
**Extensions ▸ … ▸ Install from VSIX**. Publishing to the Marketplace is **not** done here
and is out of scope.

---

## Known limitations (v1)

These are accepted tradeoffs of the no-parser approach. See the build spec §7.

- **Multi-level nesting.** Commenting an *already-commented* block a second time may not
  round-trip perfectly. v1 targets single-level toggling.
- **`/*` or `*/` inside string / template literals.** Because we do not parse the AST, a
  delimiter that appears inside a string (e.g. `<div data-x="a */ b" />`) could be swapped
  as a false positive. This is rare; a future version could add a lightweight tokenizer.
- **A literal `/~` or `~/` typed in your source** (extremely rare) may be converted to
  `/*` / `*/` on uncomment, because uncomment always also restores the default `~`
  placeholder set (see the note under *Settings*). Same accepted false-positive class as the
  string-literal case.
- **Non-JSX files are untouched.** The extension only changes behaviour for
  `javascriptreact` (`.jsx`) and `typescriptreact` (`.tsx`). Plain `.js`/`.ts`, CSS, HTML,
  etc. keep VS Code's native commenting.
- **Inline (mid-line) wrapping** of a single expression is intentionally out of scope;
  selections are expanded to whole lines.

---

## Project structure

```
.
├── package.json            # manifest: command, keybinding, swapChar config
├── tsconfig.json
├── src/
│   ├── extension.ts        # activate(): registers command, expands selection to whole lines
│   └── toggle.ts           # pure transform (comment / uncomment / detect) — unit-tested
└── src/test/
    ├── toggle.test.ts      # unit tests for the pure function
    └── integration/        # @vscode/test-electron: runs the real command in a real editor
        ├── runTest.ts      # launcher (downloads + boots VS Code)
        ├── index.ts        # Mocha runner loaded inside the extension host
        └── partialSelection.test.ts  # §5.4 partial-selection / line-expansion test
```

## License

MIT
