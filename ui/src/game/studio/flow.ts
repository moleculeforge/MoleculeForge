/**
 * One challenge from the first atom to the card: drawing → calculation → worked solution → victory.
 * The hook talks to the referee (the game service); the panels only show what it says.
 */
import i18next from "i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MysteryState, SynthesisScored } from "@shared/api.ts";
import type { CalcAnswer, ProField } from "@shared/calculations.ts";
import type { Analysis } from "@shared/canonical.ts";
import type { Snapshot } from "@shared/graph.ts";
import { encodeGraph, identify, type Identified } from "@shared/submission.ts";
import { useEditor } from "@/state/editor";
import { bridge, useStudio } from "../bridge/adapter";
import { catalog, structureOf } from "../lib/chem";
import { report as tell } from "../lib/say";
import { type Advice, adviceFor, say } from "../mascot/coach";
import { ServiceError } from "../service";
import { audio } from "../state/audio";
import { finishIntro, noteChallenge, refreshCodex, renewChallenge, useGame } from "../state/game";
import { type Draft, EMPTY_DRAFT, proAnswer, puzzleSolved, visualAnswer } from "./answers";
import { type Hint, HINT_LEVELS, hintFor, suggestion } from "./hints";

export type Phase = "draw" | "calc" | "solution" | "victory";

/** What Orbit says besides its running advice; cleared by the next edit. */
export type Remark =
  | { readonly kind: "advice"; readonly advice: Advice }
  | { readonly kind: "other"; readonly key: string | null; readonly formula: string; readonly advice: Advice }
  | { readonly kind: "miss" }
  | { readonly kind: "chooseAtom"; readonly step: 1 | -1 }
  | { readonly kind: "notIonic" }
  | { readonly kind: "madeRoom"; readonly count: number }
  | { readonly kind: "hint"; readonly hint: Hint };

/** A molecule at the moment it was submitted. */
export interface Built {
  readonly molecule: Identified;
  readonly analysis: Analysis;
  readonly snapshot: Snapshot;
}

const STALE = new Set(["NONCE_EXPIRED", "NONCE_USED", "NONCE_UNKNOWN"]);

