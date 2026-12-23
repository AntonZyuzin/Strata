import {
  type FoundServer,
  type HomeBackend,
  type KnownAccount,
  type KnownServer,
  ServerApi,
  type ServerDesk,
  ServerError,
} from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ContextMenu } from '../ContextMenu';
import { Icon } from '../icons/Icon';
import { calledIn, codeText, hostOf, type Place, serverErrorText } from './page';
import { Avatar, Confirm, Failure, Field, Modal, MoreButton } from './parts';
import './server.css';

/** Where one goes from the device: a server, as whom, and what a link of it asked for. */
export interface ServerPlace {
  origin: string;
  /** Null — one signs in anew: the first time, or with another account. */
  account: Pick<KnownAccount, 'id' | 'login'> | null;
  place?: Place | undefined;
}

/** A board of this device to be opened. */
export interface BoardHere {
  workspace: string;
  board: string;
}

/** A server opened in the desktop app: the way back, and the accounts one has there. */
export interface DeviceSide {
  desk: ServerDesk;
  /** The device's own workspaces: a board of the server may be copied into one (06 §21.2). */
  home: HomeBackend;
  account: ServerPlace['account'];
  /** Back to the device; `note` — what is to be said there, `board` — what is to be opened. */
  onLeave: (note?: string, board?: BoardHere) => void;
  /** Another account of the same server; null — one signs in anew. */
  onAccount: (a: KnownAccount | null) => void;
}

/** How often the servers in the list are asked whether they are there, ms. */
const ASK = 15_000;

type Row = { server: KnownServer; account: KnownAccount };

/**
 * The servers of this device (11 §7.5, ✅ Q-11-10): one press and one is
 * inside. A row an account: whose it is stands on it, so two people of one
 * computer, or two accounts of one person, are told apart. A server that is
 * silent and an account that needs its password say so and stay.
 */
export function DeviceServers(props: {
  locale: Locale;
  desk: ServerDesk;
  servers: KnownServer[];
  onServers: (s: KnownServer[]) => void;
  /** Said under the list: what came of leaving a server. */
  note: string | null;
  onEnter: (p: ServerPlace) => void;
  onConnect: () => void;
}) {
  const { locale, desk, servers, onServers } = props;
  const id = useId();
  const [silent, setSilent] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; row: Row } | null>(null);
  const [asked, setAsked] = useState<Row | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connect = useRef<HTMLButtonElement>(null);

  // Each server is asked who it is, with no account: it answers or not, and its name is the one it has now.
  const origins = servers.map((s) => s.origin).join(' ');
  useEffect(() => {
    let live = true;
    const ask = async () => {
      if (document.visibilityState !== 'visible') return;
      const mute = await Promise.all(
        origins.split(' ').map(async (origin) => {
          const api = new ServerApi(desk.carrier(origin, null));
          return api.info().then(
            () => null,
            () => origin,
          );
        }),
      );
      const list = await desk.servers();
      if (!live) return;
      setSilent(new Set(mute.filter((o) => o !== null)));
      onServers(list);
    };
    const again = () => void ask().catch(() => undefined);
    again();
    const timer = setInterval(again, ASK);
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [desk, origins, onServers]);

  const forget = async (row: Row) => {
    setBusy(true);
    setError(null);
    try {
      onServers(await desk.forget(row.server.origin, row.account.id));
      setAsked(null);
      // The row is gone, and the focus with it: to what is left to do here.
      // With the last one the whole list goes; its button is the home's then.
      requestAnimationFrame(() => connect.current?.focus());
    } catch (e) {
      setError(serverErrorText(locale, e));
    } finally {
      setBusy(false);
    }
  };

  const rows = servers.flatMap((server) => server.accounts.map((account) => ({ server, account })));
  const enter = ({ server, account }: Row) => props.onEnter({ origin: server.origin, account });
  return (
    <section className="srv-group srv-servers" aria-labelledby={`${id}-title`}>
      <div className="srv-group-top">
        <h2 id={`${id}-title`} className="home-group">
          {t(locale, 'servers.title')}
        </h2>
        <button ref={connect} type="button" className="home-action" onClick={props.onConnect}>
          {t(locale, 'servers.connect')}
        </button>
      </div>
      <ul aria-labelledby={`${id}-title`}>
        {rows.map((row) => {
          const { server, account } = row;
          const off = silent.has(server.origin);
          const label = t(locale, 'home.actions', { name: server.name });
          const { name, login } = account;
          const hint = t(locale, 'servers.enter', { server: server.name, name, login });
          const who = calledIn(server.accounts, account);
          return (
            <li
              key={`${server.origin} ${account.id}`}
              className="srv-server"
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, row });
              }}
            >
              <button
                type="button"
                className="srv-server-line srv-board-open"
                title={hint}
                onClick={() => enter(row)}
              >
                <Icon name="internet" />
                <span className="srv-cell" title={server.name}>
                  {server.name}
                </span>
                <span className="srv-cell srv-quiet" title={server.origin}>
                  {hostOf(server.origin)}
                </span>
                <span className="srv-server-who">
                  <Avatar id={account.id} name={name} />
                  <span className="srv-cell" title={who}>
                    {who}
                  </span>
                </span>
                <span
                  className="srv-cell srv-server-state"
                  title={!off && !account.signedIn ? t(locale, 'servers.passwordHint') : undefined}
                >
                  {off
                    ? t(locale, 'link.offline')
                    : account.signedIn
                      ? null
                      : t(locale, 'servers.passwordNeeded')}
                </span>
              </button>
              <MoreButton label={label} onOpen={(x, y) => setMenu({ x, y, row })} />
            </li>
          );
        })}
      </ul>
      {props.note ? (
        <p className="srv-text srv-quiet srv-servers-note" role="status">
          {props.note}
        </p>
      ) : null}
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t(locale, 'home.actions', { name: menu.row.server.name })}
          items={[
            { label: t(locale, 'home.openCard'), onSelect: () => enter(menu.row) },
            {
              label: t(locale, 'servers.another'),
              onSelect: () => props.onEnter({ origin: menu.row.server.origin, account: null }),
            },
            {
              label: t(locale, 'servers.forget'),
              separated: true,
              onSelect: () => {
                setError(null);
                setAsked(menu.row);
              },
            },
          ]}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {asked ? (
        <Confirm
          locale={locale}
          title={t(locale, 'servers.forgetAsk', { name: asked.server.name })}
          text={t(locale, 'servers.forgetText', { login: asked.account.login })}
          action={t(locale, 'servers.forget')}
          error={error}
          busy={busy}
          onConfirm={() => void forget(asked)}
          onCancel={() => setAsked(null)}
        />
      ) : null}
    </section>
  );
}

