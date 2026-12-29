import type {
  AdminAccount,
  AdminSpace,
  AuditRow,
  Fellow,
  Me,
  ServerApi,
  ServerInfo,
  ServerSettings,
} from '@strata/backend';
import { formatAgo, formatNumber, type Locale, type MessageKey, t } from '@strata/i18n';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { ContextMenu, type MenuEntry } from '../ContextMenu';
import { copyText } from '../clipboard';
import { type Prefs, reading, showWhen } from '../prefs';
import { PersonPicker } from './PersonPicker';
import { serverErrorText } from './page';
import { Avatar, Confirm, Failure, Field, Modal, MoreButton, PasswordField } from './parts';

const TABS = ['accounts', 'spaces', 'settings', 'log'] as const;
type TabId = (typeof TABS)[number];

/** A dialog over the window: what is asked, or a password to hand over. */
type Ask =
  | { t: 'reset'; who: AdminAccount }
  | { t: 'disable'; who: AdminAccount }
  | { t: 'new' }
  | { t: 'handOver'; who: AdminAccount }
  | { t: 'owner'; space: AdminSpace }
  | { t: 'remove'; space: AdminSpace }
  | { t: 'password'; name: string; login: string; password: string };

const MB = 1024 * 1024;
/** Rows of the log one request brings (admin.rs). */
const AUDIT_PAGE = 100;

/**
 * «Сервер» (11 §9): the administrator's window — the accounts with a
 * password reset, the workspaces, the server's settings, who did what. An
 * administrator sees that a board is there and whose it is, not what is on
 * it (ADR-0018).
 */
