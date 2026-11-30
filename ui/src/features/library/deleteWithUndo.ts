/**
 * Deleting a saved molecule can be undone (security review Q-12): a stray click, or a click a
 * malicious page tricked the user into (for example by moving its window under a double-click),
 * no longer loses work. The entry is read first, so Undo restores it with its layout, stereo
 * marks, tags and favourite flag, under the same id.
 */
import { api } from "@/ipc/api";

export interface DeleteNotice {
  name: string;
  undo: () => Promise<void>;
}

export async function deleteWithUndo(id: string, after: () => void): Promise<DeleteNotice> {
  const record = await api.libraryLoad(id);
  await api.libraryDelete(id);
  after();
  return {
    name: record.name,
    undo: async () => {
      await api.librarySave(record.molecule, record.layout2d, true, record.tags, record.wedges);
      if (record.favorite) await api.libraryFavorite(record.molecule.id, true);
      after();
    },
  };
}
