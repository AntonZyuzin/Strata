# Strata / Gexogon — UX & Accessibility Checklist (for Qwen, Claude, Antigravity)

Compact execution rules automatically injected into Qwen exec runs.

## Layout & Visual Grammar
- All chrome spacing, borders, and bevels use `calc(k * var(--u))` and tokens from `packages/design-tokens` (never arbitrary px/hex).
- Fixed window widths in `ch` sized for the longest locale (RU & EN must produce identical frame rects — zero layout shift on locale switch).
- One fact once on screen: never repeat a title, icon meaning, or warning on two lines.
- No explanatory prose inside chrome: explanations go in `title`, every keyboard action (`Enter`) must also be clickable.
- Active/selected states must use one consistent style across controls (lime fill for selected segments; single focus ring — never two lime rings simultaneously).

## Keyboard, Focus & Accessibility (WCAG 4.1.2)
- Every modal dialog traps `Tab` inside (`keepTab`), sets initial focus predictably (`Cancel` for destructive dialogs), closes on `Esc`, and restores focus to its trigger (never drops focus to `body`).
- When a focused row/button disappears after an action, move focus to the next actionable control or the window's close button `×`.
- While a modal window/report is open, canvas keyboard shortcuts (`Tab`, arrows, `Del`) must NOT fire.
- Searchable listboxes (`CommandPalette`, `TabMenu`, `IconPalette`) MUST bind `role="combobox"`, `aria-expanded="true"`, `aria-controls`, and `aria-activedescendant` pointing to the current `role="option"` id (matching `ColorPalette.tsx`).
- Use `ControlOrMeta` for cross-platform shortcuts.

## i18n & Testing
- Every visible string goes through `@strata/i18n` in BOTH `ru` and `en` catalogs.
- E2E specs in `packages/ui/e2e` import `test` and `expect` from `./fixtures`, never directly from `@playwright/test`; use `test.use({ locale: 'ru-RU' })` for RU checks.
