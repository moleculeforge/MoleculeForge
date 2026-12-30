/** Contains a failing panel so the rest of the app keeps working (never a blank window). */
import { Component, type ErrorInfo, type ReactNode } from "react";
import i18next from "i18next";
import { PartNotLoaded } from "@/lib/part";

interface Props {
  area: string;
  children: ReactNode;
  /** Rendered instead of the default panel, e.g. a compact message inside the 3D viewport. */
  fallback?: (error: Error, retry: () => void) => ReactNode;
  /**
   * A second way out, offered beside Try again when it returns one: for a part that shows the open molecule,
   * starting a new one (the molecule is kept and opened again at the next start, so a structure that this part
   * fails to show would otherwise fail it at every start); for the game, the workbench.
   */
  recover?: () => { label: string; run: () => void } | undefined;
}

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[${this.props.area}]`, error, info.componentStack);
    if (error instanceof PartNotLoaded) error.forget();
  }

  private retry = () => this.setState({ error: null });

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.retry);
    const recover = this.props.recover?.();
    const missing = error instanceof PartNotLoaded;
    return (
      <div role="alert" className="grid h-full place-items-center p-8" data-testid={`error-${this.props.area}`}>
        <div className="max-w-md rounded-lg bg-surface-1 p-5 text-center shadow-2 hairline">
          <p className="text-sm font-semibold text-ink">{missing ? i18next.t("error.notLoaded") : i18next.t("error.title")}</p>
          {missing ? (
            <p className="mt-2 text-sm leading-6 text-ink-2">{i18next.t("error.notLoadedText")}</p>
          ) : (
            <p lang="en" className="mt-2 break-words font-mono text-xs leading-5 text-ink-3">{error.message}</p>
          )}
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <button className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-on" onClick={this.retry}>
              {i18next.t("error.retry")}
            </button>
            {recover && (
              <button
                className="rounded bg-surface-2 px-3 py-1.5 text-sm font-medium text-ink hairline"
                data-testid={`error-${this.props.area}-recover`}
                onClick={() => {
                  recover.run();
                  this.retry();
                }}
              >
                {recover.label}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