export function AdminWindow(props: {
  prefs: Prefs;
  api: ServerApi;
  me: Me;
  info: ServerInfo;
  origin: string;
  onClose: () => void;
}) {
  const { api, me } = props;
  const locale = props.prefs.locale;
  const [tab, setTab] = useState<TabId>('accounts');
  const [ask, setAsk] = useState<Ask | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Grows with every change: the lists are read again. */
  const [round, setRound] = useState(0);
  const tabs = useRef<HTMLDivElement>(null);

  const run = async (f: () => Promise<unknown>, done?: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setFailed(null);
    setSaid(null);
    try {
      await f();
      setRound((n) => n + 1);
      if (done) setSaid(done);
      return true;
    } catch (e) {
      setFailed(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  /** From a dialog: it goes once done, and stays with what went wrong. */
  const settle = (f: () => Promise<unknown>, done?: string) =>
    void run(f, done).then((ok) => ok && setAsk((a) => (a?.t === 'password' ? a : null)));
  /** A window asks: what failed before is not its own. */
  const open = (a: Ask | null) => {
    setFailed(null);
    setSaid(null);
    setAsk(a);
  };
  const cancel = () => open(null);
  const error = failed === null ? null : serverErrorText(locale, failed);

  return (
    <>
      <Modal
        title={t(locale, 'admin.title')}
        className="srv-admin"
        closeLabel={t(locale, 'admin.close')}
        onClose={props.onClose}
      >
        <div
          ref={tabs}
          className="srv-tabs"
          role="tablist"
          aria-label={t(locale, 'admin.title')}
          onKeyDown={(e) => {
            const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
            if (!d) return;
            e.preventDefault();
            const next = TABS[(TABS.indexOf(tab) + d + TABS.length) % TABS.length] as TabId;
            setTab(next);
            tabs.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
          }}
        >
          {TABS.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`srv-tab-${id}`}
              data-tab={id}
              data-first={id === tab || undefined}
              aria-selected={id === tab}
              aria-controls="srv-tab-page"
              tabIndex={id === tab ? 0 : -1}
              onClick={() => {
                setTab(id);
                setFailed(null);
                setSaid(null);
              }}
            >
              {t(locale, `admin.tab.${id}` as MessageKey)}
            </button>
          ))}
        </div>
        <div
          id="srv-tab-page"
          className="window-body srv-tab-page"
          role="tabpanel"
          aria-labelledby={`srv-tab-${tab}`}
        >
          {tab === 'accounts' ? (
            <Accounts
              locale={locale}
              api={api}
              me={me}
              round={round}
              onAsk={open}
              onFailed={setFailed}
              onChange={(a, change) => void run(() => api.setAccount(a.id, change))}
            />
          ) : tab === 'spaces' ? (
            <Spaces
              locale={locale}
              api={api}
              round={round}
              onAsk={open}
              onFailed={setFailed}
              onRestore={(s) => void run(() => api.adminRestoreSpace(s.id))}
            />
          ) : tab === 'settings' ? (
            <Settings
              locale={locale}
              api={api}
              info={props.info}
              origin={props.origin}
              busy={busy}
              onFailed={setFailed}
              onSave={(s) => run(() => api.setSettings(s), t(locale, 'admin.saved'))}
            />
          ) : (
            <Log prefs={props.prefs} api={api} onFailed={setFailed} />
          )}
        </div>
        <div className="srv-admin-foot">
          {error && !ask ? (
            <Failure text={error} />
          ) : (
            <p className="srv-said" role="status" title={said ?? undefined}>
              {said}
            </p>
          )}
        </div>
      </Modal>
      {ask?.t === 'reset' ? (
        <Confirm
          locale={locale}
          title={t(locale, 'admin.resetAsk', { name: ask.who.name })}
          text={t(locale, 'admin.resetText')}
          action={t(locale, 'admin.resetDo')}
          busy={busy}
          error={error}
          onCancel={cancel}
          onConfirm={() =>
            settle(async () => {
              const { password } = await api.resetPassword(ask.who.id);
              setAsk({ t: 'password', name: ask.who.name, login: ask.who.login, password });
            })
          }
        />
      ) : null}
      {ask?.t === 'disable' ? (
        <Confirm
          locale={locale}
          title={t(locale, 'admin.disableAsk', { name: ask.who.name })}
          text={t(locale, 'admin.disableText')}
          action={t(locale, 'admin.account.disable')}
          busy={busy}
          error={error}
          onCancel={cancel}
          onConfirm={() => settle(() => api.setAccount(ask.who.id, { disabled: true }))}
        />
      ) : null}
      {ask?.t === 'remove' ? (
        <Confirm
          locale={locale}
          title={t(locale, 'home.removeAsk', { name: ask.space.name })}
          text={t(locale, 'server.removeText')}
          action={t(locale, 'home.remove')}
          deletes
          busy={busy}
          error={error}
          onCancel={cancel}
          onConfirm={() => settle(() => api.adminDeleteSpace(ask.space.id))}
        />
      ) : null}
      {ask?.t === 'new' ? (
        <NewAccount
          locale={locale}
          busy={busy}
          error={error}
          onCancel={cancel}
          onCreate={(a) =>
            settle(async () => {
              const r = await api.createAccount(a);
              setAsk({
                t: 'password',
                name: r.account.name,
                login: r.account.login,
                password: r.password,
              });
            })
          }
        />
      ) : null}
      {ask?.t === 'handOver' || ask?.t === 'owner' ? (
        <ChooseOwner
          locale={locale}
          api={api}
          title={
            ask.t === 'handOver'
              ? t(locale, 'admin.handOverTitle', { name: ask.who.name })
              : t(locale, 'members.passAsk', { name: ask.space.name })
          }
          text={t(locale, 'admin.handOverText')}
          except={ask.t === 'handOver' ? ask.who.id : ask.space.owner.id}
          busy={busy}
          error={error}
          onCancel={cancel}
          onChoose={(to) =>
            settle(() =>
              ask.t === 'handOver'
                ? api.handOver(ask.who.id, to.id)
                : api.adminSpaceOwner(ask.space.id, to.id),
            )
          }
        />
      ) : null}
      {ask?.t === 'password' ? (
        <Password
          locale={locale}
          name={ask.name}
          login={ask.login}
          password={ask.password}
          onClose={() => setAsk(null)}
        />
      ) : null}
    </>
  );
}

/** A list of the window: a heading row, rows of one grid, scrolled inside. */
function Table(props: {
  kind: string;
  columns: readonly string[];
  empty: string | null;
  children: ReactNode;
}) {
  return (
    <div className={`srv-table is-${props.kind}`}>
      <div className="srv-table-row srv-table-head" aria-hidden="true">
        {props.columns.map((c, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the columns are fixed
          <span key={i} className="srv-cell" title={c || undefined}>
            {c}
          </span>
        ))}
      </div>
      <ul>{props.children}</ul>
      {props.empty ? <p className="srv-text srv-quiet">{props.empty}</p> : null}
    </div>
  );
}

