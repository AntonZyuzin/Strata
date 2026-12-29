import {
  atLeast,
  type BoardRow,
  type Core,
  type Me,
  newId,
  type ServerHome,
  type SpaceRow,
} from '@strata/backend';
import { formatAgo, type Locale, t } from '@strata/i18n';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { errorText } from '../errors';
import { Icon } from '../icons/Icon';
import type { Shared } from './AccessWindow';
import { hostOf } from './page';
import { Confirm, Failure, Field, Modal, MoreButton, roleName } from './parts';
import { saveArchive } from './saveArchive';

type Dialog =
  | { t: 'space' }
  | { t: 'board' }
  | { t: 'renameSpace'; space: SpaceRow }
  | { t: 'removeSpace'; space: SpaceRow }
  | { t: 'leaveSpace'; space: SpaceRow }
  | { t: 'renameBoard'; board: BoardRow };

/** World points between a new board and what stands on the workspace already. */
const STEP = 220;

/** How long a board put in the trash may be taken back at once, as on the canvas. */
const TRASHED_MS = 10_000;

/** A new board beside what the root network holds; its id back. */
async function putBoard(core: Core, name: string, label: string): Promise<string> {
  const { root } = await core.workspace();
  const view = await core.view(root);
  const right = view.nodes.reduce<{ x: number; y: number } | null>(
    (r, n) => (!r || n.x > r.x ? n : r),
    null,
  );
  const id = newId();
  const at = right ? { x: right.x + STEP, y: right.y } : { x: 0, y: 0 };
  await core.apply([{ op: 'createNode', id, kind: 'board', name, net: root, ...at }], {
    key: 'proto.change.create',
    params: { name: label },
  });
  return id;
}

/**
 * The home of a server (06 §16.1, ADR-0018): the workspaces one is in, as
 * cards, and the boards — one's own and those opened to one — as rows with
 * who owns them and who sees them. A board is shared from its row.
 */