export function useFlow() {
  const challenge = useGame((s) => s.challenge);
  const service = useGame((s) => s.service);
  const [phase, setPhase] = useState<Phase>("draw");
  const [built, setBuilt] = useState<Built | null>(null);
  const [result, setResult] = useState<SynthesisScored | null>(null);
  const [pro, setPro] = useState(() => useGame.getState().calcMode === "PRO");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [mistakes, setMistakes] = useState<readonly ProField[]>([]);
  const [puzzleMissed, setPuzzleMissed] = useState(false);
  const [remark, setRemark] = useState<Remark | null>(null);
  const [mystery, setMystery] = useState<MysteryState | null>(null);
  const [busy, setBusy] = useState(false);
  /** In free play a hint settles on a molecule to work towards. */
  const [aim, setAim] = useState<string | null>(null);
  const [blueprint, setBlueprint] = useState<string | null>(null);
  const working = useRef(false);
  /** Orbit points out only the first time that hydrogens make room for something else. */
  const roomNoted = useRef(false);

  const target = challenge?.target ?? aim;
  const entry = target ? (catalog.get(target) ?? null) : null;
  const structure = entry ? structureOf(entry.key) : undefined;
  const wanted = useMemo(() => (entry && structure ? { entry, structure } : null), [entry, structure]);

  useEffect(() => {
    bridge.locked = phase !== "draw";
    useEditor.setState({ tool: phase === "draw" ? "atom" : "select" });
    if (phase !== "calc") useEditor.getState().setSelection({ atoms: [], bonds: [] });
  }, [phase]);

  // Every edit makes the last remark stale and has a sound.
  useEffect(() => bridge.onEdit(({ atomsAdded, bondFormed, order, gaveWay, removed, notIonic, snapshot }) => {
    const note = gaveWay > 0 && !roomNoted.current;
    if (note) roomNoted.current = true;
    setRemark(notIonic ? { kind: "notIonic" } : note ? { kind: "madeRoom", count: gaveWay } : null);
    if (atomsAdded > 0) audio.play({ kind: "atom", z: snapshot.atoms.at(-1)?.z ?? 6 });
    if (bondFormed) audio.play({ kind: "bond", order });
    else if (atomsAdded === 0) audio.play({ kind: removed ? "erase" : "pick" });
  }), []);

  /** Only one request at a time; everything that goes wrong is said, nothing is lost. */
  const run = useCallback(async (work: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      tell(error);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, []);

  const send = useCallback(async (snapshot: Snapshot, answer: CalcAnswer) => {
    const once = () => {
      const now = useGame.getState().challenge!;
      return service.synthesize({ gameMode: now.mode, challengeNonce: now.nonce, ...encodeGraph(snapshot), calculationSubmission: answer, invalidSubmitRetries: now.invalid, hintsUsed: now.hints });
    };
    try {
      return await once();
    } catch (error) {
      // The challenge ran out while the drawing was open (a day old, or used in another tab): take a new one.
      if (!(error instanceof ServiceError) || !STALE.has(error.code)) throw error;
      const { hints, invalid } = useGame.getState().challenge!;
      await renewChallenge();
      noteChallenge({ hints, invalid });
      return once();
    }
  }, [service]);

  const loadMystery = useCallback(async () => {
    const now = useGame.getState().challenge;
    if (now?.mode === "DAILY_MYSTERY") setMystery(await service.mystery(now.nonce));
  }, [service]);
  useEffect(() => {
    if (challenge?.mode === "DAILY_MYSTERY") void loadMystery().catch(tell);
  }, [challenge?.mode, challenge?.nonce, loadMystery]);
  // Ask for the next clue when it is due.
  useEffect(() => {
    if (!mystery || mystery.nextClueIn === null || phase !== "draw") return;
    const timer = window.setTimeout(() => void loadMystery().then(() => audio.play({ kind: "hint" }), tell), mystery.nextClueIn * 1000 + 250);
    return () => window.clearTimeout(timer);
  }, [mystery, phase, loadMystery]);

  const scold = useCallback((advice: Advice) => {
    setRemark({ kind: "advice", advice });
    audio.play({ kind: "think" });
    if (advice.atoms.length > 0) useEditor.getState().setSelection({ atoms: [...advice.atoms], bonds: [] });
  }, []);

  const openCalc = useCallback((next: Built) => {
    setBuilt(next);
    setDraft(EMPTY_DRAFT);
    setMistakes([]);
    setPuzzleMissed(false);
    setRemark(null);
    setPhase("calc");
    audio.play({ kind: "open" });
    // The atom the charge question is about lights up on the stage.
    const { topic, charge } = next.molecule.facts;
    useEditor.getState().setSelection({ atoms: topic === "FORMAL_CHARGE" ? [charge.atom] : [], bonds: [] });
  }, []);

  /** `anyway`: score a molecule that is not the one that was asked for. */
  const synthesize = useCallback((anyway = false) => run(async () => {
    if (!challenge || phase !== "draw") return;
    bridge.settleNow();
    const { report, analysis, snapshot } = useStudio.getState();
    if (!report.ok || !analysis) {
      if (snapshot.atoms.length > 0) noteChallenge({ invalid: challenge.invalid + 1 });
      scold(adviceFor(report, analysis, snapshot, wanted));
      return;
    }
    const next: Built = { molecule: identify(snapshot, catalog), analysis, snapshot };
    if (challenge.mode === "DAILY_MYSTERY") {
      // An unanswered puzzle costs nothing, and tells whether this is the molecule of the day.
      const probe = await send(snapshot, { mode: "COZY_VISUAL" });
      if (probe.status === "MYSTERY_MISS") {
        setRemark({ kind: "miss" });
        audio.play({ kind: "think" });
        return;
      }
    } else if (challenge.target && !anyway && next.molecule.entry?.key !== challenge.target) {
      setRemark({ kind: "other", key: next.molecule.entry?.key ?? null, formula: next.molecule.formula, advice: adviceFor(report, analysis, snapshot, wanted) });
      audio.play({ kind: "think" });
      return;
    }
    openCalc(next);
  }), [challenge, phase, run, scold, send, wanted, openCalc]);

  const answer = useCallback((how: "check" | "skip") => run(async () => {
    if (!built) return;
    const { facts } = built.molecule;
    if (how === "check" && !pro && !puzzleSolved(facts, draft)) {
      setPuzzleMissed(true);
      audio.play({ kind: "think" });
      return;
    }
    const outcome = await send(built.snapshot, how === "skip" ? { mode: "SKIPPED" } : pro ? proAnswer(facts, draft, i18next.language) : visualAnswer(facts, draft));
    if (outcome.status === "SCORED") {
      setResult(outcome);
      setPhase("solution");
      audio.play({ kind: "correct" });
      if (!useGame.getState().introDone) finishIntro();
      void refreshCodex().catch(tell);
    } else if (outcome.status === "CALC_RETRY") {
      setMistakes(outcome.mistakes);
      setPuzzleMissed(!pro);
      if (pro) noteChallenge({ missedPro: true });
      audio.play({ kind: "think" });
    } else {
      setPhase("draw");
      if (outcome.status === "INVALID") {
        noteChallenge({ invalid: outcome.invalidRetries });
        if (outcome.issues[0]) scold(say(outcome.issues[0]));
      } else setRemark({ kind: "miss" });
    }
  }), [built, draft, pro, run, scold, send]);

  const hint = useCallback(() => run(async () => {
    if (!challenge || phase !== "draw") return;
    if (challenge.mode !== "DAILY_MYSTERY" && challenge.hints >= HINT_LEVELS) {
      // All three are out: show the drawing again rather than charge for nothing.
      if (entry) setBlueprint(entry.key);
      return;
    }
    const hints = await service.hint(challenge.nonce);
    noteChallenge({ hints });
    audio.play({ kind: "hint" });
    if (challenge.mode === "DAILY_MYSTERY") return loadMystery();
    const goal = entry ?? suggestion(useStudio.getState().snapshot, new Set(useGame.getState().codex?.cards.flatMap((c) => c.key ?? []) ?? []));
    if (!entry) setAim(goal.key);
    const next = hintFor(goal, hints);
    setRemark({ kind: "hint", hint: next });
    if (next.kind === "blueprint") setBlueprint(goal.key);
  }), [challenge, phase, entry, run, service, loadMystery]);

  /** Take a new challenge of the same kind, with an empty stage or the drawing as it is. */
  const again = useCallback((keepDrawing = false) => run(async () => {
    await renewChallenge();
    setAim(null);
    setBlueprint(null);
    setResult(null);
    setBuilt(null);
    setRemark(null);
    setPhase("draw");
    if (!keepDrawing) bridge.start();
  }), [run]);

  return {
    challenge, phase, built, result, pro, draft, mistakes, puzzleMissed, remark, mystery, busy, entry, wanted, blueprint,
    synthesize, answer, hint, again,
    setPro: (next: boolean) => {
      setPro(next);
      setMistakes([]);
      setPuzzleMissed(false);
    },
    patchDraft: (patch: Partial<Draft>) => {
      setDraft({ ...draft, ...patch });
      setPuzzleMissed(false);
      // A field stops being marked as wrong once it has been changed.
      setMistakes(mistakes.filter((m) => (m === "isPolarAnswer" ? patch.polar === undefined : !patch.fields || patch.fields[m] === draft.fields[m])));
    },
    backToDrawing: () => {
      setPhase("draw");
      setRemark(null);
    },
    celebrate: () => setPhase("victory"),
    remarkOn: setRemark,
    closeBlueprint: () => setBlueprint(null),
  };
}
export type Flow = ReturnType<typeof useFlow>;
