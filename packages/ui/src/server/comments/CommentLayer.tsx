import type { Spot, Thread } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ContextMenu } from '../../ContextMenu';
import { Avatar, personColor } from '../parts';
import { Composer } from './Composer';
import { beside, type Pin, type Point, parting, placeOf, together } from './pins';
import { Above, ThreadCard, Words } from './ThreadCard';
import { plainText } from './text';
import { type Comments, listed } from './useComments';

/** A press that moved less than this is a click, px. */
const STILL = 5;
/** Between a pin and its card, px. */
const GAP = 16;

type Corners = ReadonlyMap<string, Point>;

function same(a: Corners, b: Corners): boolean {
  if (a.size !== b.size) return false;
  for (const [id, p] of a) {
    const q = b.get(id);
    if (!q || q.x !== p.x || q.y !== p.y) return false;
  }
  return true;
}

/** Something by a point of the scene, wholly on the stage, as the camera moves and it grows. */
function Beside(props: {
  c: Comments;
  stage: RefObject<HTMLElement | null>;
  at: Point;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { x, y } = props.at;
  const { handle } = props.c;
  const { stage } = props;
  useLayoutEffect(() => {
    const el = box.current;
    const st = stage.current;
    if (!el || !st || !handle) return;
    const put = () => {
      const c = handle.camera();
      const at = beside(
        { x: (x + c.scrollX) * c.zoom, y: (y + c.scrollY) * c.zoom },
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: st.clientWidth, height: st.clientHeight },
        GAP,
      );
      el.style.left = `${Math.round(at.x)}px`;
      el.style.top = `${Math.round(at.y)}px`;
    };
    put();
    const off = handle.follow(put);
    const size = new ResizeObserver(put);
    size.observe(el);
    size.observe(st);
    return () => {
      off();
      size.disconnect();
    };
  }, [handle, stage, x, y]);
  return (
    <div ref={box} className={`cmt-beside ${props.className ?? ''}`}>
      {props.children}
    </div>
  );
}

/** The mark of a pin: whose it is on a square with its point at the lower left corner. */
function Mark(props: { person: string | null; children: ReactNode }) {
  const style = props.person ? ({ '--person': personColor(props.person) } as CSSProperties) : {};
  return (
    <span className={props.person ? 'cmt-mark' : 'cmt-mark is-group'} style={style}>
      <svg viewBox="0 0 28 32" shapeRendering="crispEdges" aria-hidden="true">
        <path className="cmt-mark-frame" d="M0 0h28v28H8v1H6v1H4v1H2v1H0z" />
        <path className="cmt-mark-face" d="M1 1h26v26H7v1H5v1H3v1H1z" />
      </svg>
      <span className="cmt-mark-text">{props.children}</span>
    </span>
  );
}

/**
 * The comments over the board (06 §20.1): pins where threads stand, those
 * too close as one; in the comment mode a click puts a new pin, a drag a
 * region; the open thread's card by its pin. The board under it is not
 * touched: presses on it are the mode's while it is on, the wheel is the
 * board's always.
 */
