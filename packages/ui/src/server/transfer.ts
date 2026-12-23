import { newId, type ServerApi, ServerError } from '@strata/backend';

/**
 * Boards on their way from this device to servers (05 §17 rule 3, 06 §21.1).
 * The ids a board goes under are chosen here and kept before it is sent: the
 * same transfer asked again, after a break or after the app was closed in the
 * middle of it, finds what has come and brings no second board.
 */

/** Where a board goes: a server, as whom, into which workspace. */
export interface Target {
  origin: string;
  account: string;
  /** Null — a new workspace. */
  space: string | null;
}

/** A transfer begun and not known to have come. */
interface Sending {
  /** The board on this device: `<workspace>/<node>`. */
  from: string;
  origin: string;
  account: string;
  /** The ids there. */
  space: string;
  board: string;
  /** The workspace is made with the board in it. */
  fresh: boolean;
}

interface Kept {
  /** Where the last board went: the next one is offered the same. */
  last: Target | null;
  /** The latest at the end. */
  going: Sending[];
}

const KEY = 'strata.transfer';
/** More than anyone leaves unfinished; the oldest go first. */
const MOST = 20;

const text = (v: unknown): v is string => typeof v === 'string' && v !== '';

function read(): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Kept> | null;
    const last = v?.last;
    return {
      last:
        last && text(last.origin) && text(last.account)
          ? { ...last, space: text(last.space) ? last.space : null }
          : null,
      going: (Array.isArray(v?.going) ? v.going : []).filter(
        (s) => text(s?.from) && text(s.origin) && text(s.account) && text(s.space) && text(s.board),
      ),
    };
  } catch {
    return { last: null, going: [] };
  }
}

function write(kept: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...kept, going: kept.going.slice(-MOST) }));
  } catch {
    // Without it a transfer broken off by the app's end would begin anew.
  }
}

/**
 * Where the window stands at first: where this very board was going, else
 * where the last one went. `fresh` — the workspace was to be made with it,
 * and may be there by now.
 */
export function targetOf(from: string): (Target & { fresh: boolean }) | null {
  const { last, going } = read();
  const s = going.filter((x) => x.from === from).at(-1);
  if (!s) return last && { ...last, fresh: false };
  const { origin, account, space, fresh } = s;
  return { origin, account, space, fresh };
}

/** Board `from` once asked to go to `to`; a workspace that came to be on the way is that same one. */
const same = (from: string, to: Target) => (s: Sending) =>
  s.from === from &&
  s.origin === to.origin &&
  s.account === to.account &&
  (to.space === null ? s.fresh : s.space === to.space);

/**
 * Sends the board. Whatever happens on the way, what was here stays, and the
 * ids are kept until `arrived`. `name` — of the workspace made for it.
 */
export async function sendBoard(
  api: Pick<ServerApi, 'takeBoard'>,
  zip: Uint8Array,
  from: string,
  to: Target,
  name: string,
): Promise<{ space: string; board: string }> {
  const fresh = to.space === null;
  const begin = (): Sending => ({
    from,
    origin: to.origin,
    account: to.account,
    space: to.space ?? newId(),
    board: newId(),
    fresh,
  });
  const go = async (s: Sending) => {
    const kept = read();
    // The latest of a board is where its window stands the next time.
    write({ ...kept, going: [...kept.going.filter((x) => !same(from, to)(x)), s] });
    await api.takeBoard(s.space, s.board, zip, fresh ? name : undefined);
    return { space: s.space, board: s.board };
  };
  const before = read().going.filter(same(from, to)).at(-1);
  try {
    return await go(before ? { ...before, fresh } : begin());
  } catch (e) {
    // What came the last time is in the trash there, or its workspace is gone:
    // this is another transfer.
    if (!(before && e instanceof ServerError && e.code === 'taken')) throw e;
    return go(begin());
  }
}

/** The server said it is there, and the board here went where it was to: the next time is another transfer. */
export function arrived(from: string, to: Target): void {
  const { going } = read();
  write({ last: to, going: going.filter((s) => s.from !== from) });
}
