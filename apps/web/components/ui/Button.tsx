import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

type Variant = "primary" | "ghost" | "danger";

export function Button({
  variant = "ghost",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  const base =
    "inline-flex items-center gap-2 rounded-control px-3 py-1.5 text-[13px] font-medium transition-colors ease-station disabled:opacity-40";
  const variants: Record<Variant, string> = {
    primary: "bg-primary text-primary-fg hover:brightness-110",
    ghost: "border border-hairline bg-surface text-content hover:bg-surface-raised",
    danger: "border border-no/40 text-no hover:bg-no/10",
  };
  return <button className={cn(base, variants[variant], className)} {...props} />;
}
