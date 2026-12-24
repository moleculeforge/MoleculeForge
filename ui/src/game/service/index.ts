import { LocalGameService } from "./local";
import { RemoteGameService } from "./remote";

export type GameService = LocalGameService | RemoteGameService;

/** A MoleculeForge server says in the page where its API is. No page of the offline editions has this tag, and nothing is probed. */
export function createService(page: Document = document): GameService {
  const base = page.querySelector<HTMLMetaElement>('meta[name="mf-game-api"]')?.content;
  return base ? new RemoteGameService(base) : new LocalGameService();
}

export { ServiceError } from "./types";
export { LocalGameService, RemoteGameService };
