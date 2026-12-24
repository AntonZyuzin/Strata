import {
  atLeast,
  type BoardFacts,
  type KnownAccount,
  type KnownServer,
  type Me,
  PROTOCOL,
  ServerApi,
  type ServerDesk,
  ServerError,
  type ServerInfo,
  type SpaceRow,
} from '@strata/backend';
import { formatNumber, type Locale, t } from '@strata/i18n';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ConnectWindow } from './DeviceServers';
import { codeText, hostOf, serverErrorText } from './page';
import { Failure, Field, Modal } from './parts';
import { SignWindow } from './SignWindow';
import { sendBoard, type Target, targetOf } from './transfer';

/** Where a board of this device came to be. */
export interface SentBoard {
  origin: string;
  account: Pick<KnownAccount, 'id' | 'login'>;
  space: string;
  board: string;
}

/** What becomes of the board here: it goes, it stays by one's wish, or its window was closed before the answer. */
export type SentHow = 'moved' | 'both' | 'late';

type At = Pick<Target, 'origin' | 'account'>;
type Row = { server: KnownServer; account: KnownAccount };

/** What is known of the server chosen. */
type There =
  | { t: 'asking' }
  | { t: 'in'; api: ServerApi; info: ServerInfo; me: Me; spaces: SpaceRow[] }
  /** One is signed out there on this device. */
  | { t: 'out'; info: ServerInfo }
  /** `again` — asked once more it may answer otherwise. */
  | { t: 'failed'; error: unknown; again: boolean };

type Step =
  | { t: 'choose' }
  | { t: 'address' }
  | { t: 'sign'; api: ServerApi; info: ServerInfo; origin: string; login: string };

const MB = 1024 * 1024;
/** A server that takes longer than this to answer is said to be asked, ms. */
const SLOW = 400;
const NEW = '';
const CONNECT = ':connect';

const rowsOf = (servers: readonly KnownServer[]): Row[] =>
  servers.flatMap((server) => server.accounts.map((account) => ({ server, account })));
const keyOf = (a: At) => `${a.origin} ${a.account}`;

/** One this app has nothing to say to: it speaks otherwise, or takes no boards yet. */
const unfit = (info: ServerInfo): 'newer' | 'older' | 'setup-late' | null =>
  info.protocol > PROTOCOL
    ? 'newer'
    : info.protocol < PROTOCOL || info.boardMax === undefined
      ? 'older'
      : info.setup === 'late'
        ? 'setup-late'
        : null;

async function look(api: ServerApi): Promise<There> {
  try {
    const info = await api.info();
    const no = unfit(info);
    if (no) return { t: 'failed', error: new ServerError(no, no), again: false };
    const me = info.setup === 'done' ? await api.me() : null;
    if (!me) return { t: 'out', info };
    const spaces = (await api.spaces()).filter((s) => atLeast(s.role, 'editor'));
    return { t: 'in', api, info, me, spaces };
  } catch (error) {
    return { t: 'failed', error, again: true };
  }
}

/**
 * «Перенести на сервер» (06 §21.1, 05 §17): a server and an account this
 * device knows, a workspace there, and whether the board stays here too. No
 * server yet — its address first, then the way in, and the board is still at
 * hand. What is here goes only after the server's answer: whatever breaks
 * before, the board is in its place, and the same transfer may be asked again.
 */
