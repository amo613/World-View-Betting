// The one country key (spec 0016 click model child): a bundled Natural Earth 110m
// feature resolves to ISO2 as `ISO_A2_EH`, else `ISO_A2`, else `WB_A2`, plus a
// committed override map for the features Natural Earth leaves at "-99". The map
// hit layer, the country brief, the news tag and `markets.country` all use this,
// and the engine's `geo` module implements the identical rule (cross tested with
// the same cases), so every join lands on the same key.

/** Natural Earth features with no usable ISO2 in any column, keyed by ADM0_A3. */
export const ISO2_OVERRIDES: Readonly<Record<string, string>> = {
  CYN: "XN", // Northern Cyprus (no ISO code; private use code)
  SOL: "XS", // Somaliland (no ISO code; private use code)
  KOS: "XK", // Kosovo (ISO_A2_EH carries XK too; kept for safety)
};

const usable = (v: unknown): v is string =>
  typeof v === "string" && v.length === 2 && v !== "-9" && v !== "-99";

/** ISO2 for a Natural Earth feature's properties, or null when nothing resolves. */
export function isoOfFeature(props: Record<string, unknown> | null | undefined): string | null {
  if (!props) return null;
  for (const key of ["ISO_A2_EH", "ISO_A2", "WB_A2"]) {
    const v = props[key];
    if (usable(v)) return v.toUpperCase();
  }
  const a3 = props.ADM0_A3;
  if (typeof a3 === "string" && ISO2_OVERRIDES[a3]) return ISO2_OVERRIDES[a3] ?? null;
  return null;
}

/** Common headline names and aliases to ISO2, for tagging news that names a
 * country (the same candidate set the RSS ingest scans; longest names first). */
export const COUNTRY_NAME_TO_ISO2: Readonly<Record<string, string>> = {
  "united states": "US",
  usa: "US",
  "united kingdom": "GB",
  uk: "GB",
  "south korea": "KR",
  "north korea": "KP",
  "south sudan": "SS",
  "saudi arabia": "SA",
  "united arab emirates": "AE",
  uae: "AE",
  "new zealand": "NZ",
  "sri lanka": "LK",
  "burkina faso": "BF",
  "central african republic": "CF",
  "democratic republic of the congo": "CD",
  "bosnia and herzegovina": "BA",
  "czech republic": "CZ",
  czechia: "CZ",
  "south africa": "ZA",
  ukraine: "UA",
  russia: "RU",
  china: "CN",
  taiwan: "TW",
  japan: "JP",
  india: "IN",
  pakistan: "PK",
  afghanistan: "AF",
  iran: "IR",
  iraq: "IQ",
  israel: "IL",
  palestine: "PS",
  gaza: "PS",
  lebanon: "LB",
  syria: "SY",
  yemen: "YE",
  turkey: "TR",
  egypt: "EG",
  libya: "LY",
  sudan: "SD",
  ethiopia: "ET",
  somalia: "SO",
  kenya: "KE",
  nigeria: "NG",
  mali: "ML",
  niger: "NE",
  chad: "TD",
  cameroon: "CM",
  mozambique: "MZ",
  congo: "CG",
  france: "FR",
  germany: "DE",
  poland: "PL",
  italy: "IT",
  spain: "ES",
  greece: "GR",
  romania: "RO",
  serbia: "RS",
  belarus: "BY",
  moldova: "MD",
  georgia: "GE",
  armenia: "AM",
  azerbaijan: "AZ",
  kazakhstan: "KZ",
  netherlands: "NL",
  belgium: "BE",
  sweden: "SE",
  norway: "NO",
  finland: "FI",
  denmark: "DK",
  ireland: "IE",
  portugal: "PT",
  switzerland: "CH",
  austria: "AT",
  hungary: "HU",
  canada: "CA",
  mexico: "MX",
  guatemala: "GT",
  cuba: "CU",
  haiti: "HT",
  venezuela: "VE",
  colombia: "CO",
  ecuador: "EC",
  peru: "PE",
  brazil: "BR",
  argentina: "AR",
  chile: "CL",
  bolivia: "BO",
  australia: "AU",
  indonesia: "ID",
  philippines: "PH",
  vietnam: "VN",
  thailand: "TH",
  myanmar: "MM",
  malaysia: "MY",
  bangladesh: "BD",
  nepal: "NP",
  qatar: "QA",
  jordan: "JO",
  tunisia: "TN",
  algeria: "DZ",
  morocco: "MA",
};

/** ISO2 for a country given by ISO2, ISO3, a Natural Earth name, or a common name. */
export function isoOfName(
  key: string,
  features?: readonly { properties?: Record<string, unknown> | null }[],
): string | null {
  const k = key
    .trim()
    .toLowerCase()
    .replace(/^the\s+/, "")
    .replace(/ of america$/, "");
  if (/^[a-z]{2}$/.test(k)) return k.toUpperCase();
  const direct = COUNTRY_NAME_TO_ISO2[k];
  if (direct) return direct;
  if (!features) return null;
  for (const f of features) {
    const p = f.properties ?? {};
    const names = [p.NAME, p.ADMIN, p.NAME_LONG, p.ISO_A3, p.ADM0_A3, p.FORMAL_EN].filter(
      (v): v is string => typeof v === "string",
    );
    if (names.some((n) => n.toLowerCase() === k)) return isoOfFeature(p);
  }
  return null;
}
