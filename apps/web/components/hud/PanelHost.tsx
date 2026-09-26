"use client";
import { X } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useT } from "@/features/i18n/useT";

// The right context panel over the globe (spec 0003 AC-4, spec 0016 UI direction):
// 420 px on wide screens (560 px expanded for the brief), a drawer on medium, a
// bottom sheet on phone. It appears only for the country brief, markets, portfolio,
// vault, chat and account; nothing else opens it from the map.
export function PanelHost({
  title,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const { t } = useT();
  return (
    <aside
      aria-label={title}
      className={`hud-surface pointer-events-auto flex max-h-full flex-col rounded-panel ${wide ? "md:w-[560px]" : "md:w-[420px]"} w-full`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-hairline px-3 py-2">
        <h2 className="font-data text-[12px] font-medium uppercase tracking-[0.08em] text-content-muted">
          {title}
        </h2>
        <button
          onClick={onClose}
          aria-label={t("panel.close")}
          className="rounded-control p-1 text-content-muted hover:bg-surface-raised hover:text-content"
        >
          <X size={14} />
        </button>
      </div>
      <div className="hud-scroll min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
    </aside>
  );
}
