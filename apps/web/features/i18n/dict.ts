// The interface in English and German (spec 0019 AC-31), pure: one dictionary of
// every shell string, list, popup heading, panel title and legend line, the layer
// names, and the first language (a stored choice, else the browser's). Market
// questions and feed text stay as written.
import type { LayerId } from "@/features/map/registry";

export type Lang = "en" | "de";
export const LANGS: readonly Lang[] = ["en", "de"];

const DICT = {
  // The rail and its sections.
  "nav.markets": { en: "Markets", de: "Märkte" },
  "nav.layers": { en: "Layers", de: "Ebenen" },
  "nav.prices": { en: "Prices", de: "Kurse" },
  "nav.portfolio": { en: "Portfolio", de: "Portfolio" },
  "nav.leaderboard": { en: "Leaderboard", de: "Rangliste" },
  "nav.analysis": { en: "Analysis", de: "Analyse" },
  "nav.news": { en: "News", de: "Nachrichten" },
  "nav.inbox": { en: "Alerts", de: "Meldungen" },
  "nav.chat": { en: "Chat", de: "Chat" },
  "nav.account": { en: "Account", de: "Konto" },
  "nav.admin": { en: "Admin", de: "Admin" },
  "nav.main": { en: "Main", de: "Hauptmenü" },
  "nav.toGlobe": { en: "Switch to the globe", de: "Zum Globus wechseln" },
  "nav.toFlat": { en: "Switch to the flat map", de: "Zur flachen Karte wechseln" },
  "nav.globe": { en: "Globe (3D)", de: "Globus (3D)" },
  "nav.flat": { en: "Flat map (2D)", de: "Flache Karte (2D)" },

  // The status bar.
  "status.clock": { en: "UTC clock", de: "UTC-Uhr" },
  "status.live": { en: "live", de: "live" },
  "status.reconnecting": { en: "reconnecting", de: "verbinde neu" },
  "status.freshness": {
    en: "ingest freshness from feed_jobs",
    de: "Aktualität der Feeds (feed_jobs)",
  },
  "status.feedsWarming": { en: "feeds warming up", de: "Feeds starten" },
  "status.feedsLive": { en: "{live} feeds live", de: "{live} Feeds live" },
  "status.feedsStale": {
    en: "{live} feeds live · {stale} stale",
    de: "{live} Feeds live · {stale} veraltet",
  },
  "status.rank": {
    en: "your leaderboard rank, all time",
    de: "dein Rang in der Rangliste, gesamt",
  },
  "status.alerts": { en: "Alerts, {n} unread", de: "Meldungen, {n} ungelesen" },
  "status.rpc": {
    en: "RPC lane budget (engine metrics, slice 12)",
    de: "RPC-Budget (Engine-Metriken, Slice 12)",
  },
  "status.sessionTitle": { en: "trading session", de: "Handelssitzung" },
  "status.session": { en: "session", de: "Sitzung" },
  "status.spent": { en: "spent", de: "ausgegeben" },
  "status.noSession": { en: "no session", de: "keine Sitzung" },
  "status.expired": { en: "expired", de: "abgelaufen" },
  "status.menu": { en: "Menu", de: "Menü" },
  "status.signIn": { en: "Sign in", de: "Anmelden" },
  "status.signOut": { en: "Sign out", de: "Abmelden" },
  "status.signInTitle": { en: "Sign in with Privy", de: "Mit Privy anmelden" },
  "status.opening": { en: "Opening…", de: "Öffnet…" },
  "status.language": { en: "Language", de: "Sprache" },
  "status.palette": { en: "Search and commands", de: "Suche und Befehle" },

  // The markets column.
  "markets.open": { en: "{n} open", de: "{n} offen" },
  "markets.search": { en: "Search markets", de: "Märkte suchen" },
  "markets.placeholder": {
    en: "Search markets, countries, topics",
    de: "Märkte, Länder, Themen suchen",
  },
  "markets.filter": { en: "Filter markets", de: "Märkte filtern" },
  "filter.all": { en: "All", de: "Alle" },
  "filter.data": { en: "Data", de: "Daten" },
  "filter.optimistic": { en: "Optimistic", de: "Optimistisch" },
  "filter.ending": { en: "Ending soon", de: "Endet bald" },
  "filter.map": { en: "On the map", de: "Auf der Karte" },
  "markets.nearMe": { en: "Near me", de: "In meiner Nähe" },
  "markets.nearTitle": {
    en: "Markets within 500 km of you; your location stays in this browser",
    de: "Märkte im Umkreis von 500 km; dein Standort bleibt in diesem Browser",
  },
  "markets.noLocation": {
    en: "This browser has no location.",
    de: "Dieser Browser kennt keinen Standort.",
  },
  "markets.locationDenied": {
    en: "Location was not shared.",
    de: "Der Standort wurde nicht freigegeben.",
  },
  "markets.closingInView": { en: "Closing within 1 h in view", de: "Schließt in 1 h, im Bild" },
  "markets.sortGroup": { en: "Sort markets", de: "Märkte sortieren" },
  "markets.sort": { en: "Sort", de: "Sortierung" },
  "sort.busy": { en: "Busy", de: "Aktiv" },
  "sort.movers": { en: "Movers", de: "Beweger" },
  "sort.hot": { en: "Hot", de: "Heiß" },
  "markets.none": {
    en: "No markets yet. Create one, or start from a quake or fire card on the map.",
    de: "Noch keine Märkte. Erstelle einen, oder starte von einer Beben- oder Feuerkarte auf der Karte.",
  },
  "markets.noMatch": { en: "No market fits this search.", de: "Kein Markt passt zu dieser Suche." },
  "markets.noMovers": {
    en: "Nothing has moved enough yet. Try Busy.",
    de: "Noch hat sich nichts genug bewegt. Versuche Aktiv.",
  },
  "markets.create": { en: "Create a market", de: "Markt erstellen" },
  "markets.faucet": { en: "Faucet", de: "Faucet" },
  "markets.faucetTitle": {
    en: "Get 1,000 test USDC on devnet",
    de: "1.000 Test-USDC auf Devnet holen",
  },

  // A market card.
  "card.resolved": { en: "resolved · {winner}", de: "entschieden · {winner}" },
  "card.voided": { en: "voided · refund", de: "annulliert · Erstattung" },
  "card.resolving": { en: "resolving", de: "wird entschieden" },
  "card.pool": { en: "pool {amount}", de: "Pool {amount}" },
  "card.trader": { en: "{n} trader", de: "{n} Händler" },
  "card.traders": { en: "{n} traders", de: "{n} Händler" },

  // The layers column.
  "layers.on": { en: "{n} on", de: "{n} an" },
  "layers.presets": { en: "Layer presets", de: "Ebenen-Vorlagen" },
  "layers.stale": { en: "stale", de: "veraltet" },
  "layers.staleLabel": { en: "stale data", de: "veraltete Daten" },
  "layers.updated": { en: "Updated {age}", de: "Aktualisiert {age}" },
  "layers.failed": {
    en: "Feed failed: {error} (last data {age})",
    de: "Feed fehlgeschlagen: {error} (letzte Daten {age})",
  },
  "age.none": { en: "no data yet", de: "noch keine Daten" },
  "age.now": { en: "just now", de: "gerade eben" },
  "age.min": { en: "{n} min ago", de: "vor {n} min" },
  "age.h": { en: "{n} h ago", de: "vor {n} h" },
  "preset.Conflict": { en: "Conflict", de: "Konflikt" },
  "preset.Hazards": { en: "Hazards", de: "Gefahren" },
  "preset.Traffic": { en: "Traffic", de: "Verkehr" },
  "preset.Economy": { en: "Economy", de: "Wirtschaft" },
  "preset.Markets": { en: "Markets", de: "Märkte" },

  // The legend.
  "legend.title": { en: "Legend", de: "Legende" },
  "legend.green": { en: "green", de: "grün" },
  "legend.orange": { en: "orange", de: "orange" },
  "legend.red": { en: "red", de: "rot" },
  "legend.pins": { en: "Market pins", de: "Markt-Pins" },
  "legend.chance": { en: "chance No to Yes", de: "Chance Nein bis Ja" },
  "legend.data": { en: "data", de: "Daten" },
  "legend.optimistic": { en: "optimistic, size by pool", de: "optimistisch, Größe nach Pool" },
  "legend.events": { en: "Events", de: "Ereignisse" },
  "legend.replay": { en: "Replay the last 24 hours", de: "Die letzten 24 Stunden abspielen" },
  "legend.dayNight": { en: "Day and night", de: "Tag und Nacht" },

  // The map controls.
  "map.searchPlace": { en: "Search a place…", de: "Ort suchen…" },
  "map.searchLabel": { en: "Search a place", de: "Ort suchen" },
  "protection.rateLimited": {
    en: "Too many requests, try again in {n} seconds.",
    de: "Zu viele Anfragen, versuche es in {n} Sekunden noch einmal.",
  },
  "map.searchBusy": {
    en: "Place search is busy, try again in a moment.",
    de: "Die Ortssuche ist ausgelastet, versuche es gleich noch einmal.",
  },
  "map.watchView": { en: "Watch this view", de: "Diesen Ausschnitt beobachten" },
  "map.resetView": { en: "Reset view", de: "Ansicht zurücksetzen" },
  "map.loadFailed": {
    en: "The map could not load.",
    de: "Die Karte konnte nicht geladen werden.",
  },

  // A part of the page that failed to render (app/error.tsx) or to load.
  "error.title": { en: "Something went wrong here.", de: "Hier ist etwas schiefgelaufen." },
  "error.retry": { en: "Try again", de: "Erneut versuchen" },
  "error.reload": { en: "Reload", de: "Neu laden" },

  // How a market resolves.
  "mode.optimistic": { en: "OPTIMISTIC", de: "OPTIMISTISCH" },
  "mode.optimisticLong": {
    en: "OPTIMISTIC · ANYONE CAN DISPUTE",
    de: "OPTIMISTISCH · JEDER KANN ANFECHTEN",
  },
  "mode.optimisticTitle": {
    en: "Optimistic: an outcome is proposed with evidence, then anyone holding a stake may dispute it",
    de: "Optimistisch: ein Ergebnis wird mit Belegen vorgeschlagen, dann kann jeder mit Einsatz es anfechten",
  },
  "mode.data": { en: "DATA", de: "DATEN" },
  "mode.dataLong": { en: "DATA · RESOLVES AUTOMATICALLY", de: "DATEN · ENTSCHEIDET AUTOMATISCH" },
  "mode.dataTitle": {
    en: "Data: resolved automatically by code from public data",
    de: "Daten: automatisch per Code aus öffentlichen Daten entschieden",
  },
  "proposal.disputed": { en: "DISPUTED", de: "ANGEFOCHTEN" },
  "proposal.proposed": { en: "PROPOSED", de: "VORGESCHLAGEN" },

  // The right panel.
  "panel.prices": { en: "Stocks and crypto", de: "Aktien und Krypto" },
  "panel.admin": { en: "Admin console", de: "Admin-Konsole" },
  "panel.radio": { en: "Radio near {place}", de: "Radio bei {place}" },
  "panel.country": { en: "Country brief", de: "Länderbericht" },
  "panel.close": { en: "Close panel", de: "Panel schließen" },

  // The market popup.
  "market.resolved": { en: "Resolved", de: "Entschieden" },
  "market.voided": { en: "Voided", de: "Annulliert" },
  "market.resolving": { en: "Resolving", de: "Wird entschieden" },
  "market.showOnMap": { en: "Show on the map", de: "Auf der Karte zeigen" },
  "market.copyLink": { en: "Copy the link to this market", de: "Link zu diesem Markt kopieren" },
  "market.copy": { en: "Copy link", de: "Link kopieren" },
  "market.close": { en: "Close the market", de: "Markt schließen" },
  "market.ai": { en: "AI MARKET", de: "KI-MARKT" },
  "market.by": { en: "BY {who}", de: "VON {who}" },
  "market.dates": {
    en: "opened {opened} · trading closes {closes}",
    de: "eröffnet {opened} · Handel endet {closes}",
  },
  "market.yesChance": { en: "Yes chance", de: "Ja-Chance" },
  "market.leader": { en: "Leader", de: "Führend" },
  "market.pool": { en: "Pool", de: "Pool" },
  "market.volume": { en: "Volume 24h", de: "Volumen 24h" },
  "market.traders": { en: "Traders", de: "Händler" },
  "market.watching": { en: "{n} watching", de: "{n} schauen zu" },
  "market.closesIn": { en: "Closes in", de: "Endet in" },
  "market.chance": { en: "Chance", de: "Chance" },
  "market.chart": { en: "Chance chart", de: "Chance-Verlauf" },
  "market.range": { en: "Chart range", de: "Zeitraum" },
  "market.trade": { en: "Trade", de: "Handel" },

  // The command palette.
  "palette.placeholder": {
    en: "Search markets, countries, layers, actions",
    de: "Märkte, Länder, Ebenen, Aktionen suchen",
  },
  "palette.empty": { en: "Nothing found.", de: "Nichts gefunden." },
  "palette.hint": {
    en: "↑ ↓ to move, Enter to open, Esc to close",
    de: "↑ ↓ bewegen, Enter öffnen, Esc schließen",
  },
  "kind.market": { en: "Market", de: "Markt" },
  "kind.country": { en: "Country", de: "Land" },
  "kind.layer": { en: "Layer", de: "Ebene" },
  "kind.action": { en: "Action", de: "Aktion" },
  "palette.layerOn": { en: "on, turn off", de: "an, ausschalten" },
  "palette.layerOff": { en: "off, turn on", de: "aus, einschalten" },
  "action.open": { en: "Open {section}", de: "{section} öffnen" },
  "action.dayNight": { en: "Toggle day and night", de: "Tag und Nacht umschalten" },
  "action.language": {
    en: "Switch the interface to German",
    de: "Oberfläche auf Englisch umstellen",
  },
  "action.watchView": { en: "Watch the area in view", de: "Den sichtbaren Bereich beobachten" },

  // The News panel and the OSINT feed (spec 0021).
  "news.tabNews": { en: "News", de: "Nachrichten" },
  "news.tabOsint": { en: "OSINT", de: "OSINT" },
  "news.empty": { en: "No recent headlines.", de: "Keine aktuellen Schlagzeilen." },
  "news.more": { en: "More", de: "Mehr" },
  "news.loading": { en: "Loading headlines…", de: "Lade Schlagzeilen…" },
  "osint.category": { en: "Category", de: "Kategorie" },
  "osint.camp": { en: "Camp", de: "Lager" },
  "osint.statusLabel": { en: "Status", de: "Status" },
  "osint.minScore": { en: "Minimum score", de: "Mindestwert" },
  "osint.allCategories": { en: "All categories", de: "Alle Kategorien" },
  "osint.allCamps": { en: "All camps", de: "Alle Lager" },
  "osint.allStatuses": { en: "Every status", de: "Jeder Status" },
  "osint.anyScore": { en: "Any score", de: "Jeder Wert" },
  "osint.scoreAtLeast": { en: "Score {n} or more", de: "Wert ab {n}" },
  "osint.scoreValue": { en: "score {n}", de: "Wert {n}" },
  "osint.importance": { en: "importance {n}", de: "Bedeutung {n}" },
  "osint.channels": { en: "{n} channels", de: "{n} Kanäle" },
  "osint.unavailable": {
    en: "The OSINT feed is unavailable right now.",
    de: "Der OSINT Feed ist gerade nicht erreichbar.",
  },
  "osint.loading": { en: "Loading events…", de: "Lade Ereignisse…" },
  "osint.empty": { en: "No events match.", de: "Keine passenden Ereignisse." },
  "osint.more": { en: "More", de: "Mehr" },
  "osint.showOnMap": { en: "Show on the map", de: "Auf der Karte zeigen" },
  "osint.disputed": { en: "disputed", de: "umstritten" },
  "osint.sources": { en: "Sources", de: "Quellen" },
  "osint.unanalyzed": {
    en: "Not analyzed yet: the raw post, placed at the country it names or the channel's home.",
    de: "Noch nicht ausgewertet: der Rohpost, im genannten Land oder im Heimatland des Kanals.",
  },
  "osint.status.claim": { en: "claim", de: "Behauptung" },
  "osint.status.confirmed": { en: "confirmed", de: "bestätigt" },
  "osint.status.contradicted": { en: "contradicted", de: "widerlegt" },
  "osint.stance.asserts": { en: "asserts", de: "behauptet" },
  "osint.stance.attributes": { en: "reports", de: "berichtet" },
  "osint.stance.refutes": { en: "refutes", de: "widerspricht" },
  "osint.cat.finance": { en: "Finance", de: "Finanzen" },
  "osint.cat.crypto": { en: "Crypto", de: "Krypto" },
  "osint.cat.politics": { en: "Politics", de: "Politik" },
  "osint.cat.disaster": { en: "Disaster", de: "Katastrophe" },
  "osint.cat.tech": { en: "Tech", de: "Technik" },
  "osint.cat.news": { en: "News", de: "Nachrichten" },
  "osint.cat.conflict": { en: "Conflict", de: "Konflikt" },
} as const satisfies Record<string, Record<Lang, string>>;

