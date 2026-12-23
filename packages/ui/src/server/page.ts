import { type HomeBackend, ServerError, type ServerHome } from '@strata/backend';
import { type Locale, type MessageKey, t } from '@strata/i18n';

/** The page came from a server of Gexogon (11 §6): its `index.html` says so. */
export function onServer(): boolean {
  return document.querySelector('meta[name="gexogon-server"]') !== null;
}

export function isServerHome(home: HomeBackend): home is ServerHome {
  return 'line' in home;
}

/** Where a page of a server stands: its home, a workspace, a board, a board's link. */
export type Place =
  | { t: 'home' }
  | { t: 'space'; space: string }
  | { t: 'board'; space: string; board: string; thread?: string }
  | { t: 'link'; token: string; thread?: string };

/** A part of an address; one cut in the middle of a letter stays as it came. */
function decoded(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** `/w/<space>/n/<board>`, `/b/<token>`; a comment is named after `#c-` (06 §20). */
export function placeOf(path: string, hash = ''): Place {
  const [a, b, c, d] = path.split('/').filter(Boolean).map(decoded);
  const thread = /^#c-([\w-]+)$/.exec(hash)?.[1];
  const at = thread ? { thread } : {};
  if (a === 'b' && b) return { t: 'link', token: b, ...at };
  if (a === 'w' && b && c === 'n' && d) return { t: 'board', space: b, board: d, ...at };
  if (a === 'w' && b) return { t: 'space', space: b };
  return { t: 'home' };
}

export function pathOf(p: Place): string {
  const hash = 'thread' in p && p.thread ? `#c-${p.thread}` : '';
  switch (p.t) {
    case 'home':
      return '/';
    case 'space':
      return `/w/${encodeURIComponent(p.space)}`;
    case 'board':
      return `/w/${encodeURIComponent(p.space)}/n/${encodeURIComponent(p.board)}${hash}`;
    case 'link':
      return `/b/${encodeURIComponent(p.token)}${hash}`;
  }
}

/**
 * The address in the page's bar follows what is shown, so a reload comes
 * back to it. The desktop's page has no bar, and its address is its own.
 */
export function showPlace(p: Place): void {
  if (!onServer()) return;
  const path = pathOf(p);
  if (`${location.pathname}${location.hash}` !== path) {
    history.replaceState(
      null,
      '',
      `${path}${location.search && p.t === 'home' ? location.search : ''}`,
    );
  }
}

const CODES = new Set([
  'wrong',
  'disabled',
  'server-password',
  'wrong-server-password',
  'weak-password',
  'weak-server-password',
  'same-password',
  'bad-login',
  'bad-name',
  'login-taken',
  'slow',
  'registration-closed',
  'set-up',
  'setup-late',
  'no-admin',
  'signed-out',
  'offline',
  'unsure',
  'forbidden',
  'closed',
  'others-boards',
  'unsupported',
  'last-admin',
  'own-password',
  'one-owner',
  'no-link',
  'no-account',
  'failed',
  'too-large',
  'bad-address',
  'silent',
  'not-gexogon',
  'newer',
  'older',
  // The core's own refusals (05 §11, §16, 10 §3.5).
  'depends',
  'not-archive',
  'newer-archive',
  // A board brought (05 §17).
  'not-a-board',
  'taken',
]);
const SAME: Record<string, string> = {
  'no-such': 'closed',
  gone: 'closed',
  'bad-role': 'failed',
  'bad-request': 'failed',
};

/** A server's refusal by its code in the interface's words; null — it has none for it. */
export function codeText(locale: Locale, code: string, wait = 0): string | null {
  const known = SAME[code] ?? code;
  if (!CODES.has(known)) return null;
  return t(locale, `server.error.${known}` as MessageKey, { n: Math.max(1, Math.ceil(wait)) });
}

/**
 * A refusal in the interface's words, whatever it was: the server's own are
 * for whoever looks for the cause, in English and with ids in them, and go
 * to the console.
 */
export function refusalText(locale: Locale, code: string, message: string, wait = 0): string {
  const said = codeText(locale, code, wait);
  if (said) return said;
  console.warn('refused:', code, message);
  return t(locale, 'server.error.other');
}

/** What a server refused, in words. */
export function serverErrorText(locale: Locale, e: unknown): string {
  if (e instanceof ServerError) return refusalText(locale, e.code, e.message, e.retryAfter);
  return e instanceof Error ? e.message : String(e);
}

/** The login one came in with last on this page: put in for the next time. The password never is. */
const LOGIN_KEY = 'strata.login';

export function lastLogin(): string {
  try {
    return localStorage.getItem(LOGIN_KEY) ?? '';
  } catch {
    return '';
  }
}

export function keepLogin(login: string): void {
  try {
    localStorage.setItem(LOGIN_KEY, login);
  } catch {
    // A convenience; private windows may refuse storage.
  }
}

/** The tabs an account had open on this device, by its id: they name its boards. */
const TABS_KEY = 'strata.tabs.';

export const tabsKey = (me: string) => `${TABS_KEY}${me}`;

/** What `whose` had open is not for whoever comes in next to read. */
export function forgetTabs(whose: (me: string) => boolean): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(TABS_KEY) && whose(key.slice(TABS_KEY.length))) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Private windows may refuse storage: there is nothing kept then.
  }
}

/**
 * One as rows, fields and mentions name them: the login with the name where
 * two are called the same. A guest knows no logins: the name alone.
 */
export function calledIn<P extends { id: string; name: string; login: string }>(
  all: readonly P[],
  p: P,
): string {
  const same = all.some((x) => x.id !== p.id && x.name === p.name);
  return same && p.login ? `${p.name} (${p.login})` : p.name;
}

/** A server's address as a person says it: `192.168.1.5:8080`. */
export function hostOf(origin: string): string {
  return new URL(origin).host;
}

/**
 * The connection is plain HTTP to another machine: what is typed may be read
 * on the way (11 §8.1). A page of this machine itself goes nowhere.
 */
export function unencrypted(at: Pick<URL, 'protocol' | 'hostname'>): boolean {
  return (
    at.protocol === 'http:' &&
    !/^(localhost|127(\.\d+){3}|\[::1\]|.*\.localhost)$/.test(at.hostname)
  );
}
