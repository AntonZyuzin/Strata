import type { CommandContext } from './commands';

/** What the commands may do on a canvas with nothing chosen; for the unit tests. */
export const commandContext = (over: Partial<CommandContext> = {}): CommandContext => ({
  view: '2d',
  selected: 0,
  current: null,
  canUndo: false,
  canRedo: false,
  canBack: false,
  canForward: false,
  marks: [false, false, false, false, false],
  clip: false,
  act: () => undefined,
  walk: () => undefined,
  setMark: () => undefined,
  goMark: () => undefined,
  mapAct: () => undefined,
  history: () => undefined,
  trash: 0,
  emptyTrash: () => undefined,
  help: () => undefined,
  typePath: () => undefined,
  nextArea: () => undefined,
  copyPath: () => undefined,
  copyLink: () => undefined,
  toggleSplit: () => undefined,
  ...over,
});
