import { readFileSync } from 'node:fs';
import { loadSearch, rankByName } from '@strata/search';
import { beforeAll, describe, expect, it } from 'vitest';
import { commandContext as ctx } from './commandContext.fixture';
import { type AppActions, available, COMMANDS, type CommandContext, whyNot } from './commands';
import { smartCommandNames } from './smartSearch';

beforeAll(async () => {
  const wasm = new URL('../../../search/pkg/strata_search_bg.wasm', import.meta.url);
  await loadSearch(readFileSync(wasm));
});

/** The commands a query finds by their titles and words, best first, each once. */
const find = (q: string) => {
  const { names, of } = smartCommandNames();
  const ids = rankByName(q, names, names.length).map((r) => of[r.index]?.id);
  return [...new Set(ids)];
};

describe('the commands of the search window (09 §3.5)', () => {
  it('finds a command by its title in either language and by its aliases', () => {
    expect(find('разложить')[0]).toBe('canvas.layout');
    expect(find('layout')[0]).toBe('canvas.layout');
    expect(find('arrange')[0]).toBe('canvas.layout');
    // The other keyboard layout too (09 §2.4): «ьштшьфз» is «minimap».
    expect(find('ьштшьфз')[0]).toBe('canvas.minimap');
    // Each command once, however many of its words match.
    const ids = find('метка');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('offers one who only looks at a workspace nothing that changes it (05 §16)', () => {
    const all = { selected: 3, current: 'a', clip: true, trash: 2, canUndo: true };
    const cannot = (c: CommandContext) =>
      COMMANDS.filter((x) => whyNot(x, c) === 'cmd.why.looks').map((x) => x.id);
    expect(cannot(ctx(all))).toEqual([]);
    const flat = cannot(ctx({ ...all, looks: true }));
    for (const id of ['create', 'delete', 'rename', 'paste', 'layout', 'background', 'flag.key']) {
      expect(flat).toContain(`canvas.${id}`);
    }
    expect(flat).toContain('app.emptyTrash');
    for (const id of ['canvas.fitAll', 'canvas.open', 'canvas.copy', 'canvas.panel', 'nav.back']) {
      expect(flat).not.toContain(id);
    }
    const deep = cannot(ctx({ ...all, view: '3d', looks: true }));
    expect(deep).toContain('map.delete');
    expect(deep).not.toContain('map.frame');
  });

  it('leaves the trash of another’s workspace to its owner (11 §5)', () => {
    const empty = COMMANDS.find((x) => x.id === 'app.emptyTrash');
    if (!empty) throw new Error('no command');
    expect(whyNot(empty, ctx({ trash: 2 }))).toBeNull();
    expect(whyNot(empty, ctx({ trash: 2, anothers: true }))).toBe('cmd.why.anothers');
  });

  it('shows only what can run now', () => {
    const can = (id: string, c: CommandContext) => {
      const command = COMMANDS.find((x) => x.id === id);
      if (!command) throw new Error(`no command ${id}`);
      return available(command, c);
    };
    expect(can('canvas.delete', ctx())).toBe(false);
    expect(can('canvas.delete', ctx({ selected: 2 }))).toBe(true);
    expect(can('canvas.rename', ctx({ selected: 1, current: 'a' }))).toBe(true);
    expect(can('canvas.layout', ctx({ view: '3d' }))).toBe(false);
    expect(can('canvas.map', ctx({ view: '3d' }))).toBe(true);
    expect(can('nav.back', ctx())).toBe(false);
    expect(can('nav.mark.go.2', ctx({ marks: [false, true, false, false, false] }))).toBe(true);
    expect(can('nav.mark.go.1', ctx({ marks: [false, true, false, false, false] }))).toBe(false);
    // Cut, copy and wrap take the chosen nodes; a paste — what was cut or copied (06 §12.1).
    expect(can('canvas.cut', ctx())).toBe(false);
    expect(can('canvas.wrap', ctx({ selected: 3 }))).toBe(true);
    expect(can('canvas.paste', ctx())).toBe(false);
    expect(can('canvas.pasteAppearance', ctx({ clip: true }))).toBe(true);
    expect(can('canvas.paste', ctx({ clip: true, view: '3d' }))).toBe(false);
    // The map's steps while the map is shown (08 §5.2); its quality anywhere (08 §8.4).
    expect(can('map.pin', ctx())).toBe(false);
    expect(can('map.pin', ctx({ view: '3d' }))).toBe(true);
    expect(can('map.quality.off', ctx())).toBe(true);
    expect(can('map.quality.auto', ctx())).toBe(false);
  });

  it('says why a command cannot run now', () => {
    const why = (id: string, c: CommandContext) => {
      const command = COMMANDS.find((x) => x.id === id);
      if (!command) throw new Error(`no command ${id}`);
      return whyNot(command, c);
    };
    // The view first: a canvas command on the star map is the canvas's only.
    expect(why('canvas.delete', ctx({ view: '3d', selected: 2 }))).toBe('cmd.why.canvas');
    expect(why('canvas.delete', ctx())).toBe('cmd.why.selection');
    expect(why('canvas.rename', ctx())).toBe('cmd.why.node');
    expect(why('canvas.paste', ctx())).toBe('cmd.why.clip');
    expect(why('canvas.undo', ctx())).toBe('cmd.why.undo');
    expect(why('canvas.redo', ctx())).toBe('cmd.why.redo');
    expect(why('nav.back', ctx())).toBe('cmd.why.back');
    expect(why('nav.forward', ctx())).toBe('cmd.why.forward');
    expect(why('nav.mark.go.3', ctx())).toBe('cmd.why.mark');
    expect(why('nav.importReport', ctx())).toBe('cmd.why.report');
    expect(why('map.pin', ctx())).toBe('cmd.why.map');
    expect(why('map.quality.auto', ctx())).toBe('cmd.why.current');
    expect(why('canvas.layout', ctx())).toBeNull();
    // «Очистить корзину…» (06 §12.4): grey while the trash is empty, on the map too.
    expect(why('app.emptyTrash', ctx())).toBe('ws.trashEmpty');
    expect(why('app.emptyTrash', ctx({ trash: 2, view: '3d' }))).toBeNull();
  });

  it("runs the tab bar's steps where the screen has the bar", () => {
    const done: string[] = [];
    const app: AppActions = {
      open: () => done.push('open'),
      create: () => done.push('create'),
      home: () => done.push('home'),
      settings: () => done.push('settings'),
      welcome: () => done.push('welcome'),
      vault: () => done.push('vault'),
    };
    const run = (id: string, c: CommandContext) => {
      const command = COMMANDS.find((x) => x.id === id);
      if (!command) throw new Error(`no command ${id}`);
      if (available(command, c)) command.run(c);
      return whyNot(command, c);
    };
    expect(run('app.open', ctx())).toBe('cmd.why.app');
    expect(run('app.save', ctx({ app }))).toBe('cmd.why.unsaved');
    for (const id of [
      'app.open',
      'app.new',
      'app.home',
      'app.settings',
      'app.welcome',
      'app.vault',
    ]) {
      expect(run(id, ctx({ app }))).toBeNull();
    }
    expect(run('app.save', ctx({ app: { ...app, save: () => done.push('save') } }))).toBeNull();
    expect(done).toEqual(['open', 'create', 'home', 'settings', 'welcome', 'vault', 'save']);
    // On the star map too: the bar is there.
    expect(run('app.settings', ctx({ app, view: '3d' }))).toBeNull();
    expect(find('export')[0]).toBe('app.save');
    expect(find('настройки')[0]).toBe('app.settings');
    expect(find('приветствие')[0]).toBe('app.welcome');
    expect(find('welcome')[0]).toBe('app.welcome');
    // «Импорт из Obsidian…» (owner 2026-11-15: the import was not found).
    expect(find('obsidian')[0]).toBe('app.vault');
    expect(find('хранилище')[0]).toBe('app.vault');
    expect(find('очистить корзину')[0]).toBe('app.emptyTrash');
    expect(find('empty the trash')[0]).toBe('app.emptyTrash');
  });

  it('finds the moves of 06 §12.1 and the wrap of §13.3 in both languages', () => {
    expect(find('обернуть')[0]).toBe('canvas.wrap');
    expect(find('wrap in a folder')[0]).toBe('canvas.wrap');
    expect(find('появление')[0]).toBe('canvas.pasteAppearance');
    expect(find('вырезать')[0]).toBe('canvas.cut');
  });

  it('every command has words to be found by and an id of its own', () => {
    for (const c of COMMANDS) {
      expect(c.aliases.length, c.id).toBeGreaterThan(0);
    }
    const ids = COMMANDS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
