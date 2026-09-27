"use client";
// The icon rail at the left edge (the UI overhaul, spec 0016 UI direction): Markets
// and Layers open the left column, the other sections the right panel; the globe
// toggle sits at the bottom. Every button is 44 px with a label for screen readers
// and a tooltip for the mouse.
import {
  ChartLineUp,
  ChatCircle,
  Globe,
  ListBullets,
  MapTrifold,
  Newspaper,
  Shield,
  Stack,
  TrendUp,
  Pulse,
  Trophy,
  User,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type { Key } from "@/features/i18n/dict";
import { useT } from "@/features/i18n/useT";
import { cn } from "@/lib/cn";

/** A left column view (markets, layers) or a right panel section. */
export type Nav =
  | "markets"
  | "layers"
  | "prices"
  | "portfolio"
  | "leaderboard"
  | "analysis"
  | "news"
  | "inbox"
  | "chat"
  | "account"
  | "admin";

const ITEMS: { id: Nav; icon: ReactNode }[] = [
  { id: "markets", icon: <ChartLineUp size={20} /> },
  { id: "layers", icon: <Stack size={20} /> },
  { id: "prices", icon: <TrendUp size={20} /> },
  { id: "portfolio", icon: <ListBullets size={20} /> },
  { id: "leaderboard", icon: <Trophy size={20} /> },
  { id: "analysis", icon: <Pulse size={20} /> },
  { id: "news", icon: <Newspaper size={20} /> },
  { id: "chat", icon: <ChatCircle size={20} /> },
  { id: "account", icon: <User size={20} /> },
];

/** A section's name in the chosen language. */
export const navKey = (nav: Nav): Key => `nav.${nav}`;

export function NavRail({
  active,
  onNav,
  isAdmin,
  mode,
  onModeToggle,
}: {
  /** The open left column and right panel sections (both light up). */
  active: ReadonlySet<Nav>;
  onNav: (nav: Nav) => void;
  isAdmin: boolean;
  mode: "2d" | "3d";
  onModeToggle: () => void;
}) {
  const { t } = useT();
  const items = isAdmin ? [...ITEMS, { id: "admin" as Nav, icon: <Shield size={20} /> }] : ITEMS;
  return (
    <nav
      aria-label={t("nav.main")}
      className="pointer-events-auto flex h-full w-14 flex-col items-center gap-1 border-r border-hairline bg-surface py-3"
    >
      {items.map((item) => {
        const on = active.has(item.id);
        const label = t(navKey(item.id));
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onNav(item.id)}
            aria-label={label}
            aria-pressed={on}
            title={label}
            className={cn(
              "flex h-11 w-11 items-center justify-center rounded-control border transition-colors ease-station",
              on
                ? "border-primary bg-surface-raised text-primary"
                : "border-transparent text-content-muted hover:bg-surface-raised hover:text-content",
            )}
          >
            {item.icon}
          </button>
        );
      })}
      <span className="flex-1" />
      <button
        type="button"
        onClick={onModeToggle}
        aria-label={mode === "3d" ? t("nav.toFlat") : t("nav.toGlobe")}
        title={mode === "3d" ? t("nav.globe") : t("nav.flat")}
        className="flex h-11 w-11 items-center justify-center rounded-control text-content-muted hover:bg-surface-raised hover:text-content"
      >
        {mode === "3d" ? <Globe size={20} /> : <MapTrifold size={20} />}
      </button>
    </nav>
  );
}
