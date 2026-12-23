import {
  type Carrier,
  Connection,
  type LinkTarget,
  type Me,
  newId,
  PROTOCOL,
  ServerApi,
  ServerError,
  type ServerHome,
  type ServerInfo,
  serverHome,
} from '@strata/backend';
import { t } from '@strata/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Prefs } from '../prefs';
import type { DeviceSide } from './DeviceServers';
import { GuestShell } from './GuestShell';
import {
  codeText,
  forgetTabs,
  hostOf,
  keepLogin,
  lastLogin,
  type Place,
  placeOf,
  refusalText,
  serverErrorText,
  showPlace,
} from './page';
import { ServerShell } from './ServerShell';
import { SignWindow } from './SignWindow';
import './server.css';
import './comments/comments.css';

type Stage =
  | { t: 'asking' }
  | { t: 'unreachable'; error: unknown }
  | { t: 'late'; info: ServerInfo }
  /** It speaks another protocol than this app. */
  | { t: 'other'; info: ServerInfo }
  /** Not signed in: a link of a board, when one brought here, and what it leads to. */
  | { t: 'door'; info: ServerInfo; link: LinkTarget | null; dead: boolean }
  | { t: 'guest'; info: ServerInfo; home: ServerHome; link: LinkTarget }
  | { t: 'in'; info: ServerInfo; home: ServerHome; me: Me };

/** How long till a server that does not answer is asked again, ms. */
const AGAIN = 3000;

/**
 * A server's workspaces from the door on (11 §6, ADR-0018): who one is here,
 * then what one came for — the home, a workspace, a board by its link. A
 * board's link opens without an account where the server allows it, to look
 * at only.
 */