export function SendBoardWindow(props: {
  locale: Locale;
  desk: ServerDesk;
  servers: KnownServer[];
  /** The board on this device: `<workspace>/<node>`. */
  from: string;
  name: string;
  facts: BoardFacts;
  /** The board as it goes: everything written, then its archive. */
  pack: () => Promise<Uint8Array>;
  onSent: (b: SentBoard, how: SentHow) => void;
  onClose: () => void;
}) {
  const { locale, desk, facts, from } = props;
  const [servers, setServers] = useState(props.servers);
  const rows = rowsOf(servers);
  const [was] = useState(() => targetOf(from));
  const [at, setAt] = useState<At | null>(() => {
    const all = rowsOf(props.servers).sort((a, b) => b.account.at - a.account.at);
    const row =
      all.find((r) => r.server.origin === was?.origin && r.account.id === was.account) ?? all[0];
    return row ? { origin: row.server.origin, account: row.account.id } : null;
  });
  const [step, setStep] = useState<Step>(() => (at ? { t: 'choose' } : { t: 'address' }));
  const [there, setThere] = useState<There>({ t: 'asking' });
  const [slow, setSlow] = useState(false);
  /** Asked once more: the list of workspaces may be another by now. */
  const [asked, setAsked] = useState(0);
  const [space, setSpace] = useState<string | null>(null);
  const [keep, setKeep] = useState(facts.locked);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const go = useRef<HTMLButtonElement>(null);
  // One window gives way to another here: who had the keys before the first
  // one has them again after the last.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    },
    [opener],
  );
  /** Closed while the board was on its way: the answer is told, the window is not there. */
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const { origin, account } = at ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: `asked` — the same server once more
  useEffect(() => {
    if (!origin || !account) return;
    let now = true;
    const timer = setTimeout(() => setSlow(true), SLOW);
    void look(new ServerApi(desk.carrier(origin, account))).then((r) => {
      if (!now) return;
      clearTimeout(timer);
      setThere(r);
      if (r.t !== 'in') return;
      const has = (id: string | null | undefined) => r.spaces.some((s) => s.id === id);
      const mine = was?.origin === origin && was.account === account ? was : null;
      // Chosen already, else where a board went the last time, else the first there is.
      setSpace((chosen) => {
        if (has(chosen)) return chosen;
        if (has(mine?.space)) return mine?.space ?? null;
        return mine?.fresh && r.me.mayCreate ? null : (r.spaces[0]?.id ?? null);
      });
    });
    return () => {
      now = false;
      clearTimeout(timer);
    };
  }, [desk, origin, account, asked, was]);
  /** What the server said before is gone at once: nothing is pressed for another one's answer. */
  const ask = () => {
    setThere({ t: 'asking' });
    setSlow(false);
    setAsked((n) => n + 1);
  };

  // What was pressed goes off till the answer, and the keys would be
  // nobody's: «Отмена» has them meanwhile — all there is to press. They are
  // lent before it is off: Chromium 141 takes them from it that very moment,
  // later ones after a frame.
  const waits = busy || there.t === 'asking';
  const lent = useRef(false);
  const lend = () => {
    cancel.current?.focus();
    lent.current = true;
  };
  useLayoutEffect(() => {
    if (waits || !lent.current) return;
    lent.current = false;
    // Gone on to another control meanwhile, one stays there.
    if (document.activeElement === cancel.current) go.current?.focus();
  }, [waits]);

  const enter = (o: string, info: ServerInfo, a: Pick<KnownAccount, 'login'> | undefined) => {
    const api = new ServerApi(desk.carrier(o, null));
    setStep({ t: 'sign', api, info, origin: o, login: a?.login ?? '' });
  };
  const choose = (a: At) => {
    setError(null);
    setAt(a);
    ask();
    setStep({ t: 'choose' });
  };

  const send = async (to: Extract<There, { t: 'in' }>) => {
    if (busy || !at) return;
    lend();
    setBusy(true);
    setError(null);
    try {
      const zip = await props.pack();
      const target = { ...at, space };
      const went = await sendBoard(to.api, zip, from, target, t(locale, 'server.mySpace'));
      const { id, login } = to.me;
      props.onSent(
        { origin: at.origin, account: { id, login }, ...went },
        live.current ? (keep ? 'both' : 'moved') : 'late',
      );
    } catch (e) {
      if (!live.current) return;
      setError(e);
      setBusy(false);
      // Signed out, or the workspace is closed to one by now: asked who one is there again.
      if (e instanceof ServerError && [401, 403, 404].includes(e.status)) ask();
    }
  };

  if (step.t === 'address') {
    return (
      <ConnectWindow
        locale={locale}
        desk={desk}
        onClose={() => (rows.length > 0 ? setStep({ t: 'choose' }) : props.onClose())}
        onFound={(found) => {
          const no = unfit(found.info);
          if (no) return codeText(locale, no) ?? undefined;
          const known = servers.find((s) => s.origin === found.origin)?.accounts;
          const inside = known?.find((a) => a.signedIn);
          if (inside) choose({ origin: found.origin, account: inside.id });
          else enter(found.origin, found.info, known?.[0]);
          return undefined;
        }}
      />
    );
  }
  if (step.t === 'sign') {
    const { api, info } = step;
    return (
      <SignWindow
        locale={locale}
        api={api}
        info={info}
        login={step.login}
        origin={step.origin}
        over
        onClose={() => (rows.length > 0 ? setStep({ t: 'choose' }) : props.onClose())}
        onIn={(me) => {
          // The shell has put the account in its list by now.
          void desk
            .servers()
            .then(setServers, () => undefined)
            .then(() => choose({ origin: step.origin, account: me.id }));
        }}
        // Someone was first to set it up: it is asked for its address again.
        onStale={() => setStep({ t: 'address' })}
      />
    );
  }

  const inside = there.t === 'in' ? there : null;
  const max = inside?.info.boardMax ?? 0;
  const mb = (n: number) => formatNumber(locale, Math.ceil((n / MB) * 10) / 10);
  const why = !inside
    ? there.t === 'out'
      ? codeText(locale, 'signed-out')
      : there.t === 'failed'
        ? there.error instanceof ServerError && there.error.code === 'offline'
          ? t(locale, 'sign.unreachable')
          : serverErrorText(locale, there.error)
        : null
    : facts.size > max
      ? t(locale, 'send.large', { size: mb(facts.size), max: mb(max) })
      : inside.spaces.length === 0 && !inside.me.mayCreate
        ? t(locale, 'send.nowhere')
        : null;
  const code = error instanceof ServerError ? error.code : null;
  const said =
    error === null
      ? null
      : code === 'offline'
        ? t(locale, 'send.broken')
        : code === 'too-large'
          ? t(locale, 'send.refusedLarge')
          : serverErrorText(locale, error);
  /** What the window's own button does now; none — nothing yet. */
  const next: { label: string; title?: string; run: (() => void) | null } = busy
    ? { label: t(locale, 'send.doing'), run: null }
    : there.t === 'out' && at
      ? {
          label: t(locale, 'send.signIn'),
          run: () => {
            const known = rows.find((r) => keyOf(at) === `${r.server.origin} ${r.account.id}`);
            enter(at.origin, there.info, known?.account);
          },
        }
      : there.t === 'failed' && there.again
        ? {
            label: t(locale, 'sign.retry'),
            run: () => {
              if (document.activeElement === go.current) lend();
              ask();
            },
          }
        : {
            label: t(locale, 'send.do'),
            title: t(locale, 'send.doHint'),
            run: inside && why === null ? () => void send(inside) : null,
          };
  const named = ({ server, account: a }: Row) => {
    const twin = servers.some((s) => s.origin !== server.origin && s.name === server.name);
    return `${twin ? `${server.name} (${hostOf(server.origin)})` : server.name} · ${a.login}`;
  };
  return (
    <Modal
      title={t(locale, 'send.title', { name: props.name })}
      className="srv-move"
      onClose={props.onClose}
      onSubmit={() => next.run?.()}
    >
      <div className="window-body srv-form">
        <Field label={t(locale, 'send.server')}>
          <select
            className="field"
            data-first
            value={at ? keyOf(at) : ''}
            title={at ? hostOf(at.origin) : undefined}
            disabled={busy}
            onChange={(e) => {
              const v = e.currentTarget.value;
              if (v === CONNECT) {
                setStep({ t: 'address' });
                return;
              }
              const row = rows.find((r) => v === `${r.server.origin} ${r.account.id}`);
              if (row) choose({ origin: row.server.origin, account: row.account.id });
            }}
          >
            {rows.map((r) => (
              <option
                key={`${r.server.origin} ${r.account.id}`}
                value={`${r.server.origin} ${r.account.id}`}
              >
                {named(r)}
              </option>
            ))}
            <hr />
            <option value={CONNECT}>{t(locale, 'servers.connect')}</option>
          </select>
        </Field>
        <Field label={t(locale, 'server.inSpace')}>
          <select
            className="field"
            value={space ?? NEW}
            disabled={busy || !inside || (inside.spaces.length === 0 && !inside.me.mayCreate)}
            onChange={(e) => {
              setError(null);
              setSpace(e.currentTarget.value || null);
            }}
          >
            {there.t === 'asking' && slow ? (
              <option value={space ?? NEW}>{t(locale, 'send.asking')}</option>
            ) : null}
            {inside?.spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            {inside?.me.mayCreate ? (
              <option value={NEW}>{t(locale, 'server.inNewSpace')}</option>
            ) : null}
          </select>
        </Field>
        <label
          className="check"
          title={t(locale, facts.locked ? 'send.keepLocked' : 'send.keepHint')}
        >
          <input
            type="checkbox"
            checked={keep}
            disabled={busy || facts.locked}
            onChange={(e) => setKeep(e.currentTarget.checked)}
          />
          <span>{t(locale, 'send.keep')}</span>
        </label>
        {facts.wires > 0 ? (
          <p className="srv-text srv-quiet srv-cell" title={t(locale, 'send.wiresHint')}>
            {t(locale, 'send.wires', { n: facts.wires })}
          </p>
        ) : null}
        <Failure text={busy ? null : (said ?? why)} />
        <div className="dialog-actions">
          <button ref={cancel} type="button" onClick={props.onClose}>
            {t(locale, 'home.cancel')}
          </button>
          <button
            ref={go}
            type="submit"
            className={next.run ? 'is-default srv-move-go' : 'srv-move-go'}
            title={next.title}
            disabled={!next.run}
          >
            {next.label}
          </button>
        </div>
      </div>
    </Modal>
  );
}
