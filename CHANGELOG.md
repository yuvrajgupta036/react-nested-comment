# Changelog

All notable changes to the **JSX Safe Commenting** extension are documented here.

## [0.0.1] - 2026-06-21

Initial release.

### Added
- `Ctrl + /` (macOS `Cmd + /`) override scoped to `.jsx` / `.tsx` that toggles comments
  without breaking nested JSX/JS block comments.
- Token-level swap transform (`/*` ↔ `/~`, `*/` ↔ `~/`) — no AST / no Babel.
- Whole-line selection expansion so delimiters never land mid-token (prevents
  partial-selection corruption).
- Configurable `jsxSafeComment.swapChar` setting (default `~`).
- Unit tests for the pure transform (`src/toggle.ts`).

### Known limitations
- Multi-level nesting may not round-trip perfectly.
- `/*` or `*/` inside string/template literals can be swapped as false positives.
- Non-JSX files are intentionally untouched.
