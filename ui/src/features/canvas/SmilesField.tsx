/**
 * The open structure as a SMILES string, and the keyboard's and screen reader's way to build or change one: type or
 * paste a SMILES and press Enter (buildFromSmiles), and the notice's Undo brings back the structure it replaced.
 * Escape puts back the open structure's SMILES. The field follows the structure a moment after each change, except
 * while it holds text not yet built.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "@/lib/errors";
import { composing } from "@/lib/keys";
import { useEditor } from "@/state/editor";
import { buildFromSmiles, MAX_SMILES_LENGTH, smilesOf } from "./io";

/** How long after a change the field asks for the new SMILES (relaxation moves atoms many times a second). */
const FOLLOW_DELAY_MS = 400;

export function SmilesField({ id }: { id: string }) {
  const { t } = useTranslation();
  const molecule = useEditor((s) => s.doc.molecule);
  /** The open structure's SMILES. */
  const [current, setCurrent] = useState("");
  /** Text typed and not yet built, or null. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The draft as last typed, read when a build ends: text typed while it ran is kept, and not blamed for its error. */
  const typed = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(
      () => {
        smilesOf(molecule).then(
          (smiles) => live && setCurrent(smiles),
          () => live && setCurrent(""),
        );
      },
      molecule.atoms.length ? FOLLOW_DELAY_MS : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [molecule]);

  const build = async () => {
    const text = draft?.trim() ?? "";
    if (!text || text === current) {
      typed.current = null;
      setDraft(null);
      setError(null);
      return;
    }
    const unchanged = () => (typed.current?.trim() ?? "") === text;
    setBusy(true);
    try {
      await buildFromSmiles(text);
      // Until the engine's own SMILES of the new structure arrives, the field shows what was built, not the old one's.
      setCurrent(text.split(/\s+/)[0]!);
      if (unchanged()) {
        typed.current = null;
        setDraft(null);
      }
      setError(null);
    } catch (err) {
      if (unchanged()) setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const hint = `${id}-hint`;
  const problem = `${id}-error`;
  return (
    <div className="mt-3">
      <label htmlFor={id} className="text-2xs font-semibold uppercase tracking-wide text-ink-3">
        {t("inspector.smiles")}
      </label>
      <input
        id={id}
        type="text"
        dir="ltr"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        className="mt-1 w-full rounded bg-surface-2 px-2 py-1 font-mono text-xs text-ink hairline focus:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-danger"
        value={draft ?? current}
        maxLength={MAX_SMILES_LENGTH}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${hint} ${problem}` : hint}
        aria-busy={busy || undefined}
        onChange={(e) => {
          typed.current = e.target.value;
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          // Enter and Escape that an input method uses to choose or drop a conversion are its own.
          if (composing(e)) return;
          if (e.key === "Enter") {
            e.preventDefault();
            if (!busy) void build();
          } else if (e.key === "Escape") {
            typed.current = null;
            setDraft(null);
            setError(null);
          }
        }}
        data-testid="molecule-smiles"
      />
      <p id={hint} className="mt-1 text-2xs leading-4 text-ink-3">
        {t("inspector.smilesHint")}
      </p>
      {error && (
        <p id={problem} role="alert" className="mt-1 text-2xs leading-4 text-danger" data-testid="molecule-smiles-error">
          {error}
        </p>
      )}
    </div>
  );
}
