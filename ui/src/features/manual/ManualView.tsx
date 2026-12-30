/**
 * The manual (Manual, Ctrl+6, F1): the user guide, how the system and its science work, the
 * quantum-chemistry reference, the validation report and the architecture, all bundled with the
 * app. Contents on the left (a chapter picker on phones), the chapter on the right, search across
 * everything, previous and next. Help buttons and F1 open it at the topic on screen.
 */
import { BookOpen, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmptyState, cx, inputClass } from "@/design-system/primitives";
import { errorText } from "@/lib/errors";
import { composing } from "@/lib/keys";
import { readPreference, writePreference } from "@/lib/preferences";
import { useIsPhone } from "@/lib/useMedia";
import { useApp } from "@/state/app";
import { type DocId, type Hit, type ManualDoc, highlight, isDocId, loadAll, search } from "./content";

/** Where the reader is, and what to do on arrival: scroll to a heading, or highlight a search. */
interface Place {
  doc: DocId;
  chapter: number;
  anchor?: string;
  query?: string;
  /** Move focus to the chapter (after the reader chose it), not on the first display. */
  focus?: boolean;
  /** Changes on every navigation, so going to the same place again still scrolls. */
  nonce: number;
}

// The last help request handled: survives leaving the view, so coming back does not repeat it.
let handledTarget = 0;
let nonce = 0;

function savedPlace(docs: ManualDoc[]): Place {
  const saved = readPreference("manualPlace") ?? "";
  const [doc, slug] = saved.split("#", 2);
  const found = docs.find((d) => d.id === doc);
  const chapter = found?.chapters.findIndex((c) => c.slug === slug) ?? -1;
  return found && chapter >= 0 ? { doc: found.id, chapter, nonce: ++nonce } : { doc: "guide", chapter: 0, nonce: ++nonce };
}

/** The chapter and heading an anchor leads to (the chapter's start when the anchor is unknown). */
function resolve(docs: ManualDoc[], doc: DocId, anchor: string | undefined): { chapter: number; anchor?: string } {
  const target = docs.find((d) => d.id === doc);
  const at = anchor ? target?.anchors.get(anchor) : undefined;
  if (!at) return { chapter: 0 };
  const chapter = target!.chapters[at.chapter];
  // A chapter's own heading: show it from the top.
  return { chapter: at.chapter, anchor: chapter?.slug === at.slug ? undefined : at.slug };
}

