import type { Background } from '@strata/backend';
import { generatePreset, type Pixels, type PresetId, processBackdrop } from '@strata/canvas';
import { type Locale, type MessageKey, t } from '@strata/i18n';
import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { keepTab } from '../focusTrap';
import { backgroundPixels, DOTS_DEFAULT, pictureKey, presetBackground } from './backgrounds';

/** CSS px between the window and the canvas's edges. */
const MARGIN = 8;

/** The procedural presets of 07 §7.3, as the core knows them (`BACKGROUND_PRESETS`). */
export const BACKGROUND_PRESETS: readonly PresetId[] = ['fog', 'depth', 'dusk', 'dust'];

/**
 * The dots' strengths of the palette's row «Точки» (07 §7.2, owner
 * 2026-11-15): none, faint — the default — and clear.
 */
export const DOT_LEVELS = [
  { id: 'none', dots: 0 },
  { id: 'faint', dots: DOTS_DEFAULT },
  { id: 'clear', dots: 0.8 },
] as const;

/**
 * Whose background a choice sets (07 §7.4, ☑ B5): the network's on the
 * canvas — a folder's or a project's own — or the workspace's, which every
 * network without its own shows.
 */
export type BackgroundScope = 'net' | 'workspace';

/** What is on the canvas: the root has the workspace's background only. */
export type GroundOf = 'root' | 'folder' | 'project';

/** Pixels on a canvas of their size. */
function canvasOf(px: Pixels): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = px.width;
  canvas.height = px.height;
  // A copy on a plain ArrayBuffer, as ImageData wants it.
  const data = new Uint8ClampedArray(px.data);
  canvas.getContext('2d')?.putImageData(new ImageData(data, px.width, px.height), 0, 0);
  return canvas;
}

/** A preset's swatch, made once: the preset small, through the pipeline. */
const swatches = new Map<PresetId, string>();
function swatch(id: PresetId): string {
  const known = swatches.get(id);
  if (known) return known;
  const px = generatePreset(id, 64, 40);
  processBackdrop(px, { blur: 2, desaturate: 0.8, maxL: 0.1, vignette: 0.7 });
  const url = canvasOf(px).toDataURL();
  swatches.set(id, url);
  return url;
}

/** One's own picture's swatch: its derivative of 07 §7.1, small; made once per picture. */
const pictureSwatches = new Map<string, Promise<string>>();
function pictureSwatch(
  b: Background,
  asset: (sha: string) => Promise<Uint8Array>,
): Promise<string> {
  const key = pictureKey(b);
  const known = pictureSwatches.get(key);
  if (known) return known;
  const made = backgroundPixels(b, asset).then((px) => {
    const small = document.createElement('canvas');
    small.width = 64;
    small.height = Math.max(1, Math.round((64 * px.height) / px.width));
    small.getContext('2d')?.drawImage(canvasOf(px), 0, 0, small.width, small.height);
    return small.toDataURL();
  });
  // A picture that would not decode is tried again next time.
  made.catch(() => pictureSwatches.delete(key));
  pictureSwatches.set(key, made);
  return made;
}

/** The swatch of a background, if it is made at once: a preset's; none — «Туман». */
function swatchOf(b: Background | null): string | null {
  const source = b?.source ?? 'preset:fog';
  return source.startsWith('preset:') ? swatch(source.slice('preset:'.length) as PresetId) : null;
}

/** A cell of the row: the workspace's, a preset, one's own picture. */
type Cell = { t: 'inherit' } | { t: 'preset'; id: PresetId } | { t: 'own' };

/** The row's cells for a scope: «Как у пространства» for the network only. */
function cellsOf(scope: BackgroundScope): Cell[] {
  return [
    ...(scope === 'net' ? [{ t: 'inherit' } as const] : []),
    ...BACKGROUND_PRESETS.map((id) => ({ t: 'preset', id }) as const),
    { t: 'own' },
  ];
}

/**
 * «Фон» (07 §7.4): the background of the network on the canvas or of the
 * whole workspace. Not on the root, a row of two segments on top says whose
 * a choice sets — «Эта папка» («Этот проект») or «Всё пространство» —
 * starting at where the background shown comes from (☑ B5). Then one row of
 * swatches: «Как у пространства» (the network's scope, with the workspace's
 * swatch), the four presets of 07 §7.3, «Своя картинка…» — a picture from
 * the disk through the pipeline of 07 §7.1 — and the row «Точки» (§7.2).
 * Every choice goes to the scope chosen. The arrows walk the row, `Enter` or
 * a click chooses, `Esc` closes; each choice is one step of undo.
 */
