# Сервер, сетевая синхронизация, права и клиент устройства

Сетевое пространство (ADR-0018, ADR-0019, 05 §15–16, 11): `crates/strata-server`, `crates/strata-client`, `crates/strata-desktop`, сетевой слой `packages/backend` и экран сервера `packages/ui/src/server`.

## Ключевые модули и символы

- **Сервер (`crates/strata-server`):**
  - `crates/strata-server/src/space.rs:Hub` — открытые ядра пространств, живые окна (`windows`), `epoch` с учётом эвикций, порядок блокировок: `room.core` → `room.windows` → `db`.
  - `crates/strata-server/src/roles.rs` — полная матрица «вызов ядра → требуемое действие».
  - `crates/strata-server/src/live.rs` — WebSocket `/sync`, фильтрация событий по `Sight`, разрыв отозванных гостевых сессий и лимиты гостей.
  - `crates/strata-server/src/http.rs` — REST `/api/v1`, проверка `Origin` и `x-forwarded-proto` на `/sync`.
  - `crates/strata-server/src/boards.rs` — перенос досок между устройством и сервером, защита от утечки закрытых досок.
  - `crates/strata-server/src/auth.rs` — Argon2id, токены, `Limiter` (по IP, аккаунту и глобальный лимит с очисткой).
  - `crates/strata-server/src/comments.rs` — треды комментариев на доске (05 §15), очистка упоминаний при правке.
  - `crates/strata-server/src/admin.rs` — управление учётками, отключение аккаунтов и отзыв их ссылок.
- **Клиент устройства и IPC десктопа:**
  - `crates/strata-client/src/lib.rs` — хранение серверов и аккаунтов (атомарное сохранение, потокобезопасное управление линиями).
  - `crates/strata-client/src/line.rs` — WebSocket-линия `/sync` с таймаутом отправки и переподключением.
  - `crates/strata-client/src/keys.rs` — токены только в хранилище ключей ОС (на страницу не отдаются).
  - `crates/strata-desktop/src/servers.rs` — IPC-команды Tauri для `strata-client`.
- **Клиентский транспорт и синхронизация (`packages/backend`):**
  - `packages/backend/src/connection.ts:Connection` — мультиплексирование пространств по `/sync`, повтор неподтверждённых записей, сброс при смене `epoch`.
  - `packages/backend/src/sync.ts:CoreSync` — двусторонняя синхронизация графа холста с ядром и `CoreDocs` (буферизация документов без потери при закрытии).
  - `packages/backend/src/server-home.ts`, `packages/backend/src/servers.ts`, `packages/backend/src/comments.ts`.
- **UI сервера (`packages/ui/src/server`):**
  - `packages/ui/src/server/ServerShell.tsx` — вкладки пространств и досок на сервере.
  - `packages/ui/src/server/BoardScreen.tsx` — отдельная вкладка доски, учёт отозванного доступа.
  - `packages/ui/src/server/follow.ts` — слежение за удалёнными правками на холсте.
  - `packages/ui/src/server/AccessWindow.tsx`, `packages/ui/src/server/AdminWindow.tsx`, `packages/ui/src/server/CopyBoardWindow.tsx`, `packages/ui/src/server/SendBoardWindow.tsx`.

## Критические правила

- Закрытая доска не должна раскрываться ни через `tree`/`wires`/`network_view`, ни через `boardFacts`, `preview`, `asset` или ошибки.
- Нельзя нарушать порядок блокировок `core` → `windows` → `db` в `strata-server`.
- Каждый шаг отмены проверяет права на затронутые ноды и запрещает откат чужих изменений.
