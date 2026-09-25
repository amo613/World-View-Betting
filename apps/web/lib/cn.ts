// Tiny classname joiner (no dependency; keeps YAGNI).
export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