export function ManualView() {
  const { t, i18n } = useTranslation();
  const isPhone = useIsPhone();
  const target = useApp((s) => s.manualTarget);
  const [docs, setDocs] = useState<ManualDoc[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const article = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const label = useCallback((id: DocId) => t(`manual.doc.${id}`), [t]);

  useEffect(() => {
    let live = true;
    setError(null);
    loadAll(i18n.language)
      .then((loaded) => {
        if (live) setDocs(loaded);
      })
      .catch((err: unknown) => {
        if (live) setError(errorText(err));
      });
    return () => {
      live = false;
    };
  }, [i18n.language]);

  // Where to start: a help request, else where the reader left off.
  useEffect(() => {
    if (!docs) return;
    if (target && target.nonce > handledTarget) {
      handledTarget = target.nonce;
      const at = resolve(docs, target.doc, target.anchor);
      setQuery("");
      setPlace({ doc: target.doc, chapter: at.chapter, anchor: at.anchor, nonce: ++nonce });
    } else {
      setPlace((p) => p ?? savedPlace(docs));
    }
  }, [docs, target]);

  const doc = docs && place ? (docs.find((d) => d.id === place.doc) ?? docs[0]!) : null;
  const chapter = doc && place ? (doc.chapters[Math.min(place.chapter, doc.chapters.length - 1)] ?? null) : null;

  useEffect(() => {
    if (doc && chapter) writePreference("manualPlace", `${doc.id}#${chapter.slug}`);
  }, [doc, chapter]);

  // Draw the chapter, then scroll to the heading asked for or to the first match of a search.
  useLayoutEffect(() => {
    const el = article.current;
    if (!el || !chapter || !place) return;
    el.innerHTML = chapter.html;
    let goal: Element | null = null;
    if (place.query) goal = highlight(el, place.query)[0] ?? null;
    else if (place.anchor) goal = [...el.querySelectorAll<HTMLElement>("[data-slug]")].find((h) => h.dataset.slug === place.anchor) ?? null;
    if (goal) goal.scrollIntoView({ block: place.query ? "center" : "start" });
    else scroller.current?.scrollTo({ top: 0 });
    if (place.focus) scroller.current?.focus({ preventScroll: true });
  }, [chapter, place]);

  const go = useCallback(
    (to: DocId, chapterIndex: number, extra: Partial<Place> = {}) => setPlace({ doc: to, chapter: chapterIndex, focus: true, ...extra, nonce: ++nonce }),
    [],
  );
  const follow = useCallback(
    (to: DocId, anchor?: string) => {
      if (!docs) return;
      const at = resolve(docs, to, anchor);
      go(to, at.chapter, { anchor: at.anchor });
    },
    [docs, go],
  );

  const onArticleClick = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a");
    if (!link) return;
    e.preventDefault();
    const to = link.getAttribute("data-doc");
    if (isDocId(to)) follow(to, link.getAttribute("data-anchor") ?? undefined);
  };

  const hits = useMemo(() => (docs && deferredQuery.trim() ? search(docs, deferredQuery) : []), [docs, deferredQuery]);
  const openHit = (hit: Hit) => {
    go(hit.doc, hit.chapter, { query: deferredQuery });
    if (isPhone) setQuery("");
  };
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter and Escape that an input method uses to choose or drop a conversion are its own; a search box would
    // also empty itself on that Escape.
    if (composing(e)) {
      if (e.key === "Escape") e.preventDefault();
      return;
    }
    if (e.key === "Escape" && query) {
      e.stopPropagation();
      setQuery("");
    } else if (e.key === "Enter" && hits[0]) {
      openHit(hits[0]);
    }
  };

  // Previous and next run through every chapter of every document.
  const flat = useMemo(() => (docs ? docs.flatMap((d) => d.chapters.map((c) => ({ doc: d.id, chapter: c.index, title: c.title }))) : []), [docs]);
  const position = flat.findIndex((c) => c.doc === doc?.id && c.chapter === chapter?.index);
  const previous = position > 0 ? flat[position - 1] : undefined;
  const next = position >= 0 && position < flat.length - 1 ? flat[position + 1] : undefined;

  if (error) return <EmptyState icon={<BookOpen className="size-5" />} title={t("manual.loadFailed")} body={error} />;
  if (!docs || !doc || !chapter || !place) return <EmptyState icon={<BookOpen className="size-5" />} title={t("manual.loading")} />;

  const fallback = !i18n.language.startsWith("en") && doc.language === "en";

  const searchBox = (
    <div className="relative">
      <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onSearchKey}
        placeholder={t("manual.search")}
        aria-label={t("manual.search")}
        className={cx(inputClass, "ps-8")}
        data-testid="manual-search"
      />
    </div>
  );

  const results = (
    <div data-testid="manual-results">
      <p role="status" className="px-2 py-1.5 text-2xs text-ink-3">
        {t("manual.results", { count: hits.length })}
      </p>
      {hits.length === 0 ? (
        <p className="px-2 text-sm text-ink-2">{t("manual.noResults", { query: deferredQuery.trim() })}</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {hits.map((hit) => (
            <li key={`${hit.doc}-${hit.chapter}`} lang={docs.find((d) => d.id === hit.doc)?.language}>
              <button onClick={() => openHit(hit)} className="w-full rounded px-2 py-2 text-start hover:bg-surface-3" data-testid="manual-hit">
                <span className="block text-sm font-medium text-ink">{hit.title}</span>
                <span className="block text-2xs text-ink-2">{label(hit.doc)}</span>
                <span className="mt-1 line-clamp-3 block text-xs leading-5 text-ink-2">
                  {hit.snippet[0]}
                  <mark className="rounded-sm bg-warning-soft text-ink">{hit.snippet[1]}</mark>
                  {hit.snippet[2]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  const contents = (
    <nav aria-label={t("manual.contents")} data-testid="manual-contents">
      {docs.map((d) => (
        <div key={d.id} className="mb-3">
          <p className="px-2 pb-1 pt-2 text-2xs font-semibold uppercase tracking-wide text-ink-3">{label(d.id)}</p>
          <ul lang={d.language}>
            {d.chapters.map((c) => {
              const active = d.id === doc.id && c.index === chapter.index;
              return (
                <li key={c.index}>
                  <button
                    onClick={() => go(d.id, c.index)}
                    aria-current={active ? "page" : undefined}
                    className={cx("w-full rounded px-2 py-1.5 text-start text-sm leading-5", active ? "bg-accent-soft font-medium text-accent" : "text-ink-2 hover:bg-surface-3 hover:text-ink")}
                    data-testid={`manual-chapter-${d.id}-${c.index}`}
                  >
                    {c.title}
                  </button>
                  {active && c.sections.length > 0 && (
                    <ul className="mb-1 ms-3 border-s border-line ps-1.5">
                      {c.sections.map((s) => (
                        <li key={s.slug}>
                          <button onClick={() => go(d.id, c.index, { anchor: s.slug })} className="w-full rounded px-2 py-1 text-start text-xs leading-4 text-ink-3 hover:bg-surface-3 hover:text-ink">
                            {s.title}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  const showResults = !!query.trim();
  // One layout or the other is rendered (not both, one hidden by CSS), so there is one search box.
  return (
    <div className="flex h-full min-h-0" data-testid="manual">
      {!isPhone && (
        <aside className="flex w-72 shrink-0 flex-col border-e border-line bg-surface-1">
          <div className="border-b border-line p-3">{searchBox}</div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2">{showResults ? results : contents}</div>
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {isPhone && (
          <div className="flex flex-col gap-2 border-b border-line bg-surface-1 p-2">
            {searchBox}
            {!showResults && (
              <select
                aria-label={t("manual.chapter")}
                value={`${doc.id}:${chapter.index}`}
                onChange={(e) => {
                  const [d, c] = e.target.value.split(":");
                  if (isDocId(d)) go(d, Number(c));
                }}
                className={inputClass}
                data-testid="manual-chapter-select"
              >
                {docs.map((d) => (
                  <optgroup key={d.id} label={label(d.id)}>
                    {d.chapters.map((c) => (
                      <option key={c.index} value={`${d.id}:${c.index}`}>
                        {c.title}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            )}
          </div>
        )}
        {isPhone && showResults ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-2">{results}</div>
        ) : (
          <div ref={scroller} role="region" aria-label={chapter.title} tabIndex={0} className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none" data-testid="manual-scroller">
            <div className="mx-auto max-w-3xl px-8 pb-12 pt-6 max-md:px-4 max-md:pt-4">
              <p className="mb-3 text-2xs font-semibold uppercase tracking-wide text-ink-3">{label(doc.id)}</p>
              {fallback && (
                <p role="note" className="mb-4 rounded bg-info-soft px-3 py-2 text-xs leading-5 text-ink-2" data-testid="manual-fallback">
                  {t("manual.fallback")}
                </p>
              )}
              <article ref={article} lang={doc.language} className="manual-prose" onClick={onArticleClick} data-testid="manual-article" />
              <nav aria-label={t("manual.pager")} className="mt-12 grid grid-cols-2 gap-3 border-t border-line pt-4">
                {previous ? (
                  <button onClick={() => go(previous.doc, previous.chapter)} className="flex flex-col items-start rounded px-3 py-2 text-start hover:bg-surface-3" data-testid="manual-previous">
                    <span className="flex items-center gap-1 text-2xs text-ink-3">
                      <ChevronLeft className="size-3.5 rtl:rotate-180" aria-hidden />
                      {t("manual.previous")}
                    </span>
                    <span className="text-sm font-medium text-ink">{previous.title}</span>
                  </button>
                ) : (
                  <span />
                )}
                {next && (
                  <button onClick={() => go(next.doc, next.chapter)} className="col-start-2 flex flex-col items-end rounded px-3 py-2 text-end hover:bg-surface-3" data-testid="manual-next">
                    <span className="flex items-center gap-1 text-2xs text-ink-3">
                      {t("manual.next")}
                      <ChevronRight className="size-3.5 rtl:rotate-180" aria-hidden />
                    </span>
                    <span className="text-sm font-medium text-ink">{next.title}</span>
                  </button>
                )}
              </nav>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
