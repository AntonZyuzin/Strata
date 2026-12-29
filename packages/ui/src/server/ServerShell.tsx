import {
  type BoardRow,
  countComments,
  type KnownAccount,
  type Me,
  type Opened,
  ServerError,
  type ServerHome,
  type ServerInfo,
  type TakenBoard,
} from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { errorText } from '../errors';
import type { Prefs } from '../prefs';
import type { BoardUndo } from '../proto/BoardWindow';
import { SettingsScreen } from '../settings/SettingsScreen';
import { type Tab, TabBar } from '../TabBar';
import { WelcomeWindow } from '../WelcomeWindow';
import { HelpWindow } from '../workspace/HelpWindow';
import {
  type UndoState,
  type WorkspaceBridge,
  WorkspaceScreen,
} from '../workspace/WorkspaceScreen';
import { AccessWindow, type Shared } from './AccessWindow';
import { AdminWindow } from './AdminWindow';
import { BoardScreen } from './BoardScreen';
import { type BoardToCopy, CopyBoardWindow } from './CopyBoardWindow';
import { NoticesButton } from './comments/NoticesButton';
import { ServerContext, type ServerScope, useOnlyLooks } from './context';
import type { DeviceSide } from './DeviceServers';
import { LinkStrip } from './LinkStrip';
import { ProfileWindow } from './ProfileWindow';
import { calledIn, forgetTabs, type Place, placeOf, showPlace, tabsKey } from './page';
import { Avatar, usePressedFocus } from './parts';
import { ServerHomeScreen } from './ServerHomeScreen';
import { saveArchive } from './saveArchive';

/** A tab: a workspace, or a board of it on its own. */
interface ServerTab extends Tab {
  space: string;
  board?: string;
}

const boardTab = (space: string, board: string, name: string): ServerTab => ({
  id: `${space}/${board}`,
  name,
  icon: 'board',
  space,
  board,
});

function loadTabs(me: string): ServerTab[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(tabsKey(me)) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v.flatMap((x: Partial<ServerTab> | null) =>
      typeof x?.space === 'string' && typeof x.name === 'string'
        ? typeof x.board === 'string'
          ? [boardTab(x.space, x.board, x.name)]
          : [{ id: x.space, space: x.space, name: x.name }]
        : [],
    );
  } catch {
    return [];
  }
}

type Screen =
  | { t: 'home' }
  | { t: 'space'; opened: Opened }
  | { t: 'board'; space: string; board: string; thread?: { id: string } | undefined };

type Over = 'settings' | 'welcome' | 'keys' | 'profile' | 'admin';

/** How long it is said that a board is copied, with the way to it: as a toast with a step, ms. */
const COPIED_MS = 10_000;

/** A viewer is told so before a step is refused. */
function OnlyLooks({ locale }: { locale: Locale }) {
  return useOnlyLooks() ? (
    <span className="srv-only-looks">{t(locale, 'role.onlyLook')}</span>
  ) : null;
}

/**
 * The home and the open tabs on a server (ADR-0018), under the same bar as
 * the device's: workspaces, and boards on their own — one may be let in to a
 * board alone. Who one is stands at the bar's right end, with the way to
 * one's profile, the server and out.
 */
