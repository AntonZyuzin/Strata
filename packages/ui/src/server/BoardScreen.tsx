import { CoreError } from '@strata/backend';
import { textBeyond } from '@strata/board';
import { type Locale, t } from '@strata/i18n';
import type { LoroDoc } from 'loro-crdt';
import { useEffect, useRef, useState } from 'react';
import { copyText } from '../clipboard';
import { errorText } from '../errors';
import { type BoardUndo, BoardWindow } from '../proto/BoardWindow';
import { CoreDocs, REFUSED_SAID } from '../workspace/docs';
import { WindowGuard } from '../workspace/WindowGuard';
import { useAccess, useServer } from './context';

type Shown =
  | { t: 'opening' }
  | { t: 'open'; name: string; doc: LoroDoc }
  /** Closed to one, or deleted; or its link taken back. */
  | { t: 'gone' }
  | { t: 'failed'; error: unknown };

/** How long a refusal is said over the board; with a text to keep — longer. */
const REFUSED_MS = 10_000;
const REFUSED_TEXT_MS = 60_000;

interface Refusal {
  said: string;
  copy?: () => void;
}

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
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const named = useRef(props.onName);
  named.current = props.onName;
  useEffect(() => {
    if (refusal === null) return;
    const id = setTimeout(() => setRefusal(null), refusal.copy ? REFUSED_TEXT_MS : REFUSED_MS);
    return () => clearTimeout(id);
  }, [refusal]);

  useEffect(() => {
    if (!home) return;
    let live = true;
    const { core, live: events } = home.at(space);
    const failed = (e: unknown) => {
      if (!live) return;
      setRefusal({ said: errorText(localeRef.current, e) });
    };
    const say = (said: Refusal) => {
      if (live) setRefusal(said);
    };
    const docs = new CoreDocs(
      core,
      () => undefined,
      failed,
      (_, mine, why) => {
        if (!live) return;
        setShown({ t: 'opening' });
        void show().then((there) => {
          // Closed to one meanwhile: the screen says so.
          if (!there) return;
          const text = textBeyond(mine, there);
          const copied = (ok: boolean) =>
            say({ said: t(localeRef.current, ok ? 'path.copied' : 'path.uncopied', { text }) });
          say({
            said: t(localeRef.current, REFUSED_SAID[why]),
            ...(text ? { copy: () => void copyText(text).then(copied) } : {}),
          });
        });
      },
    );
    let gone = false;
    const read = async () => {
      const node = await core.node(board);
      if (!live || gone) return;
      named.current?.(node.name);
      return node.name;
    };
    const open = async () => {
      await home.line.open(space);
      const name = await read();
      const doc = await docs.doc(board);
      if (live && !gone && name !== undefined) setShown({ t: 'open', name, doc });
      return doc;
    };
    const show = () =>
      open().catch((e: unknown) => {
        if (live && !gone) setShown(isGone(e) ? { t: 'gone' } : { t: 'failed', error: e });
        return null;
      });
    void show();
    const off = events.subscribe((e) => {
      if (e.type === 'changed') {
        if (e.docs === null || e.docs.includes(`content/${board}`)) {
          void docs.pull(e.docs === null ? null : [`content/${board}`]);
        }
        if (e.graph) {
          void read().then(
            (name) => {
              if (live && !gone && name !== undefined) {
                setShown((s) => (s.t === 'open' ? { ...s, name } : s));
              }
            },
            (e: unknown) => {
              if (live && isGone(e)) {
                gone = true;
                setShown({ t: 'gone' });
              }
            },
          );
        }
      } else if (
        (e.type === 'access' && !e.access.boards[board]) ||
        (e.type === 'state' && e.state === 'signed-out' && props.gone === 'link')
      ) {
        gone = true;
        setShown({ t: 'gone' });
      }
    });
    const leave = () => void docs.flush();
    window.addEventListener('pagehide', leave);
    return () => {
      live = false;
      off();
      window.removeEventListener('pagehide', leave);
      void docs.flush().finally(() => docs.destroy());
    };
  }, [home, space, board, props.gone]);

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
          onChange={() => undefined}
          onNotTaken={() => setRefusal({ said: t(localeRef.current, 'board.notTaken') })}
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