export function BackgroundPalette(props: {
  locale: Locale;
  /** What is on the canvas: the root — no scope, the workspace's background. */
  of: GroundOf;
  /** The network's own background; none — it shows the workspace's. */
  own: Background | null;
  /** The workspace's background; none — «Туман». */
  workspace: Background | null;
  /** An asset's bytes: the swatch of the workspace's own picture. */
  asset: (sha: string) => Promise<Uint8Array>;
  x: number;
  y: number;
  bounds?: DOMRect | undefined;
  onPick: (scope: BackgroundScope, background: Background | null) => void;
  /** A picture chosen from the disk for a scope: the caller stores it and sets it with these dots. */
  onPicture: (scope: BackgroundScope, file: File, dots: number) => void;
  onClose: () => void;
}) {
  const { locale } = props;
  const root = props.of === 'root';
  /** The background a scope's choices replace: the network's own, or the workspace's. */
  const target = (s: BackgroundScope) => (s === 'net' ? props.own : props.workspace);
  /** The background shown in a scope: the network's falls back to the workspace's. */
  const shown = (s: BackgroundScope) =>
    s === 'net' ? (props.own ?? props.workspace) : props.workspace;
  const chosenIn = (s: BackgroundScope, c: Cell): boolean => {
    const b = target(s);
    if (c.t === 'inherit') return b === null;
    if (c.t === 'own') return b?.source.startsWith('asset:') === true;
    return (b?.source ?? (s === 'workspace' ? 'preset:fog' : null)) === `preset:${c.id}`;
  };
  /** The scope of the background shown: the network's own, else the workspace's. */
  const [scope, setScope] = useState<BackgroundScope>(() =>
    !root && props.own !== null ? 'net' : 'workspace',
  );
  const cells = cellsOf(scope);
  const chosen = (c: Cell) => chosenIn(scope, c);
  const [index, setIndex] = useState(() => Math.max(0, cells.findIndex(chosen)));
  const box = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  // The workspace's swatch on «Как у пространства»: a preset's at once, one's own picture's when made.
  const [inherited, setInherited] = useState(() => swatchOf(props.workspace));
  const assetRef = useRef(props.asset);
  assetRef.current = props.asset;
  const ws = props.workspace;
  useEffect(() => {
    if (!ws?.source.startsWith('asset:')) {
      setInherited(swatchOf(ws));
      return;
    }
    let live = true;
    pictureSwatch(ws, (sha) => assetRef.current(sha)).then(
      (url) => {
        if (live) setInherited(url);
      },
      (e: unknown) => console.error('background swatch', e),
    );
    return () => {
      live = false;
    };
  }, [ws]);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    row.current?.focus();
    return () => {
      if (back?.isConnected) back.focus({ preventScroll: true });
    };
  }, []);

  // At the menu's place, clamped into the canvas one sees.
  useLayoutEffect(() => {
    const h = box.current?.offsetHeight ?? 0;
    const w = box.current?.offsetWidth ?? 0;
    const b = props.bounds;
    const left = (b?.left ?? 0) + MARGIN;
    const top = (b?.top ?? 0) + MARGIN;
    const right = (b?.right ?? window.innerWidth) - MARGIN;
    const bottom = (b?.bottom ?? window.innerHeight) - MARGIN;
    setPos({
      left: Math.max(left, Math.min(props.x, right - w)),
      top: Math.max(top, Math.min(props.y, bottom - h)),
    });
  }, [props.x, props.y, props.bounds]);

  const name = (c: Cell): string =>
    c.t === 'inherit'
      ? t(locale, 'bg.inherit')
      : c.t === 'own'
        ? t(locale, 'bg.own')
        : t(locale, `proto.bg.${c.id}` as MessageKey);
  /** The dots shown in the scope: a new picture or preset keeps them. */
  const dots = shown(scope)?.dots ?? DOTS_DEFAULT;
  const pick = (i: number) => {
    const c = cells[i];
    if (!c) return;
    if (c.t === 'own') file.current?.click();
    else if (c.t === 'inherit') props.onPick('net', null);
    else props.onPick(scope, presetBackground(c.id, dots));
  };
  /** The row «Точки»: the scope's background shown with these dots. */
  const pickDots = (level: number) =>
    props.onPick(scope, { ...(shown(scope) ?? presetBackground('fog')), dots: level });
  /** Another scope: the row shows its cells, the one its background has current. */
  const chooseScope = (s: BackgroundScope) => {
    setScope(s);
    setIndex(
      Math.max(
        0,
        cellsOf(s).findIndex((c) => chosenIn(s, c)),
      ),
    );
  };
  /** `Esc` on a segment closes the palette, as on the row. */
  const closeOnEsc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    props.onClose();
  };

  const label = t(locale, root ? 'bg.workspace' : 'bg.title');
  return (
    <>
      <div className="menu-backdrop" onPointerDown={props.onClose} />
      <div
        ref={box}
        className="tab-menu bg-palette"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        style={{ left: pos.left, top: pos.top }}
        onKeyDown={(e) => {
          e.stopPropagation();
          keepTab(e, box.current);
          if (e.key === 'Escape') {
            e.preventDefault();
            props.onClose();
          }
        }}
      >
        {root ? (
          <div className="tab-menu-header" aria-hidden="true">
            {label}
          </div>
        ) : (
          <fieldset className="segmented bg-scope">
            <legend className="sr-only">{t(locale, 'bg.scope')}</legend>
            {(['net', 'workspace'] as const).map((s) => {
              const key = s === 'workspace' || props.of === 'root' ? 'workspace' : props.of;
              return (
                <label
                  key={s}
                  title={t(locale, `bg.scope.${key}Hint`)}
                  className={scope === s ? 'is-active' : undefined}
                >
                  <input
                    type="radio"
                    name="bg-scope"
                    value={s}
                    checked={scope === s}
                    onChange={() => chooseScope(s)}
                    onKeyDown={closeOnEsc}
                  />
                  <span className="bg-segment-name">{t(locale, `bg.scope.${key}`)}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        <div
          ref={row}
          className="bg-row"
          role="listbox"
          aria-label={label}
          aria-activedescendant={`bg-cell-${index}`}
          title={t(locale, 'bg.keys')}
          tabIndex={0}
          onKeyDown={(e) => {
            switch (e.key) {
              case 'ArrowRight':
                setIndex((i) => Math.min(cells.length - 1, i + 1));
                break;
              case 'ArrowLeft':
                setIndex((i) => Math.max(0, i - 1));
                break;
              case 'Home':
                setIndex(0);
                break;
              case 'End':
                setIndex(cells.length - 1);
                break;
              case 'Enter':
              case ' ':
                pick(index);
                break;
              case 'Escape':
                props.onClose();
                break;
              default:
                return;
            }
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          {cells.map((c, i) => {
            const cls = ['bg-cell', `is-${c.t}`];
            if (i === index) cls.push('is-current');
            if (chosen(c)) cls.push('is-chosen');
            const url = c.t === 'preset' ? swatch(c.id) : c.t === 'inherit' ? inherited : null;
            // The workspace's swatch goes under the hatch of «Как у пространства».
            const style: CSSProperties | undefined = !url
              ? undefined
              : c.t === 'inherit'
                ? ({ '--bg-swatch': `url(${url})` } as CSSProperties)
                : { backgroundImage: `url(${url})` };
            return (
              <div
                key={c.t === 'preset' ? c.id : c.t}
                id={`bg-cell-${i}`}
                role="option"
                tabIndex={-1}
                aria-selected={i === index}
                aria-label={name(c)}
                title={name(c)}
                className={cls.join(' ')}
                style={style}
                onPointerDown={(e) => {
                  // The row keeps the keys.
                  e.preventDefault();
                  setIndex(i);
                  pick(i);
                }}
              />
            );
          })}
        </div>
        <div className="tab-menu-header" aria-hidden="true">
          {t(locale, 'bg.dots')}
        </div>
        <fieldset className="segmented bg-dots">
          <legend className="sr-only">{t(locale, 'bg.dots')}</legend>
          {DOT_LEVELS.map((l) => (
            <label
              key={l.id}
              title={t(locale, `bg.dots.${l.id}Hint`)}
              className={Math.abs(dots - l.dots) < 0.05 ? 'is-active' : undefined}
            >
              <input
                type="radio"
                name="bg-dots"
                value={l.id}
                checked={Math.abs(dots - l.dots) < 0.05}
                onChange={() => pickDots(l.dots)}
                onKeyDown={closeOnEsc}
              />
              <span className="bg-segment-name">{t(locale, `bg.dots.${l.id}`)}</span>
            </label>
          ))}
        </fieldset>
        <input
          ref={file}
          className="sr-only"
          type="file"
          accept="image/*"
          tabIndex={-1}
          aria-label={t(locale, 'bg.own')}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (f) props.onPicture(scope, f, dots);
          }}
        />
      </div>
    </>
  );
}
