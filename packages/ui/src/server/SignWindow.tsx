import { type Me, type ServerApi, ServerError, type ServerInfo } from '@strata/backend';
import { type Locale, t } from '@strata/i18n';
import { useEffect, useId, useRef, useState } from 'react';
import { keepTab } from '../focusTrap';
import { Glyph } from '../TabBar';
import { hostOf, serverErrorText, unencrypted } from './page';
import { Failure, Field, PasswordField } from './parts';

/** What the window asks: to come in, to register, the first account, a password of one's own. */
export type SignMode = 'in' | 'up' | 'setup' | 'new';

/** The field a refusal is about. */
type Wrong = 'login' | 'name' | 'password' | 'server' | null;
const ABOUT: Record<string, Wrong> = {
  wrong: 'password',
  'bad-login': 'login',
  'login-taken': 'login',
  'bad-name': 'name',
  'weak-password': 'password',
  'same-password': 'password',
  'server-password': 'server',
  'wrong-server-password': 'server',
  'weak-server-password': 'server',
};

/**
 * The door of a server (11 §6, ADR-0018): one window for signing in,
 * registering, the first start and a password reset by the administrator. It
 * stands at one height, so its switch stays under the pointer while its
 * fields change. What is wrong is said on one line, and the field has the
 * focus.
 */
