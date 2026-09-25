import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export function Panel({
  title,
  children,
  className,
}: {
  title?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-panel border border-hairline bg-surface", className)}>
      {title && (
        <header className="border-b border-hairline px-3 py-2 text-[12px] font-medium uppercase tracking-wider text-content-muted">
          {title}
        </header>
      )}
      <div className="p-3">{children}</div>
    </section>
  );
}
