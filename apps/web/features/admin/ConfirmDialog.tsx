"use client";
import * as RD from "@radix-ui/react-dialog";
import { X } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";

/** A required-reason, explicit-confirm dialog (spec 0015 AC-1, AC-9): every
 * admin action is audited with a reason, and money/destructive actions need
 * this extra confirm step. Radix behavior, fully custom styled (mirrors
 * `components/ui/Tooltip.tsx`'s convention). */
export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel = "Confirm",
  danger = false,
  defaultReason = "",
  onConfirm,
}: {
  trigger: ReactNode;
  title: string;
  description?: string;
  confirmLabel?: string;
  danger?: boolean;
  /** A reason already filled in (the admin may change it). */
  defaultReason?: string;
  onConfirm: (reason: string) => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(defaultReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (reason.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim());
      setOpen(false);
      setReason(defaultReason);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <RD.Root open={open} onOpenChange={setOpen}>
      <RD.Trigger asChild>{trigger}</RD.Trigger>
      <RD.Portal>
        <RD.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <RD.Content className="fixed left-1/2 top-1/2 z-50 w-80 -translate-x-1/2 -translate-y-1/2 rounded-panel border border-hairline bg-surface p-4 shadow-lg">
          <div className="mb-1 flex items-center justify-between">
            <RD.Title className="text-[14px] font-semibold text-content">{title}</RD.Title>
            <RD.Close asChild>
              <button
                aria-label="Close"
                className="rounded-control p-1 text-content-muted hover:bg-surface-raised"
              >
                <X size={14} />
              </button>
            </RD.Close>
          </div>
          {description && (
            <RD.Description className="mb-2 text-[12px] text-content-muted">
              {description}
            </RD.Description>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-[11px] uppercase tracking-wider text-content-faint">
              Reason (required)
            </span>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              autoFocus
              className="resize-none rounded-control border border-hairline bg-ground px-2 py-1.5 text-[13px] text-content outline-none focus:border-primary"
            />
          </label>
          {error && <p className="mt-2 text-[11px] text-no">{error}</p>}
          <div className="mt-3 flex justify-end gap-2">
            <RD.Close asChild>
              <Button>Cancel</Button>
            </RD.Close>
            <Button
              variant={danger ? "danger" : "primary"}
              onClick={submit}
              disabled={busy || reason.trim().length === 0}
            >
              {busy ? "Working…" : confirmLabel}
            </Button>
          </div>
        </RD.Content>
      </RD.Portal>
    </RD.Root>
  );
}
