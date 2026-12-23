import { CoreError } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import type { LoroDoc } from 'loro-crdt';
import { useEffect, useRef, useState } from 'react';
import { errorText } from '../errors';
import { type BoardUndo, BoardWindow } from '../proto/BoardWindow';
import { CoreDocs } from '../workspace/docs';
import { WindowGuard } from '../workspace/WindowGuard';
import { useAccess, useServer } from './context';

type Shown =
  | { t: 'opening' }
  | { t: 'open'; name: string; doc: LoroDoc }
  /** Closed to one, or deleted; or its link taken back. */
  | { t: 'gone' }
  | { t: 'failed'; error: unknown };

/** How long a refusal is said over the board. */
const REFUSED_MS = 10_000;

/** The board is not there for whoever asks: closed, in the trash or deleted. */
const isGone = (e: unknown) =>
  e instanceof CoreError && (e.code === 'closed' || e.code === 'gone' || e.invalid);

/**
 * A board on its own, over the whole screen (ADR-0018): from the list, by
 * its address or its link — also for one who is not in its workspace. Others'
 * edits come in as they are made; closed to one meanwhile, or put in the
 * trash, it says so and nothing of it stays on the screen.
 */
export function BoardScreen(props: {
  locale: Locale;
  space: string;
  board: string;
  thread?: { id: string } | undefined;
  /** How one came: a link's guest is told of the link, not of the owner. */
  gone?: 'link' | undefined;
  onName?: ((name: string) => void) | undefined;
  /** The board's undo for the bar; null — nothing was changed here. */
  onUndo?: ((undo: BoardUndo | null) => void) | undefined;
  /** To its workspace, for one who is in it. */
  onSpace?: ((space: string) => void) | undefined;
  onHome?: (() => void) | undefined;
}) {
  const { locale, space, board } = props;
  const home = useServer()?.home;
  const access = useAccess(space);
  const [shown, setShown] = useState<Shown>({ t: 'opening' });
  const [refusal, setRefusal] = useState<string | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const named = useRef(props.onName);
  named.current = props.onName;
  useEffect(() => {
    if (refusal === null) return;
    const id = setTimeout(() => setRefusal(null), REFUSED_MS);
    return () => clearTimeout(id);
  }, [refusal]);

  useEffect(() => {
    if (!home) return;
    let live = true;
    const { core, live: events } = home.at(space);
    const failed = (e: unknown) => {
      if (!live) return;
      setRefusal(errorText(localeRef.current, e));
    };
    const docs = new CoreDocs(
      core,
      () => undefined,
      failed,
      () => {
        if (!live) return;
        setRefusal(t(localeRef.current, 'server.toast.notTaken'));
        setShown({ t: 'opening' });
        show();
      },
    );
    const read = async () => {
      const node = await core.node(board);
      if (!live) return;
      named.current?.(node.name);
      return node.name;
    };
    const open = async () => {
      await home.line.open(space);
      const name = await read();
      const doc = await docs.doc(board);
      if (live && name !== undefined) setShown({ t: 'open', name, doc });
    };
    const show = () =>
      void open().catch((e: unknown) => {
        if (!live) return;
        setShown(isGone(e) ? { t: 'gone' } : { t: 'failed', error: e });
      });
    show();
    const off = events.subscribe((e) => {
      if (e.type === 'changed') {
        if (e.docs === null || e.docs.includes(`content/${board}`)) {
          void docs.pull(e.docs === null ? null : [`content/${board}`]);
        }
        if (e.graph) {
          void read().then(
            (name) => {
              if (name !== undefined) setShown((s) => (s.t === 'open' ? { ...s, name } : s));
            },
            (e: unknown) => {
              if (live && isGone(e)) setShown({ t: 'gone' });
            },
          );
        }
      } else if (e.type === 'access' && !e.access.boards[board]) setShown({ t: 'gone' });
    });
    const leave = () => void docs.flush();
    window.addEventListener('pagehide', leave);
    return () => {
      live = false;
      off();
      window.removeEventListener('pagehide', leave);
      void docs.flush().finally(() => docs.destroy());
    };
  }, [home, space, board]);

  if (shown.t === 'opening') {
    return (
      <main className="srv-notice" aria-busy="true">
        <p className="home-loading">{t(locale, 'ws.loading')}</p>
      </main>
    );
  }
  if (shown.t !== 'open') {
    const link = props.gone === 'link';
    return (
      <main className="srv-notice">
        <h1 className="home-group">
          {shown.t === 'failed'
            ? errorText(locale, shown.error)
            : t(locale, link ? 'boardTab.noLink' : 'boardTab.gone')}
        </h1>
        {shown.t === 'gone' ? (
          <p className="srv-text">
            {t(locale, link ? 'boardTab.noLinkHint' : 'boardTab.goneHint')}
          </p>
        ) : null}
        {props.onHome ? (
          <button type="button" className="is-default" onClick={props.onHome}>
            {t(locale, 'boardTab.toHome')}
          </button>
        ) : null}
      </main>
    );
  }
  return (
    <main className="srv-board-screen" aria-label={shown.name}>
      <WindowGuard locale={locale} kind="board" title={shown.name} onClose={() => props.onHome?.()}>
        <BoardWindow
          locale={locale}
          name={shown.name}
          doc={shown.doc}
          ids={{ workspace: space, board }}
          alone={{
            onSpace: access?.role && props.onSpace ? () => props.onSpace?.(space) : undefined,
            refusal,
            onUndo: props.onUndo,
          }}
          mode="full"
          thread={props.thread}
          onChange={() => setRefusal(null)}
          onFocus={() => undefined}
          onEscape={() => undefined}
          onClose={() => props.onHome?.()}
          onReady={(handle) => {
            // For e2e: the scene of the open board.
            (window as unknown as { __strataBoard?: unknown }).__strataBoard = handle;
          }}
        />
      </WindowGuard>
    </main>
  );
}
