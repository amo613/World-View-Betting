// Client addresses for protection (spec 0020, cross child contracts 1 and 2), pure:
// the key an address counts under (IPv4 as is, IPv6 cut to its /64 network, an IPv4
// address mapped into IPv6 treated as IPv4), and whether an address is private,
// loopback, unique local or link local (never limited, struck or banned).

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function v4(s: string): number[] | null {
  const m = V4.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

/** The eight 16 bit groups of an IPv6 address, or null. */
function v6(s: string): number[] | null {
  if (!/^[0-9a-fA-F:.]+$/.test(s) || !s.includes(":")) return null;
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (g.includes(".")) {
        const q = v4(g);
        if (!q) return null;
        out.push((q[0]! << 8) | q[1]!, (q[2]! << 8) | q[3]!);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
        out.push(parseInt(g, 16));
      }
    }
    return out;
  };
  const head = toGroups(halves[0]!);
  const tail = halves.length === 2 ? toGroups(halves[1]!) : [];
  if (!head || !tail) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const fill = 8 - head.length - tail.length;
  if (fill < 1) return null;
  return [...head, ...Array<number>(fill).fill(0), ...tail];
}

/** The IPv4 inside an IPv4 mapped IPv6 address (`::ffff:a.b.c.d`), else null. */
function mapped(g: number[]): number[] | null {
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff)
    return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255];
  return null;
}

/** The limit, ban and event key of an address: `a.b.c.d` for IPv4, the /64 network
 * as `x:x:x:x::/64` for IPv6; null for anything that is not an address. */
export function ipKey(raw: string): string | null {
  const s = raw
    .trim()
    .replace(/^\[|\]$/g, "")
    .split("%")[0]!;
  const four = v4(s);
  if (four) return four.join(".");
  const g = v6(s);
  if (!g) return null;
  const m = mapped(g);
  if (m) return m.join(".");
  return `${g
    .slice(0, 4)
    .map((x) => x.toString(16))
    .join(":")}::/64`;
}

/** Private, loopback, unique local, link local or unspecified (spec 0020 AC-2). */
export function isPrivateAddress(raw: string): boolean {
  const s = raw
    .trim()
    .replace(/^\[|\]$/g, "")
    .split("%")[0]!;
  let q = v4(s);
  const g = q ? null : v6(s);
  if (g) q = mapped(g);
  if (q) {
    const [a, b] = q as [number, number];
    return (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (!g) return false;
  const first = g[0]!;
  return (
    g.every((x) => x === 0) ||
    (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) ||
    (first & 0xfe00) === 0xfc00 ||
    (first & 0xffc0) === 0xfe80
  );
}
