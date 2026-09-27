"use client";
// The page's error boundary (the Next.js app router convention): a render error
// anywhere below the root layout shows this instead of a blank page, logs the error
// for the console, and "Try again" re-renders the page without a reload.
import { useEffect } from "react";
import { useT } from "@/features/i18n/useT";

export default function PageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { t } = useT();
  useEffect(() => console.error("[page] render failed:", error), [error]);
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-ground font-data text-[13px]">
      <div className="flex flex-col items-center gap-3 rounded-panel border border-hairline bg-surface px-6 py-5">
        <p className="text-content">{t("error.title")}</p>
        <div className="flex gap-3">
          <button type="button" onClick={reset} className="text-primary hover:underline">
            {t("error.retry")}
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="text-content-muted hover:underline"
          >
            {t("error.reload")}
          </button>
        </div>
      </div>
    </div>
  );
}