function Accounts(props: {
  locale: Locale;
  api: ServerApi;
  me: Me;
  round: number;
  onAsk: (a: Ask) => void;
  onFailed: (e: unknown) => void;
  onChange: (a: AdminAccount, change: { admin?: boolean; disabled?: boolean }) => void;
}) {
  const { locale, api, me, round, onFailed } = props;
  const [list, setList] = useState<AdminAccount[] | null>(null);
  const [query, setQuery] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; who: AdminAccount } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` — something was changed
  useEffect(() => {
    api.accounts().then(setList, onFailed);
  }, [api, onFailed, round]);
  const q = query.trim().toLocaleLowerCase();
  const rows = (list ?? []).filter(
    (a) => !q || a.name.toLocaleLowerCase().includes(q) || a.login.includes(q),
  );
  const state = (a: AdminAccount) =>
    a.disabled
      ? t(locale, 'admin.account.disabled')
      : a.mustChange
        ? t(locale, 'admin.account.mustChange')
        : a.admin
          ? t(locale, 'admin.account.admin')
          : t(locale, 'admin.account.active');
  const entries = (a: AdminAccount): MenuEntry[] => [
    {
      label: t(locale, 'admin.account.reset'),
      disabled: a.id === me.id,
      onSelect: () => props.onAsk({ t: 'reset', who: a }),
    },
    {
      label: t(locale, a.admin ? 'admin.account.dropAdmin' : 'admin.account.makeAdmin'),
      disabled: a.disabled,
      onSelect: () => props.onChange(a, { admin: !a.admin }),
    },
    {
      label: t(locale, 'admin.account.handOver'),
      disabled: a.owns === 0,
      onSelect: () => props.onAsk({ t: 'handOver', who: a }),
    },
    a.disabled
      ? {
          label: t(locale, 'admin.account.enable'),
          separated: true,
          onSelect: () => props.onChange(a, { disabled: false }),
        }
      : {
          label: t(locale, 'admin.account.disable'),
          separated: true,
          disabled: a.id === me.id,
          onSelect: () => props.onAsk({ t: 'disable', who: a }),
        },
  ];
  return (
    <>
      <div className="srv-table-top">
        <input
          className="field"
          type="search"
          aria-label={t(locale, 'admin.account.search')}
          placeholder={t(locale, 'admin.account.search')}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <button type="button" onClick={() => props.onAsk({ t: 'new' })}>
          {t(locale, 'admin.newAccount')}
        </button>
      </div>
      <Table
        kind="accounts"
        columns={[
          '',
          t(locale, 'admin.columns.account'),
          t(locale, 'sign.login'),
          t(locale, 'admin.columns.state'),
          t(locale, 'admin.columns.seen'),
          '',
        ]}
        empty={list && rows.length === 0 ? t(locale, 'server.error.no-account') : null}
      >
        {rows.map((a) => (
          <li
            key={a.id}
            className={a.disabled ? 'srv-table-row is-off' : 'srv-table-row'}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, who: a });
            }}
          >
            <Avatar id={a.id} name={a.name} />
            <span className="srv-cell" title={a.name}>
              {a.name}
              {a.id === me.id ? (
                <span className="srv-you"> · {t(locale, 'server.you')}</span>
              ) : null}
            </span>
            <span className="srv-cell srv-quiet" title={a.login}>
              {a.login}
            </span>
            <span className="srv-cell" title={state(a)}>
              {state(a)}
            </span>
            <span className="srv-cell srv-quiet">
              {a.seenAt === null ? t(locale, 'admin.account.never') : formatAgo(locale, a.seenAt)}
            </span>
            <MoreButton
              label={t(locale, 'admin.account.actions', { name: a.name })}
              onOpen={(x, y) => setMenu({ x, y, who: a })}
            />
          </li>
        ))}
      </Table>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t(locale, 'admin.account.actions', { name: menu.who.name })}
          items={entries(menu.who)}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}

function Spaces(props: {
  locale: Locale;
  api: ServerApi;
  round: number;
  onAsk: (a: Ask) => void;
  onFailed: (e: unknown) => void;
  onRestore: (s: AdminSpace) => void;
}) {
  const { locale, api, round, onFailed } = props;
  const [list, setList] = useState<AdminSpace[] | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; space: AdminSpace } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` — something was changed
  useEffect(() => {
    api.allSpaces().then(setList, onFailed);
  }, [api, onFailed, round]);
  return (
    <>
      <Table
        kind="spaces"
        columns={[
          t(locale, 'server.columns.name'),
          t(locale, 'admin.columns.owner'),
          t(locale, 'admin.columns.members'),
          t(locale, 'admin.columns.boards'),
          t(locale, 'admin.columns.size'),
          '',
        ]}
        empty={list?.length === 0 ? t(locale, 'home.empty') : null}
      >
        {(list ?? []).map((s) => {
          const gone =
            s.deletedAt === null
              ? null
              : t(locale, 'admin.space.deleted', { when: formatAgo(locale, s.deletedAt) });
          return (
            <li key={s.id} className={gone ? 'srv-table-row is-off' : 'srv-table-row'}>
              <span className="srv-cell" title={gone ? `${s.name} · ${gone}` : s.name}>
                {s.name}
                {gone ? <span className="srv-you"> · {gone}</span> : null}
              </span>
              <span className="srv-cell srv-quiet" title={s.owner.name}>
                {s.owner.name}
              </span>
              <span className="srv-cell srv-number">{s.members}</span>
              <span className="srv-cell srv-number">{s.boards}</span>
              <span className="srv-cell srv-number">
                {t(locale, 'admin.mb', { n: formatNumber(locale, Math.max(s.size / MB, 0.1)) })}
              </span>
              {gone ? (
                <button type="button" onClick={() => props.onRestore(s)}>
                  {t(locale, 'admin.space.restore')}
                </button>
              ) : (
                <MoreButton
                  label={t(locale, 'admin.space.actions', { name: s.name })}
                  onOpen={(x, y) => setMenu({ x, y, space: s })}
                />
              )}
            </li>
          );
        })}
      </Table>
      {menu ? (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={t(locale, 'admin.space.actions', { name: menu.space.name })}
          items={[
            {
              label: t(locale, 'admin.space.owner'),
              onSelect: () => props.onAsk({ t: 'owner', space: menu.space }),
            },
            {
              label: t(locale, 'admin.space.remove'),
              separated: true,
              onSelect: () => props.onAsk({ t: 'remove', space: menu.space }),
            },
          ]}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </>
  );
}

function Settings(props: {
  locale: Locale;
  api: ServerApi;
  info: ServerInfo;
  origin: string;
  busy: boolean;
  onFailed: (e: unknown) => void;
  onSave: (
    s: Partial<Omit<ServerSettings, 'serverPassword'>> & { serverPassword?: string },
  ) => Promise<boolean>;
}) {
  const { locale, api, onFailed, onSave } = props;
  const [now, setNow] = useState<ServerSettings | null>(null);
  const [name, setName] = useState('');
  /** The server's password being typed; null — not asked. */
  const [password, setPassword] = useState<string | null>(null);
  const pwdInput = useRef<HTMLInputElement>(null);
  const pwdShown = password !== null;
  useEffect(() => {
    if (pwdShown) pwdInput.current?.focus();
  }, [pwdShown]);
  const pendingName = useRef({ name: '', saved: '', onSave });
  pendingName.current = { name, saved: now?.name ?? '', onSave };
  useEffect(
    () => () => {
      const { name: n, saved: s, onSave: commit } = pendingName.current;
      const trimmed = n.trim();
      if (s && trimmed && trimmed !== s) void commit({ name: trimmed });
    },
    [],
  );
  const read = useCallback(
    () =>
      api.settings().then((s) => {
        setNow(s);
        setName(s.name);
      }, onFailed),
    [api, onFailed],
  );
  useEffect(() => void read(), [read]);
  // A choice is kept as it is made; the name as the field is left.
  const save = (s: Parameters<typeof onSave>[0]) => void onSave(s).then(() => read());
  if (!now) return null;
  const choice = <K extends string>(
    label: string,
    value: K,
    options: readonly [K, string][],
    onChoose: (v: K) => void,
    title?: string,
  ) => (
    <>
      <dt className="ins-label" title={title}>
        {label}
      </dt>
      <dd className="ins-value">
        <select
          className="field"
          aria-label={label}
          title={title}
          value={value}
          onChange={(e) => onChoose(e.currentTarget.value as K)}
        >
          {options.map(([v, text]) => (
            <option key={v} value={v}>
              {text}
            </option>
          ))}
        </select>
      </dd>
    </>
  );
  return (
    <dl className="ins-fields srv-settings">
      <dt className="ins-label">{t(locale, 'admin.name')}</dt>
      <dd className="ins-value">
        <input
          className="field"
          aria-label={t(locale, 'admin.name')}
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.currentTarget.value)}
          onBlur={() => {
            if (name.trim() && name.trim() !== now.name) save({ name: name.trim() });
            else setName(now.name);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </dd>
      {choice(
        t(locale, 'admin.registration'),
        now.registration,
        [
          ['open', t(locale, 'admin.registration.open')],
          ['closed', t(locale, 'admin.registration.closed')],
        ],
        (registration) => save({ registration }),
      )}
      <dt className="ins-label" title={t(locale, 'admin.serverPassword.hint')}>
        {t(locale, 'admin.serverPassword')}
      </dt>
      <dd className="ins-value srv-server-password">
        {password === null ? (
          <>
            <span className="srv-cell">
              {t(
                locale,
                now.serverPassword ? 'admin.serverPassword.on' : 'admin.serverPassword.off',
              )}
            </span>
            {now.serverPassword ? (
              <button
                type="button"
                disabled={props.busy}
                onClick={() => save({ serverPassword: '' })}
              >
                {t(locale, 'admin.serverPassword.remove')}
              </button>
            ) : null}
            <button type="button" onClick={() => setPassword('')}>
              {t(
                locale,
                now.serverPassword ? 'admin.serverPassword.change' : 'admin.serverPassword.set',
              )}
            </button>
          </>
        ) : (
          <form
            className="srv-row"
            onSubmit={(e) => {
              e.preventDefault();
              void onSave({ serverPassword: password }).then((ok) => {
                if (ok) setPassword(null);
                void read();
              });
            }}
          >
            <PasswordField
              locale={locale}
              label={t(locale, 'admin.serverPassword.new')}
              value={password}
              onValue={setPassword}
              autoComplete="off"
              placeholder={t(locale, 'admin.serverPassword.min')}
              inputRef={pwdInput}
            />
            <button type="button" onClick={() => setPassword(null)}>
              {t(locale, 'home.cancel')}
            </button>
            <button type="submit" disabled={props.busy || password.length < 4}>
              {t(locale, 'admin.save')}
            </button>
          </form>
        )}
      </dd>
      {choice(
        t(locale, 'admin.creators'),
        now.creators,
        [
          ['all', t(locale, 'admin.creators.all')],
          ['admins', t(locale, 'admin.creators.admins')],
        ],
        (creators) => save({ creators }),
      )}
      {choice(
        t(locale, 'admin.guests'),
        now.guests ? 'on' : 'off',
        [
          ['on', t(locale, 'admin.guests.on')],
          ['off', t(locale, 'admin.guests.off')],
        ],
        (v) => save({ guests: v === 'on' }),
      )}
      <dt className="ins-label" title={t(locale, 'admin.addressHint')}>
        {t(locale, 'admin.address')}
      </dt>
      <dd className="ins-value srv-cell srv-selectable" title={props.origin}>
        {props.origin}
      </dd>
      <dt className="ins-label">{t(locale, 'admin.version')}</dt>
      <dd className="ins-value srv-cell">{props.info.version}</dd>
    </dl>
  );
}

/** What the server's log says in its own words — a role, a setting — in the interface's. */
const LOGGED: Record<string, MessageKey> = {
  viewer: 'role.viewer',
  commenter: 'role.commenter',
  editor: 'role.editor',
  owner: 'role.owner',
  closed: 'admin.log.closed',
  off: 'admin.log.off',
  name: 'admin.name',
  registration: 'admin.registration',
  creators: 'admin.creators',
  guests: 'admin.guests',
  'server password': 'admin.log.password',
  'server password off': 'admin.log.passwordOff',
};

function logged(locale: Locale, detail: string | null): string {
  if (!detail) return '';
  const word = (w: string) => (LOGGED[w] ? t(locale, LOGGED[w]) : w);
  // «login: role» of an invitation; a list of settings.
  const role = /^(.*): (\w+)$/.exec(detail);
  if (role) return `${role[1]}: ${word(role[2] as string)}`;
  return detail.split(', ').map(word).join(', ');
}

/** Events whose detail is in the log's own words; in the others it is a name or a login, shown as it is. */
const WORDED = new Set([
  'settings',
  'role',
  'everyone',
  'board-shared',
  'board-everyone',
  'board-link',
]);

function Log(props: { prefs: Prefs; api: ServerApi; onFailed: (e: unknown) => void }) {
  const { api, onFailed, prefs } = props;
  const locale = prefs.locale;
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  /** Names of the accounts and the workspaces, by their ids. */
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const loadingRef = useRef(false);
  const load = useCallback(
    (before?: number) => {
      if (before !== undefined && loadingRef.current) return Promise.resolve();
      loadingRef.current = true;
      setLoading(true);
      return api
        .audit(before)
        .then((r) => {
          setRows((old) => {
            if (before === undefined) return r.rows;
            const prev = old ?? [];
            const seen = new Set(prev.map((x) => x.id));
            return [...prev, ...r.rows.filter((x) => !seen.has(x.id))];
          });
          setNames((old) => new Map([...old, ...r.people.map((p) => [p.id, p.name] as const)]));
          setMore(r.rows.length >= AUDIT_PAGE);
        }, onFailed)
        .finally(() => {
          loadingRef.current = false;
          setLoading(false);
        });
    },
    [api, onFailed],
  );
  useEffect(() => void load(), [load]);
  useEffect(() => {
    api.allSpaces().then(
      (spaces) =>
        setNames((old) => new Map([...old, ...spaces.map((s) => [s.id, s.name] as const)])),
      () => undefined,
    );
  }, [api]);
  const { date, clock } = reading(prefs);
  const when = (ts: number) => {
    const d = new Date(ts);
    const two = (n: number) => String(n).padStart(2, '0');
    return showWhen(
      `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`,
      date,
      clock,
    );
  };
  /** An account's or a workspace's name; of a board — its workspace's: the log never names boards. */
  const nameOf = (id: string | null) => {
    if (!id) return '';
    const [space = ''] = id.split('/');
    // A login typed wrong is shown as typed; an id of what is no more says nothing.
    return names.get(space) ?? (space.length < 26 ? space : '');
  };
  return (
    <>
      <ul className="srv-log" aria-label={t(locale, 'admin.tab.log')}>
        {rows?.map((r) => {
          const what = t(locale, `audit.${r.event}` as MessageKey);
          const detail = WORDED.has(r.event) ? logged(locale, r.detail) : r.detail;
          const about = [...new Set([nameOf(r.subject), detail])].filter(Boolean).join(' · ');
          return (
            <li key={r.id} className="srv-log-row">
              <span className="srv-cell srv-quiet">{when(r.ts)}</span>
              <span className="srv-cell" title={nameOf(r.actor)}>
                {nameOf(r.actor) || t(locale, 'admin.log.server')}
              </span>
              <span className="srv-cell" title={what}>
                {what}
              </span>
              <span className="srv-cell srv-quiet" title={about}>
                {about}
              </span>
            </li>
          );
        })}
      </ul>
      {rows?.length === 0 ? (
        <p className="srv-text srv-quiet">{t(locale, 'admin.log.empty')}</p>
      ) : null}
      {rows && rows.length > 0 && more ? (
        <button type="button" disabled={loading} onClick={() => void load(rows.at(-1)?.id)}>
          {t(locale, 'admin.log.more')}
        </button>
      ) : null}
    </>
  );
}

function NewAccount(props: {
  locale: Locale;
  busy: boolean;
  error: string | null;
  onCreate: (a: { login: string; name: string; admin: boolean }) => void;
  onCancel: () => void;
}) {
  const { locale } = props;
  const [name, setName] = useState('');
  const [login, setLogin] = useState('');
  const [admin, setAdmin] = useState(false);
  const ok = name.trim() !== '' && login.trim() !== '' && !props.busy;
  return (
    <Modal
      title={t(locale, 'admin.newAccountTitle')}
      onClose={props.onCancel}
      onSubmit={() => ok && props.onCreate({ name: name.trim(), login: login.trim(), admin })}
    >
      <div className="window-body srv-form">
        <Field label={t(locale, 'sign.name')}>
          <input
            className="field"
            data-first
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.currentTarget.value)}
          />
        </Field>
        <Field label={t(locale, 'sign.login')}>
          <input
            className="field"
            value={login}
            maxLength={32}
            autoCapitalize="none"
            spellCheck={false}
            title={t(locale, 'server.error.bad-login')}
            onChange={(e) => setLogin(e.currentTarget.value)}
          />
        </Field>
        <label className="check">
          <input
            type="checkbox"
            checked={admin}
            onChange={(e) => setAdmin(e.currentTarget.checked)}
          />
          <span>{t(locale, 'admin.account.admin')}</span>
        </label>
        <Failure text={props.error} />
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            {t(locale, 'home.cancel')}
          </button>
          <button type="submit" className="is-default" disabled={!ok}>
            {t(locale, 'admin.account.create')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function ChooseOwner(props: {
  locale: Locale;
  api: ServerApi;
  title: string;
  text: string;
  /** Whose it is now. */
  except: string;
  busy: boolean;
  error: string | null;
  onChoose: (to: Fellow) => void;
  onCancel: () => void;
}) {
  const { locale, api } = props;
  const [people, setPeople] = useState<Fellow[]>([]);
  const [chosen, setChosen] = useState<Fellow | null>(null);
  useEffect(() => {
    api.people().then(setPeople, () => undefined);
  }, [api]);
  const submit = () => {
    if (chosen && !props.busy) props.onChoose(chosen);
  };
  return (
    <Modal title={props.title} className="srv-choose" onClose={props.onCancel} onSubmit={submit}>
      <div className="window-body srv-form">
        <p className="srv-text">{props.text}</p>
        <PersonPicker
          locale={locale}
          label={t(locale, 'admin.handOverTo')}
          placeholder={t(locale, 'share.invitePlaceholder')}
          nobody={t(locale, 'server.error.no-account')}
          people={people.filter((p) => p.id !== props.except)}
          chosen={chosen}
          onChoose={setChosen}
          onSend={submit}
          first
        />
        <Failure text={props.error} />
        <div className="dialog-actions">
          <button type="button" onClick={props.onCancel}>
            {t(locale, 'home.cancel')}
          </button>
          <button type="submit" className="is-default" disabled={!chosen || props.busy}>
            {t(locale, 'admin.handOverDo')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** The password for the first sign-in, shown once: to be handed over in person. */
function Password(props: {
  locale: Locale;
  name: string;
  login: string;
  password: string;
  onClose: () => void;
}) {
  const { locale } = props;
  const [said, setSaid] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  return (
    <Modal
      title={t(locale, 'admin.passwordFor', { name: props.name })}
      className="srv-choose"
      onClose={props.onClose}
    >
      <div className="window-body srv-form">
        <p className="srv-text">{t(locale, 'admin.passwordText')}</p>
        <dl className="ins-fields">
          <dt className="ins-label">{t(locale, 'sign.login')}</dt>
          <dd className="ins-value srv-cell srv-selectable">{props.login}</dd>
          <dt className="ins-label">{t(locale, 'sign.password')}</dt>
          <dd className="ins-value srv-row">
            <input
              ref={field}
              className="field"
              readOnly
              aria-label={t(locale, 'admin.password')}
              value={props.password}
              onFocus={(e) => e.currentTarget.select()}
            />
            <button
              type="button"
              data-first
              onClick={() =>
                void copyText(props.password).then((ok) => {
                  if (ok) setSaid(t(locale, 'admin.passwordCopied'));
                  else field.current?.focus();
                })
              }
            >
              {t(locale, 'admin.passwordCopy')}
            </button>
          </dd>
        </dl>
        <p className="srv-said" role="status">
          {said}
        </p>
        <div className="dialog-actions">
          <button type="button" className="is-default" onClick={props.onClose}>
            {t(locale, 'share.done')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
