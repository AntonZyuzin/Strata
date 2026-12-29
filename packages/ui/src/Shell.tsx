import type { HomeBackend, KnownServer, Opened, ServerDesk } from '@strata/backend';
import { t } from '@strata/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkUpdate,
  installUpdate,
  pickArchive,
  pickFolder,
  pickSavePath,
  type UpdateInfo,
} from './backend';
import { errorText } from './errors';
import { download, HomeScreen } from './home/HomeScreen';
import { SecondPlaceQuestion } from './home/SecondPlaceQuestion';
import { type Prefs, reading } from './prefs';
import {
  type BoardHere,
  ConnectWindow,
  DeviceServers,
  type ServerPlace,
} from './server/DeviceServers';
import { placeOf } from './server/page';
import { SettingsScreen } from './settings/SettingsScreen';
import { type Tab, TabBar } from './TabBar';
import { UpdateOffer, UpdateQuestion } from './UpdateDialogs';
import { WelcomeWindow } from './WelcomeWindow';
import { HelpWindow } from './workspace/HelpWindow';
import { jobOf, watchImports } from './workspace/imports';
import { type UndoState, type WorkspaceBridge, WorkspaceScreen } from './workspace/WorkspaceScreen';

/**
 * The home screen and the open workspaces under one bar of tabs, like a
 * browser or Figma (✅ Q-16-12). One workspace is open in the core at a time;
 * a tab switch writes everything, takes the picture for its card, and opens
 * the other one. The tabs are device state (05 §13), kept between launches.
 */

const TABS_KEY = 'strata.tabs';

