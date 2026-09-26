// Distinct, canvas-drawn map icons registered with map.addImage, so each layer
// reads as itself (planes, ships, quakes, fires, conflict, news, cameras, and the
// static infrastructure glyphs) rather than identical dots — the "grandios,
// distinguishable" look the reference consoles (worldmonitor/osiris) have. Drawn
// at 2x for crisp retina rendering; symbol layers rotate the plane/ship by heading.
type Draw = (ctx: CanvasRenderingContext2D, s: number) => void;

const SIZE = 44; // logical px; canvas is 2x for sharpness

// --- individual glyphs (drawn centered in an s×s box, pointing "up" where directional) ---

const plane: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.beginPath();
  // A swept jet silhouette pointing up (rotated later by heading).
  c.moveTo(0, -s * 0.42);
  c.lineTo(s * 0.09, -s * 0.05);
  c.lineTo(s * 0.42, s * 0.16);
  c.lineTo(s * 0.42, s * 0.26);
  c.lineTo(s * 0.09, s * 0.14);
  c.lineTo(s * 0.09, s * 0.34);
  c.lineTo(s * 0.2, s * 0.44);
  c.lineTo(s * 0.2, s * 0.5);
  c.lineTo(0, s * 0.42);
  c.lineTo(-s * 0.2, s * 0.5);
  c.lineTo(-s * 0.2, s * 0.44);
  c.lineTo(-s * 0.09, s * 0.34);
  c.lineTo(-s * 0.09, s * 0.14);
  c.lineTo(-s * 0.42, s * 0.26);
  c.lineTo(-s * 0.42, s * 0.16);
  c.lineTo(-s * 0.09, -s * 0.05);
  c.closePath();
  c.fill();
};

const ship: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // Hull pointing up (bow up), so icon-rotate by course orients it.
  c.beginPath();
  c.moveTo(0, -s * 0.42);
  c.lineTo(s * 0.2, -s * 0.05);
  c.lineTo(s * 0.2, s * 0.3);
  c.lineTo(-s * 0.2, s * 0.3);
  c.lineTo(-s * 0.2, -s * 0.05);
  c.closePath();
  c.fill();
  // superstructure block
  c.fillRect(-s * 0.08, -s * 0.02, s * 0.16, s * 0.18);
};

const quake: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.lineWidth = s * 0.06;
  for (const r of [0.16, 0.28, 0.4]) {
    c.globalAlpha = r === 0.16 ? 1 : 0.55 - r * 0.5;
    c.beginPath();
    c.arc(0, 0, s * r, 0, Math.PI * 2);
    c.stroke();
  }
  c.globalAlpha = 1;
  c.beginPath();
  c.arc(0, 0, s * 0.08, 0, Math.PI * 2);
  c.fill();
};

const fire: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.beginPath();
  c.moveTo(0, -s * 0.42);
  c.bezierCurveTo(s * 0.34, -s * 0.1, s * 0.22, s * 0.34, 0, s * 0.42);
  c.bezierCurveTo(-s * 0.22, s * 0.34, -s * 0.34, -s * 0.05, 0, -s * 0.42);
  c.closePath();
  c.fill();
};

const conflict: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // Burst / explosion star.
  const spikes = 8;
  c.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const r = i % 2 === 0 ? s * 0.46 : s * 0.2;
    const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.closePath();
  c.fill();
};

const news: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.lineWidth = s * 0.08;
  c.beginPath();
  c.arc(0, 0, s * 0.34, 0, Math.PI * 2);
  c.stroke();
  c.beginPath();
  c.arc(0, 0, s * 0.14, 0, Math.PI * 2);
  c.fill();
};

const camera: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.fillRect(-s * 0.34, -s * 0.14, s * 0.5, s * 0.28); // body
  c.beginPath(); // lens
  c.moveTo(s * 0.16, -s * 0.1);
  c.lineTo(s * 0.36, -s * 0.2);
  c.lineTo(s * 0.36, s * 0.2);
  c.lineTo(s * 0.16, s * 0.1);
  c.closePath();
  c.fill();
};

const diamond: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.beginPath();
  c.moveTo(0, -s * 0.4);
  c.lineTo(s * 0.4, 0);
  c.lineTo(0, s * 0.4);
  c.lineTo(-s * 0.4, 0);
  c.closePath();
  c.fill();
};

