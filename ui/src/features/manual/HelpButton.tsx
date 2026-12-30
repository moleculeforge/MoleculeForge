/** A small "?" button that opens the manual at the section about the control beside it. */
import { CircleHelp } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/design-system/primitives";
import type { DocId } from "./content";
import { openManualAt } from "./help";

export function HelpButton({ doc = "guide", anchor, className }: { doc?: DocId; anchor: string; className?: string }) {
  const { t } = useTranslation();
  return (
    <IconButton size="sm" label={t("manual.help")} className={className} onClick={() => openManualAt(doc, anchor)} data-testid={`help-${anchor}`}>
      <CircleHelp className="size-4" aria-hidden />
    </IconButton>
  );
}
