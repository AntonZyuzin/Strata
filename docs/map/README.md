# Карта кода Strata / Gexogon (индекс для ИИ-агентов)

Компактный машинно-проверяемый индекс (`pnpm map:lint`), общий для Claude Code, Antigravity, Codex и Qwen.
Полная спецификация и архитектура — в [`../README.md`](../README.md), [`../05-domain-model.md`](../05-domain-model.md) и [`../15-architecture.md`](../15-architecture.md).

## Карточки областей

- [Ядро, хранилище, CLI и корпус форматов](areas/core.md)
- [Сервер, сетевая синхронизация, права и клиент устройства](areas/network.md)
- [2D-холст Pixi, 3D-вид «Стан» и раскладки](areas/canvas-3d.md)
- [UI, доска, редактор заметок, списки, гекон и дизайн-система](areas/editors-ui.md)
- [Чек-лист UX и доступности](ux-checklist.md)

## Области

| Область | Точки входа | Риск |
|---|---|---|
| Доменная модель (Rust, без IO) | `crates/strata-model/src/lib.rs` | высокий |
| Ядро (Loro, SQLite, бэкапы, импорт, журнал) | `crates/strata-core/src/workspace.rs`, `crates/strata-core/src/api.rs` | высокий |
| WASM-ядро для браузера | `crates/strata-core-wasm/src/lib.rs` | высокий |
| CLI (`doctor`, `backup`, `serve`, `health`) | `crates/strata-cli/src/main.rs` | средний |
| Раскладки сети (`L`, Rust + WASM + воркер) | `crates/strata-layout/src/lib.rs`, `crates/strata-layout-wasm/src/lib.rs`, `packages/layout/src/net-worker.ts` | средний |
| Markdown / Поиск (Rust + WASM + воркер) | `crates/strata-markdown/src/lib.rs`, `crates/strata-search/src/lib.rs`, `crates/strata-search-wasm/src/lib.rs`, `packages/search/src/index.ts` | средний |
| Свой сервер: права, комментарии, живая линия | `crates/strata-server/src/lib.rs`, `crates/strata-server/src/roles.rs`, `crates/strata-server/src/space.rs` | высокий |
| Серверы на устройстве | `crates/strata-client/src/lib.rs`, `packages/backend/src/connection.ts`, `packages/ui/src/server/ServerShell.tsx` | высокий |
| Десктоп Tauri 2 | `crates/strata-desktop/src/lib.rs` | высокий |
| Синхронизация и бэкенд-клиент | `packages/backend/src/sync.ts`, `packages/backend/src/browser.ts` | высокий |
| UI (React 19 + Vite, панели, окна, e2e) | `packages/ui/src/Shell.tsx`, `packages/ui/src/workspace/WorkspaceScreen.tsx` | средний |
| 2D-холст Pixi (вне React, шейдеры) | `packages/canvas/src/editor.ts`, `packages/canvas/src/view.ts`, `packages/canvas/src/looks.ts` | высокий |
| 3D-вид «Стан» (three.js) | `packages/view3d/src/shelfview.ts`, на экране — `packages/ui/src/workspace/space3d/space3d.ts` | средний |
| Редактор заметок / Доска / Список / Компаньон | `packages/editor/src/editor.ts`, `packages/board/src/binding.ts`, `packages/checklist/src/checklist.ts`, `packages/gecko/src/geckoEngine.ts` | средний |
| Дизайн-токены и локализация RU + EN | `packages/design-tokens/src/index.ts`, `packages/i18n/src/index.ts` | низкий |
| Бенчмарки и корпус форматов (NFR-78) | `packages/bench`, `corpus/README.md` | средний |

## Граф кода (`ai-graph` поверх `codebase-memory-mcp`)

```bash
~/.local/bin/ai-graph outline packages/backend/src/sync.ts
~/.local/bin/ai-graph callers CoreSync --depth 1
~/.local/bin/ai-graph search '^resolve_path$'
~/.local/bin/ai-graph snippet '<qualified_name>'
```

**Ограничения графа:** граница WASM (`crates/*-wasm` ↔ `packages/*/pkg`) и Tauri `invoke()` графом не связываются — используй `rg`.

## Главные ловушки Strata

- Перед `pnpm typecheck` после правок `crates/*-wasm` обязателен `pnpm wasm` (генерирует `pkg/`).
- На macOS для сборки `strata-core-wasm` нужен `AR_wasm32_unknown_unknown` = `llvm-ar` (`rustup component add llvm-tools`).
- Все e2e-спеки берут `test` и `expect` из `packages/ui/e2e/fixtures.ts`, не из `@playwright/test`.
- Записи в `corpus/` неизменяемы (NFR-78); видимые строки UI — только через `@strata/i18n` (RU + EN).
- Гейты одной командой: `pnpm check:gates` (`-- --base HEAD --plan <02-PLAN.md> --mutate`).