const anchor: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.lineWidth = s * 0.09;
  c.beginPath();
  c.arc(0, -s * 0.28, s * 0.1, 0, Math.PI * 2);
  c.stroke();
  c.beginPath();
  c.moveTo(0, -s * 0.18);
  c.lineTo(0, s * 0.3);
  c.moveTo(-s * 0.22, 0);
  c.lineTo(s * 0.22, 0);
  c.moveTo(-s * 0.3, s * 0.16);
  c.quadraticCurveTo(0, s * 0.44, s * 0.3, s * 0.16);
  c.stroke();
};

const shield: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.beginPath();
  c.moveTo(0, -s * 0.42);
  c.lineTo(s * 0.32, -s * 0.24);
  c.lineTo(s * 0.32, s * 0.1);
  c.quadraticCurveTo(s * 0.32, s * 0.36, 0, s * 0.44);
  c.quadraticCurveTo(-s * 0.32, s * 0.36, -s * 0.32, s * 0.1);
  c.lineTo(-s * 0.32, -s * 0.24);
  c.closePath();
  c.fill();
};

const nuclear: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  for (let i = 0; i < 3; i++) {
    c.beginPath();
    const a0 = (i * 2 * Math.PI) / 3 - Math.PI / 2 - 0.5;
    const a1 = a0 + 1.0;
    c.moveTo(0, 0);
    c.arc(0, 0, s * 0.4, a0, a1);
    c.closePath();
    c.fill();
  }
  c.beginPath();
  c.arc(0, 0, s * 0.09, 0, Math.PI * 2);
  c.fill();
};

const eye: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.lineWidth = s * 0.08;
  c.beginPath();
  c.moveTo(-s * 0.4, 0);
  c.quadraticCurveTo(0, -s * 0.34, s * 0.4, 0);
  c.quadraticCurveTo(0, s * 0.34, -s * 0.4, 0);
  c.closePath();
  c.stroke();
  c.beginPath();
  c.arc(0, 0, s * 0.13, 0, Math.PI * 2);
  c.fill();
};

const volcano: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // Cone with a flat, notched crater.
  c.beginPath();
  c.moveTo(-s * 0.14, -s * 0.16);
  c.lineTo(s * 0.14, -s * 0.16);
  c.lineTo(s * 0.42, s * 0.4);
  c.lineTo(-s * 0.42, s * 0.4);
  c.closePath();
  c.fill();
  // Erupting plume.
  c.beginPath();
  c.moveTo(-s * 0.12, -s * 0.16);
  c.bezierCurveTo(-s * 0.24, -s * 0.4, s * 0.02, -s * 0.36, 0, -s * 0.48);
  c.bezierCurveTo(s * 0.06, -s * 0.36, s * 0.26, -s * 0.42, s * 0.12, -s * 0.16);
  c.closePath();
  c.fill();
};

const storm: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.lineWidth = s * 0.1;
  // Two hurricane spiral arms around an eye.
  for (const dir of [1, -1]) {
    c.beginPath();
    for (let t = 0; t <= 1; t += 0.05) {
      const a = dir * t * Math.PI * 1.6;
      const r = s * 0.1 + t * s * 0.34;
      const x = dir * Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (t === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.stroke();
  }
  c.beginPath();
  c.arc(0, 0, s * 0.07, 0, Math.PI * 2);
  c.fill();
};

const aurora: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // A soft glow with a bright core: the oval reads as a band, not as pins.
  const g = c.createRadialGradient(0, 0, 0, 0, 0, s * 0.42);
  g.addColorStop(0, c.fillStyle as string);
  g.addColorStop(1, "rgba(0,0,0,0)");
  c.fillStyle = g;
  c.beginPath();
  c.arc(0, 0, s * 0.42, 0, Math.PI * 2);
  c.fill();
};

const alert: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // A warning triangle with a cut out exclamation mark.
  c.beginPath();
  c.moveTo(0, -s * 0.4);
  c.lineTo(s * 0.42, s * 0.34);
  c.lineTo(-s * 0.42, s * 0.34);
  c.closePath();
  c.fill();
  c.globalCompositeOperation = "destination-out";
  c.fillRect(-s * 0.04, -s * 0.14, s * 0.08, s * 0.28);
  c.beginPath();
  c.arc(0, s * 0.23, s * 0.05, 0, Math.PI * 2);
  c.fill();
  c.globalCompositeOperation = "source-over";
};

