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
  Shield,
  Stack,
  TrendUp,
  Trophy,
  User,
} from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A left column view (markets, layers) or a right panel section. */
export type Nav =
  | "markets"
  | "layers"
  | "prices"
  | "portfolio"
  | "leaderboard"
  | "inbox"
  | "chat"
  | "account"
  | "admin";

const ITEMS: { id: Nav; label: string; icon: ReactNode }[] = [
  { id: "markets", label: "Markets", icon: <ChartLineUp size={20} /> },
  { id: "layers", label: "Layers", icon: <Stack size={20} /> },
  { id: "prices", label: "Prices", icon: <TrendUp size={20} /> },
  { id: "portfolio", label: "Portfolio", icon: <ListBullets size={20} /> },
  { id: "leaderboard", label: "Leaderboard", icon: <Trophy size={20} /> },
  { id: "chat", label: "Chat", icon: <ChatCircle size={20} /> },
  { id: "account", label: "Account", icon: <User size={20} /> },
];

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
  const items = isAdmin
    ? [...ITEMS, { id: "admin" as Nav, label: "Admin", icon: <Shield size={20} /> }]
    : ITEMS;
  return (
    <nav
      aria-label="Main"
      className="pointer-events-auto flex h-full w-14 flex-col items-center gap-1 border-r border-hairline bg-surface py-3"
    >
      {items.map((t) => {
        const on = active.has(t.id);
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onNav(t.id)}
            aria-label={t.label}
            aria-pressed={on}
            title={t.label}
            className={cn(
              "flex h-11 w-11 items-center justify-center rounded-control border transition-colors ease-station",
              on
                ? "border-primary bg-surface-raised text-primary"
                : "border-transparent text-content-muted hover:bg-surface-raised hover:text-content",
            )}
          >
            {t.icon}
          </button>
        );
      })}
      <span className="flex-1" />
      <button
        type="button"
        onClick={onModeToggle}
        aria-label={mode === "3d" ? "Switch to the flat map" : "Switch to the globe"}
        title={mode === "3d" ? "Globe (3D)" : "Flat map (2D)"}
        className="flex h-11 w-11 items-center justify-center rounded-control text-content-muted hover:bg-surface-raised hover:text-content"
      >
        {mode === "3d" ? <Globe size={20} /> : <MapTrifold size={20} />}
      </button>
    </nav>
  );
}