function loadTabs(): Tab[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]');
    return Array.isArray(v)
      ? v.filter(
          (x): x is Tab =>
            typeof x === 'object' &&
            x !== null &&
            typeof (x as Tab).id === 'string' &&
            typeof (x as Tab).name === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

export function Shell(props: {
  /** The device's settings: the language, how dates and times read (✅ Q-06-23). */
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  home: HomeBackend;
  onAbout: () => void;
  /** The build has an update channel (NFR-89). */
  updates: boolean;
  /** The way to servers (11 §7.5); null where a page may reach none — a browser's. */
  desk: ServerDesk | null;
  /** To a server; the shell of the device goes meanwhile, its tabs are kept. */
  onServer: (p: ServerPlace) => void;
  /** Said as one comes back from a server. */
  note: string | null;
  /** The app starts: the welcome and the updates are for then, not for a return from a server. */
  starting: boolean;
  /** A board copied here from a server: one comes back to it (06 §21.2). */
  aim: BoardHere | null;
  onAimed: () => void;
}) {
  const { prefs, home, desk } = props;
  const locale = prefs.locale;
  /** The language for a failure worded in a callback made once. */
  const localeRef = useRef(locale);
  localeRef.current = locale;
  /**
   * «Настройки» (✅ Q-06-23): a window the gear opens over the home or the
   * workspace, no tab of its own (owner, 2026-10-28: a tab only repeated the
   * gear). Going anywhere closes it.
   */
  const [settings, setSettings] = useState(false);
  const behind = () => setSettings(false);
  /**
   * «Добро пожаловать» (06 §17.2): at the start unless told otherwise, and
   * from the palette any time; «Клавиши» over it from its «Все клавиши…».
   */
  const [welcome, setWelcome] = useState(() => props.starting && prefs.welcome === 'show');
  const [keys, setKeys] = useState(false);
  /** The home screen reads its list again after a workspace was open. */
  const [homeKey, setHomeKey] = useState(0);
  /** The servers this device knows; null till the shell says. */
  const [servers, setServers] = useState<KnownServer[] | null>(null);
  const [connecting, setConnecting] = useState(false);
  // Read again with every return to the home: a board's way to a server may
  // have begun with a new one (06 §21.1).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `homeKey` — the home comes back
  useEffect(() => {
    let live = true;
    void desk?.servers().then(
      (s) => live && setServers(s),
      () => live && setServers([]),
    );
    return () => {
      live = false;
    };
  }, [desk, homeKey]);
  /** The last server was forgotten, and its list went: the focus goes to the button left of it. */
  const forgot = useRef(false);
  const toConnect = useCallback((el: HTMLButtonElement | null) => {
    if (el && forgot.current) el.focus();
    forgot.current = false;
  }, []);
  const takeServers = useCallback((list: KnownServer[]) => {
    forgot.current = list.length === 0;
    setServers(list);
  }, []);
  const [tabs, setTabs] = useState<Tab[]>(loadTabs);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<UndoState | null>(null);
  /** The tab just clicked: lit at once, before its workspace is open. */
  const [pending, setPending] = useState<string | null>(null);
  const bridge = useRef<WorkspaceBridge | null>(null);
  const importInput = useRef<HTMLInputElement>(null);
  /** The home's «Импорт из Obsidian…» while the home is shown; asked for before, it waits for the home. */
  const homeVault = useRef<(() => void) | null>(null);
  const [vaultNext, setVaultNext] = useState(false);
  const vaultTaken = useCallback(() => setVaultNext(false), []);
  const busyRef = useRef(false);
  /** The last left workspace's picture, still being written. */
  const picture = useRef<Promise<void>>(Promise.resolve());

  // Updates (NFR-89, NFR-94): asked once at the first start of a build with
  // a channel; checked at each start only when the person said so. A check
  // that fails — no network — says nothing.
  const [asking, setAsking] = useState(false);
  const [offer, setOffer] = useState<UpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const askedAtStart = useRef(false);
  const check = useCallback(() => {
    checkUpdate().then(setOffer, () => undefined);
  }, []);
  useEffect(() => {
    if (!props.starting || !props.updates || askedAtStart.current) return;
    askedAtStart.current = true;
    if (prefs.updates === 'ask') setAsking(true);
    else if (prefs.updates === 'check') check();
  }, [props.starting, props.updates, prefs.updates, check]);

  // The second place for copies (10 §3.5, ☑ Q-14-9): asked once, at the
  // first start of a home that has one to choose — the desktop's.
  const [placeAsk, setPlaceAsk] = useState(false);
  const [placeBusy, setPlaceBusy] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void home.home().then((s) => {
      if (live && home.setSecondPlace && s.secondPlace === null && s.secondOffered === false) {
        setPlaceAsk(true);
      }
    });
    return () => {
      live = false;
    };
  }, [home]);
  const choosePlace = async () => {
    setPlaceBusy(true);
    setPlaceError(null);
    try {
      const path = await pickFolder();
      // Cancelled: the question stays.
      if (!path || !home.setSecondPlace) return;
      await home.setSecondPlace(path);
      setPlaceAsk(false);
    } catch (e) {
      setPlaceError(errorText(locale, e));
    } finally {
      setPlaceBusy(false);
    }
  };

  useEffect(() => {
    try {
      localStorage.setItem(TABS_KEY, JSON.stringify(tabs));
    } catch {
      // Tabs are a convenience; private windows may refuse storage.
    }
  }, [tabs]);

  // Tabs of workspaces this device no longer has go; names follow the list.
  useEffect(() => {
    home
      .home()
      .then((s) =>
        setTabs((ts) =>
          ts.flatMap((tab) => {
            const w = s.workspaces.find((x) => x.id === tab.id && !x.missing);
            return w ? [{ id: w.id, name: w.name }] : [];
          }),
        ),
      )
      .catch(() => undefined);
  }, [home]);

  const act = useCallback(async (f: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(localeRef.current, e));
    } finally {
      busyRef.current = false;
    }
  }, []);

  /** Leaves the open workspace: everything written, its card's picture taken. */
  const away = async () => {
    const b = bridge.current;
    bridge.current = null;
    if (b) picture.current = (await b.leave()).picture;
  };
  const awayRef = useRef(away);
  awayRef.current = away;

  const show = useCallback((o: Opened) => {
    const tab = { id: o.workspace.id, name: o.workspace.name };
    setTabs((ts) =>
      ts.some((x) => x.id === tab.id) ? ts.map((x) => (x.id === tab.id ? tab : x)) : [...ts, tab],
    );
    setOpened(o);
  }, []);

  const toHome = async () => {
    // The home screen shows the cards' pictures: the last one is waited for.
    await picture.current;
    await home.close();
    setOpened(null);
    setHomeKey((k) => k + 1);
  };

  const active = opened?.workspace.id ?? null;
  const activeRef = useRef(active);
  activeRef.current = active;

  // An import that does not come in takes its workspace with it (13 §3.3):
  // its tab closes; on the canvas, the home screen comes back.
  useEffect(
    () =>
      watchImports((e) => {
        if (e.type === 'progress') return;
        setTabs((ts) => ts.filter((x) => x.id !== e.workspace));
        if (e.type === 'failed') setError(e.message);
        if (activeRef.current !== e.workspace) return;
        bridge.current = null;
        setOpened(null);
        setHomeKey((k) => k + 1);
      }),
    [],
  );

  // Back from a server to the board copied from there: its workspace first.
  const { aim, onAimed } = props;
  useEffect(() => {
    if (!aim) return;
    void act(async () => {
      try {
        show(await home.open(aim.workspace));
      } catch (e) {
        // It does not open: said here, and not tried again with the next workspace.
        onAimed();
        throw e;
      }
    });
  }, [aim, onAimed, home, act, show]);

  /** From a workspace to a server: everything written, as on the way home. */
  const { onServer } = props;
  const toServer = useCallback(
    (to: ServerPlace) =>
      void act(async () => {
        await awayRef.current();
        await picture.current;
        await home.close();
        onServer(to);
      }),
    [act, home, onServer],
  );
  const transfer = useMemo(
    () => (desk ? { desk, onServer: toServer } : undefined),
    [desk, toServer],
  );

  // The tab bar's steps: its buttons, and the palette's «Пространство» (09 §3.5).
  const goHome = () =>
    void act(async () => {
      behind();
      if (!opened) return;
      await away();
      await toHome();
    });
  /** «Импорт из Obsidian…» of the welcome and the palette: the home's picker, the home first. */
  const vault = () => {
    behind();
    setWelcome(false);
    if (!opened && homeVault.current) {
      homeVault.current();
      return;
    }
    setVaultNext(true);
    goHome();
  };
  const openArchive = () => {
    if (home.where === 'browser') {
      importInput.current?.click();
      return;
    }
    void act(async () => {
      const path = await pickArchive();
      if (!path) return;
      await away();
      show(await home.importArchive(path));
    });
  };
  const save = opened
    ? () =>
        void act(async () => {
          await bridge.current?.save();
          const file = `${opened.workspace.name}.strata.zip`;
          if (home.where === 'desktop') {
            const to = await pickSavePath(file);
            if (to) await home.exportArchive(opened.workspace.id, to);
          } else {
            const bytes = await home.exportArchive(opened.workspace.id);
            if (bytes) download(file, bytes);
          }
        })
    : undefined;
  const create = () =>
    void act(async () => {
      behind();
      await away();
      show(await home.create(t(locale, 'home.untitled')));
    });

  return (
    <div className="app">
      <TabBar
        locale={locale}
        tabs={tabs}
        active={pending ?? active}
        settings={settings}
        onSettings={() => setSettings((open) => !open)}
        undo={opened ? (undo ?? undefined) : undefined}
        onUndo={() => bridge.current?.undo()}
        onRedo={() => bridge.current?.redo()}
        onBack={() => bridge.current?.back()}
        onForward={() => bridge.current?.forward()}
        onMap={() => bridge.current?.map()}
        onHome={goHome}
        onImport={openArchive}
        onExport={save}
        onSelect={(id) => {
          if (id === active) {
            behind();
            return;
          }
          if (busyRef.current) return;
          behind();
          setPending(id);
          void act(async () => {
            await away();
            try {
              show(await home.open(id));
            } catch (e) {
              await toHome();
              throw e;
            }
          }).finally(() => setPending(null));
        }}
        onClose={(id) =>
          void act(async () => {
            const at = tabs.findIndex((x) => x.id === id);
            const rest = tabs.filter((x) => x.id !== id);
            setTabs(rest);
            // A tab whose vault is still coming in: closing it cancels the import.
            const job = jobOf(id);
            if (job) {
              await job.cancel();
              return;
            }
            // The tab's workspace leaves memory, its undo with it (05 §11).
            if (id !== active) {
              await home.release(id);
              return;
            }
            await away();
            await home.release(id);
            const next = rest[Math.min(at, rest.length - 1)];
            if (next) {
              try {
                show(await home.open(next.id));
              } catch (e) {
                await toHome();
                throw e;
              }
            } else await toHome();
          })
        }
        onNew={create}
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
            show(await home.importArchive(bytes));
          });
        }}
      />
      {error ? (
        <p className="shell-error" role="alert" title={t(locale, 'home.error', { message: error })}>
          {t(locale, 'home.error', { message: error })}
        </p>
      ) : null}
      <div className="app-body">
        {opened ? (
          // No key: one canvas for every tab, another tab only reloads it.
          <WorkspaceScreen
            locale={locale}
            home={home}
            opened={opened}
            prefs={prefs}
            covered={
              settings || welcome || keys || asking || placeAsk || offer !== null || connecting
            }
            app={{
              save,
              open: openArchive,
              create,
              home: goHome,
              settings: () => setSettings(true),
              welcome: () => setWelcome(true),
              vault,
            }}
            transfer={transfer}
            aim={aim?.workspace === opened.workspace.id ? aim.board : undefined}
            onAimed={onAimed}
            bridge={bridge}
            onUndoState={setUndo}
          />
        ) : (
          <HomeScreen
            key={homeKey}
            locale={locale}
            reading={reading(prefs)}
            home={home}
            onOpen={(o) => {
              behind();
              show(o);
            }}
            onRenamed={(id, name) =>
              setTabs((ts) => ts.map((x) => (x.id === id ? { id, name } : x)))
            }
            onRemoved={(id) => setTabs((ts) => ts.filter((x) => x.id !== id))}
            vault={homeVault}
            vaultNow={vaultNext}
            onVaultTaken={vaultTaken}
            servers={
              desk && servers && servers.length > 0 ? (
                <DeviceServers
                  locale={locale}
                  desk={desk}
                  servers={servers}
                  onServers={takeServers}
                  note={props.note}
                  onEnter={props.onServer}
                  onConnect={() => setConnecting(true)}
                />
              ) : null
            }
            connect={
              desk && servers?.length === 0 ? (
                <button
                  ref={toConnect}
                  type="button"
                  className="home-action"
                  onClick={() => setConnecting(true)}
                >
                  {t(locale, 'servers.connect')}
                </button>
              ) : null
            }
          />
        )}
        {settings ? (
          <SettingsScreen
            locale={locale}
            home={home}
            prefs={prefs}
            onPrefs={props.onPrefs}
            onAbout={props.onAbout}
            onClose={() => setSettings(false)}
            updates={props.updates}
          />
        ) : null}
      </div>
      {welcome ? (
        <WelcomeWindow
          locale={locale}
          atStart={prefs.welcome === 'show'}
          onAtStart={(show) => props.onPrefs({ ...prefs, welcome: show ? 'show' : 'hide' })}
          onKeys={() => setKeys(true)}
          onVault={vault}
          onClose={() => setWelcome(false)}
        />
      ) : asking ? (
        // The updates' question waits for the welcome to close.
        <UpdateQuestion
          locale={locale}
          onAnswer={(yes) => {
            setAsking(false);
            props.onPrefs({ ...prefs, updates: yes ? 'check' : 'never' });
            if (yes) check();
          }}
        />
      ) : placeAsk ? (
        // After the updates' question: one question at a time.
        <SecondPlaceQuestion
          locale={locale}
          busy={placeBusy}
          error={placeError}
          onChoose={() => void choosePlace()}
          onLater={() => {
            setPlaceAsk(false);
            void home.setSecondPlace?.(null).catch(() => undefined);
          }}
        />
      ) : offer ? (
        <UpdateOffer
          locale={locale}
          version={offer.version}
          current={offer.current}
          notes={offer.notes}
          installing={installing}
          onLater={() => setOffer(null)}
          onInstall={() => {
            setInstalling(true);
            // Installed, the app starts anew; refused — a bad signature, no
            // network — the offer goes and the reason shows.
            installUpdate().catch((e: unknown) => {
              setInstalling(false);
              setOffer(null);
              setError(errorText(locale, e));
            });
          }}
        />
      ) : null}
      {keys ? <HelpWindow locale={locale} onClose={() => setKeys(false)} /> : null}
      {connecting && desk ? (
        <ConnectWindow
          locale={locale}
          desk={desk}
          onClose={() => setConnecting(false)}
          onFound={({ origin, rest }) => {
            const known = servers?.find((s) => s.origin === origin)?.accounts[0];
            const [path = '/', hash = ''] = rest.split(/(?=#)/);
            props.onServer({ origin, account: known ?? null, place: placeOf(path, hash) });
            return undefined;
          }}
        />
      ) : null}
    </div>
  );
}
