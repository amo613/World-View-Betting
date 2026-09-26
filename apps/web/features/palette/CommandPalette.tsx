"use client";
// The command palette (spec 0019 AC-31): Cmd K (Ctrl K) opens one search over the
// actions, markets, countries and layers; arrows move, Enter runs, Esc closes.
import * as Dialog from "@radix-ui/react-dialog";
import { MagnifyingGlass } from "@phosphor-icons/react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { layerName } from "@/features/i18n/dict";
import { useT } from "@/features/i18n/useT";
import { railLayers, type LayerId } from "@/features/map/registry";
import type { MarketView } from "@/features/trade/types";
import { countryItems, rank, type Item } from "./rank";

export interface PaletteAction {
  id: string;
  label: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  actions,
  markets,
  active,
  onMarket,
  onCountry,
  onLayer,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: PaletteAction[];
  markets: MarketView[];
  active: ReadonlySet<LayerId>;
  onMarket: (id: string) => void;
  onCountry: (iso: string, name: string) => void;
  onLayer: (id: LayerId) => void;
}) {
  const { lang, t } = useT();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      onOpenChange(!open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpenChange]);

  const countries = useMemo(() => countryItems(lang), [lang]);
  const items = useMemo<Item[]>(
    () => [
      ...actions.map((a) => ({ kind: "action" as const, id: a.id, label: a.label })),
      ...markets.map((m) => ({
        kind: "market" as const,
        id: m.marketId,
        label: m.title,
        keywords: [m.info?.category, m.info?.country].filter(Boolean).join(" "),
      })),
      ...countries,
      ...railLayers().map((l) => ({
        kind: "layer" as const,
        id: l.id,
        label: layerName(l, lang),
        keywords: `${l.label} ${l.id}`,
        hint: active.has(l.id) ? t("palette.layerOn") : t("palette.layerOff"),
      })),
    ],
    [actions, markets, countries, active, lang, t],
  );
  const shown = useMemo(() => rank(items, query, 12), [items, query]);
  const pick = Math.min(at, Math.max(0, shown.length - 1));

  const run = (item: Item | undefined) => {
    if (!item) return;
    onOpenChange(false);
    setQuery("");
    setAt(0);
    if (item.kind === "action") actions.find((a) => a.id === item.id)?.run();
    else if (item.kind === "market") onMarket(item.id);
    else if (item.kind === "country") onCountry(item.id, item.label);
    else onLayer(item.id as LayerId);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-[12vh] z-50 w-[min(560px,94vw)] -translate-x-1/2 overflow-hidden rounded-panel border border-hairline bg-surface font-sans text-[13px] text-content shadow-xl"
        >
          <Dialog.Title className="sr-only">{t("status.palette")}</Dialog.Title>
          <div className="flex items-center gap-2 border-b border-hairline px-3">
            <MagnifyingGlass size={16} className="text-content-muted" aria-hidden />
            <input
              autoFocus
              role="combobox"
              aria-expanded
              aria-controls="palette-list"
              aria-activedescendant={shown[pick] ? `palette-${pick}` : undefined}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setAt(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setAt((i) => Math.min(i + 1, shown.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setAt((i) => Math.max(i - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  run(shown[pick]);
                }
              }}
              placeholder={t("palette.placeholder")}
              className="h-11 min-w-0 flex-1 bg-transparent outline-none placeholder:text-content-faint"
            />
          </div>
          <ul
            id="palette-list"
            role="listbox"
            className="hud-scroll max-h-[50vh] overflow-y-auto py-1"
          >
            {shown.length === 0 && (
              <li className="px-3 py-4 text-center text-content-faint">{t("palette.empty")}</li>
            )}
            {shown.map((item, i) => (
              <li
                key={`${item.kind}:${item.id}`}
                id={`palette-${i}`}
                role="option"
                aria-selected={i === pick}
                onMouseEnter={() => setAt(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  run(item);
                }}
                className={cn(
                  "flex cursor-pointer items-center gap-3 px-3 py-2",
                  i === pick && "bg-surface-raised",
                )}
              >
                <span className="w-14 shrink-0 font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
                  {t(`kind.${item.kind}`)}
                </span>
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.hint && (
                  <span className="shrink-0 font-data text-[11px] text-content-muted">
                    {item.hint}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="border-t border-hairline px-3 py-1.5 font-data text-[10px] text-content-faint">
            {t("palette.hint")}
          </p>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
