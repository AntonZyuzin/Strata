# UI, доска, редактор заметок, списки, гекон и дизайн-система

Слой интерфейса и встроенных редакторов: `packages/ui`, `packages/board`, `packages/editor`, `packages/checklist`, `packages/gecko`, `packages/search`, `packages/design-tokens`, `packages/i18n`, `packages/bench`.

## Ключевые модули и символы

- **Оболочка и пространство (`packages/ui`):**
  - `packages/ui/src/Shell.tsx` — главная, вкладки пространств, переключение вкладок с восстановлением при ошибке `open()`.
  - `packages/ui/src/workspace/WorkspaceScreen.tsx` — экран пространства, управление модалками/хоткеями (`overlayOpenRef`), сплит-холсты, 3D.
  - `packages/ui/src/workspace/Inspector.tsx` — панель свойств по видам, превью-чеклист, материалы, ассеты (`PdfView.tsx`, `PictureView.tsx`).
  - `packages/ui/src/workspace/Layers.tsx` — дерево «Ноды» и корзина.
  - `packages/ui/src/workspace/SearchWindow.tsx` + `packages/ui/src/workspace/commands.ts` — единое окно поиска (`Ctrl+F/O/P`, `Tab`), реестр команд и отображение клавиш macOS (`displayKey`).
  - `packages/ui/src/workspace/PathBar.tsx` + `packages/ui/src/workspace/PathMenu.tsx` — путь захода с ARIA `combobox`/`aria-activedescendant`.
  - `packages/ui/src/focusTrap.ts:keepTab` — ловушка фокуса и восстановление фокуса в модалках; `packages/ui/src/ContextMenu.tsx`, `packages/ui/src/workspace/SplitBar.tsx`.
  - `packages/ui/src/chrome.css` — z-index слои (`ws-path` < `settings`/`ntc-list` < `srv-toasts` < `dialog-backdrop` < `context-menu`), поддержка `forced-colors: active`.
- **Доска (`packages/board`, `packages/ui/src/proto`):**
  - `packages/board/src/BoardCanvas.tsx:BoardCanvas` — Excalidraw `next` (`ui={false}`), проверки `viewOnly`/размонтирования, поддержка `image/svg+xml` и `bmp.close()` в `pictureOf`.
  - `packages/board/src/binding.ts:reconcile` — слияние элементов Excalidraw с Loro без публикации незавершённых фигур (`inHand`).
  - `packages/ui/src/proto/BoardWindow.tsx` — окно доски, `UndoManager` виджетов внутри `useEffect` (безопасно для React 19 StrictMode).
- **Редактор заметок (`packages/editor`):**
  - `packages/editor/src/editor.ts:createNoteEditor` — CodeMirror 6 + прямой `loroBinding` (без пропуска текста после `meta`-событий, с `undoManager.free()` в `destroy()`).
  - `packages/editor/src/embeds.ts` — встраивания ассетов (`MapMode.TrackDel`, дедупликация по видимым диапазонам, `MediaWidget.destroy`).
  - `packages/editor/src/preview.ts:livePreview`, `packages/editor/src/source.ts:exportMarkdown`.
- **Списки, компаньон, токены и переводы:**
  - `packages/checklist/src/checklist.ts:Checklist` + `packages/ui/src/workspace/ListItems.tsx` — безопасная работа при удалении пункта другим участником.
  - `packages/gecko/src/GeckoCompanion.tsx` + `packages/gecko/src/geckoSprite.ts` — компаньон-гекон (`data-keys` для стрелок/`Esc`, повтор загрузки атласа после ошибки).
  - `packages/design-tokens/src/index.ts:PIXEL_FONTS`, `packages/i18n/src/index.ts` (паритет RU/EN и `detectLocale`).
  - `packages/search/src/index.ts`, `packages/bench`.