const bolt: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.beginPath();
  c.moveTo(s * 0.06, -s * 0.44);
  c.lineTo(-s * 0.26, s * 0.06);
  c.lineTo(-s * 0.02, s * 0.06);
  c.lineTo(-s * 0.1, s * 0.44);
  c.lineTo(s * 0.26, -s * 0.08);
  c.lineTo(s * 0.02, -s * 0.08);
  c.closePath();
  c.fill();
};

const rocket: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // A body with a nose cone, two fins and a flame.
  c.beginPath();
  c.moveTo(0, -s * 0.44);
  c.quadraticCurveTo(s * 0.14, -s * 0.24, s * 0.12, s * 0.16);
  c.lineTo(-s * 0.12, s * 0.16);
  c.quadraticCurveTo(-s * 0.14, -s * 0.24, 0, -s * 0.44);
  c.fill();
  c.beginPath();
  c.moveTo(s * 0.12, 0);
  c.lineTo(s * 0.26, s * 0.26);
  c.lineTo(s * 0.12, s * 0.18);
  c.moveTo(-s * 0.12, 0);
  c.lineTo(-s * 0.26, s * 0.26);
  c.lineTo(-s * 0.12, s * 0.18);
  c.fill();
  c.globalAlpha = 0.6;
  c.beginPath();
  c.moveTo(-s * 0.07, s * 0.2);
  c.lineTo(0, s * 0.44);
  c.lineTo(s * 0.07, s * 0.2);
  c.fill();
  c.globalAlpha = 1;
};

const virus: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.beginPath();
  c.arc(0, 0, s * 0.2, 0, Math.PI * 2);
  c.fill();
  c.lineWidth = s * 0.06;
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    c.beginPath();
    c.moveTo(Math.cos(a) * s * 0.2, Math.sin(a) * s * 0.2);
    c.lineTo(Math.cos(a) * s * 0.36, Math.sin(a) * s * 0.36);
    c.stroke();
    c.beginPath();
    c.arc(Math.cos(a) * s * 0.38, Math.sin(a) * s * 0.38, s * 0.05, 0, Math.PI * 2);
    c.fill();
  }
};

const ban: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  c.lineWidth = s * 0.1;
  c.beginPath();
  c.arc(0, 0, s * 0.34, 0, Math.PI * 2);
  c.stroke();
  c.beginPath();
  c.moveTo(-s * 0.24, -s * 0.24);
  c.lineTo(s * 0.24, s * 0.24);
  c.stroke();
};

const stop: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // An octagon with a cut out bar.
  c.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = Math.PI / 8 + (i * Math.PI) / 4;
    const x = Math.cos(a) * s * 0.42;
    const y = Math.sin(a) * s * 0.42;
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.closePath();
  c.fill();
  c.globalCompositeOperation = "destination-out";
  c.fillRect(-s * 0.24, -s * 0.06, s * 0.48, s * 0.12);
  c.globalCompositeOperation = "source-over";
};

const jam: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // Signal arcs with a slash through them.
  c.lineWidth = s * 0.07;
  for (const r of [0.14, 0.26, 0.38]) {
    c.beginPath();
    c.arc(0, s * 0.1, s * r, -Math.PI * 0.8, -Math.PI * 0.2);
    c.stroke();
  }
  c.beginPath();
  c.arc(0, s * 0.1, s * 0.05, 0, Math.PI * 2);
  c.fill();
  c.lineWidth = s * 0.09;
  c.beginPath();
  c.moveTo(-s * 0.36, s * 0.36);
  c.lineTo(s * 0.36, -s * 0.36);
  c.stroke();
};

const bubble: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // A speech bubble with three lines of text cut out.
  c.beginPath();
  c.moveTo(-s * 0.38, -s * 0.3);
  c.lineTo(s * 0.38, -s * 0.3);
  c.lineTo(s * 0.38, s * 0.16);
  c.lineTo(-s * 0.06, s * 0.16);
  c.lineTo(-s * 0.26, s * 0.4);
  c.lineTo(-s * 0.22, s * 0.16);
  c.lineTo(-s * 0.38, s * 0.16);
  c.closePath();
  c.fill();
  c.globalCompositeOperation = "destination-out";
  for (const y of [-0.17, -0.06, 0.05]) c.fillRect(-s * 0.26, s * y, s * 0.52, s * 0.05);
  c.globalCompositeOperation = "source-over";
};

