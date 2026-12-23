import {
  atLeast,
  type Role,
  type Spot,
  Talk,
  type Talker,
  type TalkState,
  type Thread,
} from '@strata/backend';
import type { BoardHandle, PagePoint } from '@strata/board';
import { type Locale, t } from '@strata/i18n';
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../../errors';
import { useServer } from '../context';
import { calledIn } from '../page';
import { type Point, placeOf } from './pins';
import { partsOf } from './text';

/** What the list shows, and in what order (06 §20.1). */
export interface Shown {
  mine: boolean;
  resolved: boolean;
  unreadFirst: boolean;
}

/** The comments of an open board: what its button, pins, card and list share. */
export interface Comments {
  talk: Talk;
  state: TalkState;
  /** The account. */
  me: string;
  role: Role;
  /** One may write here, not only read (06 §20.2). */
  may: boolean;
  /** The comment mode: the list stands at the side, a click on the board puts a pin. */
  on: boolean;
  setOn: (on: boolean) => void;
  /** The pins are not shown on the board: `Shift+C`. */
  hidden: boolean;
  setHidden: (hidden: boolean) => void;
  /** The thread whose card is open. */
  open: string | null;
  /** Opens a thread's card — its pin brought into sight — or closes it. */
  show: (thread: string | null) => void;
  /** Where a new thread is being written. */
  draft: Spot | null;
  setDraft: (at: Spot | null) => void;
  /** The thread the next click on the board puts anew. */
  moving: string | null;
  setMoving: (thread: string | null) => void;
  shown: Shown;
  setShown: (s: Shown) => void;
  /** Threads with something new to one. */
  unread: number;
  /** What was typed and not sent, by the thread; `''` — of a new one (06 §20.4). */
  kept: Map<string, string>;
  handle: BoardHandle | null;
  nameOf: (id: string) => string;
  /** Those who may be named: they see the board; oneself is not among them. */
  people: readonly Talker[];
  /** The spot under a page point: a thread there rides with the item it is put on. */
  spotAt: (at: PagePoint, size?: { w: number; h: number }) => Spot;
  /** What a step came to when it failed, a while; null — nothing did. */
  error: string | null;
  fail: (e: unknown) => void;
  say: (text: string) => void;
}

/** What went wrong stays on the board this long, ms. */
const SAID = 6000;

/** The threads as the list shows them; the one open is there whatever the filters say. */
export function listed(
  threads: readonly Thread[],
  shown: Shown,
  me: string,
  open: string | null = null,
): Thread[] {
  const last = (x: Thread) => x.comments.at(-1)?.ts ?? x.ts;
  const mine = (x: Thread) =>
    x.comments.some(
      (c) => c.author === me || partsOf(c.text).some((p) => p.t === 'person' && p.id === me),
    );
  return threads
    .filter((x) => x.id === open || ((shown.resolved || !x.resolved) && (!shown.mine || mine(x))))
    .sort(
      (a, b) => (shown.unreadFirst ? Number(b.unread) - Number(a.unread) : 0) || last(b) - last(a),
    );
}

