/**
 * Parts of the app that load when they are first opened. React's own lazy() remembers a failure for good, so that "Try again"
 * would show the same error without trying. A part that did not arrive is asked for again here the next time it is shown.
 */
import { type ComponentType, lazy, type ReactNode } from "react";

/** The files of a part did not arrive. */
export class PartNotLoaded extends Error {
  /** For whoever has shown the failure: from now on the part is one that nobody has asked for yet. */
  readonly forget: () => void;
  constructor(cause: unknown, forget: () => void) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "PartNotLoaded";
    this.forget = forget;
  }
}

const pageIsThere = (): Promise<boolean> => fetch(document.baseURI, { cache: "no-store" }).then((page) => page.ok, () => false);

export function part(load: () => Promise<{ default: ComponentType }>, startAnew: () => void = () => window.location.reload()): () => ReactNode {
  let failure: Error | null = null;
  let Part = attempt();
  function attempt() {
    return lazy(async () => {
      const before = failure;
      try {
        // Vite asks for a style sheet only once: the second time the part would come without it, and look like nothing.
        if (before?.message.includes("CSS")) throw before;
        const loaded = await load();
        failure = null;
        return loaded;
      } catch (cause) {
        failure = new PartNotLoaded(cause, () => {
          Part = attempt();
        });
        // Twice, although the page itself can be had: a new version is out and the files of this one are gone, or the browser
        // remembers the failure too. A new page has what it needs.
        if (before && (await pageIsThere())) startAnew();
        throw failure;
      }
    });
  }
  return () => <Part />;
}
