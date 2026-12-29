import { type Core, CoreError } from '@strata/backend';
import type { MessageKey } from '@strata/i18n';
import { LoroDoc, type PeerID, VersionVector } from 'loro-crdt';

/**
 * Content documents of the open workspace (10 §2.4, 15 §3.4): a note's text,
 * a board's scene. The editor works on its own `LoroDoc`; what it types goes
 * to the core as updates, in batches of up to 200 ms. When the core answers
 * that a note's text wires changed, `onWires` reads the network again. What
 * the core edits itself — the links a rename rewrote (13 §6.5) — `follow`
 * brings into the open documents, and their editors show it.
 */

const BATCH_MS = 200;

/** Why the server did not take what was typed. */
export type Refused = 'forbidden' | 'too-large';

/** What is said of it. */
export const REFUSED_SAID = {
  forbidden: 'server.toast.notTaken',
  'too-large': 'server.toast.tooLarge',
} as const satisfies Record<Refused, MessageKey>;

const refused = (e: unknown): Refused | null =>
  e instanceof CoreError && (e.code === 'forbidden' || e.code === 'too-large') ? e.code : null;

interface Open {
  doc: LoroDoc;
  sent: ReturnType<LoroDoc['oplogVersion']>;
  /**
   * Local changes not yet sent. Not the update's length: Loro's update with
   * nothing new still has a header (22 bytes), and pushing it for every open
   * document on every flush reached the core for nodes it no longer has.
   */
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  off: () => void;
}

/** Merges `add` into `base` (max counter per peer), optionally keeping `skipPeer` unchanged. */
function mergeVv(base: VersionVector, add: VersionVector, skipPeer?: PeerID): VersionVector {
  const merged = new Map(base.toJSON());
  for (const [peer, count] of add.toJSON()) {
    if (peer === skipPeer) continue;
    const prev = merged.get(peer) ?? 0;
    if (count > prev) merged.set(peer, count);
  }
  return new VersionVector(merged);
}

export class CoreDocs {
  private readonly open = new Map<string, Open>();
  private queue: Promise<unknown> = Promise.resolve();
  /** The core's last edit this side has read. */
  private seen = 0;
  private destroyed = false;

  constructor(
    private readonly core: Core,
    private readonly onWires: () => void,
    private readonly onError: (e: unknown) => void,
    /**
     * What was typed is refused, `why` by its code: `forbidden` — one's role
     * on a server was lowered meanwhile (05 §16), `too-large` — it is over
     * what the server takes at once. `mine` is on this device alone, and all
     * typed after it would lean on what the server has not: the document is
     * let go, to be opened as the server has it. None — `onError` as for any
     * refusal.
     */
    private readonly onRefused?: (id: string, mine: LoroDoc, why: Refused) => void,
  ) {}

  /** The node's content document, from the core on first use. */
  async doc(id: string): Promise<LoroDoc> {
    const known = this.open.get(id);
    if (known) return known.doc;
    const doc = new LoroDoc();
    doc.import(await this.core.openDoc(`content/${id}`));
    if (this.destroyed) return doc;
    const again = this.open.get(id);
    if (again) return again.doc;
    const entry: Open = {
      doc,
      sent: doc.oplogVersion(),
      dirty: false,
      timer: null,
      off: doc.subscribeLocalUpdates(() => {
        entry.dirty = true;
        this.later(id);
      }),
    };
    this.open.set(id, entry);
    return doc;
  }

  private later(id: string): void {
    const e = this.open.get(id);
    if (!e || e.timer) return;
    e.timer = setTimeout(() => {
      e.timer = null;
      this.push(id);
    }, BATCH_MS);
  }

  private push(id: string): void {
    const e = this.open.get(id);
    if (!e?.dirty) return;
    this.queue = this.queue
      .then(async () => {
        if (this.open.get(id) !== e || !e.dirty) return;
        const target = e.doc.oplogVersion();
        const update = e.doc.export({ mode: 'update', from: e.sent });
        e.dirty = false;
        const wires = await this.core.pushDoc(`content/${id}`, update);
        // Advance `sent` only after the core accepts the batch, preserving any
        // newer local ops typed while `pushDoc` was in flight (15 §3.4).
        if (this.open.get(id) === e) e.sent = mergeVv(e.sent, target);
        if (wires) this.onWires();
      })
      .catch((err: unknown) => {
        const why = refused(err);
        if (!this.onRefused || !why) {
          // Transient error: keep `e.sent` before the failed batch and retry on
          // the next edit or flush so Loro never drops causal predecessors.
          if (this.open.get(id) === e) e.dirty = true;
          this.onError(err);
          return;
        }
        // Batches of one text are refused one by one: it is told of once.
        if (this.open.get(id) !== e) return;
        this.forget([id]);
        this.onRefused(id, e.doc, why);
      });
  }

  /**
   * The core's own edits into the open documents, after what is waiting
   * here is sent: a remote change for the editor, outside its undo.
   */
  follow(): Promise<void> {
    this.queue = this.queue
      .then(async () => {
        const edited = await this.core.edited(this.seen);
        this.seen = edited.seq;
        await this.read(edited.docs);
      })
      .catch((err: unknown) => this.onError(err));
    return this.queue.then(() => undefined);
  }

  /** What others wrote on a server (ADR-0018): these documents, null — every open one. */
  pull(names: readonly string[] | null): Promise<void> {
    this.queue = this.queue.then(() => this.read(names)).catch((err: unknown) => this.onError(err));
    return this.queue.then(() => undefined);
  }

  private async read(names: readonly string[] | null): Promise<void> {
    for (const name of names ?? [...this.open.keys()].map((id) => `content/${id}`)) {
      const id = name.slice('content/'.length);
      const e = this.open.get(id);
      if (!e) continue;
      let update: Uint8Array;
      try {
        update = await this.core.pullDoc(name, e.doc.oplogVersion().encode());
      } catch (err) {
        // Its node went to the trash (06 §2.2) or was closed to one (05 §16):
        // the core refuses its document now, so it is let go and the others
        // are still read.
        if (!(err instanceof CoreError && err.invalid)) throw err;
        this.forget([id]);
        continue;
      }
      if (update.length === 0) continue;
      e.doc.import(update);
      // Advance remote peers in `sent` even while a local edit is pending so
      // peers' updates are never re-uploaded back to the server.
      e.sent = mergeVv(e.sent, e.doc.oplogVersion(), e.dirty ? e.doc.peerIdStr : undefined);
    }
  }

  /** Sends what is waiting and resolves when the core has it all. */
  flush(): Promise<void> {
    for (const [id, e] of this.open) {
      if (e.timer) {
        clearTimeout(e.timer);
        e.timer = null;
      }
      this.push(id);
    }
    return this.queue.then(() => undefined);
  }

  /**
   * The documents of nodes gone for good (10 §10.4) or to the trash (06
   * §2.2): the core refuses them, so nothing is sent for them or asked of it;
   * one opened again comes from the core afresh. Their edits not sent go with
   * them: the screen flushes before the purge, a step waits for the flush.
   */
  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      const e = this.open.get(id);
      if (!e) continue;
      if (e.timer) clearTimeout(e.timer);
      e.off();
      this.open.delete(id);
    }
  }

  destroy(): void {
    this.destroyed = true;
    for (const e of this.open.values()) {
      if (e.timer) clearTimeout(e.timer);
      e.off();
    }
    this.open.clear();
  }
}
