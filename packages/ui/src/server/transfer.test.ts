import { ServerError } from '@strata/backend';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { arrived, sendBoard, type Target, targetOf } from './transfer';

const zip = new Uint8Array([1]);
const FROM = 'W1/N1';
const into = (space: string | null): Target => ({ origin: 'http://nas', account: 'A1', space });

/** A server that has what came to it, whatever it answered. */
function server(answers: (string | null)[] = []) {
  const asked: { space: string; board: string; name: string | undefined }[] = [];
  return {
    asked,
    api: {
      takeBoard: async (space: string, board: string, _zip: Uint8Array, name?: string) => {
        asked.push({ space, board, name });
        const code = answers.shift();
        if (code) throw new ServerError(code, code);
      },
    },
  };
}

describe('a board on its way to a server (05 §17 rule 3)', () => {
  let shelf: Map<string, string>;
  beforeEach(() => {
    shelf = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => shelf.get(k) ?? null,
      setItem: (k: string, v: string) => void shelf.set(k, v),
    });
  });

  it('asked again after a break it goes by the same ids; once it is known to be there, by new ones', async () => {
    const s = server(['offline', 'offline']);
    await expect(sendBoard(s.api, zip, FROM, into('S1'), 'Моё')).rejects.toThrow('offline');
    // The app was closed meanwhile: what it knew is on the device.
    expect(targetOf(FROM)).toEqual({ ...into('S1'), fresh: false });
    await expect(sendBoard(s.api, zip, FROM, into('S1'), 'Моё')).rejects.toThrow('offline');
    const went = await sendBoard(s.api, zip, FROM, into('S1'), 'Моё');
    expect(new Set(s.asked.map((a) => a.board))).toEqual(new Set([went.board]));
    expect(s.asked.every((a) => a.space === 'S1' && a.name === undefined)).toBe(true);

    arrived(FROM, into('S1'));
    const next = await sendBoard(s.api, zip, FROM, into('S1'), 'Моё');
    expect(next.board).not.toBe(went.board);
  });

  it('a new workspace is the same one the next time, also chosen from the list', async () => {
    const s = server(['offline']);
    await expect(sendBoard(s.api, zip, FROM, into(null), 'Моё')).rejects.toThrow('offline');
    const [first] = s.asked;
    expect(first?.name).toBe('Моё');
    expect(targetOf(FROM)).toEqual({ ...into(first?.space ?? ''), fresh: true });
    // It is not in the list yet: asked again as a new one.
    expect(await sendBoard(s.api, zip, FROM, into(null), 'Моё')).toEqual({
      space: first?.space,
      board: first?.board,
    });
    // It came to be there with the lost answer, and was chosen by its name.
    await sendBoard(s.api, zip, FROM, into(first?.space ?? ''), 'Моё');
    expect(s.asked.at(-1)).toEqual({ space: first?.space, board: first?.board, name: undefined });
  });

  it('another place, another board and another account are other transfers', async () => {
    const s = server();
    const one = await sendBoard(s.api, zip, FROM, into('S1'), 'Моё');
    const boards = [
      one,
      await sendBoard(s.api, zip, FROM, into('S2'), 'Моё'),
      await sendBoard(s.api, zip, 'W1/N2', into('S1'), 'Моё'),
      await sendBoard(s.api, zip, FROM, { ...into('S1'), account: 'A2' }, 'Моё'),
      await sendBoard(s.api, zip, FROM, { ...into('S1'), origin: 'http://other' }, 'Моё'),
    ].map((r) => r.board);
    expect(new Set(boards).size).toBe(5);
    // The first of them still knows its own.
    expect(await sendBoard(s.api, zip, FROM, into('S1'), 'Моё')).toEqual(one);
  });

  it('ids that are no longer free there are chosen anew, once', async () => {
    const s = server(['offline', 'taken']);
    await expect(sendBoard(s.api, zip, FROM, into(null), 'Моё')).rejects.toThrow('offline');
    const went = await sendBoard(s.api, zip, FROM, into(null), 'Моё');
    const [first, second, third] = s.asked;
    expect(second).toEqual(first);
    expect(third?.board).not.toBe(first?.board);
    expect(third?.space).not.toBe(first?.space);
    expect(went).toEqual({ space: third?.space, board: third?.board });
    // Refused for new ids too, it is said.
    const no = server(['taken']);
    await expect(sendBoard(no.api, zip, 'W1/N3', into('S1'), 'Моё')).rejects.toThrow('taken');
    expect(no.asked).toHaveLength(1);
  });

  it('the next board is offered the place of the last one; what is broken off, its own', async () => {
    const s = server();
    expect(targetOf(FROM)).toBeNull();
    await sendBoard(s.api, zip, FROM, into('S1'), 'Моё');
    arrived(FROM, into('S1'));
    expect(targetOf('W1/N2')).toEqual({ ...into('S1'), fresh: false });
    await sendBoard(s.api, zip, 'W1/N2', into('S2'), 'Моё');
    expect(targetOf('W1/N2')).toEqual({ ...into('S2'), fresh: false });
    expect(targetOf(FROM)).toEqual({ ...into('S1'), fresh: false });
  });

  it('what is not its own on the shelf, or no shelf at all, is no hindrance', async () => {
    shelf.set('strata.transfer', '{"last":{"origin":3},"going":[null,{"from":"x"},7]}');
    expect(targetOf(FROM)).toBeNull();
    shelf.set('strata.transfer', 'null');
    expect(targetOf(FROM)).toBeNull();
    vi.stubGlobal('localStorage', undefined);
    const s = server();
    await sendBoard(s.api, zip, FROM, into('S1'), 'Моё');
    expect(s.asked).toHaveLength(1);
  });
});