const aqi: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // Haze bands with suspended particles.
  c.lineWidth = s * 0.07;
  for (const y of [-s * 0.18, 0, s * 0.18]) {
    c.beginPath();
    c.moveTo(-s * 0.36, y);
    c.lineTo(s * 0.36, y);
    c.stroke();
  }
  const dots: [number, number][] = [
    [-s * 0.2, -s * 0.09],
    [s * 0.16, s * 0.09],
    [s * 0.02, -s * 0.27],
  ];
  for (const [x, y] of dots) {
    c.beginPath();
    c.arc(x, y, s * 0.05, 0, Math.PI * 2);
    c.fill();
  }
};

const satellite: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // Central body.
  c.fillRect(-s * 0.1, -s * 0.1, s * 0.2, s * 0.2);
  // Two solar panels.
  c.fillRect(-s * 0.44, -s * 0.07, s * 0.28, s * 0.14);
  c.fillRect(s * 0.16, -s * 0.07, s * 0.28, s * 0.14);
  // Dish/antenna.
  c.beginPath();
  c.arc(0, -s * 0.24, s * 0.08, 0, Math.PI * 2);
  c.fill();
};

const quote: Draw = (c, s) => {
  const m = s / 2;
  c.translate(m, m);
  // A price tag: a rounded tab with a hole, plus a rising tick inside.
  c.beginPath();
  c.moveTo(-s * 0.36, -s * 0.1);
  c.lineTo(-s * 0.1, -s * 0.38);
  c.lineTo(s * 0.36, -s * 0.38);
  c.lineTo(s * 0.36, s * 0.1);
  c.lineTo(s * 0.1, s * 0.38);
  c.lineTo(-s * 0.36, s * 0.38);
  c.closePath();
  c.fill();
  c.globalCompositeOperation = "destination-out";
  c.beginPath();
  c.arc(-s * 0.16, -s * 0.16, s * 0.06, 0, Math.PI * 2);
  c.fill();
  c.lineWidth = s * 0.07;
  c.beginPath();
  c.moveTo(-s * 0.16, s * 0.2);
  c.lineTo(-s * 0.02, s * 0.06);
  c.lineTo(s * 0.08, s * 0.14);
  c.lineTo(s * 0.24, -s * 0.06);
  c.stroke();
  c.globalCompositeOperation = "source-over";
};

const GLYPHS: Record<string, Draw> = {
  plane,
  ship,
  quake,
  fire,
  conflict,
  news,
  camera,
  diamond,
  anchor,
  shield,
  nuclear,
  eye,
  volcano,
  storm,
  aurora,
  alert,
  bolt,
  rocket,
  virus,
  ban,
  stop,
  jam,
  bubble,
  aqi,
  satellite,
  quote,
};

function drawIcon(glyph: Draw, color: string): ImageData | null {
  const ratio = 2;
  const px = SIZE * ratio;
  const canvas = document.createElement("canvas");
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  // Soft glow so points pop over the dark basemap.
  ctx.shadowColor = color;
  ctx.shadowBlur = SIZE * 0.18;
  ctx.save();
  glyph(ctx, SIZE);
  ctx.restore();
  return ctx.getImageData(0, 0, px, px);
}

export interface IconSpec {
  name: string;
  glyph: string;
  color: string;
}

/** Register every icon in `specs` with the map (idempotent per icon name). */
export function registerMapIcons(
  map: {
    hasImage(id: string): boolean;
    addImage(id: string, img: ImageData, opts?: { pixelRatio?: number }): void;
  },
  specs: IconSpec[],
): void {
  for (const spec of specs) {
    if (map.hasImage(spec.name)) continue;
    const glyph = GLYPHS[spec.glyph];
    if (!glyph) continue;
    const img = drawIcon(glyph, spec.color);
    if (img) map.addImage(spec.name, img, { pixelRatio: 2 });
  }
}
