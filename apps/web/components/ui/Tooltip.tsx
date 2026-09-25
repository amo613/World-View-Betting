"use client";
import * as RT from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

// Radix behavior, fully custom styled (no default library look).
export function Tooltip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <RT.Provider delayDuration={200}>
      <RT.Root>
        <RT.Trigger asChild>{children}</RT.Trigger>
        <RT.Portal>
          <RT.Content
            sideOffset={6}
            className="rounded-control border border-hairline bg-surface-raised px-2 py-1 font-data text-[12px] text-content"
          >
            {label}
            <RT.Arrow className="fill-[var(--color-border)]" />
          </RT.Content>
        </RT.Portal>
      </RT.Root>
    </RT.Provider>
  );
}