/** «Подключиться к серверу…» (11 §7.2): its address, or a link of a board someone sent. */
export function ConnectWindow(props: {
  locale: Locale;
  desk: ServerDesk;
  /** What is said back is why there is no going there: the window stays with it. */
  onFound: (f: FoundServer) => string | undefined;
  onClose: () => void;
}) {
  const { locale, desk } = props;
  const id = useId();
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const input = useRef<HTMLInputElement>(null);
  /** Closed while it was looking: what is found then opens nothing. */
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const look = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const found = await desk.find(address);
      const no = live.current ? props.onFound(found) : undefined;
      if (no) throw new Error(no);
    } catch (e) {
      if (!live.current) return;
      setError(e);
      setBusy(false);
      input.current?.focus();
      input.current?.select();
    }
  }, [desk, address, props.onFound]);

  const empty = !address.trim();
  const failed =
    error instanceof ServerError && error.code === 'offline'
      ? codeText(locale, 'silent')
      : error
        ? serverErrorText(locale, error)
        : null;
  return (
    <Modal
      title={t(locale, 'servers.connectTitle')}
      className="srv-connect"
      onClose={props.onClose}
      onSubmit={() => {
        if (!busy && !empty) void look();
      }}
    >
      <div className="window-body srv-form">
        <Field label={t(locale, 'servers.address')}>
          <input
            ref={input}
            className="field"
            data-first
            value={address}
            placeholder="192.168.1.5:8080"
            title={t(locale, 'servers.addressHint')}
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={2000}
            aria-invalid={error !== null || undefined}
            aria-describedby={error !== null ? `${id}-failure` : undefined}
            onChange={(e) => setAddress(e.currentTarget.value)}
          />
        </Field>
        <Failure id={`${id}-failure`} text={busy ? null : failed} />
        <div className="dialog-actions">
          <button type="button" onClick={props.onClose}>
            {t(locale, 'home.cancel')}
          </button>
          <button
            type="submit"
            className={empty || busy ? undefined : 'is-default'}
            disabled={empty || busy}
          >
            {t(locale, busy ? 'servers.connecting' : 'servers.connectDo')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