export type Key = keyof typeof DICT;

/** A string in a language, with its `{name}` values filled in. */
export function translate(lang: Lang, key: Key, vars?: Record<string, string | number>): string {
  const s: string = DICT[key][lang];
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s;
}

/** Every key, for the dictionary's own checks. */
export const KEYS = Object.keys(DICT) as Key[];
export const raw = (key: Key): Record<Lang, string> => DICT[key];

/** The German layer names (the registry holds the English ones). */
export const LAYER_DE: Record<LayerId, string> = {
  conflict: "Konfliktereignisse",
  quakes: "Erdbeben",
  fires: "Waldbrände",
  flights: "Flüge (live)",
  ships: "Schiffe und Tanker",
  news: "Nachrichtenmarker",
  instability: "Länderinstabilität",
  cables: "Seekabel",
  pipelines: "Pipelines",
  trade_routes: "Handelsrouten",
  chokepoints: "Meerengen",
  ports: "Häfen",
  bases: "Militärbasen",
  nuclear: "Nuklearanlagen",
  intel: "Lage-Brennpunkte",
  cameras: "Live-Kameras",
  volcanoes: "Vulkane",
  storms: "Schwere Unwetter",
  cyclones: "Tropische Wirbelstürme",
  disasters: "Katastrophenwarnungen",
  aurora: "Weltraumwetter",
  power_prices: "Strompreise",
  launches: "Raketenstarts",
  outbreaks: "Krankheitsausbrüche",
  sanctions: "Sanktionen",
  ground_stops: "Flughafen-Startstopps",
  gps_jam: "GPS-Störungen",
  osint: "OSINT-Kanäle",
  airquality: "Luftqualität",
  satellites: "Satelliten (live)",
  quotes: "Aktien und Krypto",
};

export const layerName = (layer: { id: LayerId; label: string }, lang: Lang): string =>
  lang === "de" ? LAYER_DE[layer.id] : layer.label;

/** The first language: the stored choice, else German for a German browser. */
export function initialLang(stored: string | null, browser: string | undefined): Lang {
  if (stored === "en" || stored === "de") return stored;
  return browser?.toLowerCase().startsWith("de") ? "de" : "en";
}