export function ServerGate(props: {
  prefs: Prefs;
  onPrefs: (p: Prefs) => void;
  carrier: Carrier;
  /** Where the links of this server lead. */
  origin: string;
  /** What the address asked for; the desktop's page has none, a link of a board may stand for it. */
  place?: Place | undefined;
  /** The server is open in the desktop app. */
  device?: DeviceSide | undefined;
  onAbout: () => void;
}) {
  const { prefs, carrier, device } = props;
  const locale = prefs.locale;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const api = useMemo(() => new ServerApi(carrier), [carrier]);
  const [stage, setStage] = useState<Stage>({ t: 'asking' });
  const place = useRef<Place>(
    props.place ?? (device ? { t: 'home' } : placeOf(location.pathname, location.hash)),
  );
  const home = useRef<ServerHome | null>(null);
  /** Who was inside last from here: the login stands in the door for them. */
  const last = useRef(device?.account ?? null);
  /** The desktop has gone elsewhere: what is still answered opens nothing. */
  const gone = useRef(false);
  /** The server put one out, not they themselves: the door says so. */
  const [putOut, setPutOut] = useState(false);
  /** One has just come in by the door. */
  const came = useRef(false);

  /** A window of the server, told of what others do; the one before is let go. */
  const enter = useCallback(
    (me: Me | null, link?: string) => {
      home.current?.line.close();
      if (me) last.current = me;
      // One id a page's life: a copy of the tab is another window.
      const line = new Connection(carrier, { client: newId(), ...(link ? { link } : {}) });
      home.current = serverHome(api, line, me, (code, message) =>
        refusalText(localeRef.current, code, message),
      );
      return home.current;
    },
    [api, carrier],
  );

  const ask = useCallback(async () => {
    try {
      const info = await api.info();
      if (gone.current) return;
      if (info.protocol !== PROTOCOL) {
        setStage({ t: 'other', info });
        return;
      }
      if (info.setup === 'late') {
        setStage({ t: 'late', info });
        return;
      }
      const me = info.setup === 'done' ? await api.me() : null;
      if (gone.current) return;
      if (me) {
        setStage({ t: 'in', info, home: enter(me), me });
        return;
      }
      const at = place.current;
      let link: LinkTarget | null = null;
      if (at.t === 'link' && info.setup === 'done') {
        link = await api.link(at.token).catch((e: unknown) => {
          if (e instanceof ServerError && e.status > 0) return null;
          throw e;
        });
        if (gone.current) return;
        if (link?.guest) {
          setStage({ t: 'guest', info, home: enter(null, at.token), link });
          return;
        }
      }
      setStage({ t: 'door', info, link, dead: at.t === 'link' && link === null });
    } catch (e) {
      // The page itself came from the server: it was there a moment ago.
      setStage({ t: 'unreachable', error: e });
    }
  }, [api, enter]);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void ask();
  }, [ask]);

  // The desktop goes elsewhere: this server's line with it.
  useEffect(() => {
    const kept = home;
    gone.current = false;
    return () => {
      gone.current = true;
      kept.current?.line.close();
      kept.current = null;
    };
  }, []);

  useEffect(() => {
    if (stage.t !== 'unreachable') return;
    const id = setTimeout(() => void ask(), AGAIN);
    return () => clearTimeout(id);
  }, [stage, ask]);

  // The line is dialled again at once as the network is back or the page is seen.
  useEffect(() => {
    const hurry = () => {
      if (document.visibilityState === 'visible') home.current?.line.hurry();
    };
    window.addEventListener('online', hurry);
    document.addEventListener('visibilitychange', hurry);
    return () => {
      window.removeEventListener('online', hurry);
      document.removeEventListener('visibilitychange', hurry);
    };
  }, []);

  const out = useCallback(
    (put: boolean) => {
      home.current?.line.close();
      home.current = null;
      setPutOut(put);
      if (put && !device) {
        // Signed in again, one goes on where one was.
        place.current = placeOf(location.pathname, location.hash);
      } else {
        place.current = { t: 'home' };
        showPlace({ t: 'home' });
      }
      void ask();
    },
    [ask, device],
  );

  // The keys go on from the home's first heading, not from the page's top.
  useEffect(() => {
    if (stage.t !== 'in' || !came.current) return;
    came.current = false;
    document.querySelector<HTMLElement>('.srv-home h1')?.focus();
  }, [stage]);

  if (stage.t === 'asking') {
    return (
      <main className="scene">
        <p className="home-loading">{t(locale, 'ws.loading')}</p>
      </main>
    );
  }
  if (stage.t === 'unreachable' || stage.t === 'late' || stage.t === 'other') {
    const text =
      stage.t === 'late'
        ? t(locale, 'sign.setupLate')
        : stage.t === 'other'
          ? codeText(locale, stage.info.protocol > PROTOCOL ? 'newer' : 'older')
          : stage.error instanceof ServerError && stage.error.code === 'offline'
            ? t(locale, 'sign.unreachableHint')
            : serverErrorText(locale, stage.error);
    const title =
      stage.t === 'late'
        ? t(locale, 'sign.setup')
        : stage.t === 'other'
          ? stage.info.name
          : t(locale, 'sign.unreachable');
    return (
      <main className="srv-door">
        <section className="window srv-sign" role="alert">
          <header className="window-title">
            <h1 title={title}>{title}</h1>
          </header>
          <div className="window-body srv-form">
            {device ? (
              <p className="srv-text srv-quiet srv-cell" title={props.origin}>
                {hostOf(props.origin)}
              </p>
            ) : null}
            <p className="srv-text">{text}</p>
            <button type="button" className="is-default srv-send" onClick={() => void ask()}>
              {t(locale, 'sign.retry')}
            </button>
            {device ? (
              <button type="button" onClick={() => device.onLeave()}>
                {t(locale, 'servers.back')}
              </button>
            ) : null}
          </div>
        </section>
      </main>
    );
  }
  if (stage.t === 'door') {
    return (
      <SignWindow
        locale={locale}
        api={api}
        info={stage.info}
        board={stage.link?.name}
        notice={
          stage.dead
            ? t(locale, 'boardTab.noLink')
            : device && last.current
              ? t(locale, 'sign.again')
              : putOut
                ? t(locale, 'sign.putOut')
                : null
        }
        login={last.current?.login ?? (device ? '' : lastLogin())}
        origin={props.origin}
        onClose={device ? () => device.onLeave() : undefined}
        onIn={(me) => {
          if (!device) {
            keepLogin(me.login);
            forgetTabs((id) => id !== me.id);
          }
          setPutOut(false);
          came.current = true;
          setStage({ t: 'in', info: stage.info, home: enter(me), me });
        }}
        onStale={() => void ask()}
      />
    );
  }
  if (stage.t === 'guest') {
    return (
      <GuestShell
        prefs={prefs}
        home={stage.home}
        link={stage.link}
        thread={place.current.t === 'link' ? place.current.thread : undefined}
        origin={props.origin}
        onLeave={device ? () => device.onLeave() : undefined}
        // With an account the link's role is one's own: the door, then the board.
        onSignIn={() => {
          home.current?.line.close();
          setStage({ t: 'door', info: stage.info, link: stage.link, dead: false });
        }}
      />
    );
  }
  return (
    <ServerShell
      key={stage.me.id}
      prefs={prefs}
      onPrefs={props.onPrefs}
      home={stage.home}
      info={stage.info}
      me={stage.me}
      onMe={(me) => setStage({ ...stage, me })}
      place={place.current}
      origin={props.origin}
      device={device}
      onAbout={props.onAbout}
      onOut={out}
    />
  );
}
