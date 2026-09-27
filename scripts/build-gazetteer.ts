// Build the OSINT gazetteer (spec 0021 AC-5): GeoNames `cities1000` (about 150,000
// places, CC BY 4.0) into `apps/engine/data/places.tsv.gz`, which the engine embeds.
// One line per place name and country: `name<TAB>CC<TAB>lat<TAB>lon`, the name lower
// case ASCII; per name and country only the most populous place. Every place keeps its
// ASCII name; places of 15,000 people or more also keep up to 10 ASCII alternate names
// (40 from 100,000 people, whose lists run long), so both `odessa` and `odesa`, `kiev`
// and `kyiv` resolve.
//   npx tsx scripts/build-gazetteer.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const SOURCE = "https://download.geonames.org/export/dump/cities1000.zip";
const OUT = "apps/engine/data/places.tsv.gz";
const ALTERNATES_FROM = 15_000;
const MAX_ALTERNATES = 10;
const BIG_CITY = 100_000;
const MAX_ALTERNATES_BIG = 40;
const ASCII = /^[a-z][a-z0-9 .'-]{1,60}$/;

async function main() {
  const res = await fetch(SOURCE);
  if (!res.ok) throw new Error(`GeoNames answered ${res.status}`);
  const dir = mkdtempSync(join(tmpdir(), "gazetteer-"));
  try {
    const zip = join(dir, "cities1000.zip");
    writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    const txt = execFileSync("unzip", ["-p", zip, "cities1000.txt"], {
      maxBuffer: 1 << 30,
    }).toString("utf8");
    const best = new Map<string, { pop: number; lat: string; lon: string }>();
    let places = 0;
    for (const line of txt.split("\n")) {
      const f = line.split("\t");
      if (f.length < 15) continue;
      const [, name, ascii, alternates, lat, lon] = f;
      const cc = f[8] ?? "";
      const pop = Number(f[14]) || 0;
      if (!/^[A-Z]{2}$/.test(cc) || !lat || !lon) continue;
      places++;
      const names = new Set<string>();
      for (const n of [ascii, name]) {
        const k = (n ?? "").trim().toLowerCase();
        if (ASCII.test(k)) names.add(k);
      }
      if (pop >= ALTERNATES_FROM) {
        let taken = 0;
        for (const a of (alternates ?? "").split(",")) {
          const k = a.trim().toLowerCase();
          if (!ASCII.test(k) || names.has(k)) continue;
          names.add(k);
          if (++taken >= (pop >= BIG_CITY ? MAX_ALTERNATES_BIG : MAX_ALTERNATES)) break;
        }
      }
      const at = { pop, lat: Number(lat).toFixed(4), lon: Number(lon).toFixed(4) };
      for (const n of names) {
        const key = `${n}\t${cc}`;
        const prev = best.get(key);
        if (!prev || prev.pop < pop) best.set(key, at);
      }
    }
    const lines = [...best.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, v]) => `${key}\t${v.lat}\t${v.lon}`);
    const gz = gzipSync(Buffer.from(lines.join("\n") + "\n"), { level: 9 });
    writeFileSync(OUT, gz);
    console.log(
      `${places} places, ${lines.length} names, ${(gz.length / 1e6).toFixed(2)} MB -> ${OUT}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
