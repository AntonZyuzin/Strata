import { type Locale, type MessageKey, t } from '@strata/i18n';
import { type SpaceModel, spaceExtract, syntheticExtract } from '@strata/view3d/pixel';
import { vsynthVault } from '../../../../editor/src/vsynth-vault';
import { mapItems } from '../../workspace/mapSteps';
import { type About, demoSpace } from './demo';

/**
 * Data of the 3D view prototype (S12 §6): a made-up space with human names
 * (`demo.ts`), a synthetic one of `n` nodes, V-synth or V-10k (14 §1.3) imported into the browser's core in memory —
 * the same tree and wires the workspace gives the star map (`core.tree`,
 * `core.wires`).
 */
export type DataId = 'demo' | 'synth' | 'vsynth' | 'v10k';

export interface LoadedModel extends SpaceModel {
  /** The data's name in the status line. */
  label: string;
  /** What cards tell of nodes themselves: the made-up space only. */
  about?: About;
}

const KIND_KEY: readonly MessageKey[] = [
  'kind.network',
  'kind.note',
  'kind.board',
  'kind.checklist',
  'kind.asset',
  'kind.project',
  'kind.task',
];

export function kindKey(kind: number): MessageKey {
  return KIND_KEY[kind] ?? 'kind.note';
}

export async function loadModel(data: DataId, n: number, locale: Locale): Promise<LoadedModel> {
  if (data === 'demo') {
    const label = t(locale, 'view3d.data.demo');
    return { ...demoSpace(label), label };
  }
  if (data === 'synth') {
    const x = syntheticExtract({ nodes: n, edges: Math.round(n * 1.4), seed: 7 });
    const seen = new Uint32Array(KIND_KEY.length);
    // Synthetic names: the kind's and a number, «Заметка 12».
    const names = Array.from(x.kind, (k, b) => {
      if (b === 0) return t(locale, 'view3d.data.synth');
      seen[k] = (seen[k] ?? 0) + 1;
      return `${t(locale, kindKey(k))} ${seen[k]}`;
    });
    return { x, names, label: t(locale, 'view3d.data.synth') };
  }
  const { browserHome, memoryShelf } = await import('@strata/backend/browser');
  const home = await browserHome(memoryShelf());
  const options = { unlinked: t(locale, 'import.unlinked'), text: t(locale, 'import.text') };
  const r =
    data === 'v10k'
      ? await home.importSynth(n, options)
      : await home.importVault({ name: 'V-synth', files: vsynthVault() }, options);
  await new Promise<void>((ok, fail) => {
    r.job.watch((e) => {
      if (e.type === 'progress' && e.progress.report) ok();
      else if (e.type === 'failed') fail(new Error(e.message));
      else if (e.type === 'cancelled') fail(new Error('cancelled'));
    });
  });
  const tree = await home.core.tree();
  const wires = await home.core.wires();
  const s = spaceExtract(mapItems(tree), wires);
  const byId = new Map(tree.map((i) => [i.id, i]));
  return {
    x: s.x,
    names: s.ids.map((id) => byId.get(id)?.name ?? ''),
    color: Int8Array.from(s.ids, (id) => byId.get(id)?.color ?? -1),
    label: data === 'v10k' ? 'V-10k' : 'V-synth',
  };
}