export function useComments(props: {
  locale: Locale;
  ids: { workspace: string; board: string } | undefined;
  role: Role | null;
  handle: BoardHandle | null;
  stage: RefObject<HTMLElement | null>;
  /** The thread asked for from outside — an address, a notice; a new object asks anew. */
  thread?: { id: string } | undefined;
}): Comments | null {
  const { locale, role, handle, stage } = props;
  const home = useServer()?.home;
  const ws = props.ids?.workspace;
  const board = props.ids?.board;
  const [talk, setTalk] = useState<Talk | null>(null);
  const [state, setState] = useState<TalkState | null>(null);
  const [on, turn] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<Spot | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [shown, setShown] = useState<Shown>({ mine: false, resolved: false, unreadFirst: false });
  const [error, setError] = useState<{ text: string } | null>(null);
  const kept = useRef(new Map<string, string>());
  const me = home?.me?.id ?? null;

  useEffect(() => {
    // A guest by a link has no part in the talk: the server tells them nothing of it.
    if (!home || me === null || ws === undefined || board === undefined) return;
    const here = new Talk(home.line, ws, board);
    setTalk(here);
    setState(here.state);
    const off = here.subscribe(() => setState(here.state));
    return () => {
      off();
      here.close();
      setTalk(null);
    };
  }, [home, me, ws, board]);

  useEffect(() => {
    if (!error) return;
    const id = setTimeout(() => setError(null), SAID);
    return () => clearTimeout(id);
  }, [error]);

  const say = useCallback((text: string) => setError({ text }), []);
  const fail = useCallback((e: unknown) => say(errorText(locale, e)), [say, locale]);

  /** The pin comes into sight, if it is not: its zoom stays. */
  const bring = useCallback(
    (at: Spot) => {
      const box = stage.current;
      if (!handle || !box) return;
      const p: Point = placeOf(at, handle.itemPlaces(new Set(at.item ? [at.item] : [])));
      const c = handle.camera();
      const [x, y] = [(p.x + c.scrollX) * c.zoom, (p.y + c.scrollY) * c.zoom];
      const edge = 48;
      const seen =
        x >= 0 && y >= edge && x <= box.clientWidth - edge && y <= box.clientHeight - edge / 2;
      if (!seen) handle.view(p.x, p.y, c.zoom);
    },
    [handle, stage],
  );

  const threads = state?.threads;
  const show = useCallback(
    (id: string | null) => {
      setOpen(id);
      if (id === null) return;
      setDraft(null);
      setMoving(null);
      const it = threads?.find((x) => x.id === id);
      if (it) bring(it.at);
    },
    [threads, bring],
  );

  // A card stays with its thread; one deleted takes it away.
  useEffect(() => {
    if (open !== null && state?.ready && !threads?.some((x) => x.id === open)) setOpen(null);
  }, [open, state?.ready, threads]);

  // What an address or a notice asked for, once the board and its talk are here.
  const asked = useRef(props.thread);
  const ask = props.thread;
  const [due, setDue] = useState(props.thread);
  if (asked.current !== ask) {
    asked.current = ask;
    setDue(ask);
  }
  useEffect(() => {
    if (!due || !handle || !state?.ready) return;
    setDue(undefined);
    if (state.threads.some((x) => x.id === due.id)) show(due.id);
    else say(t(locale, 'cmt.goneLink'));
  }, [due, handle, state, show, say, locale]);

  // Seen while its card is open is read — also what comes meanwhile.
  const news = open !== null && threads?.find((x) => x.id === open)?.unread === true;
  useEffect(() => {
    if (news && talk && open !== null) void talk.mark(open, true).catch(() => undefined);
  }, [news, talk, open]);

  const nameOf = useCallback(
    (id: string) => {
      const all = [...(state?.people.values() ?? [])];
      const p = state?.people.get(id);
      return (p && calledIn(all, p)) || t(locale, 'cmt.someone');
    },
    [state, locale],
  );
  const people = useMemo(
    () =>
      [...(state?.people.values() ?? [])]
        .filter((p) => p.sees && p.id !== me)
        .sort((a, b) => a.name.localeCompare(b.name, locale)),
    [state, locale, me],
  );

  const spotAt = useCallback(
    (at: PagePoint, size?: { w: number; h: number }): Spot => {
      const p = handle?.toScene(at) ?? { x: 0, y: 0 };
      const item = handle?.itemAt(at) ?? null;
      const corner = item ? handle?.itemPlaces(new Set([item])).get(item) : undefined;
      return {
        x: p.x,
        y: p.y,
        ...size,
        ...(item && corner ? { item, dx: p.x - corner.x, dy: p.y - corner.y } : {}),
      };
    },
    [handle],
  );

  if (!talk || !state || !role || me === null) return null;
  return {
    talk,
    state,
    me,
    role,
    may: atLeast(role, 'commenter'),
    on,
    setOn: (next) => {
      turn(next);
      setMoving(null);
      if (next) {
        setHidden(false);
        // The scene lets go of what was chosen: its keys would change it.
        handle?.letGo();
      } else setDraft(null);
    },
    hidden,
    setHidden: (next) => {
      setHidden(next);
      if (next) setOpen(null);
    },
    open,
    show,
    draft,
    setDraft: (at) => {
      if (at) setOpen(null);
      setDraft(at);
    },
    moving,
    setMoving,
    shown,
    setShown,
    unread: state.threads.filter((x) => x.unread && !x.resolved).length,
    kept: kept.current,
    handle,
    nameOf,
    people,
    spotAt,
    error: error?.text ?? null,
    fail,
    say,
  };
}
