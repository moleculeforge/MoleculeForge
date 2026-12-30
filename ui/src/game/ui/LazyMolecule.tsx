/** A molecule's picture, drawn only once it is about to scroll into view: the Codex shows well over a hundred. */
import { useEffect, useRef, useState } from "react";
import { cx } from "@/design-system/primitives";
import { structureOf } from "../lib/chem";
import { FlatMolecule } from "../scene/MoleculeStage";

export function LazyMolecule({ molecule, hidden = false, className }: { molecule: string; hidden?: boolean; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver !== "function");
  useEffect(() => {
    if (near || !box.current) return;
    const watcher = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "240px" });
    watcher.observe(box.current);
    return () => watcher.disconnect();
  }, [near]);
  const snapshot = near ? structureOf(molecule) : undefined;
  return <span ref={box} className={cx("block", className)}>{snapshot && <FlatMolecule snapshot={snapshot} className={cx("size-full", hidden && "silhouette")} />}</span>;
}
