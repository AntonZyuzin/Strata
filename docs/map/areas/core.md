# Ядро, хранилище, CLI и корпус форматов

Крейты `crates/strata-model`, `crates/strata-core`, `crates/strata-core-wasm`, `crates/strata-cli`, `crates/strata-markdown`, `crates/strata-search`, `crates/strata-search-wasm` и неизменяемый корпус `corpus/`.

## Ключевые модули и символы

- **Доменная модель:** `crates/strata-model/src/lib.rs` — ID (UUIDv7 / Crockford base32), виды нод (`network`, `project`, `task`, `note`, `board`, `list`, `asset`), ключи шардов (`crates/strata-model/src/key.rs:shard_of`).
- **Рабочее пространство и операции (05 §14, 10 §2–4):** `crates/strata-core/src/workspace.rs:Workspace` — шардированные Loro-документы, проверка `sys.k`, `plan()`, `apply()`, `amend()`, канонизация ID через `.to_text()`, `revert_plan()` с объединением повторных записей одного ключа.
- **Размещения, видимость и журнал:**
  - `crates/strata-core/src/workspace/places.rs` — инварианты вложенности, запрет циклов, `trash_preview`, `placeable`.
  - `crates/strata-core/src/workspace/sight.rs:Sight` — фильтр видимости досок и ассетов (05 §16).
  - `crates/strata-core/src/workspace/journal.rs` — история наборов, атрибуция затронутых нод и откат.
  - `crates/strata-core/src/workspace/links.rs` — пересчёт `[[ссылок]]`, нитей `text`, призраков и перепись при переименовании.
  - `crates/strata-core/src/workspace/refs.rs` — ссылки на ассеты (`file`, `preview`, `icon`, `kindIcon`).
  - `crates/strata-core/src/workspace/transfer.rs` — упаковка и приём одной доски архивом (ADR-0021).
- **Хранилище, бэкапы и архив:**
  - `crates/strata-core/src/sqlite.rs:SqliteStore` — SQLite с `busy_timeout`, ревизиями и автобэкапом.
  - `crates/strata-core/src/folder.rs:restore_from` — `.lock`, `.damaged` маркер вне повреждённой БД, ежедневные копии и безопасное восстановление.
  - `crates/strata-core/src/archive.rs` — `.strata.zip`, сверка SHA-256 ассетов и сохранение статусов наборов изменений.
  - `crates/strata-core/src/home.rs:Home` — пространства на устройстве, профиль, превью с проверкой `entry(id)`, безопасная отмена импорта, санирование имён Windows.
  - `crates/strata-core/src/preview.rs:fetch` — загрузка превью ссылок на десктопе с защитой от SSRF (блокировка loopback / private / link-local на URL, редиректах и `og:image`).
- **Импорт Obsidian, Markdown и поиск:**
  - `crates/strata-core/src/vault.rs` + `crates/strata-core/src/workspace/import.rs` — разбор vault и `.canvas`, пачечный импорт.
  - `crates/strata-markdown/src/lib.rs` — стековый парсер ссылок/картинок, OFM, frontmatter.
  - `crates/strata-search/src/index.rs` — триграммный и нечёткий поиск по именам.
- **Обёртки и CLI:** `crates/strata-core/src/api.rs`, `crates/strata-core-wasm/src/lib.rs`, `crates/strata-search-wasm/src/lib.rs`, `crates/strata-cli/src/main.rs`, `packages/backend/src/browser.ts`.

## Инварианты и проверки

- Каждое правило `docs/05-domain-model.md` покрыто тестом в `crates/strata-core/src/tests.rs` и `crates/strata-core/src/tests/props.rs`.
- Записи в `corpus/` (NFR-78) только добавляются — существующие менять нельзя.
- После изменений в `crates/*-wasm` пересобирать WASM (`pnpm wasm`).