export function ServerShell(props: {
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  home: ServerHome;
  info: ServerInfo;
  me: Me;
  onMe: (me: Me) => void;
  /** What the address asked for as the page opened. */
  place: Place;
  origin: string;
  /** The server is open in the desktop app. */
  device?: DeviceSide | undefined;
  onAbout: () => void;
  /** Signed out: `put` — by the server, not by oneself. */
  onOut: (put: boolean) => void;
}) {
  const { prefs, home, me, device } = props;
  const locale = prefs.locale;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const [tabs, setTabs] = useState<ServerTab[]>(() => loadTabs(me.id));
  const tabsNow = useRef(tabs);
  tabsNow.current = tabs;
  const [screen, setScreen] = useState<Screen>({ t: 'home' });
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  /** The undo of the board open on its own. */
  const [boardUndo, setBoardUndo] = useState<BoardUndo | null>(null);
  const [over, setOver] = useState<Over | null>(null);
  const [noticesOpen, setNoticesOpen] = useState(false);
  const [shared, setShared] = useState<Shared | null>(null);
  /** «Скопировать на компьютер» (06 §21.2), and the board it has just copied. */
  const [copying, setCopying] = useState<BoardToCopy | null>(null);
  const [copied, setCopied] = useState<{ name: string; b: TakenBoard } | null>(null);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(null), COPIED_MS);
    return () => clearTimeout(id);
  }, [copied]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** The lists changed on the server: the home reads them again. */
  const [lists, setLists] = useState(0);
  const bridge = useRef<WorkspaceBridge | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const picture = useRef<Promise<void>>(Promise.resolve());
  const busy = useRef(false);
  const out = useRef(props.onOut);
  out.current = props.onOut;

  useEffect(() => {
    try {
      localStorage.setItem(
        tabsKey(me.id),
        JSON.stringify(tabs.map(({ space, board, name }) => ({ space, board, name }))),
      );
    } catch {
      // Tabs are a convenience; private windows may refuse storage.
    }
  }, [tabs, me.id]);

  // A workspace or a board renamed elsewhere, or closed to one: its tab follows.
  useEffect(() => {
    const read = async () => {
      // One opened while the lists are on their way may not be in them yet.
      const asked = new Set(tabsNow.current.map((tab) => tab.id));
      const [spaces, boards] = await Promise.all([home.api.spaces(), home.api.boards()]);
      const names = new Map<string, string>(spaces.map((s) => [s.id, s.name]));
      for (const b of boards) names.set(`${b.space}/${b.id}`, b.name);
      setTabs((ts) =>
        ts.flatMap((tab) => {
          const name = names.get(tab.id);
          if (name === undefined) return asked.has(tab.id) ? [] : [tab];
          return [name === tab.name ? tab : { ...tab, name }];
        }),
      );
    };
    void read().catch(() => undefined);
    return home.line.subscribe((e) => {
      if (e.type === 'lists') {
        setLists((n) => n + 1);
        void read().catch(() => undefined);
      } else if (e.type === 'state' && e.state === 'signed-out') out.current(true);
    });
  }, [home]);

  const act = useCallback(async (f: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(localeRef.current, e));
    } finally {
      busy.current = false;
    }
  }, []);

  const away = async () => {
    const b = bridge.current;
    bridge.current = null;
    if (b) picture.current = (await b.leave()).picture;
  };

  const addTab = useCallback((tab: ServerTab) => {
    setTabs((ts) =>
      ts.some((x) => x.id === tab.id) ? ts.map((x) => (x.id === tab.id ? tab : x)) : [...ts, tab],
    );
  }, []);

  const showSpace = useCallback(
    (opened: Opened) => {
      const { id, name } = opened.workspace;
      addTab({ id, space: id, name });
      setScreen({ t: 'space', opened });
      showPlace({ t: 'space', space: id });
    },
    [addTab],
  );

  const toHome = async () => {
    await picture.current;
    await home.close();
    setBoardUndo(null);
    setScreen({ t: 'home' });
    setLists((n) => n + 1);
    showPlace({ t: 'home' });
  };

  const openSpace = async (id: string) => {
    await away();
    setBoardUndo(null);
    try {
      showSpace(await home.open(id));
    } catch (e) {
      await toHome();
      throw e;
    }
  };

  const openBoard = async (space: string, board: string, name: string, thread?: string) => {
    if (screen.t !== 'board' || screen.space !== space || screen.board !== board) {
      await away();
      await home.close();
      setBoardUndo(null);
      addTab(boardTab(space, board, name));
    }
    setScreen({ t: 'board', space, board, thread: thread ? { id: thread } : undefined });
    showPlace({ t: 'board', space, board, ...(thread ? { thread } : {}) });
  };

  // What the address asked for, once.
  const start = useRef<Place | null>(props.place);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the page's address, once
  useEffect(() => {
    const at = start.current;
    start.current = null;
    if (!at || at.t === 'home') return;
    void act(async () => {
      try {
        if (at.t === 'space') await openSpace(at.space);
        else if (at.t === 'board') await openBoard(at.space, at.board, '…', at.thread);
        else {
          const b = await home.api.openLink(at.token);
          await openBoard(b.space, b.id, '…', at.thread);
        }
      } catch (e) {
        await toHome();
        // A link taken back, a workspace closed to one: said over the home.
        if (at.t === 'link' && e instanceof ServerError && e.code === 'no-link') {
          setError(t(localeRef.current, 'boardTab.noLinkHint'));
        } else throw e;
      }
    });
  }, []);

  // A comment's link followed on this very page: only the part after `#` changes.
  useEffect(() => {
    const turn = () => {
      const at = placeOf(location.pathname, location.hash);
      if (at.t !== 'board' || !at.thread) return;
      const thread = { id: at.thread };
      setScreen((s) => (s.t === 'board' && s.board === at.board ? { ...s, thread } : s));
    };
    window.addEventListener('hashchange', turn);
    return () => window.removeEventListener('hashchange', turn);
  }, []);

  const active =
    screen.t === 'home'
      ? null
      : screen.t === 'space'
        ? screen.opened.workspace.id
        : `${screen.space}/${screen.board}`;

  const goHome = () => {
    setOver(null);
    if (screen.t === 'home') return;
    void act(async () => {
      await away();
      await toHome();
    });
  };

  const select = (tab: ServerTab) =>
    tab.board ? openBoard(tab.space, tab.board, tab.name) : openSpace(tab.space);

  const close = (id: string) =>
    void act(async () => {
      const at = tabs.findIndex((x) => x.id === id);
      const gone = tabs[at];
      const rest = tabs.filter((x) => x.id !== id);
      setTabs(rest);
      const release = gone && !rest.some((x) => x.space === gone.space);
      if (release && id !== active) await home.release(gone.space);
      if (id !== active) return;
      await away();
      if (release) await home.release(gone.space);
      const next = rest[Math.min(at, rest.length - 1)];
      if (next) await select(next);
      else await toHome();
    });

  const save =
    screen.t === 'space'
      ? () =>
          void act(async () => {
            await bridge.current?.save();
            await saveArchive(home.api, screen.opened.workspace);
          })
      : undefined;

  const create = me.mayCreate
    ? () =>
        void act(async () => {
          setOver(null);
          await away();
          showSpace(await home.create(t(locale, 'home.untitled')));
        })
    : undefined;

  const deviceHome = device?.home;
  const { boardMax } = props.info;
  const scope = useMemo<ServerScope>(
    () => ({
      home,
      origin: props.origin,
      // What stays behind is known before the window is there: nothing moves in it then.
      copy: (space, board) =>
        void act(async () => {
          if (home.line.state !== 'online') throw new ServerError('offline', 'no line');
          // A server of before boards were copied knows of no such thing (05 §17).
          if (boardMax === undefined) throw new ServerError('older', 'no boards');
          const had = home.line.isOpen(space);
          await home.line.open(space);
          try {
            const [facts, comments, here] = await Promise.all([
              home.at(space).core.boardFacts(board),
              countComments(home.line, space, board),
              deviceHome?.home(),
            ]);
            const workspaces = here?.workspaces.filter((w) => !w.missing) ?? null;
            setCopying({ space, board, facts, comments, workspaces });
          } finally {
            if (!had) home.line.leave(space);
          }
        }),
      share: (space, board) =>
        void home
          .at(space)
          .core.node(board)
          .then((n) => setShared({ t: 'board', space, board, name: n.name }))
          .catch((e: unknown) => setError(errorText(localeRef.current, e))),
    }),
    [home, props.origin, deviceHome, boardMax, act],
  );

  /** What one had open here is named by one's tabs: they go as one goes. */
  const gone = () => {
    forgetTabs((id) => id === me.id);
    props.onOut(false);
  };
  const signOut = () =>
    void act(async () => {
      await away();
      let told = true;
      await home.api.logout().catch((e: unknown) => {
        if (e instanceof ServerError && e.status === 401) return;
        // The desktop's token is gone from the device all the same.
        if (device && e instanceof ServerError && e.code === 'offline') told = false;
        else throw e;
      });
      if (device) {
        forgetTabs((id) => id === me.id);
        device.onLeave(told ? undefined : t(localeRef.current, 'servers.leftSilently'));
      } else gone();
    });

  /** The accounts of this server one has on this device, one's own among them. */
  const [known, setKnown] = useState<KnownAccount[]>([]);
  useEffect(() => {
    let live = true;
    void device?.desk.servers().then(
      (servers) => {
        if (live) setKnown(servers.find((s) => s.origin === props.origin)?.accounts ?? []);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [device?.desk, props.origin]);
  const others = known.filter((a) => a.id !== me.id);

  /** Everything of the open workspace is written, then the place changes. */
  const leave = (to: () => void) =>
    void act(async () => {
      await away();
      to();
    });
  const back = device ? () => leave(() => device.onLeave()) : undefined;

  /** The copy is there: said where one is, with the way to it (06 §21.2). */
  const tellCopied = (name: string, b: TakenBoard) => {
    const params = { name, space: b.workspace.name };
    if (screen.t !== 'space' || !bridge.current) setCopied({ name, b });
    else bridge.current.say('copy.done', params, 'home.openCard', () => toCopy(b));
  };
  const toCopy = (b: TakenBoard) =>
    leave(() => device?.onLeave(undefined, { workspace: b.workspace.id, board: b.board }));
  const copiedText = copied
    ? t(locale, 'copy.done', { name: copied.name, space: copied.b.workspace.name })
    : '';
  const copiedToast = copied ? (
    <li className="toast">
      <span title={copiedText}>{copiedText}</span>
      <button type="button" onClick={() => toCopy(copied.b)}>
        {t(locale, 'home.openCard')}
      </button>
    </li>
  ) : null;

  const entries: MenuEntry[] = [
    { label: t(locale, 'account.profile'), onSelect: () => setOver('profile') },
    ...(me.admin ? [{ label: t(locale, 'account.admin'), onSelect: () => setOver('admin') }] : []),
    ...(device
      ? [
          ...others.map((a, i) => ({
            label: t(locale, 'servers.as', { name: calledIn(known, a) }),
            separated: i === 0,
            onSelect: () => leave(() => device.onAccount(a)),
          })),
          {
            label: t(locale, 'servers.another'),
            separated: others.length === 0,
            onSelect: () => leave(() => device.onAccount(null)),
          },
          {
            label: t(locale, 'servers.back'),
            separated: true,
            onSelect: () => leave(() => device.onLeave()),
          },
        ]
      : []),
    { label: t(locale, 'account.signOut'), separated: !device, onSelect: signOut },
  ];
  const whoAmI = t(locale, 'account.menu', { name: me.name });
  const pressed = usePressedFocus();

  return (
    <ServerContext.Provider value={scope}>
      <div className="app" {...pressed}>
        <TabBar
          locale={locale}
          tabs={tabs}
          active={pending ?? active}
          settings={over === 'settings'}
          onSettings={() => setOver((o) => (o === 'settings' ? null : 'settings'))}
          undo={
            screen.t === 'space'
              ? (undo ?? undefined)
              : screen.t === 'board' && boardUndo
                ? {
                    canUndo: boardUndo.canUndo,
                    canRedo: boardUndo.canRedo,
                    step: t(locale, 'proto.undo'),
                  }
                : undefined
          }
          onUndo={() => (screen.t === 'board' ? boardUndo?.undo() : bridge.current?.undo())}
          onRedo={() => (screen.t === 'board' ? boardUndo?.redo() : bridge.current?.redo())}
          onBack={() => bridge.current?.back()}
          onForward={() => bridge.current?.forward()}
          onMap={() => bridge.current?.map()}
          onHome={goHome}
          onImport={me.mayCreate ? () => importInput.current?.click() : undefined}
          onExport={save}
          onSelect={(id) => {
            setOver(null);
            const tab = tabs.find((x) => x.id === id);
            if (!tab || id === active || busy.current) return;
            setPending(id);
            void act(() => select(tab)).finally(() => setPending(null));
          }}
          onClose={close}
          onNew={create}
          end={
            <>
              {screen.t === 'space' ? <OnlyLooks locale={locale} /> : null}
              <NoticesButton
                locale={locale}
                home={home}
                onOpenChange={setNoticesOpen}
                onOpen={(n) => {
                  setOver(null);
                  void act(() => openBoard(n.space, n.board, n.name, n.thread));
                }}
              />
              <button
                type="button"
                className="srv-account"
                aria-label={whoAmI}
                aria-haspopup="menu"
                aria-expanded={menu !== null}
                title={whoAmI}
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setMenu({ x: r.right, y: r.bottom });
                }}
              >
                <Avatar id={me.id} name={me.name} />
                <span className="srv-account-name">{me.name}</span>
              </button>
            </>
          }
        />
        <input
          ref={importInput}
          className="sr-only"
          type="file"
          accept=".zip,application/zip"
          tabIndex={-1}
          aria-label={t(locale, 'home.importHint')}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (!file) return;
            void act(async () => {
              const bytes = new Uint8Array(await file.arrayBuffer());
              await away();
              showSpace(await home.importArchive(bytes));
            });
          }}
        />
        <LinkStrip locale={locale} line={home.line} />
        {error ? (
          <p className="shell-error" role="alert" title={error}>
            {error}
          </p>
        ) : null}
        <div className="app-body">
          {screen.t === 'space' ? (
            <WorkspaceScreen
              locale={locale}
              home={home}
              opened={screen.opened}
              prefs={prefs}
              covered={
                over !== null || shared !== null || copying !== null || menu !== null || noticesOpen
              }
              app={{
                save,
                open: me.mayCreate ? () => importInput.current?.click() : undefined,
                create,
                home: goHome,
                settings: () => setOver('settings'),
                welcome: () => setOver('welcome'),
              }}
              bridge={bridge}
              onUndoState={setUndo}
            />
          ) : screen.t === 'board' ? (
            <>
              <BoardScreen
                key={`${screen.space}/${screen.board}`}
                locale={locale}
                space={screen.space}
                board={screen.board}
                thread={screen.thread}
                onName={(name) => addTab(boardTab(screen.space, screen.board, name))}
                onUndo={setBoardUndo}
                onSpace={(space) => void act(() => openSpace(space))}
                onHome={goHome}
              />
              <ul className="toasts srv-toasts" aria-live="polite">
                {copiedToast}
              </ul>
            </>
          ) : (
            <ServerHomeScreen
              locale={locale}
              home={home}
              me={me}
              lists={lists}
              back={back}
              name={props.info.name}
              origin={props.origin}
              onSpace={(id) => void act(() => openSpace(id))}
              onBoard={(b: Pick<BoardRow, 'space' | 'id' | 'name'>) =>
                void act(() => openBoard(b.space, b.id, b.name))
              }
              onShare={setShared}
              onCopy={scope.copy ?? undefined}
              toast={copiedToast}
            />
          )}
          {over === 'settings' ? (
            <SettingsScreen
              locale={locale}
              home={home}
              prefs={prefs}
              onPrefs={props.onPrefs}
              onAbout={props.onAbout}
              onClose={() => setOver(null)}
              updates={false}
            />
          ) : null}
        </div>
        {menu ? (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            label={whoAmI}
            items={entries}
            onClose={() => setMenu(null)}
          />
        ) : null}
        {shared ? (
          <AccessWindow
            key={`${shared.space}/${shared.t === 'board' ? shared.board : ''}`}
            locale={locale}
            home={home}
            me={me.id}
            what={shared}
            origin={props.origin}
            onClose={() => setShared(null)}
            onLeft={() => {
              setShared(null);
              setLists((n) => n + 1);
            }}
          />
        ) : null}
        {copying ? (
          <CopyBoardWindow
            locale={locale}
            api={home.api}
            what={copying}
            home={deviceHome}
            onDone={(b) => {
              setCopying(null);
              if (b) tellCopied(copying.facts.name || t(locale, 'note.untitled'), b);
            }}
            onClose={() => setCopying(null)}
          />
        ) : null}
        {over === 'profile' ? (
          <ProfileWindow
            locale={locale}
            api={home.api}
            me={me}
            passwordMin={props.info.passwordMin}
            onMe={props.onMe}
            onOut={gone}
            onClose={() => setOver(null)}
          />
        ) : null}
        {over === 'admin' ? (
          <AdminWindow
            prefs={prefs}
            api={home.api}
            me={me}
            info={props.info}
            origin={props.origin}
            onClose={() => setOver(null)}
          />
        ) : null}
        {over === 'welcome' ? (
          <WelcomeWindow
            locale={locale}
            atStart={prefs.welcome === 'show'}
            onAtStart={(show) => props.onPrefs({ ...prefs, welcome: show ? 'show' : 'hide' })}
            onKeys={() => setOver('keys')}
            onVault={undefined}
            onClose={() => setOver(null)}
          />
        ) : null}
        {over === 'keys' ? <HelpWindow locale={locale} onClose={() => setOver(null)} /> : null}
      </div>
    </ServerContext.Provider>
  );
}
