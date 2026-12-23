# Карта кода Strata / Gexogon (индекс для ИИ-агентов)

Компактный машинно-проверяемый индекс (`pnpm map:lint`), общий для Claude Code, Antigravity, Codex и Qwen.
Полная спецификация и архитектура — в [`../README.md`](../README.md), [`../05-domain-model.md`](../05-domain-model.md) и [`../15-architecture.md`](../15-architecture.md).

## Области

| Область | Точки входа | Риск |
|---|---|---|
| Доменная модель (Rust, без IO) | `crates/strata-model/src/lib.rs` | высокий |
| Ядро (Loro, SQLite, бэкапы, импорт, журнал) | `crates/strata-core/src/workspace.rs`, `crates/strata-core/src/api.rs` | высокий |
| WASM-ядро для браузера | `crates/strata-core-wasm/src/lib.rs` | высокий |
| Раскладки сети (`L`) | `crates/strata-layout/src/lib.rs` | средний |
| Markdown / Поиск | `crates/strata-markdown/src/lib.rs`, `crates/strata-search/src/lib.rs` | средний |
| Свой сервер: права, комментарии, живая линия | `crates/strata-server/src/lib.rs`, `crates/strata-server/src/roles.rs`, `crates/strata-server/src/space.rs` | высокий |
| Серверы на устройстве | `crates/strata-client/src/lib.rs`, `packages/backend/src/connection.ts`, `packages/ui/src/server/ServerShell.tsx` | высокий |
| Десктоп Tauri 2 | `crates/strata-desktop` | высокий |
| Синхронизация и бэкенд-клиент | `packages/backend/src/sync.ts` | высокий |
| UI (React 19 + Vite, панели, окна, e2e) | `packages/ui/src/Shell.tsx` | средний |
| 2D-холст Pixi (вне React, шейдеры) | `packages/canvas/src/looks.ts` | высокий |
| 3D-вид «Стан» (three.js) | `packages/view3d/src/shelfview.ts`, на экране — `packages/ui/src/workspace/space3d/space3d.ts` | средний |
| Редактор заметок / Доска / Компаньон | `packages/editor/src/embeds.ts`, `packages/board/src/binding.ts`, `packages/gecko/src/geckoEngine.ts` | средний |
| Локализация RU + EN | `packages/i18n/src/index.ts` | низкий |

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
