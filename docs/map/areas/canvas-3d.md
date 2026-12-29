# 2D-холст Pixi, 3D-вид «Стан» и раскладки

Горячий путь рендера и жестов строго вне React (`docs/15-architecture.md` §4): `packages/canvas`, `packages/view3d`, `packages/ui/src/workspace/space3d`, `crates/strata-layout`, `crates/strata-layout-wasm`, `packages/layout`.

## Ключевые модули и символы

- **2D-холст (`packages/canvas`):**
  - `packages/canvas/src/editor.ts:Editor` — машина жестов (`idle`, `press`, `drag`, `wire`, `cut`, `chain`, `marquee`, `arrange`, `align`, `dot`, `pan`), трекинг `activePointer`, обработка `lostpointercapture`/`blur`, защита `held` от `⌘` на macOS, хит-тест на `rbush`.
  - `packages/canvas/src/view.ts:CanvasView` — сцена Pixi 8, пулы спрайтов и текстур (`pictures`, `ownIcons`, `kindIcons`), пересоздание «скоро»-ореола при смене `due`/`status`/`icon`, очистка ушедших текстур и кэшей.
  - `packages/canvas/src/decor.ts:Decor` + `packages/canvas/src/rings.ts:RingLayer` — инстансные кольца, значки, подписи (`prune()` удаляет `BitmapText` ушедших нод).
  - `packages/canvas/src/dotgrid.ts:DotGrid` — шейдер сетки точек поверх фона (`destroy()` освобождает `mesh`, `geometry`, `shader`).
  - `packages/canvas/src/minimap.ts:Minimap` — мини-карта `O` на 2D-канвасе.
  - `packages/canvas/src/focus.ts:takenByFocus` — разграничение клавиш Хрома (`data-keys`, роли WAI-ARIA) и холста.
  - `packages/canvas/src/looks.ts`, `packages/canvas/src/route.ts`, `packages/canvas/src/curve.ts`.
- **3D-вид «Стан» (ADR-0020, 08):**
  - `packages/view3d/src/shelfview.ts:ShelfView` — рендер three.js, MRT-буфер пикинга (перевыделяемый `Uint8Array` в `readIds()`, округление `vPick + 0.5` в `PART_FS`, освобождение `screen.geometry`).
  - `packages/view3d/src/figures.ts` — инстансные фигуры видов, округление `packId`.
  - `packages/view3d/src/shelfscene.ts:clearTilt` + `packages/view3d/src/camera.ts:fitView` — раскладка полок и камера.
  - `packages/ui/src/workspace/space3d/stage.ts:SpaceStage` — ввод 3D (`lostpointercapture`, `clearInput` при скрытии/размонтировании, безопасный `fitHome` при пустом пространстве, актуальный `hoverBody` в rAF).
  - `packages/ui/src/workspace/space3d/Space3dChrome.tsx` + `packages/ui/src/workspace/space3d/space3d.ts`.
- **Раскладки сети (`L`):**
  - `crates/strata-layout/src/net.rs` + `crates/strata-layout/src/force2d.rs` — слоистая, радиальная и силовая раскладки с защитой от нулевых радиусов и переполнения ячеек.
  - `crates/strata-layout-wasm/src/lib.rs` + `packages/layout/src/net-worker.ts`.

## Ограничения рендера и шейдеров

- `Culler` из Pixi запрещён (`scripts/ai/check-invariants.py`).
- Шейдеры GLSL ES 3.0 (ANGLE): комментарии только ASCII, не использовать служебные uniform Pixi (`uColor`, `uRound`, `uResolution`, `uWorldColorAlpha`), не дублировать один uniform между вершинным и фрагментным шейдерами.
- Всегда подключать `pixi.js/unsafe-eval` (CSP без `'unsafe-eval'`).
