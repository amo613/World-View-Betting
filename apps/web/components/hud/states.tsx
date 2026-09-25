import { cn } from "@/lib/cn";

// Live data state kit (design.md): fresh, stale, reconnecting, partial failure,
// skeleton on load, inline spinner only for a user triggered action.

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("animate-pulse rounded-control bg-surface-raised", className)} />;
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      role="status"
      aria-label="loading"
      className={cn(
        "inline-block h-3 w-3 animate-spin rounded-full border-2 border-hairline border-t-signal",
        className,
      )}
    />
  );
}

export function StaleBadge({ updatedSecondsAgo }: { updatedSecondsAgo: number }) {
  return (
    <span className="font-data text-[12px] text-content-faint">
      updated {updatedSecondsAgo}s ago
    </span>
  );
}

export function LayerFailureBadge() {
  return (
    <span className="rounded-control border border-no/40 px-1 text-[11px] text-no">feed down</span>
  );
}

export function LiveDot({ live }: { live: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-2 w-2 rounded-full",
        live ? "bg-signal" : "bg-content-faint",
        live && "animate-pulse",
      )}
    />
  );
}