export function CommentLayer(props: {
  locale: Locale;
  c: Comments;
  stage: RefObject<HTMLElement | null>;
  linkOf: (thread: string) => string;
}) {
  const { locale, c, stage } = props;
  const { handle, state, me } = c;
  const layer = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [corners, setCorners] = useState<Corners>(new Map());
  /** A pin under way, or a region being drawn, in the scene. */
  const [dragged, setDragged] = useState<Pin | null>(null);
  const [region, setRegion] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [peeked, setPeeked] = useState<string | null>(null);
  const [near, setNear] = useState<{ x: number; y: number; ids: string[] } | null>(null);

  // In the order they were put: one answered keeps its place among the pins, and the focus.
  const threads = useMemo(
    () =>
      c.hidden
        ? []
        : listed(state.threads, c.shown, me, c.open).sort(
            (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : 1),
          ),
    [c.hidden, state.threads, c.shown, me, c.open],
  );
  const items = useMemo(
    () => new Set([...threads.map((x) => x.at.item), c.draft?.item].filter((x) => x !== undefined)),
    [threads, c.draft],
  );

  // The pins go with the scene in its own frame: moved — by one shift, zoomed — each anew.
  useLayoutEffect(() => {
    if (!handle) return;
    const turn = () => {
      const { scrollX, scrollY, zoom: z } = handle.camera();
      if (world.current) {
        world.current.style.transform = `translate(${Math.round(scrollX * z)}px, ${Math.round(scrollY * z)}px)`;
      }
      setZoom(z);
      const now = handle.itemPlaces(items);
      setCorners((was) => (same(was, now) ? was : now));
    };
    turn();
    return handle.follow(turn);
  }, [handle, items]);

  const { on, may, moving, setDraft, setMoving, spotAt, talk, fail } = c;
  const placing = may && (on || moving !== null);
  const drop = useRef<(at: Spot) => void>(() => undefined);
  drop.current = (at) => {
    if (moving === null) return setDraft(at);
    const was = state.threads.find((x) => x.id === moving)?.at;
    setMoving(null);
    void talk
      .move(moving, { ...at, ...(was?.w && was.h ? { w: was.w, h: was.h } : {}) })
      .catch(fail);
  };
  useEffect(() => {
    const st = stage.current;
    if (!st || !handle || !placing) return;
    let from: { x: number; y: number } | null = null;
    let to: { x: number; y: number; w: number; h: number } | null = null;
    // Pins, cards and their fields keep what is theirs.
    const own = (e: Event) => e.target instanceof Node && layer.current?.contains(e.target);
    const down = (e: PointerEvent) => {
      // The middle button and the wheel move the board as ever.
      if (own(e) || e.button !== 0) return;
      e.stopPropagation();
      from = { x: e.clientX, y: e.clientY };
      to = null;
      st.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!from) return;
      e.stopPropagation();
      if (moving !== null || Math.hypot(e.clientX - from.x, e.clientY - from.y) < STILL) return;
      const a = handle.toScene(from);
      const b = handle.toScene({ x: e.clientX, y: e.clientY });
      to = {
        x: Math.min(a.x, b.x),
        y: Math.min(a.y, b.y),
        w: Math.abs(a.x - b.x),
        h: Math.abs(a.y - b.y),
      };
      setRegion(to);
    };
    const up = (e: PointerEvent) => {
      if (!from) return;
      e.stopPropagation();
      const at = from;
      from = null;
      setRegion(null);
      if (e.type === 'pointercancel') return;
      if (to && to.w > 0 && to.h > 0) {
        const corner = {
          x: Math.min(at.x, e.clientX),
          y: Math.min(at.y, e.clientY),
        };
        drop.current(spotAt(corner, { w: to.w, h: to.h }));
      } else drop.current(spotAt(at));
    };
    // The same press as a mouse's or a finger's: the scene and its widgets do not hear it.
    const hush = (e: Event) => {
      if (own(e) || (e instanceof MouseEvent && e.button !== 0)) return;
      e.stopPropagation();
      e.preventDefault();
    };
    const presses = ['mousedown', 'mouseup', 'click', 'dblclick', 'touchstart'] as const;
    st.addEventListener('pointerdown', down, true);
    st.addEventListener('pointermove', move, true);
    st.addEventListener('pointerup', up, true);
    st.addEventListener('pointercancel', up, true);
    for (const n of presses) st.addEventListener(n, hush, { capture: true, passive: false });
    st.classList.add('is-commenting');
    return () => {
      st.removeEventListener('pointerdown', down, true);
      st.removeEventListener('pointermove', move, true);
      st.removeEventListener('pointerup', up, true);
      st.removeEventListener('pointercancel', up, true);
      for (const n of presses) st.removeEventListener(n, hush, true);
      st.classList.remove('is-commenting');
      setRegion(null);
    };
  }, [stage, handle, placing, moving, spotAt]);

  // Over a pin the wheel is the board's; over a card it scrolls the card, and never zooms the page.
  useEffect(() => {
    const el = layer.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const card = e.target instanceof Element && e.target.closest('.cmt-card, .cmt-peek');
      if (card && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!card) {
        stage.current
          ?.querySelector('canvas.interactive')
          ?.dispatchEvent(new WheelEvent('wheel', e));
      }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [stage]);

  const byId = new Map(threads.map((x) => [x.id, x]));
  const pins: Pin[] = threads.map((x) =>
    dragged?.id === x.id ? dragged : { id: x.id, ...placeOf(x.at, corners) },
  );
  // The open one and the one under way stand on their own.
  const lone = (p: Pin) => p.id === c.open || p.id === dragged?.id;
  const groups = [
    ...together(
      pins.filter((p) => !lone(p)),
      zoom,
    ),
    ...pins.filter(lone).map((p) => [p]),
  ];
  const open = c.open === null ? undefined : byId.get(c.open);
  const openAt = pins.find((p) => p.id === c.open);
  const peek = peeked !== null && peeked !== c.open && !dragged ? byId.get(peeked) : undefined;
  const peekAt = peek && pins.find((p) => p.id === peek.id);
  const draftAt = c.draft ? placeOf(c.draft, corners) : null;
  const outlined = [
    ...(open && openAt ? [{ at: openAt, spot: open.at }] : []),
    ...(peek && peekAt ? [{ at: peekAt, spot: peek.at }] : []),
    ...(c.draft && draftAt ? [{ at: draftAt, spot: c.draft }] : []),
  ].filter((o) => o.spot.w !== undefined);
  const px = (v: number) => Math.round(v * zoom);
  const wordsOf = (x: Thread) => plainText(x.comments[0]?.text ?? '', c.nameOf);
  const movable = (x: Thread) =>
    may && (x.comments[0]?.author === me || c.role === 'editor' || c.role === 'owner');

  const cancelDrag = useRef<(() => void) | null>(null);
  const hadFocus = useRef(false);
  useEffect(() => () => cancelDrag.current?.(), []);

  // Restore focus to a pin or the board scene if a focused pin/card unmounts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-check focus when threads, open card, or draft change
  useEffect(() => {
    if (!hadFocus.current) return;
    const id = requestAnimationFrame(() => {
      if (
        hadFocus.current &&
        (!document.activeElement || document.activeElement === document.body)
      ) {
        const next =
          (c.open !== null
            ? layer.current?.querySelector<HTMLElement>(`[data-pin="${c.open}"]`)
            : null) ??
          layer.current?.querySelector<HTMLElement>('.cmt-pin') ??
          stage.current?.querySelector<HTMLElement>('.excalidraw');
        next?.focus();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [threads.length, c.open, c.draft, stage]);

  const grab = (e: React.PointerEvent<HTMLButtonElement>, x: Thread, at: Pin) => {
    if (e.button !== 0) return;
    cancelDrag.current?.();
    const el = e.currentTarget;
    const start = { x: e.clientX, y: e.clientY };
    let now: Pin | null = null;
    const detach = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
      window.removeEventListener('keydown', end, true);
      if (cancelDrag.current === abort) cancelDrag.current = null;
    };
    const abort = () => {
      detach();
      setDragged(null);
    };
    const move = (m: PointerEvent) => {
      const [dx, dy] = [m.clientX - start.x, m.clientY - start.y];
      if (!now && (Math.hypot(dx, dy) < STILL || !movable(x))) return;
      if (!now) el.setPointerCapture(m.pointerId);
      now = { id: x.id, x: at.x + dx / zoom, y: at.y + dy / zoom };
      setDragged(now);
    };
    const end = (m: PointerEvent | KeyboardEvent) => {
      if (m instanceof KeyboardEvent) {
        if (m.key !== 'Escape') return;
        m.stopPropagation();
        now = null;
      }
      detach();
      setDragged(null);
      if (!now || m.type !== 'pointerup') return;
      // Let go of, the press is no click on the pin; it comes with the release or not at all.
      const hush = (k: Event) => k.stopImmediatePropagation();
      el.addEventListener('click', hush, { once: true, capture: true });
      setTimeout(() => el.removeEventListener('click', hush, { capture: true }));
      const box = stage.current?.getBoundingClientRect();
      const cam = handle?.camera();
      if (!box || !cam) return;
      const spot = spotAt({
        x: box.left + (now.x + cam.scrollX) * zoom,
        y: box.top + (now.y + cam.scrollY) * zoom,
      });
      void talk
        .move(x.id, { ...spot, ...(x.at.w && x.at.h ? { w: x.at.w, h: x.at.h } : {}) })
        .catch(fail);
    };
    cancelDrag.current = abort;
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    window.addEventListener('keydown', end, true);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys are of the pins and cards in it
    <div
      ref={layer}
      className="cmt-layer"
      data-own-keys
      onFocusCapture={() => {
        hadFocus.current = true;
      }}
      onBlurCapture={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hadFocus.current = false;
      }}
      onKeyDown={(e) => {
        // A pin has the focus: its `Esc` leaves the mode, as over the board.
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        if (!c.on && c.moving === null) return;
        e.preventDefault();
        e.stopPropagation();
        c.setOn(false);
      }}
    >
      <div ref={world} className="cmt-world">
        {[...outlined.map((o) => ({ ...o.at, w: o.spot.w ?? 0, h: o.spot.h ?? 0 })), region].map(
          (r) =>
            r ? (
              <div
                key={`${r.x}:${r.y}`}
                className="cmt-region"
                style={{ left: px(r.x), top: px(r.y), width: px(r.w), height: px(r.h) }}
              />
            ) : null,
        )}
        {groups.map((g) => {
          const [p] = g;
          if (!p) return null;
          const style = { left: px(p.x), top: px(p.y) };
          const list = g.flatMap((q) => byId.get(q.id) ?? []);
          const unread = list.some((x) => x.unread);
          const dot = unread ? <span className="cmt-dot" /> : null;
          const [x] = list;
          if (!x) return null;
          if (list.length > 1) {
            const label = t(locale, 'cmt.group', { n: list.length });
            return (
              <button
                key={p.id}
                type="button"
                className="cmt-pin"
                data-group={list.length}
                style={style}
                aria-label={label}
                title={label}
                onClick={(e) => {
                  const v = parting(g, zoom);
                  const r = e.currentTarget.getBoundingClientRect();
                  if (v) handle?.view(v.x, v.y, v.zoom);
                  else setNear({ x: r.left, y: r.bottom, ids: list.map((q) => q.id) });
                }}
              >
                <Mark person={null}>{list.length}</Mark>
                {dot}
              </button>
            );
          }
          const author = x.comments[0]?.author ?? '';
          const name = c.nameOf(author);
          return (
            <button
              key={p.id}
              type="button"
              className={[
                'cmt-pin',
                x.id === c.open ? 'is-open' : '',
                x.resolved ? 'is-resolved' : '',
                dragged?.id === x.id ? 'is-dragged' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-pin={x.id}
              style={style}
              aria-expanded={x.id === c.open}
              aria-label={t(locale, x.unread ? 'cmt.pinNew' : 'cmt.pin', {
                name,
                text: wordsOf(x),
              })}
              onPointerDown={(e) => grab(e, x, p)}
              onPointerEnter={() => setPeeked(x.id)}
              onPointerLeave={() => setPeeked(null)}
              onFocus={() => setPeeked(x.id)}
              onBlur={() => setPeeked(null)}
              onClick={() => {
                setPeeked(null);
                c.show(x.id === c.open ? null : x.id);
              }}
            >
              <Mark person={author}>{([...name.trim()][0] ?? '·').toUpperCase()}</Mark>
              {dot}
            </button>
          );
        })}
        {draftAt ? (
          <span className="cmt-pin is-open" style={{ left: px(draftAt.x), top: px(draftAt.y) }}>
            <Mark person={me}>{([...c.nameOf(me).trim()][0] ?? '·').toUpperCase()}</Mark>
          </span>
        ) : null}
      </div>
      {peek && peekAt ? (
        <Beside c={c} stage={stage} at={peekAt} className="is-peek">
          <div className="cmt-peek" aria-hidden="true">
            <Avatar
              id={peek.comments[0]?.author ?? ''}
              name={c.nameOf(peek.comments[0]?.author ?? '')}
            />
            <b className="cmt-name">{c.nameOf(peek.comments[0]?.author ?? '')}</b>
            <p className="cmt-row-text">
              <Words text={peek.comments[0]?.text ?? ''} me={me} nameOf={c.nameOf} />
            </p>
            {peek.comments.length > 1 ? (
              <span className="cmt-row-more">
                {t(locale, 'cmt.replies', { n: peek.comments.length - 1 })}
              </span>
            ) : null}
          </div>
        </Beside>
      ) : null}
      {open && openAt ? (
        <Beside key={open.id} c={c} stage={stage} at={openAt}>
          <ThreadCard locale={locale} c={c} thread={open} linkOf={props.linkOf} />
        </Beside>
      ) : null}
      {c.draft && draftAt ? (
        <Beside c={c} stage={stage} at={draftAt}>
          <section
            className="window cmt-card is-new"
            role="dialog"
            aria-label={t(locale, 'cmt.new')}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || e.defaultPrevented) return;
              e.preventDefault();
              e.stopPropagation();
              c.setDraft(null);
            }}
          >
            <Composer
              key={`${c.draft.x}:${c.draft.y}`}
              locale={locale}
              label={t(locale, 'cmt.write')}
              action={t(locale, 'cmt.send')}
              people={c.people}
              kept={{ in: c.kept, as: '' }}
              focus
              onSend={async (text) => {
                const at = c.draft;
                if (!at) return;
                await talk.start(at, text);
                c.kept.delete('');
                c.setDraft(null);
              }}
              onCancel={() => c.setDraft(null)}
            />
          </section>
        </Beside>
      ) : null}
      {c.moving !== null || c.error ? (
        <p className="cmt-word" role="status">
          {c.error ?? t(locale, 'cmt.moving')}
        </p>
      ) : null}
      {near ? (
        <Above>
          <ContextMenu
            x={near.x}
            y={near.y}
            label={t(locale, 'cmt.group', { n: near.ids.length })}
            items={near.ids.flatMap((id) => {
              const x = byId.get(id);
              return x
                ? [
                    {
                      label: `${c.nameOf(x.comments[0]?.author ?? '')}: ${wordsOf(x)}`,
                      onSelect: () => c.show(id),
                    },
                  ]
                : [];
            })}
            onClose={() => setNear(null)}
          />
        </Above>
      ) : null}
    </div>
  );
}
