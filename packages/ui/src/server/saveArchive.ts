import type { ServerApi } from '@strata/backend';
import { pickSavePath } from '../backend';
import { download } from '../home/HomeScreen';

/**
 * A workspace of a server as an archive (10 §3.5): a page downloads it; the
 * desktop asks where to, and its shell writes the file — an archive may be
 * larger than a page should hold.
 */
export async function saveArchive(
  api: ServerApi,
  space: { id: string; name: string },
): Promise<void> {
  const file = `${space.name}.strata.zip`;
  if (!api.carrier.save) {
    download(file, await api.archive(space.id));
    return;
  }
  const to = await pickSavePath(file);
  if (to) await api.saveArchive(space.id, to);
}
