// The command palette's ranking (spec 0019 AC-31), pure: every query word must
// appear in an item's label or keywords (accents ignored), at a word start or,
// from three letters on, inside a word; a whole label, a label start and a word
// start rank above a match inside a word. Ties keep the order the
// items came in (actions, markets, countries, layers).
export type ItemKind = "action" | "market" | "country" | "layer";

export interface Item {
  kind: ItemKind;
  id: string;
  label: string;
  /** Extra words that find the item (an English country name, an ISO code). */
  keywords?: string;
  hint?: string;
}

export const fold = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** 0 when a query word is missing, else higher for a better match. */
export function score(item: Item, query: string): number {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  const label = fold(item.label);
  const hay = `${label} ${fold(item.keywords ?? "")}`;
  const q = words.join(" ");
  let total = label === q ? 100 : label.startsWith(q) ? 60 : 0;
  for (const w of words) {
    const wordStart = new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(
      hay,
    );
    // Inside a word only from three letters on, so "ua" finds Ukraine, not Earthquakes.
    if (!wordStart && (w.length < 3 || !hay.includes(w))) return 0;
    total += wordStart ? 20 : 5;
  }
  return total;
}

/** The best `limit` items for a query, best first. */
export function rank(items: readonly Item[], query: string, limit = 12): Item[] {
  return items
    .map((item, i) => ({ item, i, s: score(item, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.item);
}

/** ISO 3166 alpha 2 codes (and Kosovo's XK) the palette lists as countries. */
export const COUNTRY_CODES = (
  "AD AE AF AG AL AM AO AR AT AU AZ BA BB BD BE BF BG BH BI BJ BN BO BR BS BT BW BY BZ CA CD CF CG " +
  "CH CI CL CM CN CO CR CU CV CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FM FR GA GB GD GE " +
  "GH GL GM GN GQ GR GT GW GY HK HN HR HT HU ID IE IL IN IQ IR IS IT JM JO JP KE KG KH KI KM KN KP " +
  "KR KW KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MG MH MK ML MM MN MR MT MU MV MW MX MY MZ " +
  "NA NC NE NG NI NL NO NP NR NZ OM PA PE PG PH PK PL PR PS PT PW PY QA RO RS RU RW SA SB SC SD SE " +
  "SG SI SK SL SM SN SO SR SS ST SV SY SZ TD TG TH TJ TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA " +
  "VC VE VN VU WS XK YE ZA ZM ZW"
).split(" ");

/** The countries in a language, each also findable by its English name and code. */
export function countryItems(lang: string): Item[] {
  let local: Intl.DisplayNames;
  let english: Intl.DisplayNames;
  try {
    local = new Intl.DisplayNames([lang], { type: "region" });
    english = new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return [];
  }
  return COUNTRY_CODES.map((iso) => {
    const label = local.of(iso) ?? iso;
    return {
      kind: "country" as const,
      id: iso,
      label,
      keywords: `${english.of(iso) ?? ""} ${iso}`,
    };
  }).sort((a, b) => a.label.localeCompare(b.label, lang));
}
