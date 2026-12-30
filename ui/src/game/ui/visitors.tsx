/** The twelve visitors of the Story Clinic and the badges they wear. */
import { Brain, Candy, Citrus, Coffee, Croissant, Flower2, Footprints, Leaf, type LucideIcon, Mountain, Salad, Sprout, Stethoscope } from "lucide-react";
import { cx } from "@/design-system/primitives";

const VISITORS: Readonly<Record<string, { icon: LucideIcon; color: string }>> = {
  seedling: { icon: Sprout, color: "#2f8f5b" }, baker: { icon: Croissant, color: "#b7702c" }, vinegar: { icon: Salad, color: "#7a8a1f" }, candy: { icon: Candy, color: "#c2417c" },
  hiker: { icon: Mountain, color: "#27808f" }, perfumer: { icon: Flower2, color: "#8a55c2" }, barista: { icon: Coffee, color: "#8a5a3c" }, physician: { icon: Stethoscope, color: "#2b6cb8" },
  nutritionist: { icon: Citrus, color: "#b8750a" }, neuroscientist: { icon: Brain, color: "#b3478f" }, runner: { icon: Footprints, color: "#c2502e" }, botanist: { icon: Leaf, color: "#2e7d43" },
};

export function VisitorBadge({ id, size = 44, className }: { id: string; size?: number; className?: string }) {
  const { icon: Icon, color } = VISITORS[id] ?? VISITORS.seedling!;
  return (
    <span className={cx("inline-grid shrink-0 place-items-center rounded-full text-[#ffffff] shadow-1", className)} style={{ width: size, height: size, background: color }} aria-hidden="true">
      <Icon style={{ width: size * 0.52, height: size * 0.52 }} strokeWidth={1.8} />
    </span>
  );
}