export function ServerHomeScreen(props: {
  locale: Locale;
  home: ServerHome;
  me: Me;
  /** Grows as the server says its lists changed. */
  lists: number;
  /** The desktop's way back to the device: the server is named beside it. */
  back?: (() => void) | undefined;
  name: string;
  origin: string;
  onSpace: (id: string) => void;
  onBoard: (b: Pick<BoardRow, 'space' | 'id' | 'name'>) => void;
  onShare: (what: Shared) => void;
  /** «Скопировать на компьютер…» of a board (06 §21.2). */
  onCopy?: ((space: string, board: string) => void) | undefined;
  /** A word of the shell's, among this screen's own. */
  toast?: ReactNode;
}) {
  const { locale, home, me, lists } = props;
  const { api } = home;
  const [spaces, setSpaces] = useState<SpaceRow[] | null>(null);
  const [boards, setBoards] = useState<BoardRow[] | null>(null);
  const [pictures, setPictures] = useState<ReadonlyMap<string, string>>(new Map());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    items: MenuEntry[];
    label: string;
  } | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  /** The board just put in the trash: said till the time to take it back is out. */
  const [trashed, setTrashed] = useState<BoardRow | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const readSeq = useRef(0);
  const read = useCallback(async () => {
    const seq = ++readSeq.current;
    const [s, b] = await Promise.all([api.spaces(), api.boards()]);
    if (seq !== readSeq.current) return;
    setSpaces(s);
    setBoards(b);
  }, [api]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `lists` — the server said they changed
  useEffect(() => {
    let live = true;
    read().catch((e: unknown) => live && setFailed(e));
    return () => {
      live = false;
    };
  }, [read, lists]);

  // The cards' pictures as object URLs, freed as the list changes or the screen goes.
  const ids = spaces?.map((s) => s.id).join(' ') ?? '';
  useEffect(() => {
    let live = true;
    const urls = new Map<string, string>();
    void Promise.all(
      ids.split(' ').map(async (id) => {
        const png = id ? await home.preview(id).catch(() => null) : null;
        if (!live || !png) return;
        urls.set(id, URL.createObjectURL(new Blob([new Uint8Array(png)], { type: 'image/png' })));
      }),
    ).then(() => live && setPictures(urls));
    return () => {
      live = false;
      for (const u of urls.values()) URL.revokeObjectURL(u);
    };
  }, [home, ids]);

  const run = async (f: () => Promise<unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed(null);
    try {
      await f();
      setDialog(null);
      await read();
    } catch (e) {
      setFailed(e);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  /** A window asks: what failed before is not its own. */
  const ask = (d: Dialog | null) => {
    setFailed(null);
    setDialog(d);
  };
  const cancel = () => ask(null);

  /** A new board, in a workspace chosen or a new one of its own; opened at once. */
  const createBoard = (name: string, space: string | null) =>
    run(async () => {
      const ws = space ?? (await api.createSpace(t(locale, 'server.mySpace'))).id;
      await home.line.open(ws);
      const id = await putBoard(home.at(ws).core, name, name);
      props.onBoard({ space: ws, id, name });
    });

  const writable = (spaces ?? []).filter((s) => atLeast(s.role, 'editor'));

  const spaceMenu = (s: SpaceRow): MenuEntry[] => [
    { label: t(locale, 'home.openCard'), onSelect: () => props.onSpace(s.id) },
    {
      label: t(locale, 'members.open'),
      onSelect: () => props.onShare({ t: 'space', space: s.id, name: s.name }),
    },
    ...(s.role === 'owner'
      ? [
          {
            label: t(locale, 'home.rename'),
            onSelect: () => ask({ t: 'renameSpace', space: s }),
          },
        ]
      : []),
    {
      label: t(locale, 'home.export'),
      onSelect: () => void run(() => saveArchive(api, s)),
    },
    s.role === 'owner'
      ? {
          label: t(locale, 'home.remove'),
          separated: true,
          onSelect: () => ask({ t: 'removeSpace', space: s }),
        }
      : {
          label: t(locale, 'server.leaveSpace'),
          separated: true,
          onSelect: () => ask({ t: 'leaveSpace', space: s }),
        },
  ];

  const boardsTop = useRef<HTMLHeadingElement>(null);
  const takeBack = useRef<HTMLButtonElement>(null);
  /** The word of the trash goes; the focus, if it was there, to the boards. */
  const settle = useCallback(() => {
    if (document.activeElement === takeBack.current) boardsTop.current?.focus();
    setTrashed(null);
  }, []);
  useEffect(() => {
    if (!trashed) return;
    // The row it was chosen in is gone: the next step is here.
    takeBack.current?.focus();
    const id = setTimeout(settle, TRASHED_MS);
    return () => clearTimeout(id);
  }, [trashed, settle]);

  /**
   * One's own board to the trash and back (05 §16 rule 5): also of a
   * workspace one is no longer in, where its canvas is closed to them.
   */
  const trash = (b: BoardRow, back = false) =>
    run(async () => {
      const had = home.line.isOpen(b.space);
      await home.line.open(b.space);
      try {
        await home.at(b.space).core.apply([{ op: back ? 'restore' : 'trash', ids: [b.id] }], {
          key: back ? 'ws.change.restore' : 'proto.change.delete',
          params: back ? { name: b.name } : { n: 1 },
        });
      } finally {
        if (!had) home.line.leave(b.space);
      }
      if (back) settle();
      else setTrashed(b);
    });

  const share = (b: BoardRow) =>
    props.onShare({ t: 'board', space: b.space, board: b.id, name: b.name });
  const boardMenu = (b: BoardRow): MenuEntry[] => [
    { label: t(locale, 'home.openCard'), onSelect: () => props.onBoard(b) },
    { label: t(locale, 'share.open'), onSelect: () => share(b) },
    ...(props.onCopy
      ? [
          {
            label: t(locale, 'copy.open'),
            onSelect: () => props.onCopy?.(b.space, b.id),
          },
        ]
      : []),
    ...(atLeast(b.role, 'editor')
      ? [
          {
            label: t(locale, 'home.rename'),
            onSelect: () => ask({ t: 'renameBoard', board: b }),
          },
        ]
      : []),
    ...(b.via === 'person' || b.via === 'link'
      ? [
          {
            label: t(locale, 'server.leaveBoard'),
            separated: true,
            onSelect: () => void run(() => api.removeBoardPerson(b.space, b.id, me.id)),
          },
        ]
      : []),
    ...(b.role === 'owner'
      ? [
          {
            label: t(locale, 'server.trashBoard'),
            separated: true,
            onSelect: () => void trash(b),
          },
        ]
      : []),
  ];

  /** Who sees a board: one's own — with whom it is shared, another's — what one may. */
  const access = (b: BoardRow): string => {
    if (b.role !== 'owner') return roleName(locale, b.role);
    const s = b.shared;
    if (s?.link) return t(locale, 'server.shared.link');
    if (s?.everyone) return t(locale, 'server.shared.everyone');
    if (s && s.people > 0) return t(locale, 'server.shared.people', { n: s.people });
    return t(locale, 'server.only.me');
  };
  const accessHint = (b: BoardRow): string => {
    const s = b.shared;
    if (b.role !== 'owner' || !s) return access(b);
    const all = [
      ...(s.people > 0 ? [t(locale, 'server.shared.people', { n: s.people })] : []),
      ...(s.everyone
        ? [`${t(locale, 'server.shared.everyone')}: ${roleName(locale, s.everyone)}`]
        : []),
      ...(s.link ? [`${t(locale, 'server.shared.link')}: ${roleName(locale, s.link)}`] : []),
    ];
    return all.length > 0 ? all.join(' · ') : t(locale, 'server.closed');
  };

  const error = failed === null ? null : errorText(locale, failed);
  return (
    <main className="home srv-home" aria-label={t(locale, 'home.title')}>
      {error && dialog === null ? (
        <p className="home-error srv-home-error" role="alert" title={error}>
          {error}
        </p>
      ) : null}
      {props.back ? (
        <nav className="srv-crumb" aria-label={t(locale, 'servers.title')}>
          <button
            type="button"
            className="srv-crumb-back"
            title={t(locale, 'servers.back')}
            onClick={props.back}
          >
            <Icon name="back" />
            <span className="srv-cell">{t(locale, 'home.desktop')}</span>
          </button>
          <strong className="srv-cell" title={props.name}>
            {props.name}
          </strong>
          <span className="srv-cell srv-quiet" title={props.origin}>
            {hostOf(props.origin)}
          </span>
        </nav>
      ) : null}
      <section className="srv-group" aria-labelledby="srv-spaces">
        <div className="srv-group-top">
          <h1 id="srv-spaces" className="home-group" tabIndex={-1}>
            {t(locale, 'server.spaces')}
          </h1>
          {me.mayCreate ? (
            <button
              type="button"
              className={
                spaces?.length === 0
                  ? 'is-default home-action srv-new-space'
                  : 'home-action srv-new-space'
              }
              disabled={busy}
              onClick={() => ask({ t: 'space' })}
            >
              {t(locale, 'home.new')}
            </button>
          ) : null}
        </div>
        {spaces?.length === 0 ? (
          <p className="home-empty">
            {t(locale, me.mayCreate ? 'server.noSpaces' : 'server.noSpacesGuest')}
          </p>
        ) : null}
        <ul className="home-grid" aria-labelledby="srv-spaces">
          {spaces?.map((s) => {
            const meta =
              s.role === 'owner'
                ? t(locale, 'server.spaceEdited', { when: formatAgo(locale, s.editedAt) })
                : t(locale, 'server.ownerIs', { name: s.owner.name });
            const png = pictures.get(s.id);
            const label = t(locale, 'home.actions', { name: s.name });
            return (
              <li
                key={s.id}
                className="home-card"
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, items: spaceMenu(s), label });
                }}
              >
                <button
                  type="button"
                  className="home-open"
                  title={s.name}
                  disabled={busy}
                  onClick={() => props.onSpace(s.id)}
                >
                  <span className="home-preview st-pattern-50" aria-hidden="true">
                    {png ? <img src={png} alt="" /> : <b>{[...s.name][0] ?? '·'}</b>}
                  </span>
                  <span className="home-name">{s.name}</span>
                  <span className="home-meta" title={meta}>
                    {meta}
                  </span>
                </button>
                <div className="home-icons">
                  <MoreButton
                    label={label}
                    disabled={busy}
                    onOpen={(x, y) => setMenu({ x, y, items: spaceMenu(s), label })}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="srv-group" aria-labelledby="srv-boards">
        <div className="srv-group-top">
          <h2
            ref={boardsTop}
            id="srv-boards"
            className="home-group"
            tabIndex={-1}
            title={t(locale, 'server.boardsHint')}
          >
            {t(locale, 'server.boards')}
          </h2>
          {me.mayCreate || writable.length > 0 ? (
            <button
              type="button"
              className={
                spaces && spaces.length > 0
                  ? 'is-default home-action srv-new-board'
                  : 'home-action srv-new-board'
              }
              disabled={busy}
              onClick={() => ask({ t: 'board' })}
            >
              {t(locale, 'server.newBoard')}
            </button>
          ) : null}
        </div>
        {boards?.length === 0 ? <p className="home-empty">{t(locale, 'server.noBoards')}</p> : null}
        {boards && boards.length > 0 ? (
          <div className="srv-boards">
            <div className="srv-board srv-board-head" aria-hidden="true">
              <div className="srv-board-line">
                <span />
                {(['name', 'owner', 'access', 'space', 'edited'] as const).map((c) => (
                  <span key={c} className="srv-cell">
                    {t(locale, `server.columns.${c}`)}
                  </span>
                ))}
              </div>
            </div>
            <ul aria-labelledby="srv-boards">
              {boards.map((b) => {
                const label = t(locale, 'home.actions', { name: b.name });
                const mine = b.role === 'owner';
                return (
                  <li
                    key={`${b.space}/${b.id}`}
                    className="srv-board"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ x: e.clientX, y: e.clientY, items: boardMenu(b), label });
                    }}
                  >
                    <button
                      type="button"
                      className="srv-board-line srv-board-open"
                      disabled={busy}
                      onClick={() => props.onBoard(b)}
                    >
                      <Icon name="board" />
                      <span className="srv-cell" title={b.name}>
                        {b.name || t(locale, 'note.untitled')}
                      </span>
                      <span className="srv-cell srv-quiet" title={b.owner.name}>
                        {mine ? t(locale, 'server.you') : b.owner.name}
                      </span>
                      <span className="srv-cell srv-quiet" title={accessHint(b)}>
                        {access(b)}
                      </span>
                      <span className="srv-cell srv-quiet" title={b.spaceName ?? undefined}>
                        {b.spaceName}
                      </span>
                      <span className="srv-cell srv-quiet">{formatAgo(locale, b.editedAt)}</span>
                    </button>
                    <button type="button" className="srv-board-share" onClick={() => share(b)}>
                      {t(locale, 'share.open')}
                    </button>
                    <MoreButton
                      label={label}
                      disabled={busy}
                      onOpen={(x, y) => setMenu({ x, y, items: boardMenu(b), label })}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </section>
      <ul className="toasts srv-toasts" aria-live="polite">
        {trashed ? (
          <li className="toast">
            <span title={t(locale, 'server.boardTrashed', { name: trashed.name })}>
              {t(locale, 'server.boardTrashed', { name: trashed.name })}
            </span>
            <button ref={takeBack} type="button" onClick={() => void trash(trashed, true)}>
              {t(locale, 'ws.restore')}
            </button>
          </li>
        ) : null}
        {props.toast}
      </ul>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.label}
          items={menu.items}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {dialog?.t === 'space' || dialog?.t === 'renameSpace' ? (
        <NameDialog
          locale={locale}
          title={t(locale, dialog.t === 'space' ? 'home.new' : 'home.rename')}
          initial={dialog.t === 'space' ? t(locale, 'home.untitled') : dialog.space.name}
          action={t(locale, dialog.t === 'space' ? 'home.create' : 'home.save')}
          busy={busy}
          error={error}
          onCancel={cancel}
          onCommit={(name) =>
            void run(async () => {
              if (dialog.t === 'renameSpace') await api.renameSpace(dialog.space.id, name);
              else props.onSpace((await api.createSpace(name)).id);
            })
          }
        />
      ) : null}
      {dialog?.t === 'renameBoard' ? (
        <NameDialog
          locale={locale}
          title={t(locale, 'home.rename')}
          initial={dialog.board.name}
          action={t(locale, 'home.save')}
          busy={busy}
          error={error}
          onCancel={cancel}
          onCommit={(name) =>
            void run(async () => {
              const { space, id } = dialog.board;
              const had = home.line.isOpen(space);
              await home.line.open(space);
              try {
                await home.at(space).core.apply([{ op: 'rename', id, name }], {
                  key: 'proto.change.rename',
                  params: { name },
                });
              } finally {
                if (!had) home.line.leave(space);
              }
            })
          }
        />
      ) : null}
      {dialog?.t === 'board' ? (
        <BoardDialog
          locale={locale}
          spaces={writable}
          mayCreate={me.mayCreate}
          busy={busy}
          error={error}
          onCancel={cancel}
          onCreate={(name, space) => void createBoard(name, space)}
        />
      ) : null}
      {dialog?.t === 'removeSpace' || dialog?.t === 'leaveSpace' ? (
        <Confirm
          locale={locale}
          title={t(locale, dialog.t === 'removeSpace' ? 'home.removeAsk' : 'server.leaveSpaceAsk', {
            name: dialog.space.name,
          })}
          text={t(
            locale,
            dialog.t === 'removeSpace' ? 'server.removeText' : 'server.leaveSpaceText',
          )}
          action={t(locale, dialog.t === 'removeSpace' ? 'home.remove' : 'server.leave')}
          deletes={dialog.t === 'removeSpace'}
          busy={busy}
          error={error}
          onCancel={cancel}
          onConfirm={() =>
            void run(() =>
              dialog.t === 'removeSpace'
                ? api.deleteSpace(dialog.space.id)
                : api.removeMember(dialog.space.id, me.id),
            )
          }
        />
      ) : null}
    </main>
  );
}

/** A name asked for: of a new workspace, of a workspace or a board renamed. */
function NameDialog(props: {
  locale: Locale;
  title: string;
  initial: string;
  action: string;
  busy: boolean;
  error: string | null;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const { locale } = props;
  const [name, setName] = useState(props.initial);
  const ok = name.trim() !== '' && !props.busy;
  return (
    <Modal
      title={props.title}
      onClose={props.onCancel}
      onSubmit={() => ok && props.onCommit(name.trim())}
    >
      <div className="window-body srv-form">
        <Field label={t(locale, 'home.name')}>
          <input
            className="field"
            data-first
            value={name}
            maxLength={120}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        <Failure text={props.error} />
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            {t(locale, 'home.cancel')}
          </button>
          <button type="submit" className="is-default" disabled={!ok}>
            {props.action}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** A new board: its name, and the workspace it goes into — or one of its own. */
function BoardDialog(props: {
  locale: Locale;
  spaces: readonly SpaceRow[];
  mayCreate: boolean;
  busy: boolean;
  error: string | null;
  onCreate: (name: string, space: string | null) => void;
  onCancel: () => void;
}) {
  const { locale, spaces } = props;
  const [name, setName] = useState('');
  const [space, setSpace] = useState(spaces[0]?.id ?? '');
  const ok = name.trim() !== '' && !props.busy;
  return (
    <Modal
      title={t(locale, 'server.newBoard')}
      onClose={props.onCancel}
      onSubmit={() => ok && props.onCreate(name.trim(), space || null)}
    >
      <div className="window-body srv-form">
        <Field label={t(locale, 'home.name')}>
          <input
            className="field"
            data-first
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        <Field label={t(locale, 'server.inSpace')}>
          <select className="field" value={space} onChange={(e) => setSpace(e.currentTarget.value)}>
            {spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            {props.mayCreate ? <option value="">{t(locale, 'server.inNewSpace')}</option> : null}
          </select>
        </Field>
        <Failure text={props.error} />
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            {t(locale, 'home.cancel')}
          </button>
          <button type="submit" className="is-default" disabled={!ok}>
            {t(locale, 'home.create')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
