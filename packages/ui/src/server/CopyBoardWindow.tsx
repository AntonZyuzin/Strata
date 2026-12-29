import type {
  BoardFacts,
  HomeBackend,
  ServerApi,
  TakenBoard,
  WorkspaceEntry,
} from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useEffect, useRef, useState } from 'react';
import { errorText } from '../errors';
import { download } from '../home/HomeScreen';
import { Failure, Field, Modal } from './parts';

/** A board of a server to be copied, and what of it does not come along. */
export interface BoardToCopy {
  space: string;
  board: string;
  facts: BoardFacts;
  /** Comments one sees on it. */
  comments: number;
  /** The workspaces of this computer; null — a page, which reaches none. */
  workspaces: WorkspaceEntry[] | null;
}

const NEW = '';

/**
 * «Скопировать на компьютер» (06 §21.2, 05 §17): in the desktop app the board
 * goes into a workspace of this computer, or a new one named as the board; a
 * page of a server gives a file that «Импорт…» of the app opens. The board on
 * the server stays as it was, and the two have nothing to do with each other.
 */
export function CopyBoardWindow(props: {
  locale: Locale;
  api: ServerApi;
  what: BoardToCopy;
  /** The device's own workspaces, in the desktop app. */
  home: HomeBackend | undefined;
  /** Null — it went to a file. */
  onDone: (b: TakenBoard | null) => void;
  onClose: () => void;
}) {
  const { locale, api, what, home } = props;
  const { facts, comments } = what;
  const name = facts.name || t(locale, 'note.untitled');
  const [into, setInto] = useState(() => {
    const last = [...(what.workspaces ?? [])].sort((a, b) => b.openedAt - a.openedAt)[0];
    return last?.id ?? NEW;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  /** Closed while the board was on its way here: it is not put anywhere. */
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // «Отмена» has the keys while it goes; what was pressed is off.
  const went = useRef(false);
  useEffect(() => {
    if (busy) cancel.current?.focus();
    else if (went.current) go.current?.focus();
    went.current = busy;
  }, [busy]);

  const file = `${name}.strata.zip`;
  const copy = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const zip = await api.boardArchive(what.space, what.board);
      if (!live.current) return;
      if (home) {
        const taken = await home.takeBoard(zip, into ? { id: into } : { name });
        if (!live.current) return;
        props.onDone(taken);
      } else {
        download(file, zip);
        props.onDone(null);
      }
    } catch (e) {
      if (!live.current) return;
      setError(e);
      setBusy(false);
    }
  };

  const stays = [
    ...(facts.wires > 0 ? [t(locale, 'copy.wires', { n: facts.wires })] : []),
    ...(comments > 0 ? [t(locale, 'copy.comments', { n: comments })] : []),
  ];
  const doing = home ? 'copy.doing' : 'copy.downloading';
  const act = home ? 'copy.do' : 'copy.download';
  return (
    <Modal
      title={t(locale, 'copy.title', { name })}
      className="srv-move"
      onClose={props.onClose}
      onSubmit={() => void copy()}
    >
      <div className="window-body srv-form">
        {home ? (
          <Field label={t(locale, 'server.inSpace')}>
            <select
              className="field"
              data-first
              value={into}
              disabled={busy}
              onChange={(e) => setInto(e.currentTarget.value)}
            >
              {what.workspaces?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
              <option value={NEW}>{t(locale, 'copy.inNew', { name })}</option>
            </select>
          </Field>
        ) : (
          <Field label={t(locale, 'copy.file')}>
            <input
              className="field srv-address"
              readOnly
              value={file}
              title={t(locale, 'copy.fileHint')}
            />
          </Field>
        )}
        {stays.map((said) => (
          <p key={said} className="srv-text srv-quiet srv-cell" title={said}>
            {said}
          </p>
        ))}
        <Failure text={error === null ? null : errorText(locale, error)} />
        <div className="dialog-actions">
          <button ref={cancel} type="button" onClick={props.onClose}>
            {t(locale, 'home.cancel')}
          </button>
          <button
            ref={go}
            type="submit"
            className={busy ? 'srv-move-go' : 'is-default srv-move-go'}
            data-first={!home || undefined}
            disabled={busy}
          >
            {t(locale, busy ? doing : act)}
          </button>
        </div>
      </div>
    </Modal>
  );
}
