import { ServerError } from '@strata/backend';
import { describe, expect, it, vi } from 'vitest';
import {
  calledIn,
  hostOf,
  type Place,
  pathOf,
  placeOf,
  serverErrorText,
  unencrypted,
} from './page';

describe('the places of a server', () => {
  const places: Place[] = [
    { t: 'home' },
    { t: 'space', space: '01MAG2VD1RE9QTQFWY5YT4KHY0' },
    { t: 'board', space: '01MAG2VD1RE9QTQFWY5YT4KHY0', board: '01MAG2VD2M0043NHCWPSPJVQMJ' },
    { t: 'board', space: 'a', board: 'b', thread: '01MAG2VD2M' },
    { t: 'link', token: 'k3Jx_-9', thread: 'c1' },
  ];

  it('an address leads to where it was taken', () => {
    for (const p of places) {
      const at = new URL(pathOf(p), 'http://192.168.1.5:8080');
      expect(placeOf(at.pathname, at.hash)).toEqual(p);
    }
  });

  it('what is no place of a server is its home', () => {
    expect(placeOf('/')).toEqual({ t: 'home' });
    expect(placeOf('/n/x')).toEqual({ t: 'home' });
    expect(placeOf('/w')).toEqual({ t: 'home' });
    expect(placeOf('/w/a/n/b', '#top')).toEqual({ t: 'board', space: 'a', board: 'b' });
  });

  it('an address cut short is a link that leads nowhere, not a page that fails', () => {
    expect(placeOf('/b/k3J%D0')).toEqual({ t: 'link', token: 'k3J%D0' });
  });
});

describe('the connection', () => {
  it('is in the open over plain HTTP to another machine alone (11 §8.1)', () => {
    expect(unencrypted(new URL('http://192.168.1.5:8080'))).toBe(true);
    expect(unencrypted(new URL('http://nas.local'))).toBe(true);
    expect(unencrypted(new URL('https://gexogon.example.com'))).toBe(false);
    for (const own of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
      expect(unencrypted(new URL(own)), own).toBe(false);
    }
  });

  it('is named by the host and the port', () => {
    expect(hostOf('http://192.168.1.5:8080')).toBe('192.168.1.5:8080');
    expect(hostOf('https://gexogon.example.com')).toBe('gexogon.example.com');
  });
});

it('an account shows its login where another is called the same', () => {
  const one = (id: string, login: string, name: string) => ({
    id,
    login,
    name,
    at: 0,
    signedIn: true,
  });
  const ann = one('1', 'anna', 'Анна');
  const boss = one('2', 'anna.boss', 'Анна');
  const bob = one('3', 'boris', 'Борис');
  expect(calledIn([ann, bob], ann)).toBe('Анна');
  expect(calledIn([ann, boss, bob], ann)).toBe('Анна (anna)');
  expect(calledIn([ann, boss, bob], boss)).toBe('Анна (anna.boss)');
  expect(calledIn([ann, boss, bob], bob)).toBe('Борис');
});

it('words every refusal of a server, one it has no words for too', () => {
  const said = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const of = (code: string) => serverErrorText('ru', new ServerError(code, 'node 01J: no', 409));
  expect(of('depends')).toContain('Отменить нельзя');
  expect(of('gone')).toBe(of('closed'));
  expect(said).not.toHaveBeenCalled();
  // The server's own words are for the console.
  expect(of('no-idea')).toBe('Не получилось. Попробуйте ещё раз');
  expect(said).toHaveBeenCalledWith('refused:', 'no-idea', 'node 01J: no');
  said.mockRestore();
});