export function SignWindow(props: {
  locale: Locale;
  api: ServerApi;
  info: ServerInfo;
  /** A board's link brought here: its name, to know what one signs in for. */
  board?: string | null | undefined;
  /** Said first: the link that brought here does not work, the sign-in here has ended. */
  notice?: string | null | undefined;
  /** The login one came in with last. */
  login: string;
  /** Where the server is; the desktop, which has no address bar, says it too (`onClose`). */
  origin: string;
  /** The desktop's way back to the device. */
  onClose?: (() => void) | undefined;
  /** A window over the screen one is on, not a screen of its own (06 §21.1): what is behind hears no key. */
  over?: boolean | undefined;
  onIn: (me: Me) => void;
  /** The server is not as it was said: someone was first to set it up. */
  onStale: () => void;
}) {
  const { locale, api, info, over } = props;
  const box = useRef<HTMLFormElement>(null);
  // Over a screen the keys go back to what opened it; read before a field takes them.
  useEffect(() => {
    const from = over ? document.activeElement : null;
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus();
    };
  }, [over]);
  const [mode, setMode] = useState<SignMode>(info.setup === 'open' ? 'setup' : 'in');
  const [login, setLogin] = useState(props.login);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [next, setNext] = useState('');
  const [server, setServer] = useState('');
  const [serverName, setServerName] = useState('Gexogon');
  /** The server's password is asked of an account that never gave it. */
  const [gate, setGate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [wrong, setWrong] = useState<Wrong>(null);
  /** Seconds left of a wait the server asked for. */
  const [wait, setWait] = useState(0);
  const id = useId();
  const at = {
    login: useRef<HTMLInputElement>(null),
    name: useRef<HTMLInputElement>(null),
    password: useRef<HTMLInputElement>(null),
    server: useRef<HTMLInputElement>(null),
  };

  /** To another side of the door: the login put in for the one who has an account is not a new one's. */
  const turn = (m: SignMode) => {
    setMode(m);
    if (m === 'up' && login === props.login) setLogin('');
    if (m === 'in' && login === '') setLogin(props.login);
    setError(null);
    setWrong(null);
  };

  // The first empty field has the keys: at the start and as the switch turns.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refs are stable
  useEffect(() => {
    if (mode === 'new') at.password.current?.focus();
    else if (mode === 'in') (login ? at.password : at.login).current?.focus();
    else at.name.current?.focus();
  }, [mode]);

  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const refused = (e: unknown) => {
    const code = e instanceof ServerError ? e.code : '';
    if (code === 'change-password') {
      // The administrator's password is right: now one's own.
      setMode('new');
      setError(null);
      setWrong(null);
      return;
    }
    if (code === 'set-up' || code === 'no-admin' || code === 'registration-closed') props.onStale();
    if (code === 'slow' && e instanceof ServerError) setWait(Math.ceil(e.retryAfter ?? 30));
    if (code === 'server-password') setGate(true);
    setError(e);
    const about = ABOUT[code] ?? null;
    setWrong(about);
    if (about) {
      // After the field is there: the server's password comes with the refusal.
      requestAnimationFrame(() => {
        at[about].current?.focus();
        at[about].current?.select();
      });
    }
  };

  const send = async () => {
    if (busy || wait > 0) return;
    setBusy(true);
    setError(null);
    setWrong(null);
    const gated = server ? { serverPassword: server } : {};
    try {
      const r = await (mode === 'setup'
        ? api.setup({ login, name, password, serverName, ...gated })
        : mode === 'up'
          ? api.register({ login, name, password, ...gated })
          : api.login({
              login,
              password,
              ...gated,
              ...(mode === 'new' ? { newPassword: next } : {}),
            }));
      props.onIn(r.me);
    } catch (e) {
      refused(e);
      setBusy(false);
    }
  };

  const title =
    mode === 'setup'
      ? t(locale, 'sign.setup')
      : mode === 'new'
        ? t(locale, 'sign.newPasswordTitle')
        : info.name;
  const text =
    mode === 'setup'
      ? t(locale, 'sign.setupText')
      : mode === 'new'
        ? t(locale, 'sign.newPasswordText')
        : props.board
          ? t(locale, 'sign.toBoard', { name: props.board })
          : (props.notice ?? null);
  const { onClose } = props;
  const min = t(locale, 'sign.passwordPlaceholder', { n: info.passwordMin });
  const failed =
    wait > 0
      ? t(locale, 'server.error.slow', { n: wait })
      : error !== null && !(error instanceof ServerError && error.code === 'slow')
        ? serverErrorText(locale, error)
        : null;
  const about = (f: Wrong) =>
    wrong === f ? { 'aria-invalid': true, 'aria-describedby': `${id}-failure` } : {};
  const empty =
    !login.trim() ||
    !password ||
    ((mode === 'up' || mode === 'setup') && !name.trim()) ||
    (mode === 'new' && !next);

  const Screen = over ? 'div' : 'main';
  const Title = over ? 'h2' : 'h1';
  const back = t(locale, over ? 'home.cancel' : 'servers.back');
  return (
    <Screen className={over ? 'dialog-backdrop' : 'srv-door'}>
      <form
        ref={box}
        className="window srv-sign"
        {...(over ? { role: 'dialog', 'aria-modal': true, tabIndex: -1 } : {})}
        aria-labelledby={`${id}-title`}
        data-mode-sign={mode}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!empty) void send();
        }}
        onKeyDown={(e) => {
          if (over) {
            e.stopPropagation();
            keepTab(e, box.current);
          }
          if (e.key === 'Escape') onClose?.();
        }}
      >
        <header className="window-title">
          <Title id={`${id}-title`} title={title}>
            {title}
          </Title>
          {onClose ? (
            <button
              type="button"
              className="window-close"
              aria-label={back}
              title={back}
              onClick={onClose}
            >
              ×
            </button>
          ) : null}
        </header>
        <div className="window-body srv-form">
          {onClose ? (
            <p className="srv-text srv-quiet srv-cell" title={props.origin}>
              {hostOf(props.origin)}
            </p>
          ) : null}
          {mode === 'in' || mode === 'up' ? (
            info.registration === 'open' ? (
              <fieldset className="segmented srv-switch">
                <legend className="sr-only">{t(locale, 'sign.mode')}</legend>
                {(['in', 'up'] as const).map((m) => (
                  <label key={m} className={mode === m ? 'is-active' : undefined}>
                    <input
                      type="radio"
                      name="sign-mode"
                      value={m}
                      checked={mode === m}
                      onChange={() => turn(m)}
                    />
                    {t(locale, m === 'in' ? 'sign.in' : 'sign.up')}
                  </label>
                ))}
              </fieldset>
            ) : null
          ) : null}
          {text ? <p className="srv-text">{text}</p> : null}
          {mode === 'setup' ? (
            <Field label={t(locale, 'sign.serverName')}>
              <input
                className="field"
                value={serverName}
                maxLength={80}
                onChange={(e) => setServerName(e.currentTarget.value)}
              />
            </Field>
          ) : null}
          {mode === 'up' || mode === 'setup' ? (
            <Field label={t(locale, 'sign.name')}>
              <input
                ref={at.name}
                className="field"
                value={name}
                placeholder={t(locale, 'sign.namePlaceholder')}
                autoComplete="name"
                maxLength={80}
                {...about('name')}
                onChange={(e) => setName(e.currentTarget.value)}
              />
            </Field>
          ) : null}
          <Field label={t(locale, 'sign.login')}>
            <input
              ref={at.login}
              className="field"
              value={login}
              readOnly={mode === 'new'}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={32}
              {...about('login')}
              onChange={(e) => setLogin(e.currentTarget.value)}
            />
          </Field>
          {mode === 'new' ? (
            <PasswordField
              key="next"
              locale={locale}
              label={t(locale, 'sign.newPassword')}
              value={next}
              onValue={setNext}
              autoComplete="new-password"
              placeholder={min}
              invalid={wrong === 'password'}
              describedBy={wrong === 'password' ? `${id}-failure` : undefined}
              inputRef={at.password}
            />
          ) : (
            <PasswordField
              key="password"
              locale={locale}
              label={t(locale, 'sign.password')}
              value={password}
              onValue={setPassword}
              autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
              placeholder={mode === 'in' ? undefined : min}
              invalid={wrong === 'password'}
              describedBy={wrong === 'password' ? `${id}-failure` : undefined}
              inputRef={at.password}
            />
          )}
          {mode === 'setup' || (mode === 'up' && info.serverPassword) || (mode === 'in' && gate) ? (
            <PasswordField
              key="server"
              locale={locale}
              label={t(locale, 'sign.serverPassword')}
              value={server}
              onValue={setServer}
              autoComplete="off"
              placeholder={t(
                locale,
                mode === 'setup' ? 'sign.optional' : 'sign.serverPasswordPlaceholder',
              )}
              title={mode === 'setup' ? t(locale, 'sign.serverPasswordOptional') : undefined}
              invalid={wrong === 'server'}
              describedBy={wrong === 'server' ? `${id}-failure` : undefined}
              inputRef={at.server}
            />
          ) : null}
          <Failure id={`${id}-failure`} text={failed} />
          <button
            type="submit"
            className={empty ? 'srv-send' : 'is-default srv-send'}
            disabled={busy || wait > 0 || empty}
          >
            {t(
              locale,
              mode === 'setup'
                ? 'sign.setupDo'
                : mode === 'up'
                  ? 'sign.upDo'
                  : mode === 'new'
                    ? 'sign.newPasswordDo'
                    : 'sign.do',
            )}
          </button>
          {info.registration === 'closed' && mode === 'in' ? (
            <p className="srv-text srv-quiet">{t(locale, 'sign.closed')}</p>
          ) : null}
        </div>
        {unencrypted(new URL(props.origin)) ? (
          <p className="srv-plain" title={t(locale, 'sign.plainHint')}>
            <Glyph name="bang" />
            {t(locale, 'sign.plain')}
          </p>
        ) : null}
      </form>
    </Screen>
  );
}
