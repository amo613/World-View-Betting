"use client";
// The chosen language (spec 0019 AC-31), one store for the whole page: kept in
// this browser (`gev.lang`), German by default for a German browser. The server
// renders English; the client switches after hydration.
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { initialLang, translate, type Key, type Lang } from "./dict";

const STORE = "gev.lang";
let current: Lang | null = null;
const listeners = new Set<() => void>();

function read(): Lang {
  if (current) return current;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(STORE);
  } catch {
    // Storage blocked: fall back to the browser's language.
  }
  current = initialLang(stored, navigator.language);
  return current;
}

export function setLang(lang: Lang) {
  current = lang;
  try {
    localStorage.setItem(STORE, lang);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
  listeners.forEach((f) => f());
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

export type T = (key: Key, vars?: Record<string, string | number>) => string;

/** Translate outside a component (an error thrown from a helper), in the current language. */
export const tNow: T = (key, vars) => translate(read(), key, vars);

export function useT(): { lang: Lang; t: T; setLang: (lang: Lang) => void } {
  const lang = useSyncExternalStore(subscribe, read, () => "en" as Lang);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  const t = useCallback<T>((key, vars) => translate(lang, key, vars), [lang]);
  return { lang, t, setLang };
}
