type C = CanvasRenderingContext2D;
type Opts = Record<string, any>;

const TAU = Math.PI * 2;
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a || 1e-9), 0, 1);
const ease = (x: number): number => {
  const k = clamp(x, 0, 1);
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
};
const easeIn = (x: number): number => Math.pow(clamp(x, 0, 1), 3);
const easeOut = (x: number): number => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeBack = (x: number): number => {
  const k = clamp(x, 0, 1);
  return 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
};
const bounce = (x: number): number => {
  let k = clamp(x, 0, 1);
  const n = 7.5625;
  const d = 2.75;
  if (k < 1 / d) return n * k * k;
  if (k < 2 / d) return n * (k -= 1.5 / d) * k + 0.75;
  if (k < 2.5 / d) return n * (k -= 2.25 / d) * k + 0.9375;
  return n * (k -= 2.625 / d) * k + 0.984375;
};
const elastic = (x: number): number => {
  const k = clamp(x, 0, 1);
  if (k === 0 || k === 1) return k;
  return Math.pow(2, -10 * k) * Math.sin((k * 10 - 0.75) * (TAU / 3)) + 1;
};
const rand = (seed: number): number => {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const pulse = (t: number, speed = 1): number => 0.5 - 0.5 * Math.cos(t * speed * TAU);

function scenes(t: number, lengths: number[]): { i: number; k: number; start: number; end: number; local: number } {
  let start = 0;
  const list = Array.isArray(lengths) && lengths.length ? lengths : [1];
  for (let i = 0; i < list.length; i++) {
    const end = start + Math.max(0.001, num(list[i], 1));
    if (t < end || i === list.length - 1) return { i, k: seg(t, start, end), start, end, local: t - start };
    start = end;
  }
  return { i: 0, k: 0, start: 0, end: 1, local: t };
}

function fade(t: number, a: number, b: number, f = 0.4): number {
  return Math.min(seg(t, a, a + f), 1 - seg(t, b - f, b));
}

function along(points: number[][], k: number): { x: number; y: number; angle: number } {
  const pts = (Array.isArray(points) ? points : []).filter((p) => Array.isArray(p) && p.length >= 2);
  if (pts.length === 0) return { x: 0, y: 0, angle: 0 };
  if (pts.length === 1) return { x: pts[0][0], y: pts[0][1], angle: 0 };
  const lens: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    lens.push(l);
    total += l;
  }
  let d = clamp(k, 0, 1) * total;
  for (let i = 0; i < lens.length; i++) {
    if (d <= lens[i] || i === lens.length - 1) {
      const u = lens[i] ? clamp(d / lens[i], 0, 1) : 0;
      const a = pts[i];
      const b = pts[i + 1];
      return { x: lerp(a[0], b[0], u), y: lerp(a[1], b[1], u), angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    d -= lens[i];
  }
  const z = pts[pts.length - 1];
  return { x: z[0], y: z[1], angle: 0 };
}

const typewriter = (text: string, k: number): string => {
  const s = String(text ?? '');
  return s.slice(0, Math.round(clamp(k, 0, 1) * s.length));
};

function fmtNum(n: number, decimals = 0): string {
  const v = num(n, 0);
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function compact(n: number): string {
  const v = num(n, 0);
  const a = Math.abs(v);
  const f = (x: number, s: string) => `${x >= 100 ? Math.round(x) : Math.round(x * 10) / 10}${s}`;
  if (a >= 1e12) return (v < 0 ? '-' : '') + f(a / 1e12, 'T');
  if (a >= 1e9) return (v < 0 ? '-' : '') + f(a / 1e9, 'B');
  if (a >= 1e6) return (v < 0 ? '-' : '') + f(a / 1e6, 'M');
  if (a >= 1e3) return (v < 0 ? '-' : '') + f(a / 1e3, 'K');
  return String(Math.round(v));
}

function parseColor(c: string): [number, number, number, number] | null {
  const s = String(c ?? '').trim();
  let m = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join('');
    const v = parseInt(h.slice(0, 6), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0] || 0, p[1] || 0, p[2] || 0, p.length > 3 ? p[3] : 1];
  }
  return null;
}

const rgba = (r: number, g: number, b: number, a: number) => `rgba(${Math.round(clamp(r, 0, 255))},${Math.round(clamp(g, 0, 255))},${Math.round(clamp(b, 0, 255))},${clamp(a, 0, 1)})`;

function shade(color: string, amount: number): string {
  const c = parseColor(color);
  if (!c) return color;
  const k = clamp(num(amount, 0), -1, 1);
  const f = (v: number) => (k < 0 ? v * (1 + k) : v + (255 - v) * k);
  return rgba(f(c[0]), f(c[1]), f(c[2]), c[3]);
}

function mix(a: string, b: string, k: number): string {
  const x = parseColor(a);
  const y = parseColor(b);
  if (!x || !y) return k < 0.5 ? a : b;
  const u = clamp(num(k, 0), 0, 1);
  return rgba(lerp(x[0], y[0], u), lerp(x[1], y[1], u), lerp(x[2], y[2], u), lerp(x[3], y[3], u));
}

function alpha(color: string, a: number): string {
  const c = parseColor(color);
  return c ? rgba(c[0], c[1], c[2], c[3] * clamp(num(a, 1), 0, 1)) : color;
}

const hsl = (h: number, s = 70, l = 55, a = 1): string => `hsla(${num(h, 0)},${num(s, 70)}%,${num(l, 55)}%,${num(a, 1)})`;

function fillStroke(ctx: C, fill?: string, stroke?: string, lw?: number) {
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = num(lw, 4);
    ctx.stroke();
  }
}

function circle(ctx: C, x: number, y: number, r: number, fill?: string, stroke?: string, lw?: number) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0, num(r, 0)), 0, TAU);
  fillStroke(ctx, fill, stroke, lw);
}

function ellipse(ctx: C, x: number, y: number, rx: number, ry: number, fill?: string, angle = 0, stroke?: string, lw?: number) {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(0, num(rx, 0)), Math.max(0, num(ry, 0)), num(angle, 0), 0, TAU);
  fillStroke(ctx, fill, stroke, lw);
}

function rect(ctx: C, x: number, y: number, w: number, h: number, fill?: string, radius = 0, stroke?: string, lw?: number) {
  ctx.beginPath();
  const r = clamp(num(radius, 0), 0, Math.min(Math.abs(w), Math.abs(h)) / 2);
  if (r > 0) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
  fillStroke(ctx, fill, stroke, lw);
}

function line(ctx: C, x1: number, y1: number, x2: number, y2: number, color = '#ffffff', width = 4) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function arrow(ctx: C, x1: number, y1: number, x2: number, y2: number, color = '#ffffff', width = 6, k = 1) {
  const p = clamp(num(k, 1), 0, 1);
  const ex = lerp(x1, x2, p);
  const ey = lerp(y1, y2, p);
  line(ctx, x1, y1, ex, ey, color, width);
  if (p <= 0.02) return;
  const a = Math.atan2(ey - y1, ex - x1);
  const s = width * 3.2;
  ctx.beginPath();
  ctx.moveTo(ex + Math.cos(a) * s * 0.4, ey + Math.sin(a) * s * 0.4);
  ctx.lineTo(ex - Math.cos(a - 0.5) * s, ey - Math.sin(a - 0.5) * s);
  ctx.lineTo(ex - Math.cos(a + 0.5) * s, ey - Math.sin(a + 0.5) * s);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function polygon(ctx: C, points: number[][], fill?: string, stroke?: string, lw?: number) {
  const pts = (Array.isArray(points) ? points : []).filter((p) => Array.isArray(p) && p.length >= 2);
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  fillStroke(ctx, fill, stroke, lw);
}

function star(ctx: C, x: number, y: number, r: number, fill = '#ffd34d', points = 5, angle = 0) {
  const n = Math.max(3, Math.round(num(points, 5)));
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = angle - Math.PI / 2 + (i * Math.PI) / n;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function heart(ctx: C, x: number, y: number, size: number, fill = '#ff4d6d') {
  const s = num(size, 40) / 2;
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.9);
  ctx.bezierCurveTo(x - s * 1.6, y - s * 0.1, x - s * 0.7, y - s * 1.3, x, y - s * 0.45);
  ctx.bezierCurveTo(x + s * 0.7, y - s * 1.3, x + s * 1.6, y - s * 0.1, x, y + s * 0.9);
  ctx.fillStyle = fill;
  ctx.fill();
}

function at(ctx: C, x: number, y: number, angle: number, scale: number, fn: () => void) {
  ctx.save();
  ctx.translate(num(x, 0), num(y, 0));
  ctx.rotate(num(angle, 0));
  const s = num(scale, 1);
  ctx.scale(s, s);
  try {
    fn();
  } finally {
    ctx.restore();
  }
}

const FONT = "'Segoe UI Variable Display', 'Segoe UI', Inter, system-ui, Arial, sans-serif";
const FONTS: Record<string, string> = {
  display: FONT,
  clean: "'Segoe UI', Inter, system-ui, Arial, sans-serif",
  condensed: "Bahnschrift, 'Arial Narrow', 'Roboto Condensed', sans-serif",
  serif: "Georgia, Cambria, 'Times New Roman', serif",
  mono: "Consolas, 'Cascadia Mono', Menlo, monospace",
  meme: "Impact, 'Arial Black', sans-serif",
  hand: "'Segoe Print', 'Comic Sans MS', cursive",
};
const fontOf = (f: unknown): string => (typeof f === 'string' && f ? FONTS[f] ?? f : FONT);
const NOTES = new Set<string>();
export function kitNote(s: string) {
  if (NOTES.size < 12) NOTES.add(s);
}
export function takeNotes(): string[] {
  const a = [...NOTES];
  NOTES.clear();
  return a;
}

function text(ctx: C, str: unknown, x: number, y: number, o: Opts = {}): number {
  const size = num(o.size, 64);
  const weight = o.weight ?? 'bold';
  ctx.font = `${weight} ${size}px ${fontOf(o.font)}`;
  ctx.textAlign = o.align ?? 'center';
  ctx.textBaseline = o.baseline ?? 'middle';
  const lh = size * num(o.lineHeight, 1.2);
  const lines: string[] = [];
  const maxW = num(o.maxWidth, 0);
  for (const para of String(str ?? '').split('\n')) {
    if (!maxW) {
      lines.push(para);
      continue;
    }
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && ctx.measureText(next).width > maxW) {
        lines.push(cur);
        cur = w;
      } else cur = next;
    }
    lines.push(cur);
  }
  const top = y - ((lines.length - 1) * lh) / 2;
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  if (o.shadow) {
    ctx.shadowColor = typeof o.shadow === 'string' ? o.shadow : 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = size * 0.25;
    ctx.shadowOffsetY = size * 0.06;
  }
  lines.forEach((l, i) => {
    if (o.stroke) {
      ctx.lineJoin = 'round';
      ctx.strokeStyle = o.stroke;
      ctx.lineWidth = num(o.strokeWidth, size * 0.12);
      ctx.strokeText(l, x, top + i * lh);
    }
    ctx.fillStyle = o.color ?? '#ffffff';
    ctx.fillText(l, x, top + i * lh);
  });
  ctx.restore();
  return lines.length * lh;
}

function bubble(ctx: C, x: number, y: number, str: unknown, o: Opts = {}) {
  const size = num(o.size, 44);
  ctx.font = `${o.weight ?? 'bold'} ${size}px ${fontOf(o.font)}`;
  const maxW = num(o.maxWidth, size * 12);
  const words = String(str ?? '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(next).width > maxW) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  const lh = size * 1.25;
  const tw = Math.max(size * 2, ...lines.map((l) => ctx.measureText(l).width));
  const pad = size * 0.6;
  const w = tw + pad * 2;
  const h = lines.length * lh + pad * 1.4;
  const side = o.side === 'left' ? -1 : 1;
  const bx = x + side * size * 0.6 - (side < 0 ? w : 0);
  const by = y - size * 1.2 - h;
  const fill = o.fill ?? '#ffffff';
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  rect(ctx, bx, by, w, h, fill, size * 0.6);
  ctx.beginPath();
  const tx = side > 0 ? bx + size * 0.6 : bx + w - size * 0.6;
  ctx.moveTo(tx, by + h - 1);
  ctx.lineTo(x, y);
  ctx.lineTo(tx + side * size * 1.1, by + h - 1);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = o.color ?? '#111111';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, bx + w / 2, by + pad * 0.7 + lh * (i + 0.5)));
  ctx.restore();
}

function limb(ctx: C, x: number, y: number, a1: number, l1: number, a2: number, l2: number, width: number, color: string, end?: (x: number, y: number, a: number) => void) {
  const mx = x + Math.sin(a1) * l1;
  const my = y + Math.cos(a1) * l1;
  const ex = mx + Math.sin(a2) * l2;
  const ey = my + Math.cos(a2) * l2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(mx, my);
  ctx.lineTo(ex, ey);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  end?.(ex, ey, a2);
}

interface Pose {
  legF: [number, number];
  legB: [number, number];
  armF: [number, number];
  armB: [number, number];
  lift: number;
  lean: number;
  hip: number;
}

function poseOf(name: string, t: number): Pose {
  const p = t * TAU;
  switch (name) {
    case 'walk': {
      const s = Math.sin(p * 0.9);
      return { legF: [0.42 * s, 0.5 * Math.max(0, -Math.cos(p * 0.9))], legB: [-0.42 * s, 0.5 * Math.max(0, Math.cos(p * 0.9))], armF: [-0.45 * s, 0.25], armB: [0.45 * s, 0.25], lift: Math.abs(Math.sin(p * 0.9)) * 0.015, lean: 0.03, hip: 0 };
    }
    case 'run': {
      const s = Math.sin(p * 1.4);
      return { legF: [0.85 * s, 1.1 * Math.max(0, -Math.cos(p * 1.4)) + 0.2], legB: [-0.85 * s, 1.1 * Math.max(0, Math.cos(p * 1.4)) + 0.2], armF: [-0.9 * s, 1.4], armB: [0.9 * s, 1.4], lift: Math.abs(Math.sin(p * 1.4)) * 0.05, lean: 0.18, hip: 0 };
    }
    case 'wave':
      return { legF: [0.06, 0], legB: [-0.06, 0], armF: [Math.PI - 0.5, -0.5 + 0.45 * Math.sin(p * 1.6)], armB: [-0.12, 0.1], lift: 0, lean: 0, hip: 0 };
    case 'point':
      return { legF: [0.08, 0], legB: [-0.08, 0], armF: [Math.PI / 2 + 0.05, 0], armB: [-0.1, 0.15], lift: 0, lean: 0, hip: 0 };
    case 'cheer': {
      const b = Math.abs(Math.sin(p * 1.2));
      return { legF: [0.12, 0.2 * b], legB: [-0.12, 0.2 * b], armF: [Math.PI - 0.45, 0.1], armB: [-(Math.PI - 0.45), -0.1], lift: b * 0.06, lean: 0, hip: 0 };
    }
    case 'jump': {
      const j = Math.abs(Math.sin(p * 0.75));
      return { legF: [0.35 * (1 - j), 0.9 * (1 - j)], legB: [0.25 * (1 - j), 0.9 * (1 - j)], armF: [Math.PI * 0.85 * j, 0.2], armB: [-Math.PI * 0.85 * j, -0.2], lift: j * 0.3, lean: 0, hip: 0 };
    }
    case 'dance': {
      const s = Math.sin(p * 1.5);
      return { legF: [0.25 + 0.2 * s, 0.3 * Math.max(0, s)], legB: [-0.25 + 0.2 * s, 0.3 * Math.max(0, -s)], armF: [Math.PI * 0.75 + 0.5 * s, 0.6], armB: [-Math.PI * 0.4 + 0.6 * s, -0.6], lift: Math.abs(s) * 0.03, lean: 0.12 * s, hip: 0 };
    }
    case 'sit':
      return { legF: [Math.PI / 2, -Math.PI / 2], legB: [Math.PI / 2 - 0.1, -Math.PI / 2 + 0.1], armF: [0.6, 0.6], armB: [0.5, 0.6], lift: 0, lean: -0.05, hip: 0.24 };
    case 'think':
      return { legF: [0.06, 0], legB: [-0.06, 0], armF: [0.3, Math.PI - 0.3], armB: [0.1, 1.2], lift: 0, lean: 0, hip: 0 };
    default:
      return { legF: [0.06, 0], legB: [-0.06, 0], armF: [0.14 + 0.03 * Math.sin(p * 0.4), 0.12], armB: [-0.14, 0.12], lift: 0.004 * Math.sin(p * 0.4), lean: 0, hip: 0 };
  }
}

function person(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const S = Math.max(4, num(size, 300));
  const t = num(o.t, 0);
  const poseName = String(o.pose ?? 'stand');
  const pose = poseOf(poseName, t);
  const facing = num(o.facing, 1) < 0 ? -1 : num(o.facing, 1) === 0 ? 0 : 1;
  const dir = facing === 0 ? 1 : facing;
  const skin = o.skin ?? '#f1c27d';
  const shirt = o.shirt ?? '#ff6a14';
  const pants = o.pants ?? '#2f3b52';
  const hair = o.hair ?? '#3b2a20';
  const shoes = o.shoes ?? '#1d1d1d';
  const hairStyle = String(o.hairStyle ?? 'short');
  const mood = String(o.mood ?? 'happy');
  const lw = S * 0.075;
  const thigh = S * 0.235;
  const shin = S * 0.225;
  const upper = S * 0.17;
  const fore = S * 0.17;
  const r = S * 0.115;
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  ctx.translate(x, y - pose.lift * S);
  ctx.scale(dir, 1);
  const hipY = -S * 0.46 + pose.hip * S;
  const shoulderY = -S * 0.77 + pose.hip * S;
  const lean = pose.lean;
  const sx = Math.sin(lean) * (hipY - shoulderY);
  const foot = (fx: number, fy: number) => ellipse(ctx, fx + S * 0.03, fy + lw * 0.15, S * 0.06, S * 0.032, shoes);
  const hand = (hx: number, hy: number) => circle(ctx, hx, hy, lw * 0.62, skin);
  const legB = shade(pants, -0.22);
  const armBc = shade(shirt, -0.22);
  ellipse(ctx, 0, lw * 0.3 + pose.lift * S, S * 0.16, S * 0.025, 'rgba(0,0,0,0.25)');
  if (poseName === 'sit' && o.chair !== false) {
    const cc = typeof o.chair === 'string' ? o.chair : '#8d6e63';
    rect(ctx, -S * 0.16, hipY - S * 0.42, S * 0.05, S * 0.44, shade(cc, -0.15), S * 0.015);
    rect(ctx, -S * 0.16, hipY + S * 0.02, S * 0.36, S * 0.05, cc, S * 0.015);
    rect(ctx, -S * 0.14, hipY + S * 0.06, S * 0.04, -hipY - S * 0.06, shade(cc, -0.15));
    rect(ctx, S * 0.14, hipY + S * 0.06, S * 0.04, -hipY - S * 0.06, shade(cc, -0.15));
  }
  limb(ctx, -S * 0.02, hipY, pose.legB[0], thigh, pose.legB[0] - Math.abs(pose.legB[1]), shin, lw, legB, foot);
  limb(ctx, sx - S * 0.02, shoulderY + S * 0.03, pose.armB[0], upper, pose.armB[0] + pose.armB[1], fore, lw * 0.85, armBc, hand);
  ctx.beginPath();
  ctx.moveTo(sx - S * 0.1, shoulderY);
  ctx.lineTo(sx + S * 0.1, shoulderY);
  ctx.lineTo(S * 0.095, hipY + S * 0.03);
  ctx.lineTo(-S * 0.095, hipY + S * 0.03);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = S * 0.05;
  ctx.strokeStyle = shirt;
  ctx.stroke();
  ctx.fillStyle = shirt;
  ctx.fill();
  rect(ctx, -S * 0.1, hipY - S * 0.01, S * 0.2, S * 0.06, pants, S * 0.02);
  limb(ctx, S * 0.02, hipY, pose.legF[0], thigh, pose.legF[0] - Math.abs(pose.legF[1]), shin, lw, pants, foot);
  const hx = sx + Math.sin(lean) * S * 0.05;
  const hy = shoulderY - r * 1.05;
  rect(ctx, hx - S * 0.025, shoulderY - r * 0.35, S * 0.05, r * 0.5, skin, S * 0.01);
  if (hairStyle === 'long') {
    ctx.beginPath();
    ctx.moveTo(hx - r * 1.05, hy - r * 0.1);
    ctx.quadraticCurveTo(hx - r * 1.2, hy + r * 1.5, hx - r * 0.4, hy + r * 1.55);
    ctx.lineTo(hx + r * 0.6, hy + r * 1.55);
    ctx.quadraticCurveTo(hx + r * 1.15, hy + r * 1.2, hx + r * 1.05, hy - r * 0.1);
    ctx.closePath();
    ctx.fillStyle = hair;
    ctx.fill();
  }
  circle(ctx, hx, hy, r, skin);
  if (hairStyle !== 'bald' && hairStyle !== 'none') {
    ctx.beginPath();
    ctx.arc(hx, hy, r * 1.04, Math.PI * 0.98, Math.PI * 2.02);
    ctx.quadraticCurveTo(hx + r * 0.3, hy - r * 0.35, hx - r * 1.02, hy - r * 0.05);
    ctx.closePath();
    ctx.fillStyle = hair;
    ctx.fill();
    if (hairStyle === 'bun') circle(ctx, hx - r * 0.3, hy - r * 1.15, r * 0.42, hair);
  }
  if (o.hat) {
    rect(ctx, hx - r * 1.25, hy - r * 0.75, r * 2.5, r * 0.22, o.hat, r * 0.1);
    rect(ctx, hx - r * 0.8, hy - r * 1.55, r * 1.6, r * 0.9, o.hat, r * 0.2);
  }
  const look = facing === 0 ? 0 : r * 0.28;
  const blink = Math.sin(t * 2.3 + 1.7) > 0.985 ? 0.15 : 1;
  ellipse(ctx, hx + look - r * 0.34, hy - r * 0.08, r * 0.1, r * 0.14 * blink, '#1b1b1b');
  ellipse(ctx, hx + look + r * 0.3, hy - r * 0.08, r * 0.1, r * 0.14 * blink, '#1b1b1b');
  if (o.glasses) {
    ctx.lineWidth = r * 0.08;
    ctx.strokeStyle = typeof o.glasses === 'string' ? o.glasses : '#222222';
    circle(ctx, hx + look - r * 0.34, hy - r * 0.08, r * 0.24, undefined, ctx.strokeStyle as string, r * 0.08);
    circle(ctx, hx + look + r * 0.3, hy - r * 0.08, r * 0.24, undefined, ctx.strokeStyle as string, r * 0.08);
  }
  const mx = hx + look * 0.8;
  const my = hy + r * 0.42;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#7a2e2e';
  ctx.lineWidth = r * 0.1;
  const talk = o.talking ? Math.abs(Math.sin(t * 11)) : 0;
  if (talk > 0.05 || mood === 'surprised') {
    ellipse(ctx, mx, my, r * 0.2, r * (mood === 'surprised' ? 0.22 : 0.05 + 0.17 * talk), '#7a2e2e');
  } else {
    ctx.beginPath();
    if (mood === 'sad') ctx.arc(mx, my + r * 0.25, r * 0.3, Math.PI * 1.2, Math.PI * 1.8);
    else if (mood === 'neutral' || mood === 'serious') {
      ctx.moveTo(mx - r * 0.22, my);
      ctx.lineTo(mx + r * 0.22, my);
    } else ctx.arc(mx, my - r * 0.18, r * 0.34, Math.PI * 0.2, Math.PI * 0.8);
    ctx.stroke();
  }
  if (mood === 'happy' || mood === 'excited') {
    circle(ctx, hx + look - r * 0.62, hy + r * 0.25, r * 0.12, 'rgba(255,120,120,0.35)');
    circle(ctx, hx + look + r * 0.58, hy + r * 0.25, r * 0.12, 'rgba(255,120,120,0.35)');
  }
  limb(ctx, sx + S * 0.02, shoulderY + S * 0.03, pose.armF[0], upper, pose.armF[0] + pose.armF[1], fore, lw * 0.85, shirt, (ex, ey) => {
    hand(ex, ey);
    if (o.holding) {
      ctx.save();
      ctx.scale(dir, 1);
      text(ctx, o.holding, ex * dir, ey - S * 0.06, { size: S * 0.12, weight: 'normal' });
      ctx.restore();
    }
  });
  ctx.restore();
}

function crowd(ctx: C, x: number, y: number, width: number, size: number, count: number, t: number, o: Opts = {}) {
  const n = clamp(Math.round(num(count, 5)), 1, 40);
  const shirts = ['#ff6a14', '#3a86ff', '#2ec4b6', '#e63946', '#8338ec', '#ffbe0b', '#06d6a0'];
  const skins = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac'];
  const hairs = ['#3b2a20', '#111111', '#a0522d', '#d4a017', '#5a3825'];
  for (let i = 0; i < n; i++) {
    const px = x + (n === 1 ? 0 : (i / (n - 1) - 0.5) * width);
    const sz = size * (0.9 + rand(i * 7.1) * 0.2);
    person(ctx, px, y, sz, {
      pose: o.pose ?? (rand(i * 3.3) > 0.5 ? 'cheer' : 'stand'),
      t: t + rand(i * 1.9) * 3,
      facing: o.facing ?? 0,
      shirt: shirts[Math.floor(rand(i * 5.7) * shirts.length)],
      skin: skins[Math.floor(rand(i * 9.1) * skins.length)],
      hair: hairs[Math.floor(rand(i * 2.3) * hairs.length)],
      hairStyle: rand(i * 4.4) > 0.6 ? 'long' : 'short',
      mood: o.mood ?? 'happy',
    });
  }
}

function bird(ctx: C, x: number, y: number, size: number, t: number, color = '#222222', facing = 1) {
  const s = num(size, 40);
  const flap = Math.sin(num(t, 0) * 14);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(facing < 0 ? -1 : 1, 1);
  ellipse(ctx, 0, 0, s * 0.42, s * 0.2, color);
  circle(ctx, s * 0.36, -s * 0.1, s * 0.15, color);
  polygon(ctx, [[s * 0.48, -s * 0.12], [s * 0.66, -s * 0.06], [s * 0.48, -s * 0.02]], '#f4a000');
  ctx.beginPath();
  ctx.moveTo(-s * 0.1, -s * 0.05);
  ctx.quadraticCurveTo(-s * 0.05, -s * 0.05 - s * 0.6 * flap, s * 0.18, -s * 0.05);
  ctx.closePath();
  ctx.fillStyle = shade(color, 0.15);
  ctx.fill();
  polygon(ctx, [[-s * 0.38, 0], [-s * 0.62, -s * 0.14], [-s * 0.6, s * 0.1]], color);
  ctx.restore();
}

function fish(ctx: C, x: number, y: number, size: number, t: number, color = '#ff9f1c', facing = 1) {
  const s = num(size, 60);
  const wig = Math.sin(num(t, 0) * 8) * 0.35;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(facing < 0 ? -1 : 1, 1);
  ctx.save();
  ctx.translate(-s * 0.4, 0);
  ctx.rotate(wig);
  polygon(ctx, [[0, 0], [-s * 0.35, -s * 0.25], [-s * 0.35, s * 0.25]], shade(color, -0.15));
  ctx.restore();
  ellipse(ctx, 0, 0, s * 0.5, s * 0.28, color);
  circle(ctx, s * 0.25, -s * 0.06, s * 0.06, '#ffffff');
  circle(ctx, s * 0.27, -s * 0.06, s * 0.03, '#111111');
  ctx.restore();
}

function sky(ctx: C, W: number, H: number, top = '#1e3c72', bottom = '#2a5298') {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function ground(ctx: C, W: number, H: number, y: number, color = '#3a7d44') {
  ctx.fillStyle = color;
  ctx.fillRect(0, y, W, H - y);
  ctx.fillStyle = shade(color, 0.12);
  ctx.fillRect(0, y, W, Math.max(2, (H - y) * 0.04));
}

function hills(ctx: C, W: number, H: number, y: number, color = '#4caf50', seed = 1, amp = 0.06) {
  ctx.beginPath();
  ctx.moveTo(0, H);
  const a = H * num(amp, 0.06);
  for (let i = 0; i <= 48; i++) {
    const px = (i / 48) * W;
    const py = y - a * (0.6 * Math.sin(i * 0.25 + seed * 3.1) + 0.4 * Math.sin(i * 0.61 + seed * 1.7));
    ctx.lineTo(px, py);
  }
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function mountains(ctx: C, W: number, H: number, y: number, color = '#5b6b8c', seed = 1, snow = true) {
  const n = 6;
  for (let i = -1; i <= n; i++) {
    const cx = ((i + 0.5 + (rand(seed * 10 + i) - 0.5) * 0.6) / n) * W;
    const hh = H * (0.18 + rand(seed * 20 + i) * 0.2);
    const ww = W * (0.16 + rand(seed * 30 + i) * 0.12);
    polygon(ctx, [[cx - ww, y], [cx, y - hh], [cx + ww, y]], i % 2 ? color : shade(color, -0.1));
    if (snow) polygon(ctx, [[cx - ww * 0.22, y - hh * 0.78], [cx, y - hh], [cx + ww * 0.22, y - hh * 0.78], [cx + ww * 0.08, y - hh * 0.72], [cx - ww * 0.06, y - hh * 0.8]], '#f4f7fb');
  }
}

function sun(ctx: C, x: number, y: number, r: number, t = 0, color = '#ffd34d') {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(num(t, 0) * 0.3);
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.12;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const l = r * (1.35 + 0.12 * Math.sin(num(t, 0) * 3 + i));
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 1.15, Math.sin(a) * r * 1.15);
    ctx.lineTo(Math.cos(a) * l, Math.sin(a) * l);
    ctx.stroke();
  }
  ctx.restore();
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = r * 0.8;
  circle(ctx, x, y, r, color);
  ctx.restore();
}

function moon(ctx: C, x: number, y: number, r: number, color = '#f4f1de') {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = r * 0.6;
  circle(ctx, x, y, r, color);
  ctx.restore();
  circle(ctx, x - r * 0.3, y - r * 0.2, r * 0.18, shade(color, -0.08));
  circle(ctx, x + r * 0.25, y + r * 0.3, r * 0.12, shade(color, -0.08));
}

function cloud(ctx: C, x: number, y: number, size: number, color = '#ffffff') {
  const s = num(size, 120);
  ctx.beginPath();
  ctx.arc(x - s * 0.35, y, s * 0.28, 0, TAU);
  ctx.arc(x, y - s * 0.15, s * 0.38, 0, TAU);
  ctx.arc(x + s * 0.38, y, s * 0.3, 0, TAU);
  ctx.rect(x - s * 0.35, y, s * 0.73, s * 0.28);
  ctx.fillStyle = color;
  ctx.fill();
}

function tree(ctx: C, x: number, y: number, size: number, t = 0, o: Opts = {}) {
  const s = num(size, 200);
  const sway = Math.sin(num(t, 0) * 1.3 + x * 0.01) * 0.04;
  rect(ctx, x - s * 0.06, y - s * 0.45, s * 0.12, s * 0.45, o.trunk ?? '#7a4a2a', s * 0.03);
  ctx.save();
  ctx.translate(x, y - s * 0.45);
  ctx.rotate(sway);
  const leaf = o.leaves ?? '#2e8b57';
  if (o.kind === 'pine') {
    for (let i = 0; i < 3; i++) polygon(ctx, [[-s * (0.42 - i * 0.1), -s * i * 0.2], [0, -s * (0.35 + i * 0.2)], [s * (0.42 - i * 0.1), -s * i * 0.2]], i % 2 ? shade(leaf, -0.1) : leaf);
  } else {
    circle(ctx, -s * 0.18, -s * 0.12, s * 0.24, shade(leaf, -0.1));
    circle(ctx, s * 0.18, -s * 0.12, s * 0.24, shade(leaf, -0.05));
    circle(ctx, 0, -s * 0.32, s * 0.3, leaf);
  }
  ctx.restore();
}

function house(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = num(size, 260);
  const wall = o.wall ?? '#f2e8cf';
  rect(ctx, x - s * 0.5, y - s * 0.6, s, s * 0.6, wall);
  polygon(ctx, [[x - s * 0.62, y - s * 0.58], [x, y - s * 1.0], [x + s * 0.62, y - s * 0.58]], o.roof ?? '#bc4749');
  rect(ctx, x - s * 0.1, y - s * 0.32, s * 0.2, s * 0.32, o.door ?? '#6a4c93', s * 0.02);
  const win = o.light ? '#ffe28a' : '#9ad1f5';
  rect(ctx, x - s * 0.4, y - s * 0.48, s * 0.2, s * 0.16, win, s * 0.02);
  rect(ctx, x + s * 0.2, y - s * 0.48, s * 0.2, s * 0.16, win, s * 0.02);
}

function city(ctx: C, W: number, H: number, groundY: number, t = 0, seed = 1, o: Opts = {}) {
  const color = o.color ?? '#1b1f3b';
  let px = -W * 0.02;
  let i = 0;
  while (px < W && i < 80) {
    const bw = W * (0.05 + rand(seed * 11 + i) * 0.07);
    const bh = H * (0.15 + rand(seed * 13 + i) * 0.35);
    const top = groundY - bh;
    ctx.fillStyle = i % 2 ? color : shade(color, 0.08);
    ctx.fillRect(px, top, bw, bh);
    const cols = Math.max(1, Math.floor(bw / (W * 0.018)));
    const rows = Math.max(1, Math.floor(bh / (H * 0.035)));
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const lit = rand(seed * 101 + i * 37 + c * 7 + r * 3 + Math.floor(num(t, 0) * 0.5) * (rand(i + c + r) > 0.9 ? 1 : 0)) > 0.55;
        if (!lit) continue;
        ctx.fillStyle = o.windows ?? 'rgba(255,214,102,0.85)';
        ctx.fillRect(px + (c + 0.25) * (bw / cols), top + (r + 0.3) * (bh / rows), (bw / cols) * 0.5, (bh / rows) * 0.4);
      }
    }
    px += bw + W * 0.004;
    i++;
  }
}

function starfield(ctx: C, W: number, H: number, t = 0, count = 150, seed = 1) {
  const n = clamp(Math.round(num(count, 150)), 1, 1500);
  for (let i = 0; i < n; i++) {
    const tw = 0.5 + 0.5 * Math.sin(num(t, 0) * (1 + rand(seed + i * 3.1) * 3) + i);
    ctx.globalAlpha = 0.3 + 0.7 * tw;
    ctx.fillStyle = '#ffffff';
    const r = (0.5 + rand(seed + i * 5.3) * 1.6) * (H / 1080);
    ctx.fillRect(rand(seed + i * 1.7) * W, rand(seed + i * 2.9) * H, r * 2, r * 2);
  }
  ctx.globalAlpha = 1;
}

function car(ctx: C, x: number, y: number, size: number, color = '#e63946', t = 0, facing = 1) {
  const s = num(size, 260);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(facing < 0 ? -1 : 1, 1);
  rect(ctx, -s * 0.5, -s * 0.32, s, s * 0.2, color, s * 0.06);
  ctx.beginPath();
  ctx.moveTo(-s * 0.28, -s * 0.3);
  ctx.lineTo(-s * 0.16, -s * 0.5);
  ctx.lineTo(s * 0.16, -s * 0.5);
  ctx.lineTo(s * 0.32, -s * 0.3);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  polygon(ctx, [[-s * 0.2, -s * 0.31], [-s * 0.12, -s * 0.46], [-s * 0.01, -s * 0.46], [-s * 0.01, -s * 0.31]], '#bde0fe');
  polygon(ctx, [[s * 0.03, -s * 0.31], [s * 0.03, -s * 0.46], [s * 0.14, -s * 0.46], [s * 0.26, -s * 0.31]], '#bde0fe');
  rect(ctx, s * 0.44, -s * 0.27, s * 0.06, s * 0.05, '#ffe066', s * 0.01);
  for (const wx of [-s * 0.3, s * 0.3]) {
    circle(ctx, wx, -s * 0.1, s * 0.11, '#1d1d1d');
    circle(ctx, wx, -s * 0.1, s * 0.05, '#bbbbbb');
    const a = num(t, 0) * 12;
    line(ctx, wx, -s * 0.1, wx + Math.cos(a) * s * 0.05, -s * 0.1 + Math.sin(a) * s * 0.05, '#555555', s * 0.015);
  }
  ctx.restore();
}

function rocket(ctx: C, x: number, y: number, size: number, t = 0, angle = 0, flame = true) {
  const s = num(size, 200);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(num(angle, 0));
  if (flame) {
    const f = 0.8 + 0.25 * Math.sin(num(t, 0) * 40);
    polygon(ctx, [[-s * 0.1, s * 0.38], [0, s * (0.38 + 0.45 * f)], [s * 0.1, s * 0.38]], '#ff9f1c');
    polygon(ctx, [[-s * 0.05, s * 0.38], [0, s * (0.38 + 0.25 * f)], [s * 0.05, s * 0.38]], '#ffe066');
  }
  polygon(ctx, [[-s * 0.13, s * 0.2], [-s * 0.27, s * 0.4], [-s * 0.13, s * 0.38]], '#e63946');
  polygon(ctx, [[s * 0.13, s * 0.2], [s * 0.27, s * 0.4], [s * 0.13, s * 0.38]], '#e63946');
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.5);
  ctx.quadraticCurveTo(s * 0.2, -s * 0.2, s * 0.13, s * 0.38);
  ctx.lineTo(-s * 0.13, s * 0.38);
  ctx.quadraticCurveTo(-s * 0.2, -s * 0.2, 0, -s * 0.5);
  ctx.fillStyle = '#f1f1f1';
  ctx.fill();
  circle(ctx, 0, -s * 0.08, s * 0.07, '#3a86ff', '#9aa5b1', s * 0.02);
  ctx.restore();
}

function planet(ctx: C, x: number, y: number, r: number, color = '#3a86ff', ring = false) {
  if (ring) ellipse(ctx, x, y, r * 1.9, r * 0.45, undefined, -0.3, shade(color, 0.35), r * 0.12);
  const g = ctx.createRadialGradient(x - r * 0.4, y - r * 0.4, r * 0.1, x, y, r);
  g.addColorStop(0, shade(color, 0.35));
  g.addColorStop(1, shade(color, -0.35));
  circle(ctx, x, y, r, g as unknown as string);
  if (ring) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - r * 2, y, r * 4, r * 2);
    ctx.clip();
    ellipse(ctx, x, y, r * 1.9, r * 0.45, undefined, -0.3, shade(color, 0.35), r * 0.12);
    ctx.restore();
  }
}

function burst(ctx: C, x: number, y: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 0), 0, 1);
  if (p <= 0 || p >= 1) return;
  const n = clamp(Math.round(num(o.count, 60)), 1, 400);
  const R = num(o.radius, 300);
  const seed = num(o.seed, 1);
  const g = num(o.gravity, R * 0.35);
  const size = num(o.size, R * 0.022 + 3);
  const e = easeOut(p);
  const e0 = easeOut(Math.max(0, p - 0.08));
  for (let i = 0; i < n; i++) {
    const a = rand(seed * 17 + i) * TAU;
    const sp = 0.55 + rand(seed * 29 + i) * 0.45;
    const px = x + Math.cos(a) * R * sp * e;
    const py = y + Math.sin(a) * R * sp * e + g * p * p;
    const qx = x + Math.cos(a) * R * sp * e0;
    const qy = y + Math.sin(a) * R * sp * e0 + g * Math.max(0, p - 0.08) ** 2;
    const col = Array.isArray(o.colors) ? o.colors[i % o.colors.length] : o.color ?? hsl(rand(seed * 7 + i) * 360, 90, 65);
    ctx.globalAlpha = (1 - p) * (0.6 + 0.4 * rand(i + seed));
    if (o.trails !== false) line(ctx, qx, qy, px, py, col, size * 0.7);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(px, py, size * (1 - p * 0.5), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function fireworks(ctx: C, x: number, y: number, t: number, start: number, o: Opts = {}) {
  const rise = num(o.rise, 0.9);
  const life = num(o.life, 1.8);
  const local = num(t, 0) - num(start, 0);
  if (local < 0 || local > rise + life) return;
  const fromY = num(o.fromY, y + (o.H ?? ctx.canvas.height) * 0.6);
  const color = o.color ?? hsl(rand(num(o.seed, 1) * 3.7) * 360, 95, 62);
  if (local < rise) {
    const k = easeOut(local / rise);
    const py = lerp(fromY, y, k);
    circle(ctx, x, py, 4 + (o.size ?? 0), '#fff6d5');
    ctx.globalAlpha = 0.5;
    line(ctx, x, py, x, py + 60, color, 3);
    ctx.globalAlpha = 1;
    return;
  }
  const k = (local - rise) / life;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  if (k < 0.15) circle(ctx, x, y, num(o.radius, 260) * 0.25 * (1 - k / 0.15), 'rgba(255,255,255,0.5)');
  burst(ctx, x, y, k, { count: o.count ?? 90, radius: o.radius ?? 260, color, seed: o.seed ?? 1, gravity: o.gravity });
  ctx.restore();
}

function confetti(ctx: C, W: number, H: number, t: number, start = 0, count = 120, seed = 1) {
  const local = num(t, 0) - num(start, 0);
  if (local < 0) return;
  const n = clamp(Math.round(num(count, 120)), 1, 600);
  const colors = ['#ff6a14', '#ffd34d', '#3a86ff', '#2ec4b6', '#e63946', '#8338ec', '#ffffff'];
  for (let i = 0; i < n; i++) {
    const speed = H * (0.18 + rand(seed + i * 1.3) * 0.25);
    const py = -H * 0.05 - rand(seed + i * 2.1) * H * 0.6 + local * speed;
    if (py > H * 1.05) continue;
    const px = rand(seed + i * 3.7) * W + Math.sin(local * 2 + i) * W * 0.02;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(local * (2 + rand(i) * 4) + i);
    ctx.fillStyle = colors[i % colors.length];
    const s = H * 0.012;
    ctx.fillRect(-s, -s * 0.5 * Math.abs(Math.cos(local * 5 + i)), s * 2, s);
    ctx.restore();
  }
}

function rain(ctx: C, W: number, H: number, t: number, count = 200, color = 'rgba(180,200,255,0.55)') {
  const n = clamp(Math.round(num(count, 200)), 1, 1200);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, H / 900);
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const sp = H * (1.6 + rand(i * 2.3) * 0.8);
    const py = ((rand(i * 1.1) * H + num(t, 0) * sp) % (H * 1.1)) - H * 0.05;
    const px = rand(i * 3.7) * W - (py / H) * W * 0.05;
    ctx.moveTo(px, py);
    ctx.lineTo(px - W * 0.004, py + H * 0.03);
  }
  ctx.stroke();
}

function snow(ctx: C, W: number, H: number, t: number, count = 160, color = '#ffffff') {
  const n = clamp(Math.round(num(count, 160)), 1, 1200);
  ctx.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const sp = H * (0.05 + rand(i * 2.3) * 0.1);
    const py = ((rand(i * 1.1) * H + num(t, 0) * sp) % (H * 1.05)) - H * 0.02;
    const px = rand(i * 3.7) * W + Math.sin(num(t, 0) + i) * W * 0.01;
    ctx.globalAlpha = 0.5 + rand(i) * 0.5;
    ctx.beginPath();
    ctx.arc(px, py, (1 + rand(i * 5.1) * 3) * (H / 1080), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function sparkle(ctx: C, x: number, y: number, size: number, t = 0, color = '#fff6d5') {
  const k = pulse(num(t, 0), 1.3);
  const s = num(size, 30) * (0.5 + 0.5 * k);
  ctx.save();
  ctx.globalAlpha *= 0.4 + 0.6 * k;
  star(ctx, x, y, s, color, 4, num(t, 0) * 0.8);
  ctx.restore();
}

function vignette(ctx: C, W: number, H: number, amount = 0.5) {
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${clamp(num(amount, 0.5), 0, 1)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

const PALETTE = ['#ff6a14', '#3a86ff', '#2ec4b6', '#ffbe0b', '#e63946', '#8338ec', '#06d6a0', '#fb5607'];

function barChart(ctx: C, o: Opts = {}) {
  const data: { label?: string; value?: number; color?: string }[] = Array.isArray(o.data) ? o.data : [];
  if (!data.length) return;
  const x = num(o.x, 0);
  const y = num(o.y, 0);
  const w = num(o.w, ctx.canvas.width);
  const h = num(o.h, ctx.canvas.height);
  const k = clamp(num(o.k, 1), 0, 1);
  const max = num(o.max, Math.max(...data.map((d) => num(d.value, 0)), 1e-9));
  const font = num(o.font, Math.min(w, h) * (o.horizontal === false ? 0.065 : 0.075));
  const fmt = typeof o.format === 'function' ? o.format : (v: number) => (Math.abs(max) >= 10000 ? compact(v) : fmtNum(v, max < 10 ? 1 : 0));
  const n = data.length;
  const stagger = 0.5 / n;
  const labelColor = o.labelColor ?? '#ffffff';
  const horizontal = o.horizontal !== false;
  data.forEach((d, i) => {
    const kk = easeOut(seg(k, i * stagger, i * stagger + 0.5));
    const v = num(d.value, 0) * kk;
    const color = d.color ?? PALETTE[i % PALETTE.length];
    if (horizontal) {
      const rowH = h / n;
      const by = y + i * rowH + rowH * 0.15;
      const bh = rowH * 0.7;
      const labelW = w * num(o.labelWidth, 0.28);
      const bw = (w - labelW - font * 4) * (v / max);
      text(ctx, d.label ?? '', x + labelW - font * 0.4, by + bh / 2, { size: font, color: labelColor, align: 'right', alpha: Math.min(1, kk * 3) });
      rect(ctx, x + labelW, by, Math.max(0, bw), bh, color, bh * 0.18);
      if (kk > 0) text(ctx, fmt(v), x + labelW + Math.max(0, bw) + font * 0.4, by + bh / 2, { size: font, color: labelColor, align: 'left' });
    } else {
      const colW = w / n;
      const bw = colW * 0.6;
      const bx = x + i * colW + colW * 0.2;
      const base = y + h - font * 1.8;
      const bh = (h - font * 4.5) * (v / max);
      rect(ctx, bx, base - bh, bw, bh, color, bw * 0.12);
      text(ctx, d.label ?? '', bx + bw / 2, base + font * 0.95, { size: font * 0.85, color: labelColor, maxWidth: colW * 0.95, alpha: Math.min(1, kk * 3) });
      if (kk > 0) text(ctx, fmt(v), bx + bw / 2, base - bh - font * 0.8, { size: font, color: labelColor });
    }
  });
}

function pieChart(ctx: C, o: Opts = {}) {
  const data: { label?: string; value?: number; color?: string }[] = Array.isArray(o.data) ? o.data : [];
  const total = data.reduce((s, d) => s + Math.max(0, num(d.value, 0)), 0);
  if (!total) return;
  const x = num(o.x, ctx.canvas.width / 2);
  const y = num(o.y, ctx.canvas.height / 2);
  const r = num(o.r, Math.min(ctx.canvas.width, ctx.canvas.height) * 0.3);
  const k = easeOut(clamp(num(o.k, 1), 0, 1));
  let a = -Math.PI / 2;
  data.forEach((d, i) => {
    const span = (Math.max(0, num(d.value, 0)) / total) * TAU * k;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, r, a, a + span);
    ctx.closePath();
    ctx.fillStyle = d.color ?? PALETTE[i % PALETTE.length];
    ctx.fill();
    if (k > 0.95 && d.label) {
      const mid = a + span / 2;
      text(ctx, `${d.label} ${Math.round((num(d.value, 0) / total) * 100)}%`, x + Math.cos(mid) * r * 1.3, y + Math.sin(mid) * r * 1.3, { size: r * 0.12, color: o.labelColor ?? '#ffffff' });
    }
    a += span;
  });
  if (o.donut) circle(ctx, x, y, r * 0.55, o.hole ?? '#101010');
}

function lineChart(ctx: C, o: Opts = {}) {
  const vals: number[] = (Array.isArray(o.values) ? o.values : []).map((v: unknown) => num(v, 0));
  if (vals.length < 2) return;
  const x = num(o.x, 0);
  const y = num(o.y, 0);
  const w = num(o.w, ctx.canvas.width);
  const h = num(o.h, ctx.canvas.height);
  const k = clamp(num(o.k, 1), 0, 1);
  const lo = num(o.min, Math.min(...vals));
  const hi = num(o.max, Math.max(...vals));
  const span = hi - lo || 1;
  const pts = vals.map((v, i) => [x + (i / (vals.length - 1)) * w, y + h - ((v - lo) / span) * h]);
  ctx.strokeStyle = o.axis ?? 'rgba(255,255,255,0.25)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x + w, y + h);
  ctx.stroke();
  const end = along(pts, k);
  const upto = pts.filter((p) => p[0] <= end.x);
  ctx.beginPath();
  upto.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.lineTo(end.x, end.y);
  ctx.strokeStyle = o.color ?? '#ff6a14';
  ctx.lineWidth = num(o.width, Math.max(3, h * 0.012));
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  circle(ctx, end.x, end.y, num(o.width, Math.max(3, h * 0.012)) * 1.6, o.color ?? '#ff6a14');
}

function progressBar(ctx: C, x: number, y: number, w: number, h: number, k: number, color = '#ff6a14', track = 'rgba(255,255,255,0.15)') {
  rect(ctx, x, y, w, h, track, h / 2);
  rect(ctx, x, y, w * clamp(num(k, 0), 0, 1), h, color, h / 2);
}

type Uni = number | number[];
interface ShaderOpts { uniforms?: Record<string, Uni>; scale?: number; alpha?: number; blend?: string }
let glCanvas: HTMLCanvasElement | null = null;
let gl: WebGL2RenderingContext | null = null;
const programs = new Map<string, WebGLProgram>();

function shader(ctx: C, W: number, H: number, t: number, glsl: string, o: ShaderOpts = {}) {
  if (!gl) {
    glCanvas = document.createElement('canvas');
    gl = glCanvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false });
    if (!gl) throw new Error('shader() is not available on this PC, draw this scene with the canvas instead');
  }
  const g = gl;
  const cv = glCanvas as HTMLCanvasElement;
  const s = clamp(Number(o.scale) || 1, 0.1, 1);
  const w = Math.max(2, Math.round(W * s));
  const hh = Math.max(2, Math.round(H * s));
  if (cv.width !== w || cv.height !== hh) {
    cv.width = w;
    cv.height = hh;
  }
  const uni = Object.entries(o.uniforms ?? {}).filter(([k]) => !new RegExp(`uniform\\s+\\w+\\s+${k}\\b`).test(glsl));
  const size = (v: Uni) => (Array.isArray(v) ? clamp(v.length, 2, 4) : 1);
  const body = glsl.replace(/^\s*#version.*$/gm, '').replace(/^\s*precision .*$/gm, '').replace(/uniform\s+\w+\s+(iTime|iResolution)\s*;/g, '');
  const src = `#version 300 es\nprecision highp float;\nuniform float iTime;\nuniform vec3 iResolution;\nout vec4 lmxOut;\n${uni.map(([k, v]) => `uniform ${size(v) === 1 ? 'float' : `vec${size(v)}`} ${k};`).join('\n')}\n#line 1\n${body}\nvoid main() { vec4 c = vec4(0.0, 0.0, 0.0, 1.0); mainImage(c, gl_FragCoord.xy); lmxOut = vec4(c.rgb, 1.0); }`;
  let p = programs.get(src);
  if (!p) {
    const make = (type: number, code: string) => {
      const sh = g.createShader(type) as WebGLShader;
      g.shaderSource(sh, code);
      g.compileShader(sh);
      if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw new Error(`shader() did not compile: ${(g.getShaderInfoLog(sh) ?? '').trim().slice(0, 500)}`);
      return sh;
    };
    p = g.createProgram() as WebGLProgram;
    g.attachShader(p, make(g.VERTEX_SHADER, '#version 300 es\nvoid main() { vec2 q = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0); }'));
    g.attachShader(p, make(g.FRAGMENT_SHADER, src));
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(`shader() did not link: ${(g.getProgramInfoLog(p) ?? '').trim().slice(0, 400)}`);
    programs.set(src, p);
  }
  g.viewport(0, 0, w, hh);
  g.useProgram(p);
  g.uniform1f(g.getUniformLocation(p, 'iTime'), t);
  g.uniform3f(g.getUniformLocation(p, 'iResolution'), w, hh, 1);
  for (const [k, v] of Object.entries(o.uniforms ?? {})) {
    const at = g.getUniformLocation(p, k);
    if (!at) continue;
    if (!Array.isArray(v)) g.uniform1f(at, Number(v) || 0);
    else if (v.length <= 2) g.uniform2fv(at, v.slice(0, 2));
    else if (v.length === 3) g.uniform3fv(at, v);
    else g.uniform4fv(at, v.slice(0, 4));
  }
  g.drawArrays(g.TRIANGLES, 0, 3);
  ctx.save();
  ctx.globalAlpha *= clamp(o.alpha ?? 1, 0, 1);
  if (o.blend) ctx.globalCompositeOperation = o.blend as GlobalCompositeOperation;
  ctx.drawImage(cv, 0, 0, W, H);
  ctx.restore();
}

function noise(x: number, y = 0, z = 0): number {
  const hash = (a: number, b: number, c: number) => {
    let n = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1103515245);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const f = (v: number) => v * v * (3 - 2 * v);
  const [u, v, w] = [f(x - ix), f(y - iy), f(z - iz)];
  const m = (a: number, b: number, k: number) => a + (b - a) * k;
  const plane = (c: number) => m(m(hash(ix, iy, c), hash(ix + 1, iy, c), u), m(hash(ix, iy + 1, c), hash(ix + 1, iy + 1, c), u), v);
  return m(plane(iz), plane(iz + 1), w);
}

const EASES: Record<string, (x: number) => number> = { linear: (x) => clamp(x, 0, 1), ease, inOut: ease, in: easeIn, out: easeOut, back: easeBack, bounce, elastic };
const pickEase = (e: unknown): ((x: number) => number) => (typeof e === 'function' ? (e as (x: number) => number) : EASES[String(e)] ?? ease);

function key(t: number, frames: unknown, easing?: unknown): any {
  const list = (Array.isArray(frames) ? frames : []).filter((f) => Array.isArray(f) && f.length >= 2) as [number, unknown, unknown?][];
  if (!list.length) return 0;
  if (t <= num(list[0][0], 0)) return list[0][1];
  for (let i = 1; i < list.length; i++) {
    const [t1, v1, e1] = list[i];
    const [t0, v0] = list[i - 1];
    if (t <= num(t1, 0)) {
      const e = pickEase(e1 ?? easing)(seg(t, num(t0, 0), num(t1, 0)));
      if (Array.isArray(v0) && Array.isArray(v1)) return v0.map((a, j) => lerp(num(a, 0), num(v1[j], num(a, 0)), e));
      if (typeof v0 === 'string' && typeof v1 === 'string') return mix(v0, v1, e);
      return lerp(num(v0, 0), num(v1, 0), e);
    }
  }
  return list[list.length - 1][1];
}

function camera(ctx: C, W: number, H: number, o: Opts = {}, fn?: () => void) {
  const depth = num(o.depth, 1);
  const z = Math.max(0.01, 1 + (num(o.zoom, 1) - 1) * depth);
  const x = W / 2 + (num(o.x, W / 2) - W / 2) * depth;
  const y = H / 2 + (num(o.y, H / 2) - H / 2) * depth;
  const sh = num(o.shake, 0) * depth;
  const tt = num(o.t, 0);
  const m = Math.min(W, H) * 0.02;
  const sx = sh ? (noise(tt * 6.1, 1.3) - 0.5) * 2 * sh * m : 0;
  const sy = sh ? (noise(tt * 6.7, 7.9) - 0.5) * 2 * sh * m : 0;
  const apply = () => {
    ctx.translate(W / 2 + sx, H / 2 + sy);
    ctx.rotate(num(o.angle, 0) + (sh ? (noise(tt * 3.3, 4.4) - 0.5) * sh * 0.01 : 0));
    ctx.scale(z, z);
    ctx.translate(-x, -y);
  };
  if (typeof fn !== 'function') {
    apply();
    return;
  }
  ctx.save();
  try {
    apply();
    fn();
  } finally {
    ctx.restore();
  }
}

const layers: HTMLCanvasElement[] = [];
function layerCtx(i: number, W: number, H: number): C {
  let c = layers[i];
  if (!c) {
    c = document.createElement('canvas');
    layers[i] = c;
  }
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const g = c.getContext('2d') as C;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.shadowBlur = 0;
  g.shadowColor = 'transparent';
  g.clearRect(0, 0, W, H);
  return g;
}

type ShotFn = (ctx: C, local: number, k: number, W: number, H: number) => void;

function shots(ctx: C, t: number, W: number, H: number, list: unknown, o: Opts = {}): { i: number; local: number; k: number } {
  const items = (Array.isArray(list) ? list : []).filter((s) => Array.isArray(s) && typeof s[1] === 'function') as [number, ShotFn, string?][];
  if (!items.length) return { i: 0, local: t, k: 0 };
  let start = 0;
  let i = 0;
  for (; i < items.length; i++) {
    const len = Math.max(0.05, num(items[i][0], 1));
    if (t < start + len || i === items.length - 1) break;
    start += len;
  }
  const lenOf = (j: number) => Math.max(0.05, num(items[j][0], 1));
  const draw = (c: C, j: number, lt: number) => {
    c.save();
    try {
      items[j][1](c, lt, clamp(lt / lenOf(j), 0, 1), W, H);
    } finally {
      c.restore();
    }
  };
  const local = t - start;
  const tr = String(items[i][2] ?? o.transition ?? 'cut');
  const dur = Math.max(0.05, num(o.dur, tr === 'flash' ? 0.3 : 0.5));
  if (i === 0 || tr === 'cut' || local >= dur) {
    draw(ctx, i, local);
    return { i, local, k: clamp(local / lenOf(i), 0, 1) };
  }
  const u = clamp(local / dur, 0, 1);
  const e = ease(u);
  const prevLocal = lenOf(i - 1) + local;
  const color = o.color ?? '#ffffff';
  if (tr === 'flash') {
    if (u < 0.5) draw(ctx, i - 1, prevLocal);
    else draw(ctx, i, local);
    ctx.save();
    ctx.globalAlpha = 1 - Math.abs(u - 0.5) * 2;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else if (tr === 'slide' || tr === 'push' || tr === 'up') {
    const vert = tr === 'up';
    ctx.save();
    ctx.translate(vert ? 0 : -e * W, vert ? -e * H : 0);
    draw(ctx, i - 1, prevLocal);
    ctx.restore();
    ctx.save();
    ctx.translate(vert ? 0 : (1 - e) * W, vert ? (1 - e) * H : 0);
    draw(ctx, i, local);
    ctx.restore();
  } else if (tr === 'whip') {
    const a = layerCtx(0, W, H);
    draw(a, i - 1, prevLocal);
    const b = layerCtx(1, W, H);
    draw(b, i, local);
    const blur = Math.sin(u * Math.PI) * W * 0.02;
    ctx.save();
    ctx.filter = `blur(${blur.toFixed(1)}px)`;
    ctx.drawImage(layers[0], -e * W, 0);
    ctx.drawImage(layers[1], (1 - e) * W, 0);
    ctx.restore();
  } else if (tr === 'zoom') {
    ctx.save();
    const sb = 1.25 - 0.25 * e;
    ctx.translate(W / 2, H / 2);
    ctx.scale(sb, sb);
    ctx.translate(-W / 2, -H / 2);
    draw(ctx, i, local);
    ctx.restore();
    const a = layerCtx(0, W, H);
    draw(a, i - 1, prevLocal);
    ctx.save();
    const sa = 1 + 0.6 * e;
    ctx.globalAlpha = 1 - e;
    ctx.translate(W / 2, H / 2);
    ctx.scale(sa, sa);
    ctx.drawImage(layers[0], -W / 2, -H / 2);
    ctx.restore();
  } else if (tr === 'dip' || tr === 'black') {
    draw(ctx, u < 0.5 ? i - 1 : i, u < 0.5 ? prevLocal : local);
    ctx.save();
    ctx.globalAlpha = 1 - Math.abs(u - 0.5) * 2;
    ctx.fillStyle = o.color ?? '#000000';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else if (tr === 'glitch' || tr === 'pixel' || tr === 'pixelate' || tr === 'zoomblur' || tr === 'vhs') {
    draw(ctx, u < 0.5 ? i - 1 : i, u < 0.5 ? prevLocal : local);
    const amt = Math.sin(u * Math.PI);
    fx(ctx, W, H, local * 7 + i, tr === 'pixel' ? 'pixelate' : tr, { amount: amt, size: 2 + amt * Math.min(W, H) * 0.045 });
  } else if (tr === 'spin') {
    const a = layerCtx(0, W, H);
    draw(a, i - 1, prevLocal);
    ctx.save();
    ctx.globalAlpha = e;
    ctx.translate(W / 2, H / 2);
    ctx.rotate((1 - e) * 0.6);
    ctx.scale(0.6 + 0.4 * e, 0.6 + 0.4 * e);
    ctx.translate(-W / 2, -H / 2);
    draw(ctx, i, local);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 1 - e;
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-e * 0.6);
    ctx.scale(1 + e * 0.8, 1 + e * 0.8);
    ctx.drawImage(layers[0], -W / 2, -H / 2);
    ctx.restore();
  } else {
    draw(ctx, i - 1, prevLocal);
    const b = layerCtx(1, W, H);
    draw(b, i, local);
    ctx.save();
    if (tr === 'stripes' || tr === 'blinds') {
      const n = 9;
      ctx.beginPath();
      for (let s = 0; s < n; s++) {
        const k = clamp(e * 1.6 - (s / n) * 0.6, 0, 1);
        ctx.rect(0, (s * H) / n, W, (H / n) * k);
      }
      ctx.clip();
      ctx.drawImage(layers[1], 0, 0);
    } else if (tr === 'wipe') {
      ctx.beginPath();
      ctx.rect(0, 0, e * W, H);
      ctx.clip();
      ctx.drawImage(layers[1], 0, 0);
      ctx.restore();
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = 1 - u;
      ctx.fillRect(e * W - W * 0.004, 0, W * 0.008, H);
    } else if (tr === 'circle' || tr === 'iris') {
      ctx.beginPath();
      ctx.arc(num(o.x, W / 2), num(o.y, H / 2), e * Math.hypot(W, H), 0, TAU);
      ctx.clip();
      ctx.drawImage(layers[1], 0, 0);
    } else {
      if (tr === 'blur') ctx.filter = `blur(${(Math.sin(u * Math.PI) * W * 0.01).toFixed(1)}px)`;
      ctx.globalAlpha = e;
      ctx.drawImage(layers[1], 0, 0);
    }
    ctx.restore();
  }
  return { i, local, k: clamp(local / lenOf(i), 0, 1) };
}

export const PROBE: { on: boolean; items: { kind: string; label: string; box: [number, number, number, number]; alpha: number }[] } = { on: false, items: [] };

function worldBox(ctx: C, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  const m = ctx.getTransform();
  const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

type P = [number, number];

function ikPref(s: P, tg: P, a: number, b: number, pref: P): [P, P] {
  const dx = tg[0] - s[0];
  const dy = tg[1] - s[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 1e-3, a + b - 1e-3);
  const ang = Math.atan2(dy, dx);
  const A = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const hand: P = [s[0] + Math.cos(ang) * d, s[1] + Math.sin(ang) * d];
  const e1: P = [s[0] + Math.cos(ang + A) * a, s[1] + Math.sin(ang + A) * a];
  const e2: P = [s[0] + Math.cos(ang - A) * a, s[1] + Math.sin(ang - A) * a];
  const mx = (s[0] + hand[0]) / 2;
  const my = (s[1] + hand[1]) / 2;
  const score = (e: P) => (e[0] - mx) * pref[0] + (e[1] - my) * pref[1];
  return [score(e1) >= score(e2) ? e1 : e2, hand];
}

function strokePath(ctx: C, pts: P[], width: number, color: string, outline: string | null, ow: number) {
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (outline) {
    path();
    ctx.strokeStyle = outline;
    ctx.lineWidth = width + ow * 2;
    ctx.stroke();
  }
  path();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function shapeFill(ctx: C, build: () => void, fill: string, outline: string | null, ow: number, shadeAmt = 0, shadeX = 0) {
  build();
  ctx.fillStyle = fill;
  ctx.fill();
  if (shadeAmt > 0) {
    ctx.save();
    build();
    ctx.clip();
    ctx.fillStyle = `rgba(20,10,40,${shadeAmt})`;
    ctx.fillRect(shadeX, -1e4, 2e4, 2e4);
    ctx.restore();
  }
  if (outline) {
    build();
    ctx.strokeStyle = outline;
    ctx.lineWidth = ow;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}

const MOODS = ['happy', 'smile', 'grin', 'laugh', 'excited', 'surprised', 'neutral', 'serious', 'sad', 'angry', 'smug', 'wink', 'worried', 'sleepy', 'scared', 'terrified', 'scream', 'shock', 'cry', 'dizzy', 'money', 'love', 'dead', 'confused', 'proud'];
const MOOD_ALIAS: Record<string, string> = {
  joy: 'happy', joyful: 'happy', glad: 'happy', cheerful: 'happy', smiling: 'smile', calm: 'smile', relaxed: 'smile', content: 'smile', friendly: 'smile',
  afraid: 'scared', fear: 'scared', fearful: 'scared', frightened: 'scared', nervous: 'worried', anxious: 'worried', concerned: 'worried', stressed: 'worried',
  panic: 'terrified', panicked: 'terrified', horrified: 'terrified', screaming: 'scream', yelling: 'scream', shout: 'scream', shouting: 'scream',
  shocked: 'shock', stunned: 'shock', amazed: 'surprised', astonished: 'surprised', crying: 'cry', tears: 'cry', sobbing: 'cry', upset: 'sad', unhappy: 'sad',
  mad: 'angry', furious: 'angry', annoyed: 'angry', disgusted: 'angry', grumpy: 'angry', confident: 'smug', cool: 'smug', sly: 'smug',
  thinking: 'neutral', blank: 'neutral', bored: 'sleepy', tired: 'sleepy', sleep: 'sleepy', determined: 'serious', focused: 'serious', stern: 'serious',
  inlove: 'love', loving: 'love', rich: 'money', greedy: 'money', dazed: 'dizzy', ko: 'dead', knocked: 'dead', puzzled: 'confused', curious: 'confused',
  laughing: 'laugh', hysterical: 'laugh', ecstatic: 'excited', hyped: 'excited', winking: 'wink', triumphant: 'proud', smiles: 'smile',
};
function resolveMood(raw: unknown): string {
  const s = String(raw ?? 'smile').toLowerCase().trim().replace(/[\s_-]+/g, '');
  if (MOODS.includes(s)) return s;
  if (MOOD_ALIAS[s]) return MOOD_ALIAS[s];
  if (raw !== undefined) kitNote(`Mood "${raw}" does not exist, so the face smiled instead. Moods: ${MOODS.join(', ')}.`);
  return 'smile';
}

function specialEyes(ctx: C, eyes: [number, number][], ey: number, r: number, mood: string, t: number, ink: string, out: string | null, ow: number): boolean {
  if (mood === 'dizzy') {
    eyes.forEach(([ex], i) => {
      ctx.beginPath();
      for (let k = 0; k <= 40; k++) {
        const a = (k / 40) * TAU * 2.2 + t * 6 * (i ? -1 : 1);
        const rr = (k / 40) * r * 0.17;
        const px = ex + Math.cos(a) * rr;
        const py = ey + Math.sin(a) * rr;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.045;
      ctx.stroke();
    });
    return true;
  }
  if (mood === 'dead') {
    eyes.forEach(([ex]) => {
      line(ctx, ex - r * 0.1, ey - r * 0.1, ex + r * 0.1, ey + r * 0.1, ink, r * 0.065);
      line(ctx, ex + r * 0.1, ey - r * 0.1, ex - r * 0.1, ey + r * 0.1, ink, r * 0.065);
    });
    return true;
  }
  if (mood === 'love') {
    eyes.forEach(([ex]) => heart(ctx, ex, ey + r * 0.02, r * (0.3 + 0.04 * Math.sin(t * 9)), '#ff3b6b'));
    return true;
  }
  if (mood === 'money') {
    eyes.forEach(([ex]) => {
      ellipse(ctx, ex, ey, r * 0.16, r * 0.19, '#ffffff', 0, out ?? undefined, ow * 0.7);
      text(ctx, '$', ex, ey + r * 0.02, { size: r * 0.3, color: '#16a34a', weight: 900, font: 'clean' });
    });
    return true;
  }
  if (mood === 'cry' || mood === 'proud') {
    eyes.forEach(([ex]) => {
      ctx.beginPath();
      if (mood === 'cry') ctx.arc(ex, ey - r * 0.02, r * 0.1, Math.PI * 0.15, Math.PI * 0.85);
      else ctx.arc(ex, ey + r * 0.07, r * 0.1, Math.PI * 1.1, Math.PI * 1.9);
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.07;
      ctx.lineCap = 'round';
      ctx.stroke();
      if (mood === 'cry') {
        const k = (t * 1.7 + ex * 0.01) % 1;
        rect(ctx, ex - r * 0.045, ey + r * 0.08, r * 0.09, r * (0.25 + k * 0.45), 'rgba(110,190,255,0.85)', r * 0.045);
        circle(ctx, ex, ey + r * (0.33 + k * 0.45), r * 0.06, 'rgba(110,190,255,0.85)');
      }
    });
    return true;
  }
  if (mood === 'scared' || mood === 'terrified' || mood === 'scream' || mood === 'shock') {
    const shake = mood === 'shock' ? 0 : Math.sin(t * 40) * r * 0.012;
    eyes.forEach(([ex, w]) => {
      ellipse(ctx, ex + shake, ey, r * 0.17 * w, r * (mood === 'scared' ? 0.19 : 0.23), '#ffffff', 0, out ?? undefined, ow * 0.7);
      circle(ctx, ex + shake, ey + r * 0.01, r * (mood === 'shock' ? 0.075 : 0.05), ink);
    });
    return true;
  }
  return false;
}

function drawFace(ctx: C, hx: number, hy: number, r: number, o: Opts, t: number, side: boolean, out: string | null, ow: number) {
  const skin = o.skin ?? '#f2c6a0';
  const mood = resolveMood(o.mood ?? o.face);
  const sh = side ? r * 0.24 : 0;
  const look = Array.isArray(o.look) ? o.look : [0, 0];
  const lx = clamp(num(look[0], 0), -1, 1) * r * 0.07;
  const ly = clamp(num(look[1], 0), -1, 1) * r * 0.05;
  const blinkT = (t * 0.37 + num(o.seed, 0) * 0.13) % 1;
  const blink = mood === 'sleepy' ? 0.25 : blinkT > 0.965 ? 0.12 : 1;
  const ink = '#231c28';
  const ey = hy + r * 0.02;
  const eyes: [number, number][] = side ? [[hx + r * 0.42, 1]] : [[hx - r * 0.34, 1], [hx + r * 0.34, 1]];
  const big = o.eyes === 'big';
  const handled = specialEyes(ctx, eyes, ey, r, mood, t, ink, out, ow);
  if (mood === 'scared' || mood === 'terrified' || mood === 'worried') {
    const dx = side ? hx - r * 0.55 : hx + r * 0.72;
    const dk = (t * 0.8) % 1;
    ctx.beginPath();
    ctx.moveTo(dx, hy - r * 0.42 + dk * r * 0.3);
    ctx.quadraticCurveTo(dx + r * 0.1, hy - r * 0.2 + dk * r * 0.3, dx, hy - r * 0.14 + dk * r * 0.3);
    ctx.quadraticCurveTo(dx - r * 0.1, hy - r * 0.2 + dk * r * 0.3, dx, hy - r * 0.42 + dk * r * 0.3);
    ctx.fillStyle = 'rgba(150,210,255,0.9)';
    ctx.fill();
  }
  if (!handled) eyes.forEach(([ex, w], i) => {
    const wink = mood === 'wink' && i === eyes.length - 1;
    const happyEyes = mood === 'laugh' || (mood === 'excited' && !big);
    if (wink || happyEyes) {
      ctx.beginPath();
      ctx.arc(ex + lx, ey + r * 0.06, r * 0.1 * w, Math.PI * 1.1, Math.PI * 1.9);
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.07;
      ctx.lineCap = 'round';
      ctx.stroke();
      return;
    }
    if (big) {
      ellipse(ctx, ex, ey, r * 0.17 * w, r * 0.2 * blink, '#ffffff', 0, out ?? undefined, ow * 0.7);
      if (blink > 0.5) {
        circle(ctx, ex + lx * 1.5, ey + ly * 1.5 + r * 0.02, r * 0.1 * w, ink);
        circle(ctx, ex + lx * 1.5 + r * 0.04, ey + ly * 1.5 - r * 0.03, r * 0.035, '#ffffff');
      }
    } else {
      const sz = mood === 'surprised' ? 1.25 : 1;
      ellipse(ctx, ex + lx, ey + ly, r * 0.085 * w * sz, r * 0.125 * blink * sz, ink);
      if (blink > 0.5) circle(ctx, ex + lx + r * 0.03, ey + ly - r * 0.045, r * 0.03, '#ffffff');
    }
  });
  const browY = ey - r * (mood === 'surprised' || mood === 'shock' || mood === 'scream' || mood === 'terrified' ? 0.36 : mood === 'worried' || mood === 'scared' || mood === 'cry' ? 0.3 : 0.25);
  const tilt = mood === 'angry' ? 0.38 : mood === 'sad' || mood === 'worried' || mood === 'scared' || mood === 'terrified' || mood === 'cry' ? -0.3 : mood === 'smug' ? 0.15 : mood === 'serious' ? 0.12 : 0;
  ctx.lineCap = 'round';
  ctx.strokeStyle = o.brows ?? shade(o.hair ?? '#3b2a20', -0.25);
  ctx.lineWidth = r * 0.075;
  eyes.forEach(([ex, w], i) => {
    const inner = side ? (i === 0 ? 1 : -1) : i === 0 ? 1 : -1;
    const half = r * 0.13 * w;
    const raise = mood === 'smug' && i === 0 ? -r * 0.05 : mood === 'confused' && i === eyes.length - 1 ? -r * 0.09 : 0;
    ctx.beginPath();
    ctx.moveTo(ex - half * inner, browY + raise - tilt * r * 0.02);
    ctx.lineTo(ex + half * inner, browY + raise + tilt * r * 0.12);
    ctx.stroke();
  });
  if (o.glasses) {
    const gc = typeof o.glasses === 'string' && o.glasses.startsWith('#') ? o.glasses : '#1c1a22';
    const sun = o.glasses === 'sun';
    const round = o.glasses === 'round';
    ctx.lineWidth = r * 0.055;
    ctx.strokeStyle = gc;
    eyes.forEach(([ex, w]) => {
      ctx.beginPath();
      if (round) ctx.arc(ex, ey, r * 0.2, 0, TAU);
      else ctx.roundRect(ex - r * 0.22 * w, ey - r * 0.16, r * 0.44 * w, r * 0.3, r * 0.08);
      if (sun) {
        ctx.fillStyle = 'rgba(20,20,28,0.92)';
        ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(200,230,255,0.12)';
        ctx.fill();
      }
      ctx.stroke();
    });
    ctx.beginPath();
    if (eyes.length > 1) {
      ctx.moveTo(eyes[0][0] + r * 0.2 * eyes[0][1], ey - r * 0.04);
      ctx.lineTo(eyes[1][0] - r * 0.2 * eyes[1][1], ey - r * 0.04);
    } else {
      ctx.moveTo(eyes[0][0] - r * 0.22, ey - r * 0.04);
      ctx.lineTo(hx - r * 0.16, ey + r * 0.02);
    }
    ctx.stroke();
  }
  const nx = side ? hx + r * 0.97 : hx;
  ctx.strokeStyle = shade(skin, -0.28);
  ctx.lineWidth = r * 0.05;
  if (side) {
    ellipse(ctx, nx, ey + r * 0.17, r * 0.12, r * 0.1, skin, 0.3, out ?? undefined, ow);
    ellipse(ctx, nx - r * 0.07, ey + r * 0.16, r * 0.1, r * 0.11, skin, 0.3);
  } else {
    ctx.beginPath();
    ctx.arc(nx, ey + r * 0.2, r * 0.06, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
  }
  const beard = String(o.beard ?? 'none');
  const hairC = o.beardColor ?? o.hair ?? '#3b2a20';
  if (beard !== 'none' && beard !== 'false') {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(hx, hy, r * 1.0, r * 1.02, 0, 0, TAU);
    ctx.clip();
    ctx.fillStyle = beard === 'stubble' ? mix(skin, hairC, 0.35) : hairC;
    if (beard === 'stubble' || beard === 'full' || beard === 'short') {
      ctx.beginPath();
      ctx.moveTo(hx - r * 1.1, hy + (beard === 'full' ? -r * 0.05 : r * 0.12));
      ctx.quadraticCurveTo(hx + sh, hy + r * 0.35, hx + r * 1.1, hy + (beard === 'full' ? -r * 0.05 : r * 0.12));
      ctx.lineTo(hx + r * 1.1, hy + r * 1.3);
      ctx.lineTo(hx - r * 1.1, hy + r * 1.3);
      ctx.fill();
    }
    ctx.restore();
    if (beard === 'full') ellipse(ctx, hx + sh * 0.6, hy + r * 0.92, r * 0.42, r * 0.2, hairC);
    if (beard === 'goatee') ellipse(ctx, hx + sh * 0.9, hy + r * 0.78, r * 0.2, r * 0.18, hairC);
    if (beard === 'mustache' || beard === 'full' || beard === 'goatee') {
      ctx.beginPath();
      ctx.ellipse(hx + sh * 0.9 - r * 0.12, ey + r * 0.36, r * 0.16, r * 0.07, -0.25, 0, TAU);
      ctx.ellipse(hx + sh * 0.9 + r * 0.12, ey + r * 0.36, r * 0.16, r * 0.07, 0.25, 0, TAU);
      ctx.fillStyle = shade(hairC, -0.08);
      ctx.fill();
    }
  }
  const mx = side ? hx + r * 0.62 : hx;
  const my = ey + r * 0.46;
  const talk = o.talk === true ? Math.abs(Math.sin(t * 13)) * (0.5 + 0.5 * Math.abs(Math.sin(t * 3.1))) : typeof o.talk === 'number' ? clamp(o.talk, 0, 1) : 0;
  const mouthIn = '#5a1f2b';
  ctx.lineCap = 'round';
  ctx.strokeStyle = ink;
  ctx.lineWidth = r * 0.06;
  const openMoods = ['surprised', 'laugh', 'shock', 'scream', 'terrified', 'scared'];
  if (talk > 0.08 || openMoods.includes(mood)) {
    const yell = mood === 'scream' || mood === 'terrified';
    const open = yell ? 0.34 + 0.04 * Math.sin(t * 30) : mood === 'shock' ? 0.24 : mood === 'scared' ? 0.09 + 0.03 * Math.sin(t * 25) : mood === 'surprised' ? 0.2 : mood === 'laugh' ? 0.22 : 0.05 + 0.18 * talk;
    const wide = yell ? 0.26 : mood === 'surprised' || mood === 'shock' ? 0.13 : mood === 'scared' ? 0.16 : 0.2;
    ctx.beginPath();
    if (mood === 'laugh') {
      ctx.moveTo(mx - r * 0.26, my - r * 0.04);
      ctx.quadraticCurveTo(mx, my + r * 0.42, mx + r * 0.26, my - r * 0.04);
      ctx.closePath();
    } else ctx.ellipse(mx, my, r * wide, r * open, 0, 0, TAU);
    ctx.fillStyle = mouthIn;
    ctx.fill();
    ctx.stroke();
    if (mood !== 'surprised') {
      ctx.save();
      ctx.clip();
      ellipse(ctx, mx, my + r * open * 0.9, r * 0.13, r * 0.08, '#e8707a');
      ctx.restore();
    }
    return;
  }
  ctx.beginPath();
  if (mood === 'grin' || mood === 'excited') {
    ctx.moveTo(mx - r * 0.28, my - r * 0.06);
    ctx.quadraticCurveTo(mx, my + r * 0.36, mx + r * 0.28, my - r * 0.06);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.stroke();
  } else if (mood === 'money') {
    ctx.moveTo(mx - r * 0.3, my - r * 0.08);
    ctx.quadraticCurveTo(mx, my + r * 0.4, mx + r * 0.3, my - r * 0.08);
    ctx.closePath();
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.stroke();
  } else if (mood === 'sad' || mood === 'worried' || mood === 'cry') {
    ctx.arc(mx, my + r * 0.18, mood === 'cry' ? r * 0.22 : r * 0.17, Math.PI * 1.2, Math.PI * 1.8);
    ctx.stroke();
  } else if (mood === 'dizzy' || mood === 'confused') {
    ctx.moveTo(mx - r * 0.18, my);
    for (let k = 1; k <= 6; k++) ctx.lineTo(mx - r * 0.18 + (k / 6) * r * 0.36, my + (k % 2 ? -1 : 1) * r * 0.04);
    ctx.stroke();
  } else if (mood === 'dead') {
    ctx.moveTo(mx - r * 0.16, my);
    ctx.lineTo(mx + r * 0.16, my);
    ctx.stroke();
    ellipse(ctx, mx + r * 0.06, my + r * 0.08, r * 0.07, r * 0.09, '#e8707a', 0, ink, r * 0.03);
  } else if (mood === 'neutral' || mood === 'serious' || mood === 'angry' || mood === 'sleepy') {
    ctx.moveTo(mx - r * 0.14, my);
    ctx.lineTo(mx + r * 0.14, my + (mood === 'angry' ? r * 0.02 : 0));
    ctx.stroke();
  } else if (mood === 'smug') {
    ctx.moveTo(mx - r * 0.16, my + r * 0.02);
    ctx.quadraticCurveTo(mx + r * 0.05, my + r * 0.06, mx + r * 0.2, my - r * 0.07);
    ctx.stroke();
  } else {
    ctx.arc(mx, my - r * 0.12, r * 0.2, Math.PI * 0.22, Math.PI * 0.78);
    ctx.stroke();
  }
  if (['happy', 'smile', 'grin', 'excited', 'laugh', 'wink', 'love', 'proud'].includes(mood) && o.blush !== false) {
    eyes.forEach(([ex]) => ellipse(ctx, ex + (side ? 0 : 0), ey + r * 0.3, r * 0.12, r * 0.07, 'rgba(255,110,120,0.28)'));
  }
}

function drawHair(ctx: C, hx: number, hy: number, r: number, style: string, color: string, t: number, side: boolean, back: boolean, out: string | null, ow: number) {
  const sh = side ? -r * 0.12 : 0;
  if (back) {
    if (style === 'long' || style === 'bob') {
      const len = style === 'long' ? r * 2.1 : r * 1.05;
      shapeFill(ctx, () => {
        ctx.beginPath();
        ctx.moveTo(hx - r * 1.12 + sh, hy - r * 0.2);
        ctx.quadraticCurveTo(hx - r * 1.3 + sh, hy + len * 0.7, hx - r * 0.85 + sh, hy + len);
        ctx.lineTo(hx + r * 0.85 + sh * 2, hy + len);
        ctx.quadraticCurveTo(hx + r * 1.3 + sh, hy + len * 0.7, hx + r * 1.12 + sh, hy - r * 0.2);
        ctx.closePath();
      }, shade(color, -0.12), out, ow);
    } else if (style === 'afro') {
      shapeFill(ctx, () => {
        ctx.beginPath();
        ctx.arc(hx + sh, hy - r * 0.25, r * 1.45, 0, TAU);
      }, color, out, ow);
    } else if (style === 'ponytail') {
      const sw = Math.sin(t * 3) * r * 0.12;
      const bx = hx - (side ? r * 1.05 : 0);
      shapeFill(ctx, () => {
        ctx.beginPath();
        ctx.moveTo(bx - r * 0.2, hy - r * 0.5);
        ctx.quadraticCurveTo(bx - r * 0.9 + sw, hy + r * 0.3, bx - r * 0.35 + sw, hy + r * 1.35);
        ctx.quadraticCurveTo(bx - r * 0.05 + sw, hy + r * 0.4, bx + r * 0.25, hy - r * 0.45);
        ctx.closePath();
      }, shade(color, -0.1), out, ow);
    }
    return;
  }
  if (style === 'bald' || style === 'none') return;
  const cap = (line: () => void, grow = 1.1) => {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(hx + sh * 0.5, hy - r * 0.06, r * grow, r * (grow + 0.02), 0, 0, TAU);
    ctx.clip();
    ctx.beginPath();
    ctx.moveTo(hx - r * 2, hy - r * 2);
    ctx.lineTo(hx + r * 2, hy - r * 2);
    line();
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
    if (out) {
      ctx.beginPath();
      ctx.ellipse(hx + sh * 0.5, hy - r * 0.06, r * grow, r * (grow + 0.02), 0, Math.PI * 1.04, Math.PI * 1.96);
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
    }
  };
  if (style === 'buzz') {
    ctx.save();
    ctx.globalAlpha *= 0.75;
    cap(() => {
      ctx.lineTo(hx + r * 2, hy - r * 0.35);
      ctx.quadraticCurveTo(hx, hy - r * 0.62, hx - r * 2, hy - r * 0.35);
    }, 1.02);
    ctx.restore();
    return;
  }
  if (style === 'spiky') {
    cap(() => {
      ctx.lineTo(hx + r * 2, hy - r * 0.25);
      ctx.quadraticCurveTo(hx, hy - r * 0.55, hx - r * 2, hy - r * 0.25);
    });
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) {
      const a = Math.PI * (1.05 + (i / 6) * 0.9);
      const rr = i % 2 ? r * 1.12 : r * 1.42;
      const px = hx + sh * 0.5 + Math.cos(a) * rr;
      const py = hy - r * 0.08 + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    if (out) {
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
    }
    return;
  }
  if (style === 'curly' || style === 'afro') {
    const n = style === 'afro' ? 0 : 9;
    for (let i = 0; i < n; i++) {
      const a = Math.PI * (1.0 + (i / (n - 1)) * 1.0);
      circle(ctx, hx + sh * 0.5 + Math.cos(a) * r * 0.98, hy - r * 0.1 + Math.sin(a) * r * 0.95, r * 0.3, color, out ?? undefined, ow);
    }
    if (style === 'afro') return;
    cap(() => {
      ctx.lineTo(hx + r * 2, hy - r * 0.2);
      ctx.quadraticCurveTo(hx, hy - r * 0.5, hx - r * 2, hy - r * 0.2);
    });
    return;
  }
  if (style === 'mohawk') {
    shapeFill(ctx, () => {
      ctx.beginPath();
      ctx.moveTo(hx - r * 0.18 + sh, hy - r * 0.9);
      ctx.quadraticCurveTo(hx + sh, hy - r * 1.7, hx + r * 0.25 + sh, hy - r * 0.9);
      ctx.closePath();
    }, color, out, ow);
    return;
  }
  const part = style === 'side' ? 0.45 : 0;
  cap(() => {
    if (style === 'long' || style === 'bob' || style === 'ponytail' || style === 'bun') {
      ctx.lineTo(hx + r * 2, hy + r * 0.2);
      ctx.quadraticCurveTo(hx + r * 0.6, hy - r * 0.75, hx + r * part, hy - r * 0.5);
      ctx.quadraticCurveTo(hx - r * 0.6, hy - r * 0.75, hx - r * 2, hy + r * 0.2);
    } else {
      ctx.lineTo(hx + r * 2, hy - r * 0.05);
      ctx.quadraticCurveTo(hx + r * 0.4, hy - r * (0.62 + part * 0.3), hx - r * 0.2, hy - r * 0.52);
      ctx.quadraticCurveTo(hx - r * 0.8, hy - r * 0.45, hx - r * 2, hy - r * 0.05);
    }
  }, style === 'short' || style === 'side' ? 1.12 : 1.1);
  if (style === 'bun') circle(ctx, hx - (side ? r * 0.55 : 0), hy - r * 1.12, r * 0.38, color, out ?? undefined, ow);
}

const HAT_KINDS = ['cap', 'beanie', 'top', 'crown', 'party', 'headset'];

function drawHat(ctx: C, hx: number, hy: number, r: number, kind: string, color: string, side: boolean, out: string | null, ow: number) {
  const sh = side ? r * 0.1 : 0;
  if (kind === 'cap') {
    shapeFill(ctx, () => {
      ctx.beginPath();
      ctx.ellipse(hx + sh * 0.3, hy - r * 0.45, r * 1.08, r * 0.78, 0, Math.PI, TAU);
      ctx.closePath();
    }, color, out, ow);
    shapeFill(ctx, () => {
      ctx.beginPath();
      if (side) ctx.ellipse(hx + r * 0.95, hy - r * 0.45, r * 0.6, r * 0.12, 0.05, 0, TAU);
      else ctx.ellipse(hx, hy - r * 0.42, r * 1.0, r * 0.2, 0, 0, Math.PI);
    }, shade(color, -0.18), out, ow);
  } else if (kind === 'beanie') {
    shapeFill(ctx, () => {
      ctx.beginPath();
      ctx.ellipse(hx, hy - r * 0.4, r * 1.1, r * 0.95, 0, Math.PI, TAU);
      ctx.closePath();
    }, color, out, ow);
    rect(ctx, hx - r * 1.12, hy - r * 0.55, r * 2.24, r * 0.3, shade(color, -0.15), r * 0.12, out ?? undefined, ow);
    circle(ctx, hx, hy - r * 1.4, r * 0.18, shade(color, 0.2), out ?? undefined, ow);
  } else if (kind === 'top') {
    rect(ctx, hx - r * 0.7, hy - r * 2.0, r * 1.4, r * 1.35, color, r * 0.08, out ?? undefined, ow);
    rect(ctx, hx - r * 0.7, hy - r * 0.95, r * 1.4, r * 0.22, '#c0392b');
    rect(ctx, hx - r * 1.15, hy - r * 0.72, r * 2.3, r * 0.18, color, r * 0.08, out ?? undefined, ow);
  } else if (kind === 'crown') {
    polygon(ctx, [[hx - r * 0.75, hy - r * 0.7], [hx - r * 0.85, hy - r * 1.45], [hx - r * 0.4, hy - r * 1.05], [hx, hy - r * 1.6], [hx + r * 0.4, hy - r * 1.05], [hx + r * 0.85, hy - r * 1.45], [hx + r * 0.75, hy - r * 0.7]], '#ffc83d', out ?? undefined, ow);
  } else if (kind === 'party') {
    polygon(ctx, [[hx - r * 0.5, hy - r * 0.8], [hx + r * 0.1, hy - r * 2.0], [hx + r * 0.6, hy - r * 0.75]], color, out ?? undefined, ow);
    circle(ctx, hx + r * 0.1, hy - r * 2.0, r * 0.15, '#ffffff');
  } else if (kind === 'headset') {
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.05, r * 1.1, Math.PI * 1.05, Math.PI * 1.95);
    ctx.strokeStyle = '#2b2b33';
    ctx.lineWidth = r * 0.14;
    ctx.stroke();
    rect(ctx, hx + (side ? -r * 0.75 : r * 0.95), hy - r * 0.2, r * 0.3, r * 0.5, '#2b2b33', r * 0.1);
    if (!side) rect(ctx, hx - r * 1.25, hy - r * 0.2, r * 0.3, r * 0.5, '#2b2b33', r * 0.1);
  }
}

interface Rig {
  near: P;
  far: P;
  feet: [P, P];
  lean: number;
  bob: number;
  tilt: number;
  hip: number;
  hold?: P;
  rise?: number;
}

function posePoints(name: string, t: number, S: number, side: boolean, g: { ys: number; yh: number; sw: number; hw: number; a: number; b: number; head: number; r: number }, o: Opts): Rig {
  const { ys, yh, sw, hw } = g;
  const restN: P = [sw + S * 0.025, yh + S * 0.03];
  const restF: P = [-(sw + S * 0.025), yh + S * 0.03];
  const sway = Math.sin(t * 1.7) * S * 0.004;
  const feetStand: [P, P] = side ? [[S * 0.035, 0], [-S * 0.03, 0]] : [[hw * 0.75, 0], [-hw * 0.75, 0]];
  const base: Rig = { near: [restN[0] + sway, restN[1]], far: [restF[0] - sway, restF[1]], feet: feetStand, lean: 0, bob: Math.sin(t * 2.1) * S * 0.003, tilt: 0, hip: 0 };
  const speed = num(o.speed, 1);
  switch (name) {
    case 'walk':
    case 'run': {
      const run = name === 'run';
      const ph = t * TAU * (run ? 1.5 : 0.95) * speed;
      const stride = S * (run ? 0.17 : 0.11);
      const lift = S * (run ? 0.11 : 0.05);
      const footAt = (q: number): P => {
        const fwd = Math.cos(q);
        const kick = run ? Math.max(0, -Math.sin(q) - 0.2) * Math.max(0, fwd + 0.4) * S * 0.12 : 0;
        return [stride * Math.sin(q), -Math.max(0, fwd) * lift * (0.6 + 0.4 * Math.max(0, fwd)) - kick];
      };
      const f1: P = footAt(ph);
      const f2: P = footAt(ph + Math.PI);
      const swing = run ? S * 0.11 : side ? S * 0.05 : S * 0.08;
      return {
        near: !side ? (run ? [sw * 0.75, ys + S * 0.2 - swing * 0.5 * Math.sin(ph)] : [sw + S * 0.012, yh + S * 0.035 - swing * 0.2 * Math.sin(ph)]) : run ? [S * 0.06 - swing * Math.sin(ph), ys + S * 0.13] : [S * 0.025 - swing * Math.sin(ph), yh + S * 0.02],
        far: !side ? (run ? [-sw * 0.75, ys + S * 0.2 + swing * 0.5 * Math.sin(ph)] : [-(sw + S * 0.012), yh + S * 0.035 + swing * 0.2 * Math.sin(ph)]) : run ? [-S * 0.005 + swing * 0.45 * Math.sin(ph), ys + S * 0.11] : [S * 0.01 + swing * Math.sin(ph), yh + S * 0.02],
        feet: side ? [f1, f2] : [[hw * 0.6, f1[1]], [-hw * 0.6, f2[1]]],
        lean: run ? 0.16 : 0.04,
        bob: -Math.abs(Math.sin(ph)) * S * (run ? 0.03 : 0.012),
        tilt: 0,
        hip: 0,
      };
    }
    case 'wave': {
      const w = Math.sin(t * 9) * S * 0.045;
      return { ...base, near: [sw + S * 0.13 + w, ys - S * 0.19], tilt: 0.05 };
    }
    case 'point': {
      const tg = Array.isArray(o.point) ? (o.point as P) : null;
      return { ...base, near: tg ? [0, 0] : [sw + g.a + g.b * 0.9, ys - S * 0.04], tilt: 0.02 };
    }
    case 'present': {
      const bounce = Math.sin(t * 2.4) * S * 0.008;
      return { ...base, near: [sw + S * 0.2, ys + S * 0.08 + bounce], far: [-(sw * 0.2), yh - S * 0.02] };
    }
    case 'hold': {
      const c: P = [side ? S * 0.11 : 0, ys + S * 0.17];
      const hwid = num(o.holdSize, S * 0.3) * 0.5;
      return { ...base, hold: c, near: side ? [c[0] + hwid * 0.85, c[1]] : [c[0] + hwid, c[1]], far: side ? [c[0] - hwid * 0.6, c[1]] : [c[0] - hwid, c[1]] };
    }
    case 'cheer': {
      const j = Math.abs(Math.sin(t * 5));
      if (side) return { ...base, near: [S * 0.2, ys - S * 0.25 - j * S * 0.02], far: [S * 0.15, ys - S * 0.245 - j * S * 0.02], bob: -j * S * 0.03 };
      return { ...base, near: [sw + S * 0.08, ys - S * 0.27 - j * S * 0.02], far: [-(sw + S * 0.08), ys - S * 0.27 - j * S * 0.02], bob: -j * S * 0.03 };
    }
    case 'think':
      return { ...base, near: [side ? S * 0.12 : S * 0.05, ys - S * 0.07], far: [side ? S * 0.04 : -S * 0.02, ys + S * 0.15], tilt: -0.08 };
    case 'shrug': {
      const k = 0.5 + 0.5 * Math.sin(t * 3);
      if (side) return { ...base, near: [S * 0.16, yh - S * 0.05 - k * S * 0.03], tilt: 0.08 * k, rise: k * S * 0.012 };
      return { ...base, near: [sw + S * 0.13, ys + S * 0.05 - k * S * 0.03], far: [-(sw + S * 0.13), ys + S * 0.05 - k * S * 0.03], tilt: 0.1 * k, rise: k * S * 0.012 };
    }
    case 'hips':
      if (side) return { ...base, near: [hw * 0.55, yh - S * 0.03] };
      return { ...base, near: [hw + S * 0.035, yh - S * 0.035], far: [-(hw + S * 0.035), yh - S * 0.035] };
    case 'type': {
      const tap = Math.sin(t * 22) * S * 0.006;
      return { ...base, near: [S * 0.16, yh - S * 0.035 + tap], far: [S * 0.07, yh - S * 0.035 - tap], lean: 0.06 };
    }
    case 'clap': {
      const k = Math.abs(Math.sin(t * 7));
      if (side) return { ...base, near: [S * 0.2 + k * S * 0.035, ys + S * 0.09], far: [S * 0.2 - k * S * 0.035, ys + S * 0.095] };
      return { ...base, near: [S * 0.02 + k * S * 0.07, ys + S * 0.11], far: [-S * 0.02 - k * S * 0.07, ys + S * 0.11] };
    }
    case 'phone':
      if (side) return { ...base, near: [S * 0.15, g.head + g.r * 0.75], tilt: 0.14, hold: [S * 0.155, g.head + g.r * 0.45] };
      return { ...base, near: [S * 0.07, ys + S * 0.07], tilt: 0.12, hold: [S * 0.07, ys + S * 0.03] };
    case 'jump': {
      const j = Math.abs(Math.sin(t * Math.PI * 1.1 * speed));
      const air = j * S * 0.22;
      return { ...base, near: [sw + S * 0.1, ys - S * 0.25 * j], far: [-(sw + S * 0.1), ys - S * 0.25 * j], feet: [[hw * 0.7, -j * S * 0.07], [-hw * 0.7, -j * S * 0.07]], bob: -air, lean: 0 };
    }
    case 'dance': {
      const s = Math.sin(t * TAU * 1.1);
      return { ...base, near: [sw + S * 0.1, ys - S * 0.2 * Math.max(0, s) + S * 0.1 * Math.max(0, -s)], far: [-(sw + S * 0.1), ys - S * 0.2 * Math.max(0, -s) + S * 0.1 * Math.max(0, s)], lean: 0.1 * s, bob: -Math.abs(s) * S * 0.02, tilt: 0.08 * s };
    }
    case 'sit':
      return { ...base, near: [S * 0.14, yh + S * 0.0], far: [S * 0.08, yh + S * 0.0], feet: side ? [[S * 0.24, 0], [S * 0.2, 0]] : [[hw * 0.8, 0], [-hw * 0.8, 0]], hip: S * 0.2 };
    case 'crouch':
      return { ...base, near: [sw + S * 0.06, yh + S * 0.02], far: [-(sw + S * 0.04), yh + S * 0.02], feet: side ? [[S * 0.09, 0], [-S * 0.07, 0]] : [[hw * 1.3, 0], [-hw * 1.3, 0]], hip: S * 0.17, lean: side ? 0.25 : 0 };
    case 'kneel':
      if (!side) return { ...base, near: [sw * 0.75, yh + S * 0.02], far: [-sw * 0.75, yh + S * 0.03], feet: [[hw * 0.8, 0], [-hw * 0.6, 0]], hip: S * 0.1 };
      return { ...base, near: [sw * 0.6, yh + S * 0.02], far: [-sw * 0.3, yh + S * 0.03], feet: side ? [[S * 0.16, 0], [-S * 0.2, 0]] : [[hw * 0.9, 0], [-hw * 0.9, -S * 0.02]], hip: S * 0.15, lean: 0.05 };
    case 'brace':
      if (!side) return { ...base, near: [g.r * 0.55, g.head - g.r * 0.95], far: [-g.r * 0.55, g.head - g.r * 0.95], feet: [[hw * 0.8, 0], [-hw * 0.8, 0]], hip: S * 0.2, tilt: 0.08 };
      return { ...base, near: [S * 0.06, g.head - g.r * 0.4], far: [-S * 0.02, g.head - g.r * 0.5], feet: side ? [[S * 0.2, 0], [S * 0.16, 0]] : [[hw * 0.8, 0], [-hw * 0.8, 0]], hip: S * 0.2, lean: side ? 0.75 : 0.2, tilt: side ? 0.3 : 0.1 };
    case 'scared': {
      const sh = Math.sin(t * 30) * S * 0.003;
      if (side) return { ...base, near: [S * 0.19 + sh, ys - S * 0.07], far: [S * 0.15 - sh, ys - S * 0.04], feet: [[S * 0.05, 0], [-S * 0.06, 0]], hip: S * 0.04, lean: -0.1, tilt: -0.08 };
      if (!side) return { ...base, near: [g.r * 1.02 + sh, g.head + g.r * 0.3], far: [-(g.r * 1.02) - sh, g.head + g.r * 0.3], feet: [[hw * 1.0, 0], [-hw * 1.0, 0]], hip: S * 0.04 };
      return { ...base, near: [sw * 0.35 + sh, ys - S * 0.1], far: [-sw * 0.25 - sh, ys - S * 0.09], feet: side ? [[S * 0.05, 0], [-S * 0.06, 0]] : [[hw * 1.0, 0], [-hw * 1.0, 0]], hip: S * 0.04, lean: -0.08, tilt: -0.06 };
    }
    case 'fall': {
      const f = Math.sin(t * 9);
      return { ...base, near: [sw + S * 0.14, ys - S * 0.18 + f * S * 0.05], far: [-(sw + S * 0.12), ys - S * 0.2 - f * S * 0.05], feet: side ? [[S * 0.12, -S * 0.1 - f * S * 0.03], [-S * 0.1, -S * 0.04 + f * S * 0.03]] : [[hw * 1.4, -S * 0.08], [-hw * 1.4, -S * 0.03]], bob: 0, tilt: 0.1 * f };
    }
    case 'swim': {
      const ph = t * TAU * 0.8 * speed;
      if (side) return { ...base, near: [S * 0.07 + Math.cos(ph) * S * 0.24, ys - S * 0.02 - Math.sin(ph) * S * 0.18], far: [S * 0.07 - Math.cos(ph) * S * 0.24, ys - S * 0.02 + Math.sin(ph) * S * 0.18], feet: [[S * 0.04, -Math.max(0, Math.sin(ph * 2)) * S * 0.05], [-S * 0.04, -Math.max(0, -Math.sin(ph * 2)) * S * 0.05]], bob: 0 };
      if (!side) return { ...base, near: [sw + S * 0.1 + Math.cos(ph) * S * 0.1, ys + S * 0.06 + Math.sin(ph) * S * 0.05], far: [-(sw + S * 0.1 + Math.cos(ph) * S * 0.1), ys + S * 0.06 + Math.sin(ph) * S * 0.05], feet: [[hw * 0.9, -Math.max(0, Math.sin(ph * 2)) * S * 0.04], [-hw * 0.9, -Math.max(0, -Math.sin(ph * 2)) * S * 0.04]], bob: 0 };
      return { ...base, near: [sw * 0.5 + Math.cos(ph) * S * 0.2, ys - S * 0.15 + Math.sin(ph) * S * 0.18], far: [-sw * 0.5 - Math.cos(ph) * S * 0.2, ys - S * 0.15 - Math.sin(ph) * S * 0.18], feet: [[S * 0.04, -Math.max(0, Math.sin(ph * 2)) * S * 0.05], [-S * 0.04, -Math.max(0, -Math.sin(ph * 2)) * S * 0.05]], bob: 0 };
    }
    case 'reach':
      return { ...base, near: [sw + g.a + g.b * 0.85, ys + S * 0.05], far: [-(sw * 0.4), yh + S * 0.01], lean: 0.12, tilt: 0.06 };
    case 'grab': {
      const jit = Math.sin(t * 34) * S * 0.004;
      return { ...base, near: [sw + S * 0.12 + jit, yh - S * 0.02], far: [-(sw + S * 0.12) - jit, yh - S * 0.02], lean: -0.05, hip: S * 0.02 };
    }
    case 'cross':
      if (side) return { ...base, near: [sw * 0.8, ys + S * 0.13] };
      return { ...base, near: [-sw * 0.35, ys + S * 0.12], far: [sw * 0.35, ys + S * 0.14] };
    case 'facepalm':
      if (side) return { ...base, near: [g.r * 0.9, g.head - g.r * 0.1], tilt: 0.16, lean: 0.06 };
      return { ...base, near: [S * 0.02, g.head + g.r * 0.15], far: [-(sw * 0.3), yh], tilt: 0.12, lean: 0.06 };
    case 'salute':
      if (side) return { ...base, near: [g.r * 0.8, g.head - g.r * 0.45] };
      return { ...base, near: [S * 0.08, g.head - g.r * 0.25], far: restF };
    case 'bow':
      return { ...base, near: [sw * 0.4, yh + S * 0.04], far: [-sw * 0.4, yh + S * 0.04], lean: 0.6, tilt: 0.2 };
    default:
      return base;
  }
}

const POSES = ['stand', 'walk', 'run', 'wave', 'point', 'present', 'hold', 'cheer', 'think', 'shrug', 'hips', 'type', 'clap', 'phone', 'jump', 'dance', 'sit', 'crouch', 'kneel', 'brace', 'scared', 'fall', 'swim', 'reach', 'grab', 'cross', 'facepalm', 'salute', 'bow'];
const POSE_ALIAS: Record<string, string> = {
  idle: 'stand', standing: 'stand', still: 'stand', walking: 'walk', running: 'run', sprint: 'run', sprinting: 'run', flee: 'run', waving: 'wave', hello: 'wave',
  pointing: 'point', talk: 'present', talking: 'present', explain: 'present', explaining: 'present', presenting: 'present', speak: 'present', speaking: 'present',
  holding: 'hold', carry: 'hold', carrying: 'hold', celebrate: 'cheer', celebrating: 'cheer', victory: 'cheer', thinking: 'think', wonder: 'think',
  panic: 'scared', fear: 'scared', afraid: 'scared', terrified: 'scared', cower: 'scared', falling: 'fall', swimming: 'swim', jumping: 'jump', dancing: 'dance',
  typing: 'type', computer: 'type', kneeling: 'kneel', crouching: 'crouch', squat: 'crouch', duck: 'crouch', bracing: 'brace', calling: 'phone', texting: 'phone',
  shrugging: 'shrug', clapping: 'clap', applaud: 'clap', handsonhips: 'hips', confident: 'hips', sitting: 'sit', seated: 'sit', reaching: 'reach', grabbing: 'grab',
  grip: 'grab', gripping: 'grab', armscrossed: 'cross', crossed: 'cross', bowing: 'bow',
};
function resolvePose(raw: unknown): string {
  const s = String(raw ?? 'stand').toLowerCase().trim().replace(/[\s_-]+/g, '');
  if (POSES.includes(s)) return s;
  if (POSE_ALIAS[s]) return POSE_ALIAS[s];
  kitNote(`Pose "${raw}" does not exist, so the character stood still instead. Poses: ${POSES.join(', ')}.`);
  return 'stand';
}

function blendRig(a: Rig, b: Rig, k: number): Rig {
  const lp = (p: P, q: P): P => [lerp(p[0], q[0], k), lerp(p[1], q[1], k)];
  return {
    near: lp(a.near, b.near),
    far: lp(a.far, b.far),
    feet: [lp(a.feet[0], b.feet[0]), lp(a.feet[1], b.feet[1])],
    lean: lerp(a.lean, b.lean, k),
    bob: lerp(a.bob, b.bob, k),
    tilt: lerp(a.tilt, b.tilt, k),
    hip: lerp(a.hip, b.hip, k),
    rise: lerp(a.rise ?? 0, b.rise ?? 0, k),
    hold: b.hold ?? (k < 0.5 ? a.hold : undefined),
  };
}

function scheduleAt(t: number, v: unknown): { cur: unknown; prev: unknown; since: number } {
  if (!Array.isArray(v) || !v.length || !Array.isArray(v[0])) return { cur: v, prev: undefined, since: -1 };
  const list = (v as unknown[]).filter((e) => Array.isArray(e) && e.length >= 2) as [number, unknown][];
  let i = 0;
  for (let j = 0; j < list.length; j++) if (t >= num(list[j][0], 0)) i = j;
  return { cur: list[i][1], prev: i > 0 ? list[i - 1][1] : undefined, since: i > 0 || t >= num(list[0][0], 0) ? num(list[i][0], 0) : -1 };
}

function character(ctx: C, xIn: unknown, y: number, size: number, o: Opts = {}): Record<string, unknown> {
  const S = Math.max(8, num(size, 400));
  const t = num(o.t, 0);
  const mv = Array.isArray(xIn) ? (xIn as unknown[]) : Array.isArray(o.move) ? (o.move as unknown[]) : null;
  let x = typeof xIn === 'number' && Number.isFinite(xIn) ? xIn : 0;
  let speedN = 0;
  let mdir = 0;
  if (mv) {
    x = num(key(t, mv), x);
    const dx = num(key(t + 0.05, mv), x) - num(key(t - 0.05, mv), x);
    speedN = Math.abs(dx / 0.1) / S;
    mdir = Math.sign(dx);
  }
  const pSched = scheduleAt(t, o.pose);
  let pose = resolvePose(pSched.cur ?? 'stand');
  if (mv && speedN > 0.06 && (o.pose === undefined || pose === 'stand')) pose = speedN > 0.9 ? 'run' : 'walk';
  const mSched = scheduleAt(t, o.mood ?? o.face);
  const moodNow = mSched.cur;
  const react = mSched.since >= 0 ? 1 - easeOut(seg(t, mSched.since, mSched.since + 0.28)) : 0;
  const facing = o.facing !== undefined ? num(o.facing, 0) : mv && mdir ? mdir : 0;
  const side = facing !== 0;
  const dir = facing < 0 ? -1 : 1;
  const kid = o.age === 'kid';
  const body = String(o.body ?? 'average');
  const bw = body === 'slim' ? 0.88 : body === 'round' ? 1.18 : body === 'strong' ? 1.12 : 1;
  const r = S * (kid ? 0.155 : 0.13) * num(o.head, 1);
  const out: string | null = o.outline === false ? null : typeof o.outline === 'string' ? o.outline : '#1f1a29';
  const ow = Math.max(1, S * 0.0085);
  const skin = o.skin ?? '#f2c6a0';
  const style = String(o.outfit ?? o.topStyle ?? 'tee');
  const top = o.top ?? o.shirt ?? '#ff6a14';
  const jacket = o.jacket ?? (style === 'suit' ? '#2b3040' : style === 'lab' ? '#f4f6f8' : '#2b2f3a');
  const pants = o.pants ?? (style === 'suit' ? jacket : '#2f3b52');
  const shoes = o.shoes ?? '#1d1d24';
  const hair = o.hair ?? '#3b2a20';
  const hairStyle = String(o.hairStyle ?? 'short');
  const yh0 = -S * (kid ? 0.37 : 0.43);
  const headCy0 = -S + r * 1.02;
  const ys0 = headCy0 + r + S * 0.045;
  const sw = S * 0.125 * bw * (kid ? 0.85 : 1) * (side ? 0.86 : 1);
  const hw = S * (body === 'round' ? 0.122 : 0.098) * (kid ? 0.85 : 1) * (side ? 0.86 : 1);
  const a = S * (kid ? 0.13 : 0.152);
  const b = S * (kid ? 0.125 : 0.142);
  const aw = S * 0.064 * (body === 'strong' ? 1.15 : body === 'slim' ? 0.9 : 1);
  const lw = S * 0.08 * (body === 'round' ? 1.12 : body === 'slim' ? 0.9 : 1);
  const hr = S * 0.038;
  const geo = { ys: ys0, yh: yh0, sw, hw, a, b, head: headCy0, r };
  let ps = posePoints(pose, t, S, side, geo, o);
  if (pSched.prev !== undefined && pSched.since >= 0) {
    const kb = easeBack(seg(t, pSched.since, pSched.since + 0.42));
    if (t < pSched.since + 0.42) ps = blendRig(posePoints(resolvePose(pSched.prev), t, S, side, geo, o), ps, kb);
  }
  if (o.seated && pose !== 'sit' && pose !== 'brace') {
    ps.hip = S * 0.2;
    ps.feet = side ? [[S * 0.24, 0], [S * 0.2, 0]] : [[hw * 0.8, 0], [-hw * 0.8, 0]];
    ps.bob = 0;
  }
  const sit = pose === 'sit' || pose === 'brace' || !!o.seated;
  if (!sit && ['stand', 'present', 'think', 'shrug', 'hips', 'wave', 'point', 'cross', 'facepalm', 'phone', 'hold'].includes(pose)) ps.hip += (0.5 + 0.5 * Math.sin(t * 1.15 + num(o.seed, 0) * 1.3 + x * 0.007)) * S * 0.008;
  const drop = ps.hip;
  const yh = yh0 + drop;
  const lean = side ? ps.lean : 0;
  const up = (p: P): P => {
    const dx = p[0];
    const dy = p[1] + drop - yh;
    return [dx * Math.cos(lean) - dy * Math.sin(lean), yh + dx * Math.sin(lean) + dy * Math.cos(lean)];
  };
  const ys = ys0 - (ps.rise ?? 0);
  const headC = up([0, headCy0 - (ps.rise ?? 0) * 0.3]);
  const shN = up([side ? sw * 0.55 : sw - aw * 0.25, ys + aw * 0.35]);
  const shF = up([side ? -sw * 0.45 : -(sw - aw * 0.25), ys + aw * 0.35]);
  const hipN: P = [side ? hw * 0.25 : hw * 0.52, yh];
  const hipF: P = [side ? -hw * 0.3 : -hw * 0.52, yh];
  const bob = ps.bob;
  const sc = 1;
  const W2 = (p: P): P => [x + dir * sc * p[0], y + sc * (p[1] + bob)];
  let nearT = ps.near;
  if (pose === 'point' && Array.isArray(o.point)) {
    const tg = o.point as P;
    const lx = (num(tg[0], x) - x) * dir;
    const lyy = num(tg[1], y) - y - bob;
    const dx = lx - shN[0];
    const dy = lyy - shN[1];
    const d = Math.hypot(dx, dy) || 1;
    const reach = (a + b) * 0.97;
    nearT = [shN[0] + (dx / d) * reach, shN[1] + (dy / d) * reach];
  } else nearT = up(ps.near);
  let farT = up(ps.far);
  if (side && ['stand', 'wave', 'point', 'present', 'think', 'phone', 'type', 'hold', 'salute', 'facepalm', 'cross', 'reach', 'grab', 'scared', 'kneel', 'crouch', 'sit', 'bow', 'shrug', 'hips', 'run', 'dance', 'swim', 'jump', 'fall'].includes(pose)) farT = up([S * 0.01, yh + S * 0.01]);
  const seedA = num(o.seed, 0) * 1.7 + x * 0.013;
  const anchored = ['hold', 'type', 'phone', 'clap', 'brace', 'grab', 'facepalm', 'cross', 'salute', 'hips', 'swim', 'sit'].includes(pose) || (pose === 'point' && Array.isArray(o.point));
  if (!anchored) {
    const drift = (k: number): P => [Math.sin(t * 1.3 + seedA + k) * S * 0.007, Math.sin(t * 1.7 + seedA * 2 + k) * S * 0.007];
    const dn = drift(0);
    const df = drift(2.1);
    nearT = [nearT[0] + dn[0], nearT[1] + dn[1]];
    farT = [farT[0] + df[0], farT[1] + df[1]];
    const talking = o.talk === true || (typeof o.talk === 'number' && o.talk > 0.05);
    if (talking && ['stand', 'present', 'think', 'shrug', 'wave', 'point'].includes(pose)) {
      const beat = 0.5 + 0.5 * Math.sin(t * 3.1 + seedA);
      const sway = Math.sin(t * 1.9 + seedA);
      if (pose === 'stand' || pose === 'think') {
        const g: P = up([side ? S * 0.16 : sw + S * 0.05, ys + S * 0.16]);
        const k = 0.75;
        nearT = [lerp(nearT[0], g[0], k) + sway * S * 0.025, lerp(nearT[1], g[1], k) - beat * S * 0.05];
      } else {
        nearT = [nearT[0] + sway * S * 0.02, nearT[1] - beat * S * 0.035];
      }
      if (!side && pose === 'stand') {
        const g2: P = up([-(sw + S * 0.03), ys + S * 0.2]);
        farT = [lerp(farT[0], g2[0], 0.45) - Math.sin(t * 2.3 + seedA) * S * 0.015, lerp(farT[1], g2[1], 0.45) - (0.5 + 0.5 * Math.sin(t * 2.7 + seedA + 1)) * S * 0.025];
      }
    }
  }
  const handDir = new Map<string, P>();
  const sleeveFull = style !== 'tee' && style !== 'dress' && style !== 'tank';
  const sleeve = style === 'jacket' || style === 'suit' || style === 'lab' ? jacket : top;
  const armDraw = (sh: P, tg: P, near: boolean) => {
    const fwdElbow = side && ['phone', 'salute', 'facepalm', 'think', 'swim', 'cheer'].includes(pose);
    const pref: P = side ? (fwdElbow ? [0.45, 1] : [near ? -0.35 : -0.6, 1]) : [sh[0] > 0 ? 1 : -1, 0.7];
    const [el, hd] = ikPref(sh, tg, a, b, pref);
    handDir.set(`${hd[0].toFixed(2)},${hd[1].toFixed(2)}`, [hd[0] - el[0], hd[1] - el[1]]);
    const dim = near ? 0 : -0.16;
    const c1 = shade(sleeve, dim);
    if (sleeveFull) strokePath(ctx, [sh, el, hd], aw, c1, out, ow);
    else {
      strokePath(ctx, [sh, el, hd], aw * 0.92, shade(skin, dim), out, ow);
      const mid: P = [lerp(sh[0], el[0], 0.62), lerp(sh[1], el[1], 0.62)];
      strokePath(ctx, [sh, mid], aw * 1.12, c1, out, ow);
    }
    return hd;
  };
  const handDraw = (p: P, near: boolean) => {
    const d = handDir.get(`${p[0].toFixed(2)},${p[1].toFixed(2)}`);
    const col = shade(skin, near ? 0 : -0.12);
    if (!d) {
      circle(ctx, p[0], p[1], hr, col, out ?? undefined, ow);
      return;
    }
    const ang = Math.atan2(d[1], d[0]);
    const ux = Math.cos(ang);
    const uy = Math.sin(ang);
    const thumbSide = (d[0] >= 0 ? -1 : 1) * (side ? -1 : 1);
    const tx = p[0] + ux * hr * 0.15 - uy * thumbSide * hr * 0.75;
    const ty = p[1] + uy * hr * 0.15 + ux * thumbSide * hr * 0.75;
    ellipse(ctx, tx, ty, hr * 0.5, hr * 0.3, col, ang - thumbSide * 0.9, out ?? undefined, ow);
    ellipse(ctx, p[0] + ux * hr * 0.35, p[1] + uy * hr * 0.35, hr * 1.15, hr * 0.88, col, ang, out ?? undefined, ow);
  };
  const legDraw = (hip: P, foot: P, near: boolean) => {
    const pref: P = side ? [1, 0.2] : [hip[0] > 0 ? 0.25 : -0.25, -0.2];
    const ft: P = [foot[0], foot[1] - lw * 0.35];
    const rest = Math.hypot(hip[0] - foot[0], -yh0 - lw * 0.35);
    const thigh = rest * 0.505;
    const shin = rest * 0.5;
    const seatedKnee: P = side ? [hip[0] + thigh, hip[1]] : [hip[0] * 1.35, hip[1] + S * 0.035];
    let [kn, an] = sit ? [seatedKnee, [seatedKnee[0] + (side ? S * 0.01 : 0), -lw * 0.35] as P] : ikPref(hip, ft, thigh, shin, pref);
    if (!side && pose === 'kneel') {
      an = [hip[0] + (near ? S * 0.05 : -S * 0.004), -lw * 0.35];
      kn = near ? [hip[0] + S * 0.085, lerp(hip[1], an[1], 0.32)] : [lerp(hip[0], an[0], 0.5), lerp(hip[1], an[1], 0.5)];
      if (!near) {
        strokePath(ctx, [hip, kn, an], lw, shade(pants, -0.16), out, ow);
        return;
      }
    }
    const c = shade(pants, near ? 0 : -0.16);
    strokePath(ctx, [hip, kn, an], lw, c, out, ow);
    const air = Math.max(0, -lw * 0.35 - an[1]);
    const footAng = side && !sit ? clamp((Math.atan2(an[0] - kn[0], an[1] - kn[1]) * -0.9) * Math.min(1, air / (S * 0.03)), -0.7, 0.7) : 0;
    const sx = side ? an[0] + S * 0.025 * Math.cos(footAng) : an[0] + (hip[0] > 0 ? S * 0.012 : -S * 0.012);
    const sy = an[1] + lw * 0.32 - (side ? S * 0.025 * Math.sin(footAng) : 0);
    ellipse(ctx, sx, sy, S * (side ? 0.06 : 0.048), S * 0.027, shade(shoes, near ? 0 : -0.15), footAng, out ?? undefined, ow);
  };
  const holdW = num(o.holdSize, S * 0.3);
  const holdC = ps.hold ? up(ps.hold) : null;
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  const spin = num(o.angle, 0);
  if (spin) {
    ctx.translate(x, y - S * 0.5);
    ctx.rotate(spin);
    ctx.translate(-x, -(y - S * 0.5));
  }
  if (o.shadow !== false && !sit && !spin) {
    const lift = Math.max(0, -bob) / S;
    ellipse(ctx, x, y + S * 0.005, S * 0.2 * (1 - lift), S * 0.028 * (1 - lift), `rgba(0,0,0,${0.22 * (1 - lift * 2)})`);
  }
  ctx.translate(x, y + bob);
  ctx.scale(dir * sc, sc);
  if (o.chair) {
    const cc = typeof o.chair === 'string' ? o.chair : '#7a5a44';
    rect(ctx, -S * 0.05, yh + lw * 0.4, S * 0.34, S * 0.04, cc, S * 0.01, out ?? undefined, ow);
    rect(ctx, -S * 0.02, yh + lw * 0.4, S * 0.025, -yh - lw * 0.4, shade(cc, -0.2), 0, out ?? undefined, ow);
    rect(ctx, S * 0.25, yh + lw * 0.4, S * 0.025, -yh - lw * 0.4, shade(cc, -0.2), 0, out ?? undefined, ow);
    rect(ctx, -S * 0.07, yh - S * 0.3, S * 0.035, S * 0.34, shade(cc, -0.1), S * 0.01, out ?? undefined, ow);
  }
  drawHair(ctx, headC[0], headC[1], r, hairStyle, hair, t, side, true, out, ow);
  const farHand = side && !(pose === 'type' && !side) ? armDraw(shF, farT, false) : null;
  if (farHand) handDraw(farHand, false);
  legDraw(hipF, ps.feet[1], false);
  legDraw(hipN, ps.feet[0], true);
  const yb = yh0;
  if (style === 'dress') {
    const sk = (p: P) => up(p);
    shapeFill(ctx, () => {
      const p1 = sk([-hw * 1.0, yb - S * 0.06]);
      const p2 = sk([hw * 1.0, yb - S * 0.06]);
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p2[0], p2[1]);
      ctx.lineTo(hw * 1.9, yh + S * 0.16);
      ctx.quadraticCurveTo(0, yh + S * 0.19, -hw * 1.9, yh + S * 0.16);
      ctx.closePath();
    }, top, out, ow, 0.12, hw * 0.6);
  }
  const neckTop = up([side ? r * 0.08 : 0, headCy0 + r * 0.7]);
  const neckBot = up([side ? r * 0.05 : 0, ys + S * 0.01]);
  strokePath(ctx, [neckTop, neckBot], r * 0.5, shade(skin, -0.12), out, ow);
  const torso = () => {
    const q = (px: number, py: number) => up([px, py]);
    if (side) {
      const bk = body === 'round' ? 1.25 : body === 'slim' ? 0.9 : 1;
      const p0 = q(-sw * 0.6, ys + S * 0.025);
      const p1 = q(sw * 0.05, ys - S * 0.03);
      const p2 = q(sw * 0.72, ys + S * 0.03);
      const p3 = q(sw * 0.98 * bk, ys + (yb - ys) * 0.38);
      const p4 = q(hw * 1.12 * bk, ys + (yb - ys) * 0.8);
      const p5 = q(hw * 0.95, yb + S * 0.012);
      const p6 = q(-hw * 1.05, yb + S * 0.012);
      const p7 = q(-sw * 0.82, ys + (yb - ys) * 0.45);
      ctx.beginPath();
      ctx.moveTo(p0[0], p0[1]);
      ctx.quadraticCurveTo(p1[0], p1[1], p2[0], p2[1]);
      ctx.quadraticCurveTo(p3[0], p3[1], p4[0], p4[1]);
      ctx.quadraticCurveTo(p4[0], p5[1], p5[0], p5[1]);
      ctx.lineTo(p6[0], p6[1]);
      ctx.quadraticCurveTo(p7[0], p7[1], p0[0], p0[1]);
      ctx.closePath();
      return;
    }
    const tl = q(-sw, ys + S * 0.035);
    const tr = q(sw, ys + S * 0.035);
    const ctl = q(-sw, ys - S * 0.012);
    const ctr = q(sw, ys - S * 0.012);
    const mtl = q(-sw + S * 0.04, ys - S * 0.012);
    const mtr = q(sw - S * 0.04, ys - S * 0.012);
    const bl = q(-hw - (body === 'round' ? S * 0.02 : 0), yb + S * 0.012);
    const br = q(hw + (body === 'round' ? S * 0.02 : 0), yb + S * 0.012);
    const belly = q(hw * (body === 'round' ? 1.35 : 1.05), (ys + yb) / 2 + S * 0.04);
    const bellyL = q(-hw * (body === 'round' ? 1.35 : 1.05), (ys + yb) / 2 + S * 0.04);
    ctx.beginPath();
    ctx.moveTo(tl[0], tl[1]);
    ctx.quadraticCurveTo(ctl[0], ctl[1], mtl[0], mtl[1]);
    ctx.lineTo(mtr[0], mtr[1]);
    ctx.quadraticCurveTo(ctr[0], ctr[1], tr[0], tr[1]);
    ctx.quadraticCurveTo(belly[0], belly[1], br[0], br[1]);
    ctx.lineTo(bl[0], bl[1]);
    ctx.quadraticCurveTo(bellyL[0], bellyL[1], tl[0], tl[1]);
    ctx.closePath();
  };
  const jacketed = style === 'jacket' || style === 'suit' || style === 'lab';
  shapeFill(ctx, torso, jacketed ? jacket : top, out, ow, 0.14, sw * 0.35);
  if (jacketed) {
    const q = (px: number, py: number) => up([px, py]);
    const open = style === 'lab' ? 0.35 : 0.42;
    const inner = style === 'suit' ? o.shirt ?? '#f4f4f6' : top;
    const l1 = side ? q(sw * 0.12, ys + S * 0.005) : q(-sw * open, ys - S * 0.01);
    const r1 = side ? q(sw * 0.72, ys + S * 0.03) : q(sw * open, ys - S * 0.01);
    const v = q(side ? sw * 0.62 : 0, ys + (yb - ys) * (style === 'suit' ? 0.5 : 0.78));
    ctx.beginPath();
    ctx.moveTo(l1[0], l1[1]);
    ctx.lineTo(r1[0], r1[1]);
    ctx.lineTo(v[0], v[1]);
    ctx.closePath();
    ctx.fillStyle = inner;
    ctx.fill();
    if (out) {
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
    }
    if (style === 'suit' && o.tie !== false) {
      const tc = typeof o.tie === 'string' ? o.tie : '#c0392b';
      const k1 = q(side ? sw * 0.62 : 0, ys + S * 0.012);
      const k2 = q(side ? sw * 0.78 : 0, ys + (yb - ys) * 0.45);
      polygon(ctx, [[k1[0] - S * 0.012, k1[1]], [k1[0] + S * 0.012, k1[1]], [k2[0] + S * 0.018, k2[1] - S * 0.02], [k2[0], k2[1] + S * 0.01], [k2[0] - S * 0.018, k2[1] - S * 0.02]], tc, out ?? undefined, ow * 0.8);
    }
    const lap = (sgn: number) => {
      const p1 = q(sgn * sw * open, ys - S * 0.01);
      const p2 = q(sgn * sw * (open + 0.22), ys + S * 0.07);
      const p3 = q(side ? sw * 0.6 : sgn * sw * 0.08, ys + (yb - ys) * 0.62);
      ctx.beginPath();
      ctx.moveTo(p1[0], p1[1]);
      ctx.lineTo(p2[0], p2[1]);
      ctx.lineTo(p3[0], p3[1]);
      ctx.strokeStyle = out ?? shade(jacket, -0.3);
      ctx.lineWidth = ow * 1.1;
      ctx.stroke();
    };
    if (!side) lap(-1);
    lap(1);
  } else if (style === 'hoodie') {
    const q = (px: number, py: number) => up([px, py]);
    const py = ys + (yb - ys) * 0.7;
    const x0 = side ? sw * 0.05 : -sw * 0.55;
    const x1 = side ? hw * 1.05 : sw * 0.55;
    const pocket = [q(x0, py - S * 0.02), q(x1 - (side ? S * 0.01 : 0), py - S * 0.02), q(x1, py + S * 0.04), q(x0, py + S * 0.04)];
    polygon(ctx, pocket, shade(top, -0.12), out ?? undefined, ow * 0.8);
    const strings = side ? [sw * 0.5] : [-sw * 0.18, sw * 0.18];
    for (const sx of strings) {
      const a1 = q(sx, ys + S * 0.012);
      const a2 = q(sx + (side ? S * 0.006 : 0), ys + S * 0.082);
      line(ctx, a1[0], a1[1], a2[0], a2[1], '#f4f4f6', ow * 1.2);
    }
    if (!side) {
      const hc = q(0, ys - S * 0.005);
      ctx.beginPath();
      ctx.ellipse(hc[0], hc[1], sw * 0.55, S * 0.025, lean, 0, Math.PI);
      ctx.strokeStyle = shade(top, -0.2);
      ctx.lineWidth = S * 0.02;
      ctx.stroke();
    }
  } else if (style === 'shirt') {
    const q = (px: number, py: number) => up([px, py]);
    const c = q(side ? sw * 0.52 : 0, ys + (side ? S * 0.012 : 0));
    polygon(ctx, [[c[0] - S * 0.045, c[1] - S * 0.008], [c[0], c[1] + S * 0.03], [c[0] + S * 0.045, c[1] - S * 0.008]], shade(top, 0.25), out ?? undefined, ow * 0.8);
    for (let i = 1; i < 4; i++) {
      const bp = q(side ? sw * 0.72 : 0, ys + (yb - ys) * (i / 4.2));
      circle(ctx, bp[0], bp[1], S * 0.006, shade(top, -0.3));
    }
  } else if (o.logo) {
    const lp = up([side ? sw * 0.45 : 0, ys + (yb - ys) * 0.42]);
    if (typeof o.logo === 'function') {
      ctx.save();
      ctx.translate(lp[0], lp[1]);
      ctx.scale(dir, 1);
      (o.logo as (c: C, x: number, y: number, s: number) => void)(ctx, 0, 0, sw * 0.8);
      ctx.restore();
    } else {
      ctx.save();
      ctx.translate(lp[0], lp[1]);
      ctx.scale(dir, 1);
      text(ctx, String(o.logo), 0, 0, { size: sw * 0.42, color: o.logoColor ?? shade(top, 0.6), weight: 800 });
      ctx.restore();
    }
  }
  const drawHeld = () => {
    if (pose === 'hold' && typeof o.hold === 'function' && holdC) {
      ctx.save();
      ctx.translate(holdC[0], holdC[1]);
      ctx.scale(dir, 1);
      try {
        (o.hold as (c: C, x: number, y: number, w: number, t: number) => void)(ctx, 0, 0, holdW, t);
      } finally {
        ctx.restore();
      }
    } else if (pose === 'phone' && ps.hold) {
      const pc = up(ps.hold as P);
      rect(ctx, pc[0] - S * 0.022, pc[1] - S * 0.05, S * 0.044, S * 0.085, '#15151c', S * 0.008, out ?? undefined, ow);
      rect(ctx, pc[0] - S * 0.016, pc[1] - S * 0.043, S * 0.032, S * 0.07, o.screen ?? '#7cc4ff', S * 0.005);
    }
  };
  let handN: P | null = null;
  let handF: P | null = farHand;
  const sideFarFront = false;
  if (sideFarFront) {
    handF = armDraw(shF, farT, false);
    handDraw(handF, false);
  }
  const raised = side && pose !== 'hold' && pose !== 'phone' && pose !== 'swim' && nearT[1] < shN[1] - S * 0.04 && nearT[0] < headC[0] + r * 0.75;
  if (raised) {
    handN = armDraw(shN, nearT, true);
    handDraw(handN, true);
  }  ctx.save();
  ctx.translate(headC[0], headC[1]);
  ctx.rotate(ps.tilt * 0.5 + num(o.tilt, 0));
  if (react > 0) ctx.scale(1 + react * 0.12, 1 + react * 0.12);
  ctx.translate(-headC[0], -headC[1]);
  const hx = headC[0];
  const hy = headC[1];
  if (!side) {
    ellipse(ctx, hx - r * 0.97, hy + r * 0.1, r * 0.15, r * 0.2, skin, 0, out ?? undefined, ow);
    ellipse(ctx, hx + r * 0.97, hy + r * 0.1, r * 0.15, r * 0.2, skin, 0, out ?? undefined, ow);
  }
  shapeFill(ctx, () => {
    ctx.beginPath();
    ctx.ellipse(hx, hy, r * (body === 'round' ? 1.04 : 0.97), r, 0, 0, TAU);
  }, skin, out, ow, 0.08, hx + r * 0.45);
  if (side) {
    ellipse(ctx, hx - r * 0.36, hy + r * 0.2, r * 0.11, r * 0.15, skin, 0, shade(skin, -0.32), ow * 0.7);
    ctx.beginPath();
    ctx.arc(hx - r * 0.35, hy + r * 0.2, r * 0.06, Math.PI * 0.6, Math.PI * 1.5);
    ctx.strokeStyle = shade(skin, -0.3);
    ctx.lineWidth = r * 0.035;
    ctx.stroke();
  }
  drawFace(ctx, hx, hy, r, { ...o, mood: moodNow, skin, hair }, t, side, out, ow);
  drawHair(ctx, hx, hy, r, hairStyle, hair, t, side, false, out, ow);
  const hat = String(o.hat ?? '');
  if (hat) drawHat(ctx, hx, hy, r, HAT_KINDS.includes(hat) ? hat : 'cap', o.hatColor ?? (HAT_KINDS.includes(hat) ? '#e63946' : hat), side, out, ow);
  ctx.restore();
  if (!side) {
    handF = armDraw(shF, farT, true);
    handN = armDraw(shN, nearT, true);
    drawHeld();
    handDraw(handF, true);
    handDraw(handN, true);
  } else if (!raised) {
    handN = armDraw(shN, nearT, true);
    drawHeld();
    handDraw(handN, true);
  }  ctx.restore();
  const head = W2(headC);
  const box = Object.assign([x - S * 0.28, y - S * 1.02 + bob, x + S * 0.28, y], { x: x - S * 0.28, y: y - S * 1.02 + bob, w: S * 0.56, h: S * 1.02 - bob });
  if (PROBE.on && !spin) PROBE.items.push({ kind: 'face', label: String(o.name ?? 'the character'), box: worldBox(ctx, head[0] - r, head[1] - r * 1.05, head[0] + r, head[1] + r * 0.95), alpha: ctx.globalAlpha * clamp(num(o.alpha, 1), 0, 1) });
  return {
    head: [head[0], head[1], r],
    top: head[1] - r * 1.1,
    hands: [handN ? W2(handN) : null, handF ? W2(handF) : null],
    hold: holdC ? W2(holdC) : null,
    box,
  };
}

type Paint = (ctx: C, x: number, y: number, w: number, h: number) => void;

function inBox(ctx: C, x: number, y: number, w: number, h: number, r: number, fn: unknown) {
  if (typeof fn !== 'function') return;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, r));
  ctx.clip();
  try {
    (fn as Paint)(ctx, x, y, w, h);
  } finally {
    ctx.restore();
  }
}

function glass(ctx: C, x: number, y: number, w: number, h: number, k = 0.12) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, `rgba(255,255,255,${k})`);
  g.addColorStop(0.45, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function smoothPath(points: number[][], closed = true): Path2D {
  const pts = points.filter((p) => Array.isArray(p) && p.length >= 2);
  const p = new Path2D();
  if (pts.length < 3) {
    pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
    return p;
  }
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (closed) {
    const m0 = mid(pts[pts.length - 1], pts[0]);
    p.moveTo(m0[0], m0[1]);
    for (let i = 0; i < pts.length; i++) {
      const m = mid(pts[i], pts[(i + 1) % pts.length]);
      p.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    p.closePath();
  } else {
    p.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const m = mid(pts[i], pts[i + 1]);
      p.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    p.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  return p;
}

function shapeOf(shape: unknown, smooth: boolean): { path: Path2D | null; size: number } {
  if (shape instanceof Path2D) return { path: shape, size: 0 };
  if (typeof shape === 'string') {
    const nums = (shape.match(/-?\d*\.?\d+(e-?\d+)?/gi) ?? []).map(Number);
    let w = 0;
    if (nums.length >= 4) {
      const xs = nums.filter((_, i) => i % 2 === 0);
      const ys = nums.filter((_, i) => i % 2 === 1);
      w = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    }
    try {
      return { path: new Path2D(shape), size: w };
    } catch {
      return { path: null, size: 0 };
    }
  }
  if (Array.isArray(shape)) {
    const pts = shape.filter((p) => Array.isArray(p) && p.length >= 2) as number[][];
    if (pts.length < 2) return { path: null, size: 0 };
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (smooth) return { path: smoothPath(pts, true), size };
    const p = new Path2D();
    pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
    p.closePath();
    return { path: p, size };
  }
  return { path: null, size: 0 };
}

function toon(ctx: C, shape: unknown, fill: unknown, o: Opts = {}) {
  ctx.save();
  if (o.x !== undefined || o.y !== undefined) ctx.translate(num(o.x, 0), num(o.y, 0));
  if (o.angle) ctx.rotate(num(o.angle, 0));
  if (o.scale !== undefined) {
    const s = o.scale;
    if (Array.isArray(s)) ctx.scale(num(s[0], 1), num(s[1], 1));
    else ctx.scale(num(s, 1), num(s, 1));
  }
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  const color = typeof fill === 'string' || fill instanceof CanvasGradient ? fill : '#cccccc';
  const outline = o.outline === false ? null : typeof o.outline === 'string' ? o.outline : '#1f1a29';
  try {
    if (typeof shape === 'function') {
      (shape as (c: C) => void)(ctx);
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = outline;
        ctx.lineWidth = num(o.width, 3);
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      return;
    }
    const { path, size } = shapeOf(shape, o.smooth === true);
    if (!path) return;
    ctx.fillStyle = color;
    ctx.fill(path);
    const d = num(o.depth, Math.max(2, size * 0.07));
    const light = String(o.light ?? 'left');
    const lx = light === 'right' ? 1 : light === 'top' ? 0 : -1;
    const lyy = light === 'bottom' ? 1 : -1;
    const rim = (amount: number, col: string, flip: number) => {
      if (amount <= 0) return;
      ctx.save();
      ctx.clip(path);
      const hole = new Path2D();
      hole.rect(-1e5, -1e5, 2e5, 2e5);
      hole.addPath(path, new DOMMatrix([1, 0, 0, 1, lx * d * flip, lyy * d * flip]));
      ctx.fillStyle = col;
      ctx.globalAlpha *= amount;
      ctx.fill(hole, 'evenodd');
      ctx.restore();
    };
    if (o.shade !== false) rim(num(o.shade, 0.22), '#140a28', 1);
    if (o.highlight !== false) rim(num(o.highlight, 0.18), '#ffffff', -0.45);
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = num(o.width, Math.max(1.5, size * 0.018));
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke(path);
    }
  } finally {
    ctx.restore();
  }
}

function laptop(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const W = Math.max(10, num(w, 500));
  const sh = W * 0.62;
  const open = clamp(num(o.open, 1), 0, 1);
  const body = o.color ?? '#c9ced6';
  const out = o.outline === false ? undefined : o.outline ?? '#20232b';
  const lw = W * 0.005;
  const h = sh * open;
  rect(ctx, x - W / 2, y - h, W, h, shade(body, -0.35), W * 0.03, out, lw);
  if (open > 0.15) {
    const bz = W * 0.03;
    rect(ctx, x - W / 2 + bz, y - h + bz, W - bz * 2, h - bz * 1.6, o.screenColor ?? '#0e1117', W * 0.012);
    inBox(ctx, x - W / 2 + bz, y - h + bz, W - bz * 2, h - bz * 1.6, W * 0.012, o.screen);
    glass(ctx, x - W / 2 + bz, y - h + bz, W - bz * 2, h - bz * 1.6, 0.07);
  }
  polygon(ctx, [[x - W * 0.56, y + W * 0.035], [x + W * 0.56, y + W * 0.035], [x + W * 0.5, y], [x - W * 0.5, y]], body, out, lw);
  rect(ctx, x - W * 0.08, y + W * 0.004, W * 0.16, W * 0.012, shade(body, -0.15), W * 0.006);
  return { screen: [x - W / 2 + W * 0.03, y - h + W * 0.03, W - W * 0.06, h - W * 0.048] };
}

function phone(ctx: C, x: number, y: number, h: number, o: Opts = {}) {
  const Hh = Math.max(10, num(h, 600));
  const W = Hh * 0.49;
  const out = o.outline === false ? undefined : o.outline ?? '#101014';
  ctx.save();
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  rect(ctx, -W / 2, -Hh / 2, W, Hh, o.color ?? '#16161c', W * 0.16, out, Hh * 0.006);
  const bz = W * 0.045;
  rect(ctx, -W / 2 + bz, -Hh / 2 + bz, W - bz * 2, Hh - bz * 2, o.screenColor ?? '#0b0d12', W * 0.12);
  inBox(ctx, -W / 2 + bz, -Hh / 2 + bz, W - bz * 2, Hh - bz * 2, W * 0.12, o.screen);
  rect(ctx, -W * 0.15, -Hh / 2 + bz * 1.8, W * 0.3, W * 0.075, '#000000', W * 0.04);
  glass(ctx, -W / 2, -Hh / 2, W, Hh, 0.06);
  ctx.restore();
  return { screen: [x - W / 2 + bz, y - Hh / 2 + bz, W - bz * 2, Hh - bz * 2] };
}

function screen(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const bz = num(o.bezel, Math.min(w, h) * 0.025);
  const out = o.outline === false ? undefined : o.outline ?? '#0b0b10';
  if (o.stand !== false && o.stand !== undefined) {
    rect(ctx, x + w / 2 - w * 0.03, y + h, w * 0.06, h * 0.18, shade(o.color ?? '#20222a', 0.1), 0, out, w * 0.003);
    rect(ctx, x + w / 2 - w * 0.14, y + h * 1.17, w * 0.28, h * 0.04, o.color ?? '#20222a', h * 0.02, out, w * 0.003);
  }
  if (o.glow) {
    ctx.save();
    ctx.shadowColor = typeof o.glow === 'string' ? o.glow : 'rgba(120,170,255,0.6)';
    ctx.shadowBlur = Math.max(w, h) * 0.08;
    rect(ctx, x, y, w, h, o.color ?? '#20222a', bz);
    ctx.restore();
  }
  rect(ctx, x, y, w, h, o.color ?? '#20222a', bz, out, w * 0.003);
  rect(ctx, x + bz, y + bz, w - bz * 2, h - bz * 2, o.screenColor ?? '#05070b', bz * 0.5);
  inBox(ctx, x + bz, y + bz, w - bz * 2, h - bz * 2, bz * 0.5, o.screen ?? o.content);
  glass(ctx, x + bz, y + bz, w - bz * 2, h - bz * 2, 0.05);
  return { x: x + bz, y: y + bz, w: w - bz * 2, h: h - bz * 2 };
}

function podium(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const W = Math.max(10, num(w, 300));
  const H = W * 1.05;
  const c = o.color ?? '#23262f';
  const out = o.outline === false ? undefined : o.outline ?? '#0c0d12';
  const lw = W * 0.008;
  rect(ctx, x - W * 0.55, y - W * 0.04, W * 1.1, W * 0.06, shade(c, -0.2), W * 0.02, out, lw);
  polygon(ctx, [[x - W * 0.42, y - W * 0.02], [x + W * 0.42, y - W * 0.02], [x + W * 0.5, y - H], [x - W * 0.5, y - H]], c, out, lw);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + W * 0.12, y - W * 0.02);
  ctx.lineTo(x + W * 0.42, y - W * 0.02);
  ctx.lineTo(x + W * 0.5, y - H);
  ctx.lineTo(x + W * 0.16, y - H);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fill();
  ctx.restore();
  polygon(ctx, [[x - W * 0.58, y - H], [x + W * 0.58, y - H], [x + W * 0.5, y - H - W * 0.12], [x - W * 0.5, y - H - W * 0.12]], shade(c, 0.15), out, lw);
  if (o.accent) rect(ctx, x - W * 0.46, y - H + W * 0.04, W * 0.92, W * 0.025, o.accent);
  if (typeof o.logo === 'function') (o.logo as (c: C, x: number, y: number, s: number) => void)(ctx, x, y - H * 0.55, W * 0.5);
  else if (o.logo) text(ctx, String(o.logo), x, y - H * 0.55, { size: W * 0.14, color: o.logoColor ?? '#ffffff', weight: 800, maxWidth: W * 0.8 });
  if (o.mic !== false) {
    ctx.strokeStyle = '#3a3d47';
    ctx.lineWidth = W * 0.018;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + W * 0.15, y - H - W * 0.1);
    ctx.quadraticCurveTo(x + W * 0.1, y - H - W * 0.4, x - W * 0.02, y - H - W * 0.48);
    ctx.stroke();
    ellipse(ctx, x - W * 0.05, y - H - W * 0.5, W * 0.05, W * 0.035, '#15161b', -0.5);
  }
  return { top: y - H - W * 0.12, width: W * 1.16 };
}

function desk(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const W = Math.max(10, num(w, 600));
  const c = o.color ?? '#a36b45';
  const out = o.outline === false ? undefined : o.outline ?? '#2a1d16';
  const lw = W * 0.004;
  const legH = num(o.height, W * 0.42);
  rect(ctx, x - W * 0.45, y, W * 0.035, legH, shade(c, -0.25), 0, out, lw);
  rect(ctx, x + W * 0.415, y, W * 0.035, legH, shade(c, -0.25), 0, out, lw);
  rect(ctx, x - W / 2, y - W * 0.035, W, W * 0.05, c, W * 0.01, out, lw);
  rect(ctx, x - W / 2, y + W * 0.012, W, W * 0.012, shade(c, -0.3));
}

function plant(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = num(size, 200);
  const t = num(o.t, 0);
  const out = o.outline === false ? undefined : o.outline ?? '#1b2a1e';
  const leaf = o.color ?? '#3fa66b';
  for (let i = 0; i < 7; i++) {
    const a = -Math.PI / 2 + (i - 3) * 0.32 + Math.sin(t * 1.3 + i) * 0.04;
    const len = s * (0.55 + rand(i * 3.1) * 0.35);
    ctx.save();
    ctx.translate(x, y - s * 0.32);
    ctx.rotate(a + Math.PI / 2);
    ellipse(ctx, 0, -len / 2, s * 0.09, len / 2, i % 2 ? leaf : shade(leaf, -0.15), 0, out, s * 0.012);
    ctx.restore();
  }
  polygon(ctx, [[x - s * 0.22, y - s * 0.36], [x + s * 0.22, y - s * 0.36], [x + s * 0.17, y], [x - s * 0.17, y]], o.pot ?? '#e07a5f', out, s * 0.012);
}

function mic(ctx: C, x: number, y: number, h: number, o: Opts = {}) {
  const Hh = num(h, 400);
  line(ctx, x, y, x, y - Hh, '#2c2f38', Hh * 0.025);
  ellipse(ctx, x, y, Hh * 0.12, Hh * 0.025, '#2c2f38');
  rect(ctx, x - Hh * 0.045, y - Hh * 1.17, Hh * 0.09, Hh * 0.2, o.color ?? '#1b1c22', Hh * 0.045);
  for (let i = 0; i < 4; i++) line(ctx, x - Hh * 0.035, y - Hh * 1.13 + i * Hh * 0.025, x + Hh * 0.035, y - Hh * 1.13 + i * Hh * 0.025, '#5a5e6b', Hh * 0.006);
}

function spotlight(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const color = o.color ?? 'rgba(255,240,210,0.35)';
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.08, y);
  ctx.lineTo(x + w * 0.08, y);
  ctx.lineTo(x + w / 2, y + h);
  ctx.lineTo(x - w / 2, y + h);
  ctx.closePath();
  ctx.filter = `blur(${Math.max(2, w * 0.04).toFixed(0)}px)`;
  ctx.fill();
  ctx.filter = 'none';
  ellipse(ctx, x, y + h, w / 2, w * 0.08, color);
  ctx.restore();
}

function contact(ctx: C, x: number, y: number, w: number, alpha = 0.3) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, w / 2);
  g.addColorStop(0, `rgba(0,0,0,${clamp(num(alpha, 0.3), 0, 1)})`);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, 0.18);
  ctx.translate(-x, -y);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, w / 2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function stage(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const accent = o.accent ?? '#4da3ff';
  const wall = o.wall ?? '#07080d';
  const tall = H > W;
  const floorY = num(o.floor, H * (tall ? 0.72 : 0.74));
  sky(ctx, W, H, shade(wall, 0.06), wall);
  const sw = num(o.screenW, W * (tall ? 0.86 : 0.62));
  const shh = sw * 9 / 16;
  const sx = W / 2 - sw / 2;
  const sy = num(o.screenY, tall ? H * 0.1 : H * 0.07);
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = sw * 0.12;
  rect(ctx, sx, sy, sw, shh, '#000000', sw * 0.012);
  ctx.restore();
  rect(ctx, sx, sy, sw, shh, o.screenColor ?? '#05060a', sw * 0.012);
  inBox(ctx, sx, sy, sw, shh, sw * 0.012, o.screen);
  if (o.lights !== false) {
    for (let i = 0; i < 4; i++) {
      const lx = W * (0.12 + i * 0.253);
      spotlight(ctx, lx + Math.sin(t * 0.6 + i * 1.7) * W * 0.03, -H * 0.02, W * 0.34, floorY + H * 0.02, { color: i % 2 ? 'rgba(255,255,255,0.10)' : alpha(accent, 0.14) });
    }
  }
  const fg = ctx.createLinearGradient(0, floorY, 0, H);
  fg.addColorStop(0, o.floorColor ?? '#14161f');
  fg.addColorStop(1, '#040408');
  ctx.fillStyle = fg;
  ctx.fillRect(0, floorY, W, H - floorY);
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.beginPath();
  ctx.rect(0, floorY, W, H - floorY);
  ctx.clip();
  ctx.translate(0, floorY * 2);
  ctx.scale(1, -1);
  ctx.filter = `blur(${Math.round(W * 0.006)}px)`;
  rect(ctx, sx, sy, sw, shh, accent, sw * 0.012);
  ctx.restore();
  line(ctx, 0, floorY, W, floorY, alpha(accent, 0.4), Math.max(1, H * 0.002));
  if (o.audience !== false) {
    const n = Math.round(W / (tall ? 90 : 75));
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i <= n; i++) {
        const hx = (i + (row ? 0.5 : 0) + (rand(i * 7 + row) - 0.5) * 0.4) * (W / n);
        const hr = H * (row ? 0.05 : 0.038) * (0.85 + rand(i * 3 + row) * 0.3);
        const hy = H - (row ? hr * 0.45 : hr * 2.1) + Math.sin(t * 2 + i) * hr * 0.03;
        const c = row ? '#000000' : '#07080c';
        circle(ctx, hx, hy, hr, c);
        ellipse(ctx, hx, hy + hr * 1.9, hr * 1.7, hr * 1.2, c);
      }
    }
  }
  return { floorY, screen: { x: sx, y: sy, w: sw, h: shh } };
}

function studio(ctx: C, W: number, H: number, o: Opts = {}) {
  const c = o.color ?? '#2a2f45';
  const floorY = num(o.floor, H * 0.78);
  const g = ctx.createRadialGradient(W / 2, H * 0.4, 0, W / 2, H * 0.4, Math.max(W, H) * 0.8);
  g.addColorStop(0, shade(c, 0.25));
  g.addColorStop(1, shade(c, -0.45));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const f = ctx.createLinearGradient(0, floorY - H * 0.1, 0, H);
  f.addColorStop(0, 'rgba(0,0,0,0)');
  f.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = f;
  ctx.fillRect(0, floorY - H * 0.1, W, H);
  return { floorY };
}

function room(ctx: C, W: number, H: number, o: Opts = {}) {
  const t = num(o.t, 0);
  const wall = o.wall ?? '#f3e9dc';
  const floorC = o.floor ?? '#b9895e';
  const floorY = num(o.floorY, H * 0.74);
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, W, floorY);
  const g = ctx.createLinearGradient(0, 0, 0, floorY);
  g.addColorStop(0, 'rgba(0,0,0,0.08)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, floorY);
  if (o.window !== false) {
    const ww = W * 0.24;
    const wh = H * 0.32;
    const wx = num(o.windowX, W * 0.68);
    const wy = H * 0.14;
    rect(ctx, wx - W * 0.01, wy - W * 0.01, ww + W * 0.02, wh + W * 0.02, '#ffffff', W * 0.006);
    const sk = ctx.createLinearGradient(0, wy, 0, wy + wh);
    const night = o.night === true;
    sk.addColorStop(0, night ? '#0b1033' : '#7ec8ff');
    sk.addColorStop(1, night ? '#2a2366' : '#cdeeff');
    rect(ctx, wx, wy, ww, wh, sk as unknown as string, W * 0.004);
    ctx.save();
    ctx.beginPath();
    ctx.rect(wx, wy, ww, wh);
    ctx.clip();
    if (night) moon(ctx, wx + ww * 0.7, wy + wh * 0.3, ww * 0.09);
    else cloud(ctx, wx + ((t * 12) % (ww * 1.4)) - ww * 0.2, wy + wh * 0.35, ww * 0.35);
    ctx.restore();
    line(ctx, wx + ww / 2, wy, wx + ww / 2, wy + wh, '#ffffff', W * 0.006);
    line(ctx, wx, wy + wh / 2, wx + ww, wy + wh / 2, '#ffffff', W * 0.006);
  }
  if (o.shelf !== false) {
    const sx = W * 0.12;
    const sy = H * 0.3;
    rect(ctx, sx, sy, W * 0.2, H * 0.012, shade(floorC, -0.2), H * 0.004);
    const books = ['#e76f51', '#2a9d8f', '#e9c46a', '#264653', '#f4a261'];
    for (let i = 0; i < 5; i++) rect(ctx, sx + W * 0.01 + i * W * 0.025, sy - H * (0.055 + rand(i) * 0.02), W * 0.02, H * (0.055 + rand(i) * 0.02), books[i], W * 0.002);
  }
  ctx.fillStyle = floorC;
  ctx.fillRect(0, floorY, W, H - floorY);
  ctx.fillStyle = shade(floorC, -0.12);
  for (let i = 0; i < 9; i++) ctx.fillRect(0, floorY + (H - floorY) * (i / 9) ** 1.6, W, Math.max(1, H * 0.002));
  rect(ctx, 0, floorY - H * 0.015, W, H * 0.015, shade(wall, -0.12));
  return { floorY };
}

function gradient(ctx: C, W: number, H: number, colors: unknown, angle = 90) {
  const list = (Array.isArray(colors) && colors.length ? colors : ['#1e1b4b', '#7c3aed']).map(String);
  const a = (num(angle, 90) * Math.PI) / 180;
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.hypot(W, H) / 2;
  const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  list.forEach((c, i) => g.addColorStop(list.length === 1 ? 0 : i / (list.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function blobs(ctx: C, W: number, H: number, t: number, colors: unknown, o: Opts = {}) {
  const list = (Array.isArray(colors) && colors.length ? colors : ['#ff6a14', '#7c3aed', '#06b6d4', '#ec4899']).map(String);
  ctx.save();
  ctx.filter = `blur(${Math.round(Math.min(W, H) * num(o.blur, 0.09))}px)`;
  list.forEach((c, i) => {
    const px = W * (0.5 + 0.38 * Math.sin(t * 0.23 * num(o.speed, 1) + i * 2.1));
    const py = H * (0.5 + 0.34 * Math.cos(t * 0.19 * num(o.speed, 1) + i * 1.3));
    ctx.globalAlpha = num(o.alpha, 0.75);
    circle(ctx, px, py, Math.max(W, H) * (0.22 + 0.06 * Math.sin(t * 0.4 + i)), c);
  });
  ctx.restore();
}

const ICON: Record<string, string> = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M9 6v12M15 6v12',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
  fire: 'M12 21c-3.9 0-7-2.8-7-6.6 0-3.3 2.4-5.2 3.6-7.6.4 2 1.6 3 2.4 3.4C11 6.6 12.6 4.2 15 3c-.3 2.4.8 4.2 2.2 5.8 1.2 1.4 1.8 3 1.8 4.9C19 17.9 16 21 12 21z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c.8-4 4-6 8-6s7.2 2 8 6',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.6-3.4 3.2-5.2 6.5-5.2s5.9 1.8 6.5 5.2M16 4.3a3.5 3.5 0 0 1 0 6.6M18 14.9c2 .6 3.2 2.3 3.5 5.1',
  chat: 'M4 5h16v11H9l-5 4z',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.3-4.3',
  home: 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13a7.4 7.4 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.8-1L14.9 3h-4l-.4 2.6a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4L6.6 11a7.4 7.4 0 0 0 0 2l-2.1 1.6 2 3.4 2.4-1c.5.4 1.1.8 1.7 1l.4 2.6h4l.4-2.6c.6-.2 1.2-.6 1.7-1l2.4 1 2-3.4z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  shield: 'M12 3l7 3v5.2c0 4.3-2.9 7.9-7 9.8-4.1-1.9-7-5.5-7-9.8V6z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  money: 'M12 3v18M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.4 4.5 3.2-2 3-4.5 3-4.5-1.3-4.5-3',
  cart: 'M3 4h2l2.4 11h10.4L20 7H6.3M9 20h.01M17 20h.01',
  gift: 'M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-1-3-5-4-5-1.5S12 7 12 7zm0 0c1-3 5-4 5-1.5S12 7 12 7z',
  trophy: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M9 17h6v4H9z',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01',
  rocket: 'M12 3c3.5 2 5 5.5 5 9l-2 4H9l-2-4c0-3.5 1.5-7 5-9zM12 9.5h.01M9 16l-3 3M15 16l3 3M10 20h4',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z',
  brain: 'M9 4.6A2.6 2.6 0 0 0 6.6 7v.3A2.9 2.9 0 0 0 4.4 10a3 3 0 0 0 1.8 7 3 3 0 0 0 3 2.6 2.4 2.4 0 0 0 2.8-1.7V6.4A2.3 2.3 0 0 0 9 4.6zM15 4.6A2.6 2.6 0 0 1 17.4 7v.3a2.9 2.9 0 0 1 2.2 2.7 3 3 0 0 1-1.8 7 3 3 0 0 1-3 2.6 2.4 2.4 0 0 1-2.8-1.7',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
  cpu: 'M7 7h10v10H7zM9.5 9.5h5v5h-5zM9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3',
  phone: 'M7 3h10v18H7zM11 18h2',
  laptop: 'M5 5h14v10H5zM3 19h18l-2-4H5z',
  camera: 'M4 7h4l2-2h4l2 2h4v12H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  cloud: 'M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1-.5 8.5z',
  drop: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  leaf: 'M5 19c0-9 6-14 15-14 0 9-5 15-14 15zM5 19l8-8',
  pin: 'M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  plane: 'M21 15.5l-8-4.5V5a1.5 1.5 0 0 0-3 0v6l-8 4.5V17l8-2.5v4.5l-2 1.5V22l3.5-1 3.5 1v-1.5l-2-1.5v-4.5l8 2.5z',
  car: 'M5 16h14M3 16v-3l2-5h14l2 5v3M7 16a2 2 0 1 0 0 .1M17 16a2 2 0 1 0 0 .1',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5h.01',
  question: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
  thumb: 'M7 11v9H4v-9zM7 11l4-8c1.7 0 2.5 1.2 2.2 2.8L12.6 9H19a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.8 20H7',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  key: 'M14 10a4 4 0 1 1-1.2-2.8L21 7v3h-2v2h-2v2h-3',
  wifi: 'M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01',
  battery: 'M3 8h15v8H3zM21 11v2M5 10h6v4H5z',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  book: 'M4 5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2zM4 19V5',
  flag: 'M5 21V4M5 4h12l-2 4 2 4H5',
  medal: 'M8 3l4 6 4-6M12 21a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  spark: 'M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z',
};

function icon(ctx: C, name: string, x: number, y: number, size: number, o: Opts = {}) {
  const d = ICON[String(name)] ?? ICON.spark;
  const s = num(size, 64) / 24;
  ctx.save();
  ctx.translate(x - 12 * s, y - 12 * s);
  ctx.scale(s, s);
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  const p = new Path2D(d);
  if (o.fill) {
    ctx.fillStyle = o.fill;
    ctx.fill(p);
  }
  ctx.strokeStyle = o.color ?? '#ffffff';
  ctx.lineWidth = num(o.width, 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(p);
  ctx.restore();
}

function badge(ctx: C, x: number, y: number, r: number, o: Opts = {}) {
  const k = clamp(num(o.k, 1), 0, 1);
  const s = easeBack(k);
  if (s <= 0.001) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  if (o.glow) {
    ctx.shadowColor = o.color ?? '#ff6a14';
    ctx.shadowBlur = r * 0.8;
  }
  circle(ctx, 0, 0, r, o.color ?? '#ff6a14', o.ring ?? undefined, r * 0.08);
  ctx.shadowBlur = 0;
  if (o.icon) icon(ctx, String(o.icon), 0, 0, r * 1.05, { color: o.fg ?? '#ffffff', width: 2.2 });
  else if (o.text !== undefined) text(ctx, String(o.text), 0, r * 0.04, { size: r * 1.0, color: o.fg ?? '#ffffff', weight: 900 });
  ctx.restore();
}

function card(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const r = num(o.radius, Math.min(w, h) * 0.08);
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  if (o.shadow !== false) {
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = Math.min(w, h) * 0.12;
    ctx.shadowOffsetY = Math.min(w, h) * 0.04;
  }
  rect(ctx, x, y, w, h, o.color ?? (o.glass ? 'rgba(255,255,255,0.10)' : '#1b1d26'), r);
  ctx.shadowColor = 'transparent';
  if (o.glass || o.border) rect(ctx, x, y, w, h, undefined, r, o.border ?? 'rgba(255,255,255,0.22)', Math.max(1, Math.min(w, h) * 0.006));
  if (o.accent) rect(ctx, x, y + r, Math.max(3, w * 0.012), h - r * 2, o.accent, 2);
  const pad = num(o.pad, Math.min(w, h) * 0.12);
  let cx = x + pad;
  if (o.icon) {
    const isz = Math.min(h - pad * 2, w * 0.22);
    badge(ctx, cx + isz / 2, y + h / 2, isz / 2, { icon: o.icon, color: o.iconColor ?? o.accent ?? '#ff6a14' });
    cx += isz + pad * 0.7;
  }
  const tw = x + w - pad - cx;
  if (o.title) text(ctx, String(o.title), cx, y + (o.body ? h * 0.38 : h / 2), { size: num(o.size, h * 0.2), color: o.titleColor ?? '#ffffff', weight: 800, align: 'left', maxWidth: tw });
  if (o.body) text(ctx, String(o.body), cx, y + h * 0.66, { size: num(o.size, h * 0.2) * 0.68, color: o.bodyColor ?? 'rgba(255,255,255,0.72)', weight: 500, align: 'left', maxWidth: tw });
  ctx.restore();
  return { x, y, w, h };
}

function wordsOf(ctx: C, str: string, maxW: number): string[][] {
  const out: string[][] = [];
  for (const para of str.split('\n')) {
    let cur: string[] = [];
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = [...cur, w];
      if (cur.length && maxW > 0 && ctx.measureText(next.join(' ')).width > maxW) {
        out.push(cur);
        cur = [w];
      } else cur = next;
    }
    out.push(cur);
  }
  return out;
}

function title(ctx: C, str: unknown, x: number, y: number, o: Opts = {}): Record<string, number> {
  const size = num(o.size, 96);
  const k = clamp(num(o.k, 1), 0, 1);
  const style = String(o.style ?? 'rise');
  const weight = o.weight ?? 800;
  const font = `${weight} ${size}px ${fontOf(o.font)}`;
  ctx.save();
  ctx.font = font;
  const s = o.upper ? String(str ?? '').toUpperCase() : String(str ?? '');
  const lines = wordsOf(ctx, s, num(o.maxWidth, 0));
  const lh = size * num(o.lineHeight, 1.08);
  const align = String(o.align ?? 'center');
  const color = o.color ?? '#ffffff';
  const accent = o.accent ?? '#ffd23f';
  const marks = new Set((Array.isArray(o.highlight) ? o.highlight : o.highlight ? [o.highlight] : []).map((w: unknown) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
  const space = ctx.measureText(' ').width;
  type Wd = { w: string; x: number; y: number; width: number; i: number; line: number };
  const words: Wd[] = [];
  let maxLine = 0;
  const top = y - ((lines.length - 1) * lh) / 2;
  lines.forEach((ln, li) => {
    const widths = ln.map((w) => ctx.measureText(w).width);
    const lw = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, ln.length - 1);
    maxLine = Math.max(maxLine, lw);
    let cx = align === 'left' ? x : align === 'right' ? x - lw : x - lw / 2;
    ln.forEach((w, i) => {
      words.push({ w, x: cx, y: top + li * lh, width: widths[i], i: words.length, line: li });
      cx += widths[i] + space;
    });
  });
  const n = Math.max(1, words.length);
  const x0 = align === 'left' ? x : align === 'right' ? x - maxLine : x - maxLine / 2;
  const box = { x: x0, y: top - size * 0.6, w: maxLine, h: lines.length * lh + size * 0.2 };
  if (o.box) {
    const pad = size * 0.32;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, k * 3);
    rect(ctx, box.x - pad, box.y - pad * 0.4, box.w * (style === 'wipe' ? easeOut(k) : 1) + pad * 2, box.h + pad * 0.8, typeof o.box === 'string' ? o.box : 'rgba(0,0,0,0.55)', size * 0.22);
    ctx.restore();
  }
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const total = words.reduce((a, w) => a + w.w.length, 0);
  let typed = Math.floor(k * total + 1e-6);
  const stagger = style === 'words' || style === 'rise' || style === 'slide' || style === 'drop' ? 0.65 / n : 0;
  const whole = style === 'pop' ? easeBack(k) : style === 'stamp' ? 1 + (1 - easeOut(k)) * 1.4 : 1;
  if (whole !== 1) {
    const cx = box.x + box.w / 2;
    const cy = y;
    ctx.translate(cx, cy);
    ctx.scale(whole, whole);
    ctx.translate(-cx, -cy);
  }
  if (style === 'fade' || style === 'stamp') ctx.globalAlpha *= Math.min(1, k * 2.5);
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  for (const wd of words) {
    let str2 = wd.w;
    if (style === 'type') {
      if (typed <= 0) break;
      str2 = wd.w.slice(0, typed);
      typed -= wd.w.length;
    }
    const p = stagger ? easeOut(seg(k, wd.i * stagger, wd.i * stagger + 0.35)) : style === 'type' ? 1 : k > 0 ? 1 : 0;
    if (p <= 0.001) continue;
    const key = wd.w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const hot = marks.has(key);
    ctx.save();
    let dx = 0;
    let dy = 0;
    if (style === 'rise') {
      ctx.beginPath();
      ctx.rect(wd.x - size, wd.y - lh * 0.62, wd.width + size * 2, lh * 1.24);
      ctx.clip();
      dy = (1 - p) * lh;
    } else if (style === 'drop') {
      dy = -(1 - p) * lh * 1.2;
      ctx.globalAlpha *= p;
    } else if (style === 'slide') {
      dx = -(1 - p) * size * 1.5;
      ctx.globalAlpha *= p;
    } else if (style === 'words') {
      const sc = easeBack(p);
      const cx = wd.x + wd.width / 2;
      ctx.translate(cx, wd.y);
      ctx.scale(sc, sc);
      ctx.translate(-cx, -wd.y);
      ctx.globalAlpha *= Math.min(1, p * 2);
    } else if (style === 'glitch') {
      const j = (1 - k) * size * 0.12;
      ctx.globalAlpha *= Math.min(1, k * 3);
      if (j > 0.5) {
        ctx.fillStyle = 'rgba(255,0,90,0.7)';
        ctx.fillText(str2, wd.x + j * Math.sin(k * 40 + wd.i), wd.y);
        ctx.fillStyle = 'rgba(0,220,255,0.7)';
        ctx.fillText(str2, wd.x - j * Math.cos(k * 37 + wd.i), wd.y);
      }
    }
    if (hot && o.marker) {
      const mw = (wd.width + size * 0.2) * easeOut(seg(p, 0.2, 1));
      rect(ctx, wd.x - size * 0.1 + dx, wd.y - size * 0.42 + dy, mw, size * 0.84, typeof o.marker === 'string' ? o.marker : accent, size * 0.12);
    }
    if (o.shadow) {
      ctx.shadowColor = typeof o.shadow === 'string' ? o.shadow : 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = size * 0.18;
      ctx.shadowOffsetY = size * 0.05;
    }
    if (o.outline) {
      ctx.strokeStyle = typeof o.outline === 'string' ? o.outline : '#000000';
      ctx.lineWidth = num(o.outlineWidth, size * 0.16);
      ctx.strokeText(str2, wd.x + dx, wd.y + dy);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = hot ? (o.marker ? o.markerText ?? '#111111' : accent) : color;
    ctx.fillText(str2, wd.x + dx, wd.y + dy);
    ctx.restore();
  }
  if (style === 'type' && k < 1 && Math.floor(num(o.t, k * 8) * 2.5) % 2 === 0) {
    const last = words[Math.min(words.length - 1, Math.max(0, words.findIndex((_, i) => words.slice(0, i + 1).reduce((a, w) => a + w.w.length, 0) >= Math.floor(k * total))))];
    if (last) {
      const done = Math.floor(k * total) - words.slice(0, last.i).reduce((a, w) => a + w.w.length, 0);
      const cw = ctx.measureText(last.w.slice(0, Math.max(0, done))).width;
      rect(ctx, last.x + cw + size * 0.04, last.y - size * 0.4, size * 0.07, size * 0.8, accent);
    }
  }
  ctx.restore();
  return box;
}

function captions(ctx: C, W: number, H: number, t: number, lines: unknown, o: Opts = {}) {
  const src = lines && typeof lines === 'object' && !Array.isArray(lines) && Array.isArray((lines as Opts).lines) ? ((lines as Opts).lines as unknown[]) : Array.isArray(lines) ? (lines as unknown[]) : [];
  const norm = src.filter((l) => Array.isArray(l) && l.length >= 2) as unknown[][];
  const list = norm.map((l, i) => (typeof l[1] === 'number' ? [num(l[0], 0), num(l[1], 0), String(l[2] ?? '')] : [num(l[0], 0), i + 1 < norm.length ? num(norm[i + 1][0], 0) - 0.05 : num(l[0], 0) + Math.max(1.5, String(l[1]).split(/\s+/).length * 0.38), String(l[1] ?? '')])) as [number, number, string][];
  const tim = lines && typeof lines === 'object' && !Array.isArray(lines) && Array.isArray((lines as Opts).timing) ? ((lines as Opts).timing as unknown[][]) : null;
  const per = Math.max(1, Math.round(num(o.words, 3)));
  let words: string[];
  let wi: number;
  let pageStart: number;
  if (tim && tim.length) {
    const cur = tim.find((l) => t >= num(l[0], 0) && t < num(l[1], 0) + 0.3);
    if (!cur) return;
    words = String(cur[2] ?? '').split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const wt = (Array.isArray(cur[3]) ? cur[3] : []) as unknown[][];
    const startOf = (n: number) => num(wt[clamp(n, 0, wt.length - 1)]?.[1], num(cur[0], 0));
    let k = 0;
    for (let n = 0; n < wt.length; n++) if (t >= startOf(n) - 0.04) k = n;
    const toShown = (n: number) => (wt.length === words.length || !wt.length ? n : Math.floor((n / wt.length) * words.length));
    const toSpoken = (n: number) => (wt.length === words.length || !wt.length ? n : Math.floor((n / words.length) * wt.length));
    wi = clamp(wt.length ? toShown(k) : Math.floor(((t - num(cur[0], 0)) / Math.max(0.1, num(cur[1], 0) - num(cur[0], 0))) * words.length), 0, words.length - 1);
    pageStart = wt.length ? startOf(toSpoken(Math.floor(wi / per) * per)) : num(cur[0], 0);
  } else {
    const cur = list.find((l) => t >= num(l[0], 0) && t < num(l[1], 0));
    if (!cur) return;
    const [a, b, str] = cur;
    words = String(str).split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const span = (b - a) / words.length;
    wi = clamp(Math.floor((t - a) / span), 0, words.length - 1);
    pageStart = a + Math.floor(wi / per) * per * span;
  }
  const page = Math.floor(wi / per);
  const shown = words.slice(page * per, page * per + per);

  const size = num(o.size, Math.min(W, H) * (H > W ? 0.085 : 0.07));
  const yy = num(o.y, H * (H > W ? 0.68 : 0.82));
  const accent = o.accent ?? '#ffe14d';
  const upper = o.upper !== false;
  ctx.save();
  ctx.font = `${o.weight ?? 900} ${size}px ${fontOf(o.font)}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const txt = shown.map((w) => (upper ? w.toUpperCase() : w));
  const sp = ctx.measureText(' ').width + size * 0.13;
  const ws = txt.map((w) => ctx.measureText(w).width);
  const maxW = W * 0.86;
  const rows: number[][] = [[]];
  let rw = 0;
  ws.forEach((w, i) => {
    if (rows[rows.length - 1].length && rw + sp + w > maxW) {
      rows.push([]);
      rw = 0;
    }
    rows[rows.length - 1].push(i);
    rw += (rw ? sp : 0) + w;
  });
  const pop = easeBack(seg(t, pageStart, pageStart + 0.12));
  rows.forEach((row, ri) => {
    const width = row.reduce((s2, i) => s2 + ws[i], 0) + sp * (row.length - 1);
    let cx = W / 2 - width / 2;
    const cy = yy + (ri - (rows.length - 1) / 2) * size * 1.15;
    for (const i of row) {
      const gi = page * per + i;
      const active = gi === wi;
      ctx.save();
      const sc = (active ? 1.1 : 1) * (0.85 + 0.15 * pop);
      ctx.translate(cx + ws[i] / 2, cy);
      ctx.scale(sc, sc);
      ctx.translate(-(cx + ws[i] / 2), -cy);
      if (o.style === 'box' && active) rect(ctx, cx - size * 0.12, cy - size * 0.58, ws[i] + size * 0.24, size * 1.16, accent, size * 0.18);
      ctx.strokeStyle = o.outline ?? '#000000';
      ctx.lineWidth = size * 0.2;
      if (o.style !== 'box') ctx.strokeText(txt[i], cx, cy);
      ctx.fillStyle = active ? (o.style === 'box' ? '#000000' : accent) : o.color ?? '#ffffff';
      ctx.fillText(txt[i], cx, cy);
      ctx.restore();
      cx += ws[i] + sp;
    }
  });
  ctx.restore();
}

function counter(ctx: C, x: number, y: number, from: number, to: number, k: number, o: Opts = {}) {
  const v = lerp(num(from, 0), num(to, 0), easeOut(clamp(num(k, 1), 0, 1)));
  const d = Math.max(0, Math.round(num(o.decimals, 0)));
  const str = `${o.prefix ?? ''}${o.compact ? compact(v) : fmtNum(v, d)}${o.suffix ?? ''}`;
  return text(ctx, str, x, y, { size: num(o.size, 120), color: o.color ?? '#ffffff', weight: o.weight ?? 900, align: o.align, shadow: o.shadow, stroke: o.outline });
}

function lowerThird(ctx: C, x: number, y: number, k: number, name: string, sub: string, o: Opts = {}) {
  const size = num(o.size, 46);
  const p = easeOut(clamp(num(k, 1), 0, 1));
  ctx.save();
  ctx.font = `800 ${size}px ${FONT}`;
  const w = Math.max(ctx.measureText(String(name ?? '')).width, ctx.measureText(String(sub ?? '')).width * 0.62) + size * 1.2;
  ctx.beginPath();
  ctx.rect(x, y - size * 1.1, w * p + size * 0.3, size * 2.4);
  ctx.clip();
  rect(ctx, x, y - size * 0.95, size * 0.16, size * 2.1, o.accent ?? '#ff6a14');
  rect(ctx, x + size * 0.16, y - size * 0.95, w, size * 1.2, o.color ?? 'rgba(10,10,16,0.82)');
  text(ctx, String(name ?? ''), x + size * 0.5, y - size * 0.35, { size, color: '#ffffff', weight: 800, align: 'left' });
  if (sub) {
    rect(ctx, x + size * 0.16, y + size * 0.25, w * 0.8, size * 0.9, o.subColor ?? 'rgba(255,255,255,0.92)');
    text(ctx, String(sub), x + size * 0.5, y + size * 0.7, { size: size * 0.6, color: '#111111', weight: 700, align: 'left' });
  }
  ctx.restore();
}

function steps(ctx: C, x: number, y: number, w: number, items: unknown, k: number, o: Opts = {}) {
  const list = (Array.isArray(items) ? items : []).map((s) => (typeof s === 'string' ? { text: s } : (s as Opts)));
  const n = Math.max(1, list.length);
  const gap = num(o.gap, w * 0.17);
  const size = num(o.size, w * 0.055);
  const accent = o.accent ?? '#ff6a14';
  const active = num(o.active, -1);
  list.forEach((s, i) => {
    const p = easeOut(seg(clamp(num(k, 1), 0, 1), (i / n) * 0.8, (i / n) * 0.8 + 0.3));
    if (p <= 0) return;
    const yy = y + i * gap;
    ctx.save();
    ctx.globalAlpha *= p * (active >= 0 && active !== i ? 0.45 : 1);
    ctx.translate((1 - p) * -w * 0.08, 0);
    badge(ctx, x + size * 0.9, yy, size * 0.9, { k: p, text: s.icon ? undefined : String(i + 1), icon: s.icon, color: active === i ? accent : o.badgeColor ?? accent });
    text(ctx, String(s.text ?? ''), x + size * 2.3, yy - (s.sub ? size * 0.35 : 0), { size, color: o.color ?? '#ffffff', weight: 800, align: 'left', maxWidth: w - size * 2.5 });
    if (s.sub) text(ctx, String(s.sub), x + size * 2.3, yy + size * 0.55, { size: size * 0.62, color: o.subColor ?? 'rgba(255,255,255,0.7)', weight: 500, align: 'left', maxWidth: w - size * 2.5 });
    ctx.restore();
  });
}

function callout(ctx: C, tx: number, ty: number, x: number, y: number, label: string, k: number, o: Opts = {}) {
  const p = clamp(num(k, 1), 0, 1);
  if (p <= 0) return;
  const color = o.color ?? '#ffffff';
  const size = num(o.size, 40);
  const lp = easeOut(seg(p, 0, 0.6));
  circle(ctx, tx, ty, size * 0.22 * easeBack(seg(p, 0, 0.3)), color);
  ctx.save();
  ctx.globalAlpha *= 0.5 * (1 - seg(p, 0.3, 1));
  circle(ctx, tx, ty, size * (0.3 + seg(p, 0, 1) * 0.8), undefined, color, size * 0.06);
  ctx.restore();
  const mx = lerp(tx, x, lp);
  const my = lerp(ty, y, lp);
  line(ctx, tx, ty, mx, my, color, size * 0.07);
  const tp = easeOut(seg(p, 0.5, 1));
  if (tp > 0) {
    ctx.save();
    ctx.globalAlpha *= tp;
    const right = x >= tx;
    const b = title(ctx, label, x + (right ? size * 0.3 : -size * 0.3), y, { size, color: o.textColor ?? color, weight: 800, align: right ? 'left' : 'right', k: tp, style: 'fade', box: o.box ?? 'rgba(0,0,0,0.6)', maxWidth: num(o.maxWidth, size * 9) });
    ctx.restore();
    return b;
  }
  return null;
}

function connector(ctx: C, x1: number, y1: number, x2: number, y2: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 1), 0, 1);
  const bend = num(o.bend, 0.25);
  const mx = (x1 + x2) / 2 - (y2 - y1) * bend;
  const my = (y1 + y2) / 2 + (x2 - x1) * bend;
  const pts: number[][] = [];
  for (let i = 0; i <= 40; i++) {
    const u = (i / 40) * p;
    pts.push([(1 - u) * (1 - u) * x1 + 2 * (1 - u) * u * mx + u * u * x2, (1 - u) * (1 - u) * y1 + 2 * (1 - u) * u * my + u * u * y2]);
  }
  ctx.save();
  if (o.dash) ctx.setLineDash(Array.isArray(o.dash) ? o.dash : [num(o.width, 6) * 2.2, num(o.width, 6) * 1.6]);
  ctx.beginPath();
  pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
  ctx.strokeStyle = o.color ?? '#ffffff';
  ctx.lineWidth = num(o.width, 6);
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.setLineDash([]);
  if (p > 0.05 && o.head !== false) {
    const a = pts[pts.length - 1];
    const b = pts[pts.length - 3] ?? pts[0];
    const ang = Math.atan2(a[1] - b[1], a[0] - b[0]);
    const s = num(o.width, 6) * 3;
    polygon(ctx, [[a[0] + Math.cos(ang) * s * 0.5, a[1] + Math.sin(ang) * s * 0.5], [a[0] - Math.cos(ang - 0.55) * s, a[1] - Math.sin(ang - 0.55) * s], [a[0] - Math.cos(ang + 0.55) * s, a[1] - Math.sin(ang + 0.55) * s]], o.color ?? '#ffffff');
  }
  ctx.restore();
}

function split(ctx: C, W: number, H: number, k: number, left: unknown, right: unknown, o: Opts = {}) {
  const p = easeOut(clamp(num(k, 1), 0, 1));
  const vert = H > W && o.vertical !== false;
  const half = (vert ? H : W) / 2;
  const cut = half * p;
  const side = (fn: unknown, x: number, y: number, w: number, h: number) => {
    if (typeof fn !== 'function') return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    try {
      (fn as Paint)(ctx, x, y, w, h);
    } finally {
      ctx.restore();
    }
  };
  if (vert) {
    side(left, 0, half - cut, W, half);
    side(right, 0, half, W, cut);
  } else {
    side(left, half - cut, 0, half, H);
    side(right, half, 0, cut, H);
  }
  if (o.divider !== false) {
    ctx.save();
    ctx.fillStyle = o.color ?? '#ffffff';
    if (vert) ctx.fillRect(0, half - 3, W * p, 6);
    else ctx.fillRect(half - 3, 0, 6, H * p);
    ctx.restore();
  }
  if (o.vs) badge(ctx, W / 2, H / 2, Math.min(W, H) * 0.07, { k: seg(num(k, 1), 0.5, 1), text: String(o.vs), color: o.vsColor ?? '#ff3b5c' });
}

function appWindow(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}, content?: unknown) {
  const dark = o.dark !== false;
  const r = num(o.radius, Math.min(w, h) * 0.035);
  const bar = num(o.bar, Math.max(28, h * 0.075));
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  if (o.shadow !== false) {
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = Math.min(w, h) * 0.08;
    ctx.shadowOffsetY = Math.min(w, h) * 0.03;
  }
  rect(ctx, x, y, w, h, o.color ?? (dark ? '#14151b' : '#ffffff'), r);
  ctx.shadowColor = 'transparent';
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();
  ctx.fillStyle = o.barColor ?? (dark ? '#1f2029' : '#ececf0');
  ctx.fillRect(x, y, w, bar);
  ctx.restore();
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => circle(ctx, x + bar * (0.55 + i * 0.45), y + bar / 2, bar * 0.14, c));
  if (o.url !== undefined) {
    rect(ctx, x + w * 0.22, y + bar * 0.2, w * 0.56, bar * 0.6, dark ? '#2a2b36' : '#ffffff', bar * 0.3);
    text(ctx, String(o.url), x + w / 2, y + bar / 2, { size: bar * 0.34, color: dark ? '#c8cad6' : '#444', weight: 500, maxWidth: w * 0.5 });
  } else if (o.title) text(ctx, String(o.title), x + w / 2, y + bar / 2, { size: bar * 0.38, color: dark ? '#d8dae4' : '#333', weight: 600 });
  rect(ctx, x, y, w, h, undefined, r, dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)', Math.max(1, w * 0.002));
  inBox(ctx, x, y + bar, w, h - bar, 0, content ?? o.content);
  ctx.restore();
  return { x, y: y + bar, w, h: h - bar };
}

const KEYWORDS = new Set('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof in of this true false null undefined def elif lambda pass yield with as print fn let mut pub struct impl use match public private static void int float string bool'.split(' '));

function codeBlock(ctx: C, x: number, y: number, w: number, h: number, code: string, k: number, o: Opts = {}) {
  const src = String(code ?? '');
  const n = Math.floor(clamp(num(k, 1), 0, 1) * src.length);
  const shown = src.slice(0, n);
  const size = num(o.size, Math.max(10, h / 18));
  const lh = size * 1.45;
  const pad = size * 0.9;
  const gutter = o.numbers === false ? 0 : size * 2.4;
  rect(ctx, x, y, w, h, o.bg ?? '#0d1117', num(o.radius, size * 0.5));
  const lines = shown.split('\n');
  const fit = Math.max(1, Math.floor((h - pad * 2) / lh));
  const first = Math.max(0, lines.length - fit);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.font = `500 ${size}px Consolas, "Cascadia Mono", Menlo, monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const theme = { kw: '#ff7b72', str: '#a5d6ff', com: '#8b949e', num: '#79c0ff', fn: '#d2a8ff', tag: '#7ee787', txt: o.color ?? '#e6edf3' };
  const re = /(\/\/.*|#.*|<!--.*?-->|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?|<\/?[a-zA-Z][\w-]*|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*(?=\()|\b[A-Za-z_]\w*\b|\s+|.)/g;
  lines.slice(first).forEach((ln, i) => {
    const ly = y + pad + lh * (i + 0.5);
    if (gutter) {
      ctx.fillStyle = '#6e7681';
      ctx.textAlign = 'right';
      ctx.fillText(String(first + i + 1), x + pad + gutter * 0.6, ly);
      ctx.textAlign = 'left';
    }
    let cx = x + pad + gutter;
    for (const m of ln.match(re) ?? []) {
      const tok = m;
      const c = /^(\/\/|#|<!--)/.test(tok) ? theme.com : /^["'`]/.test(tok) ? theme.str : /^<\/?[a-zA-Z]/.test(tok) ? theme.tag : /^\d/.test(tok) ? theme.num : KEYWORDS.has(tok) ? theme.kw : /^[A-Za-z_]\w*$/.test(tok) && ln.slice(ln.indexOf(tok) + tok.length).startsWith('(') ? theme.fn : theme.txt;
      ctx.fillStyle = c;
      ctx.fillText(tok, cx, ly);
      cx += ctx.measureText(tok).width;
    }
    if (i === lines.length - 1 - first && k < 1 && Math.floor(num(o.t, k * 10) * 2.4) % 2 === 0) rect(ctx, cx + 1, ly - size * 0.55, size * 0.55, size * 1.1, o.caret ?? '#58a6ff');
  });
  ctx.restore();
}

function promptBox(ctx: C, x: number, y: number, w: number, h: number, str: string, k: number, o: Opts = {}) {
  const dark = o.dark !== false;
  const r = num(o.radius, h * 0.32);
  const accent = o.accent ?? '#ff6a14';
  const focus = clamp(num(o.focus, k > 0 ? 1 : 0), 0, 1);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = h * 0.4;
  rect(ctx, x, y, w, h, o.color ?? (dark ? '#1c1d25' : '#ffffff'), r);
  ctx.restore();
  rect(ctx, x, y, w, h, undefined, r, focus > 0 ? mix(dark ? '#3a3b47' : '#d0d0d8', accent, focus) : dark ? '#3a3b47' : '#d0d0d8', Math.max(1.5, h * 0.035));
  const full = String(str ?? '');
  const shown = full.slice(0, Math.floor(clamp(num(k, 1), 0, 1) * full.length));
  const size = num(o.size, h * 0.34);
  const bx = x + w - h * 0.55;
  const tx = x + h * 0.4;
  ctx.save();
  ctx.beginPath();
  ctx.rect(tx, y, bx - h * 0.45 - tx, h);
  ctx.clip();
  ctx.font = `500 ${size}px ${FONT}`;
  const tw = ctx.measureText(shown).width;
  const room = bx - h * 0.5 - tx;
  const off = Math.min(0, room - tw);
  text(ctx, shown || String(o.placeholder ?? 'Ask anything…'), tx + off, y + h / 2, { size, color: shown ? (dark ? '#f2f2f5' : '#16161a') : dark ? '#7d7f8c' : '#9a9aa5', weight: 500, align: 'left' });
  if (focus > 0 && Math.floor(num(o.t, 0) * 2.2) % 2 === 0) rect(ctx, tx + off + tw + size * 0.08, y + h * 0.26, Math.max(2, size * 0.08), h * 0.48, accent);
  ctx.restore();
  const press = clamp(num(o.press, 0), 0, 1);
  circle(ctx, bx, y + h / 2, h * 0.32 * (1 - 0.15 * Math.sin(press * Math.PI)), shown.length ? accent : dark ? '#33343f' : '#e0e0e6');
  icon(ctx, 'up', bx, y + h / 2, h * 0.36, { color: '#ffffff', width: 2.6 });
  return { button: [bx, y + h / 2] };
}

function cursor(ctx: C, x: number, y: number, o: Opts = {}) {
  const s = num(o.size, 40) / 40;
  const click = clamp(num(o.click, 0), 0, 1);
  ctx.save();
  ctx.translate(x, y);
  if (click > 0 && click < 1) {
    ctx.save();
    ctx.globalAlpha *= 1 - click;
    circle(ctx, 0, 0, (10 + 40 * click) * s, undefined, o.ring ?? '#ffffff', 4 * s);
    ctx.restore();
  }
  const sq = 1 - 0.15 * Math.sin(click * Math.PI);
  ctx.scale(s * sq, s * sq);
  if (o.hand) {
    toon(ctx, 'M8 2c1.2 0 2 .9 2 2v9l1-1c1-1 2.6-.6 3 .6l.3.8 1-.4c1.2-.4 2.4.4 2.4 1.6l.8-.2c1.2-.2 2.2.7 2.2 1.9V24c0 4-3 7-7 7h-3c-2.4 0-4.4-1.2-5.6-3.2L1.6 21c-.8-1.2-.3-2.8 1-3.3 1-.4 2 0 2.6.8L6 20V4c0-1.1.9-2 2-2z', o.color ?? '#ffffff', { outline: o.outline ?? '#111111', width: 2, shade: false, highlight: false });
  } else {
    polygon(ctx, [[0, 0], [0, 32], [8, 25], [13.5, 37], [19, 34.5], [13.5, 23], [24, 22]], o.color ?? '#ffffff', o.outline ?? '#111111', 2.6);
  }
  ctx.restore();
}

function notification(ctx: C, x: number, y: number, w: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 1), 0, 1);
  if (p <= 0) return;
  const h = num(o.h, w * 0.2);
  const e = easeBack(seg(p, 0, 0.5));
  const outk = seg(p, num(o.hold, 0.85), 1);
  ctx.save();
  ctx.globalAlpha *= Math.min(1, e * 2) * (1 - outk);
  ctx.translate(0, (1 - e) * -h * 1.4 - outk * h * 0.5);
  card(ctx, x, y, w, h, { glass: o.glass, color: o.color ?? 'rgba(30,31,40,0.92)', radius: h * 0.28, icon: o.icon ?? 'bell', iconColor: o.accent ?? '#ff6a14', title: o.title ?? 'Notification', body: o.body, size: h * 0.24 });
  ctx.restore();
}

function messages(ctx: C, x: number, y: number, w: number, list: unknown, k: number, o: Opts = {}) {
  const items = (Array.isArray(list) ? list : []).map((m) => (Array.isArray(m) ? { from: m[0], text: m[1] } : (m as Opts)));
  const size = num(o.size, w * 0.045);
  const shownF = clamp(num(k, 1), 0, 1) * items.length;
  const gap = size * 0.45;
  let yy = y;
  ctx.save();
  ctx.font = `500 ${size}px ${FONT}`;
  for (let i = 0; i < items.length; i++) {
    const p = clamp(shownF - i, 0, 1);
    const typing = p > 0 && p < 0.5 && items[i].from !== 'me';
    if (p <= 0) break;
    const me = items[i].from === 'me';
    const lines = wrapText(ctx, String(items[i].text ?? ''), w * 0.62);
    const tw = typing ? size * 2.4 : Math.max(...lines.map((l) => ctx.measureText(l).width));
    const bh = typing ? size * 1.6 : lines.length * size * 1.25 + size * 0.7;
    const bw = tw + size * 1.2;
    const bx = me ? x + w - bw : x;
    const e = typing ? easeBack(seg(p, 0, 0.15)) : easeBack(me ? p : seg(p, 0.5, 1));
    ctx.save();
    const ox = me ? bx + bw : bx;
    ctx.translate(ox, yy + bh);
    ctx.scale(Math.max(0.01, e), Math.max(0.01, e));
    ctx.translate(-ox, -(yy + bh));
    rect(ctx, bx, yy, bw, bh, me ? o.me ?? '#2f7bf6' : o.them ?? '#e9e9eb', size * 0.8);
    if (typing) {
      for (let d = 0; d < 3; d++) circle(ctx, bx + size * (0.75 + d * 0.45), yy + bh / 2 - Math.abs(Math.sin(num(o.t, p * 6) * 6 + d)) * size * 0.15, size * 0.13, '#8e8e93');
    } else {
      ctx.fillStyle = me ? o.meText ?? '#ffffff' : o.themText ?? '#111111';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      lines.forEach((l, li) => ctx.fillText(l, bx + size * 0.6, yy + size * 0.35 + size * 1.25 * (li + 0.5)));
    }
    ctx.restore();
    yy += bh + gap;
  }
  ctx.restore();
  return yy;
}

let grainTile: HTMLCanvasElement | null = null;
function grade(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (o.tint) {
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = num(o.tintAmount, 0.35);
    ctx.fillStyle = o.tint;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  const v = num(o.vignette, 0.35);
  if (v > 0) vignette(ctx, W, H, v);
  const gr = num(o.grain, 0.05);
  if (gr > 0) {
    if (!grainTile) {
      grainTile = document.createElement('canvas');
      grainTile.width = 256;
      grainTile.height = 256;
      const g = grainTile.getContext('2d') as C;
      const img = g.createImageData(256, 256);
      for (let i = 0; i < 256 * 256; i++) {
        const n = Math.floor(rand(i * 1.37 + 0.5) * 255);
        img.data[i * 4] = n;
        img.data[i * 4 + 1] = n;
        img.data[i * 4 + 2] = n;
        img.data[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }
    const f = Math.floor(num(t, 0) * 24);
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = clamp(gr, 0, 1);
    const ox = (f * 97) % 256;
    const oy = (f * 61) % 256;
    const sc = Math.max(1, Math.round(Math.min(W, H) / 900));
    for (let y = -oy * sc; y < H; y += 256 * sc) for (let x = -ox * sc; x < W; x += 256 * sc) ctx.drawImage(grainTile, x, y, 256 * sc, 256 * sc);
  }
  ctx.restore();
}

function glow(ctx: C, color: string, blur: number, fn: () => void) {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = num(blur, 30);
  try {
    fn();
  } finally {
    ctx.restore();
  }
}

function rays(ctx: C, x: number, y: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 9));
  const len = num(o.length, 1600);
  const spread = num(o.spread, 0.9);
  const ang = num(o.angle, Math.PI / 2);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const a = ang + (i / Math.max(1, n - 1) - 0.5) * spread + Math.sin(t * 0.4 + i) * 0.02;
    const w = len * (0.04 + rand(i * 3.3) * 0.06);
    const g = ctx.createLinearGradient(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.addColorStop(0, alpha(o.color ?? '#fff3d6', 0.22 * (0.6 + 0.4 * Math.sin(t * 1.3 + i * 2))));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a - 0.5 * w / len) * len, y + Math.sin(a - 0.5 * w / len) * len);
    ctx.lineTo(x + Math.cos(a + 0.5 * w / len) * len, y + Math.sin(a + 0.5 * w / len) * len);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function bokeh(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 18));
  const colors = Array.isArray(o.colors) ? o.colors : [o.color ?? '#ffd59a'];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const r = Math.min(W, H) * num(o.size, 0.05) * (0.5 + rand(i * 2.7) * 1.2);
    const x = ((rand(i * 1.3) * W + t * W * 0.01 * (rand(i) - 0.5) * 4) % (W + r * 2)) - r;
    const y = rand(i * 4.1) * H + Math.sin(t * 0.5 + i) * H * 0.01;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const c = String(colors[i % colors.length]);
    g.addColorStop(0, alpha(c, 0.22));
    g.addColorStop(0.8, alpha(c, 0.12));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function particles(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 80));
  const dir = String(o.dir ?? 'up');
  const speed = num(o.speed, 1);
  const size = num(o.size, Math.min(W, H) * 0.004);
  ctx.save();
  if (o.glow) ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const sp = (0.3 + rand(i * 2.2) * 0.7) * speed * H * 0.08;
    let x = rand(i * 1.7) * W + Math.sin(t * 0.8 + i) * W * 0.01;
    let y = rand(i * 3.9) * H;
    if (dir === 'up') y = (((y - t * sp) % H) + H) % H;
    else if (dir === 'down') y = (y + t * sp) % H;
    else x = (x + t * sp) % W;
    ctx.globalAlpha = (0.3 + 0.7 * rand(i * 5.5)) * (0.6 + 0.4 * Math.sin(t * 2 + i));
    circle(ctx, x, y, size * (0.5 + rand(i * 7.7)), String(Array.isArray(o.colors) ? o.colors[i % o.colors.length] : o.color ?? '#ffffff'));
  }
  ctx.restore();
}

function speedLines(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 60));
  const cx = num(o.x, W / 2);
  const cy = num(o.y, H / 2);
  const R = Math.hypot(W, H) * 0.6;
  ctx.save();
  ctx.strokeStyle = o.color ?? 'rgba(255,255,255,0.6)';
  for (let i = 0; i < n; i++) {
    const a = rand(i * 3.1 + Math.floor(t * 12) * 0.37) * TAU;
    const r0 = R * (0.45 + rand(i * 1.9 + Math.floor(t * 12)) * 0.3);
    ctx.lineWidth = 1 + rand(i) * Math.min(W, H) * 0.006;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.stroke();
  }
  ctx.restore();
}

function shine(ctx: C, x: number, y: number, w: number, h: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 0), 0, 1);
  if (p <= 0 || p >= 1) return;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, num(o.radius, 0));
  ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  const sx = x - w * 0.3 + p * w * 1.6;
  const g = ctx.createLinearGradient(sx - w * 0.15, y, sx + w * 0.15, y + h * 0.3);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.5, `rgba(255,255,255,${num(o.strength, 0.45)})`);
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function water(ctx: C, W: number, H: number, y: number, t: number, o: Opts = {}) {
  const c = o.color ?? '#1f7ab8';
  const layersN = Math.round(num(o.layers, 3));
  for (let l = 0; l < layersN; l++) {
    const yy = y + l * (H - y) * 0.12;
    const amp = (H - y) * 0.035 * (1 + l * 0.4);
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let i = 0; i <= 60; i++) {
      const px = (i / 60) * W;
      ctx.lineTo(px, yy + Math.sin(i * 0.5 + t * (1.2 + l * 0.4) + l) * amp + Math.sin(i * 0.17 - t * 0.7) * amp * 0.6);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fillStyle = shade(c, -l * 0.12);
    ctx.fill();
  }
}

function plane(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = num(size, 400) / 100;
  const body = o.color ?? '#f4f6fa';
  const accent = o.accent ?? '#2f6fe4';
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(num(o.angle, 0));
  ctx.scale((num(o.facing, 1) < 0 ? -1 : 1) * s, s);
  const out = o.outline === false ? false : o.outline ?? '#1f1a29';
  toon(ctx, [[-18, -2], [12, -24], [20, -24], [6, -2]], shade(body, -0.12), { outline: out, width: 1.2 });
  toon(ctx, [[-46, -3], [-38, -22], [-32, -22], [-34, -3]], accent, { outline: out, width: 1.2 });
  toon(ctx, 'M-48 -6 C-48 -10 -40 -12 -30 -12 L36 -12 C46 -12 52 -6 52 0 C52 5 46 8 36 8 L-36 8 C-44 8 -48 4 -48 0 Z', body, { outline: out, width: 1.2 });
  for (let i = 0; i < 9; i++) ellipse(ctx, -24 + i * 6.2, -4, 1.6, 2.1, '#5b6b88');
  toon(ctx, 'M42 -7 C46 -7 49 -5 50 -2 L43 -2 Z', '#2b3446', { outline: false, shade: false });
  rect(ctx, -46, 2, 98, 2.2, accent);
  toon(ctx, [[-14, 2], [14, 2], [26, 22], [18, 22]], shade(body, -0.05), { outline: out, width: 1.2 });
  toon(ctx, 'M6 14 h12 a3.5 3.5 0 0 1 0 7 h-12 a3.5 3.5 0 0 1 0 -7 z', '#c9ced8', { outline: out, width: 1.2 });
  if (o.trail) {
    ctx.globalAlpha = 0.4;
    for (let i = 1; i < 8; i++) circle(ctx, -50 - i * 9, -4 + Math.sin(num(o.t, 0) * 6 + i) * 1.5, 2.5 + i * 0.8, 'rgba(255,255,255,0.6)');
  }
  ctx.restore();
}

function boat(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = num(size, 300) / 100;
  const t = num(o.t, 0);
  ctx.save();
  ctx.translate(x, y + Math.sin(t * 2) * s * 1.5);
  ctx.rotate(Math.sin(t * 1.6) * 0.04);
  ctx.scale((num(o.facing, 1) < 0 ? -1 : 1) * s, s);
  const out = o.outline === false ? false : o.outline ?? '#1f1a29';
  toon(ctx, [[0, -70], [0, -12], [34, -12]], o.sail ?? '#fffaf0', { outline: out, width: 1.4 });
  rect(ctx, -2, -74, 3, 64, '#6b4a2f');
  toon(ctx, [[-45, -12], [48, -12], [36, 8], [-36, 8]], o.color ?? '#c0392b', { outline: out, width: 1.4 });
  rect(ctx, -40, -10, 84, 3, '#ffffff');
  ctx.restore();
}

function frameCopy(ctx: C, slot: number): { g: C; c: HTMLCanvasElement; w: number; h: number } {
  const src = ctx.canvas as HTMLCanvasElement;
  const w = src.width;
  const h = src.height;
  const g = layerCtx(slot, w, h);
  g.drawImage(src, 0, 0);
  return { g, c: layers[slot], w, h };
}

function channel(slot: number, from: HTMLCanvasElement, color: string): HTMLCanvasElement {
  const g = layerCtx(slot, from.width, from.height);
  g.drawImage(from, 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = color;
  g.fillRect(0, 0, from.width, from.height);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(from, 0, 0);
  return layers[slot];
}

const FX_NAMES = ['glitch', 'chromatic', 'vhs', 'film', 'crt', 'scanlines', 'pixelate', 'bloom', 'zoomblur', 'blur', 'bw', 'sepia', 'duotone', 'saturate', 'contrast', 'invert', 'warm', 'cool', 'night', 'dream', 'lightleak', 'letterbox', 'halftone', 'shake', 'flash'];

let halftoneTile: HTMLCanvasElement | null = null;

function fx(ctx: C, W: number, H: number, t: number, name: string, o: Opts = {}) {
  const a = clamp(num(o.amount, 1), 0, 1);
  if (a <= 0.001) return;
  const kind = String(name ?? '').toLowerCase();
  const f = Math.floor(num(t, 0) * 24);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'none';
  ctx.shadowBlur = 0;
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const filterCopy = (filter: string, alphaK = a, op: GlobalCompositeOperation = 'source-over') => {
    const { c } = frameCopy(ctx, 2);
    ctx.globalCompositeOperation = op;
    ctx.globalAlpha = alphaK;
    ctx.filter = filter;
    ctx.drawImage(c, 0, 0);
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };
  const split = (px: number) => {
    const { c } = frameCopy(ctx, 2);
    const r = channel(3, c, '#ff0000');
    const gb = channel(4, c, '#00ffff');
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(gb, -px * 0.5, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(r, px, 0);
    ctx.globalCompositeOperation = 'source-over';
  };
  const lines = (gap: number, alphaK: number) => {
    ctx.fillStyle = `rgba(0,0,0,${alphaK})`;
    for (let y = 0; y < ch; y += gap) ctx.fillRect(0, y, cw, gap / 2);
  };
  const slices = (amp: number, count: number) => {
    const { c } = frameCopy(ctx, 2);
    for (let i = 0; i < count; i++) {
      if (rand(f * 13.1 + i * 7.7) > 0.55) continue;
      const y = rand(f * 3.3 + i * 1.9) * ch;
      const h = ch * (0.01 + rand(f * 5.1 + i) * 0.06);
      const dx = (rand(f * 9.7 + i * 3.1) - 0.5) * 2 * amp;
      ctx.drawImage(c, 0, y, cw, h, dx, y, cw, h);
    }
  };
  switch (kind) {
    case 'glitch':
      split(cw * 0.012 * a * (0.5 + rand(f) * 0.8));
      slices(cw * 0.07 * a, 14);
      if (rand(f * 2.2) > 0.7) {
        ctx.globalAlpha = 0.25 * a;
        ctx.fillStyle = rand(f) > 0.5 ? '#00ffd0' : '#ff2d7a';
        ctx.fillRect(0, rand(f * 4.4) * ch, cw, ch * 0.02);
      }
      break;
    case 'chromatic':
    case 'rgb':
      split(cw * 0.008 * a);
      break;
    case 'vhs': {
      split(cw * 0.004 * a);
      slices(cw * 0.015 * a, 6);
      filterCopy('saturate(0.75) contrast(1.08) blur(0.6px)', a * 0.9);
      lines(4, 0.12 * a);
      const band = ((t * 0.25) % 1.2) - 0.1;
      ctx.globalAlpha = 0.12 * a;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, band * ch, cw, ch * 0.04);
      ctx.globalAlpha = 1;
      if (o.label !== false) {
        ctx.font = `700 ${Math.round(ch * 0.035)}px Consolas, monospace`;
        ctx.fillStyle = `rgba(255,255,255,${0.85 * a})`;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.fillText(String(o.label ?? 'PLAY ▶'), cw * 0.05, ch * 0.05);
      }
      break;
    }
    case 'film': {
      filterCopy(`sepia(${0.35 * a}) contrast(1.06) brightness(${1 + (rand(f) - 0.5) * 0.08 * a})`, 1);
      ctx.globalAlpha = 0.35 * a;
      ctx.fillStyle = '#f4ead0';
      for (let i = 0; i < 3; i++) if (rand(f * 1.3 + i) > 0.5) ctx.fillRect(rand(f * 7.1 + i) * cw, 0, Math.max(1, cw * 0.0012), ch);
      ctx.fillStyle = '#000000';
      for (let i = 0; i < 12; i++) if (rand(f * 2.9 + i * 4.1) > 0.6) {
        ctx.beginPath();
        ctx.arc(rand(f * 3.7 + i) * cw, rand(f * 5.3 + i) * ch, cw * 0.002 * (0.5 + rand(i + f)), 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      grade(ctx, W, H, t, { grain: 0.1 * a, vignette: 0.45 * a });
      return;
    }
    case 'crt':
      split(cw * 0.002 * a);
      lines(3, 0.22 * a);
      filterCopy(`blur(${Math.round(cw * 0.004)}px) brightness(1.3)`, 0.25 * a, 'lighter');
      vignette(ctx, cw, ch, 0.55 * a);
      break;
    case 'scanlines':
      lines(Math.max(2, Math.round(num(o.size, 4))), 0.25 * a);
      break;
    case 'pixelate':
    case 'pixel': {
      const s = Math.max(1, num(o.size, Math.min(cw, ch) * 0.02 * a));
      const { c } = frameCopy(ctx, 2);
      const sw = Math.max(1, Math.round(cw / s));
      const sh = Math.max(1, Math.round(ch / s));
      const g = layerCtx(3, sw, sh);
      g.imageSmoothingEnabled = true;
      g.drawImage(c, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(layers[3], 0, 0, sw, sh, 0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      break;
    }
    case 'bloom':
    case 'glow':
      filterCopy(`blur(${Math.round(cw * 0.012)}px) brightness(1.15)`, 0.55 * a, 'screen');
      break;
    case 'zoomblur': {
      const { c } = frameCopy(ctx, 2);
      const cx = num(o.x, cw / 2);
      const cy = num(o.y, ch / 2);
      for (let i = 1; i <= 6; i++) {
        const s = 1 + (i / 6) * 0.12 * a;
        ctx.globalAlpha = 0.18;
        ctx.setTransform(s, 0, 0, s, cx - cx * s, cy - cy * s);
        ctx.drawImage(c, 0, 0);
      }
      break;
    }
    case 'blur':
      filterCopy(`blur(${(num(o.size, cw * 0.006) * a).toFixed(1)}px)`, 1);
      break;
    case 'bw':
    case 'grayscale':
      filterCopy('grayscale(1) contrast(1.1)', a);
      break;
    case 'sepia':
      filterCopy('sepia(0.9) contrast(1.05)', a);
      break;
    case 'saturate':
      filterCopy(`saturate(${1 + 0.8 * a})`, 1);
      break;
    case 'contrast':
      filterCopy(`contrast(${1 + 0.35 * a})`, 1);
      break;
    case 'invert':
      filterCopy('invert(1)', a);
      break;
    case 'warm':
    case 'cool':
    case 'night': {
      ctx.globalCompositeOperation = kind === 'night' ? 'multiply' : 'soft-light';
      ctx.globalAlpha = (kind === 'night' ? 0.75 : 0.4) * a;
      ctx.fillStyle = kind === 'warm' ? '#ff9a3c' : kind === 'cool' ? '#3c8dff' : '#1d3b8a';
      ctx.fillRect(0, 0, cw, ch);
      break;
    }
    case 'duotone': {
      filterCopy('grayscale(1) contrast(1.15)', 1);
      ctx.globalAlpha = a;
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = o.light ?? '#ffb36b';
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = o.dark ?? '#2a1060';
      ctx.fillRect(0, 0, cw, ch);
      break;
    }
    case 'dream':
      filterCopy(`blur(${Math.round(cw * 0.008)}px) brightness(1.1) saturate(1.2)`, 0.45 * a, 'screen');
      break;
    case 'lightleak': {
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 2; i++) {
        const x = cw * (0.15 + 0.7 * (0.5 + 0.5 * Math.sin(t * 0.35 + i * 2.4)));
        const y = ch * (i ? 0.85 : 0.1);
        const r = Math.max(cw, ch) * 0.55;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, i ? `rgba(255,70,120,${0.45 * a})` : `rgba(255,150,40,${0.55 * a})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, cw, ch);
      }
      break;
    }
    case 'letterbox':
    case 'cinema': {
      const bar = ch * (cw > ch ? 0.12 : 0.08) * easeOut(a);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, cw, bar);
      ctx.fillRect(0, ch - bar, cw, bar);
      break;
    }
    case 'halftone': {
      if (!halftoneTile) {
        halftoneTile = document.createElement('canvas');
        halftoneTile.width = 12;
        halftoneTile.height = 12;
        const g = halftoneTile.getContext('2d') as C;
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 12, 12);
        g.fillStyle = '#000000';
        g.beginPath();
        g.arc(6, 6, 2.6, 0, TAU);
        g.fill();
      }
      const pat = ctx.createPattern(halftoneTile, 'repeat');
      if (pat) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = 0.35 * a;
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, cw, ch);
      }
      break;
    }
    case 'shake': {
      const { c } = frameCopy(ctx, 2);
      const m = Math.min(cw, ch) * 0.02 * a;
      ctx.drawImage(c, (noise(t * 9, 1) - 0.5) * 2 * m, (noise(t * 9, 7) - 0.5) * 2 * m);
      break;
    }
    case 'flash':
      ctx.globalAlpha = a;
      ctx.fillStyle = o.color ?? '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      break;
    default:
      ctx.restore();
      throw new Error(`fx() has no effect "${kind}". Effects: ${FX_NAMES.join(', ')}`);
  }
  ctx.restore();
}

interface Spot { x: number; y: number; s: number; h: number; z: number; size?: number }
interface Shell {
  vx: number;
  vy: number;
  R: number;
  spot: (u: number, z: number) => Spot;
  wall: (side: number, z: number, v: number) => P;
  back: (u: number, v: number) => P;
  floorY: number;
}

const FLAGS: Record<string, string[]> = {
  us: ['#b22234', '#ffffff', '#3c3b6e'], uk: ['#012169', '#ffffff', '#c8102e'], eu: ['#003399', '#ffcc00'], fr: ['#0055a4', '#ffffff', '#ef4135'],
  de: ['#000000', '#dd0000', '#ffce00'], it: ['#009246', '#ffffff', '#ce2b37'], jp: ['#ffffff', '#bc002d'], ca: ['#ff0000', '#ffffff'], pirate: ['#111111', '#ffffff'],
};

function prop(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  const s = Math.max(4, num(size, 100));
  const t = num(o.t, 0);
  const col = (o.color as string) ?? '';
  const out = '#1f1a29';
  const ow = Math.max(1, s * 0.02);
  ctx.save();
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  switch (String(kind).toLowerCase()) {
    case 'coffee':
    case 'mug':
      rect(ctx, -s * 0.32, -s, s * 0.64, s, col || '#ffffff', s * 0.08, out, ow);
      ctx.beginPath();
      ctx.arc(s * 0.36, -s * 0.5, s * 0.18, -Math.PI / 2, Math.PI / 2);
      ctx.strokeStyle = out;
      ctx.lineWidth = s * 0.08;
      ctx.stroke();
      for (let i = 0; i < 2; i++) {
        ctx.globalAlpha = 0.35;
        const k = (t * 0.6 + i * 0.5) % 1;
        circle(ctx, -s * 0.1 + i * s * 0.2 + Math.sin(t * 3 + i) * s * 0.05, -s * (1.15 + k * 0.6), s * 0.1 * (1 - k), '#ffffff');
        ctx.globalAlpha = 1;
      }
      break;
    case 'flag': {
      const f = FLAGS[String(o.kind ?? 'eu')] ?? (Array.isArray(o.kind) ? (o.kind as string[]) : FLAGS.eu);
      const pole = o.pole !== false;
      if (pole) {
        line(ctx, 0, 0, 0, -s, '#c9b27a', s * 0.03);
        circle(ctx, 0, -s, s * 0.035, '#e6cf8f');
      }
      const fw = s * 0.48;
      const fh = s * 0.32;
      const top = -s * 0.96;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= 12; i++) {
        const k = i / 12;
        ctx.lineTo(k * fw, top + Math.sin(t * 4 + k * 5) * s * 0.02 * k);
      }
      for (let i = 12; i >= 0; i--) {
        const k = i / 12;
        ctx.lineTo(k * fw, top + fh + Math.sin(t * 4 + k * 5) * s * 0.02 * k);
      }
      ctx.closePath();
      ctx.clip();
      const key0 = String(o.kind ?? 'eu');
      if (key0 === 'eu') {
        rect(ctx, 0, top - s * 0.05, fw, fh + s * 0.1, f[0]);
        for (let i = 0; i < 12; i++) star(ctx, fw / 2 + Math.cos((i / 12) * TAU) * fh * 0.33, top + fh / 2 + Math.sin((i / 12) * TAU) * fh * 0.33, fh * 0.06, f[1]);
      } else if (key0 === 'us') {
        for (let i = 0; i < 7; i++) rect(ctx, 0, top - s * 0.05 + i * (fh + s * 0.1) / 7, fw, (fh + s * 0.1) / 14, f[0]);
        rect(ctx, 0, top - s * 0.05, fw * 0.42, fh * 0.55, f[2]);
      } else if (key0 === 'uk') {
        rect(ctx, 0, top - s * 0.05, fw, fh + s * 0.1, f[0]);
        line(ctx, 0, top, fw, top + fh, '#ffffff', fh * 0.2);
        line(ctx, fw, top, 0, top + fh, '#ffffff', fh * 0.2);
        rect(ctx, fw * 0.42, top - s * 0.05, fw * 0.16, fh + s * 0.1, '#ffffff');
        rect(ctx, 0, top + fh * 0.38, fw, fh * 0.24, '#ffffff');
        rect(ctx, fw * 0.46, top - s * 0.05, fw * 0.08, fh + s * 0.1, f[2]);
        rect(ctx, 0, top + fh * 0.43, fw, fh * 0.14, f[2]);
      } else if (key0 === 'jp') {
        rect(ctx, 0, top - s * 0.05, fw, fh + s * 0.1, f[0]);
        circle(ctx, fw / 2, top + fh / 2, fh * 0.28, f[1]);
      } else if (key0 === 'de') {
        f.forEach((c, i) => rect(ctx, 0, top - s * 0.05 + i * (fh + s * 0.1) / 3, fw, (fh + s * 0.1) / 3 + 1, c));
      } else {
        f.forEach((c, i) => rect(ctx, (i * fw) / f.length, top - s * 0.05, fw / f.length + 1, fh + s * 0.1, c));
      }
      ctx.restore();
      break;
    }
    case 'suitcase':
    case 'luggage':
    case 'bag':
      rect(ctx, -s * 0.45, -s * 0.8, s * 0.9, s * 0.8, col || '#7a4b2a', s * 0.08, out, ow);
      rect(ctx, -s * 0.16, -s * 0.95, s * 0.32, s * 0.16, 'rgba(0,0,0,0)', s * 0.05, out, s * 0.05);
      rect(ctx, -s * 0.45, -s * 0.5, s * 0.9, s * 0.06, shade(col || '#7a4b2a', -0.25));
      rect(ctx, -s * 0.2, -s * 0.62, s * 0.18, s * 0.1, '#f4f1ea', s * 0.02);
      break;
    case 'briefcase':
      rect(ctx, -s * 0.5, -s * 0.62, s, s * 0.62, col || '#2b2f3a', s * 0.06, out, ow);
      rect(ctx, -s * 0.16, -s * 0.74, s * 0.32, s * 0.14, 'rgba(0,0,0,0)', s * 0.04, out, s * 0.05);
      rect(ctx, -s * 0.06, -s * 0.42, s * 0.12, s * 0.1, '#e6cf8f', s * 0.02);
      break;
    case 'mask':
    case 'oxygen': {
      const sw = Math.sin(t * 3) * s * 0.06;
      line(ctx, 0, -s * 1.6, sw, -s * 0.5, '#e9e9ee', s * 0.04);
      ellipse(ctx, sw, -s * 0.3, s * 0.26, s * 0.3, col || '#ffd23f', 0, out, ow);
      ellipse(ctx, sw, -s * 0.3, s * 0.16, s * 0.18, shade(col || '#ffd23f', -0.15));
      line(ctx, sw - s * 0.26, -s * 0.36, sw + s * 0.26, -s * 0.36, '#e9e9ee', s * 0.03);
      break;
    }
    case 'vest':
    case 'lifevest':
      polygon(ctx, [[-s * 0.4, -s], [-s * 0.12, -s], [0, -s * 0.7], [s * 0.12, -s], [s * 0.4, -s], [s * 0.45, -s * 0.1], [0, 0], [-s * 0.45, -s * 0.1]], col || '#ffb000', out, ow);
      line(ctx, -s * 0.4, -s * 0.4, s * 0.4, -s * 0.4, '#e9e9ee', s * 0.05);
      break;
    case 'parachute': {
      const sway = Math.sin(t * 1.6) * 0.08;
      ctx.rotate(sway);
      const cw = s * 1.1;
      ctx.beginPath();
      ctx.moveTo(-cw, -s * 1.2);
      ctx.quadraticCurveTo(-cw, -s * 2.3, 0, -s * 2.3);
      ctx.quadraticCurveTo(cw, -s * 2.3, cw, -s * 1.2);
      for (let i = 4; i >= -4; i--) ctx.quadraticCurveTo(cw * ((i + 0.5) / 4), -s * 1.32, cw * (i / 4), -s * 1.2);
      ctx.closePath();
      ctx.fillStyle = col || '#ff5d3b';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let i = -3; i <= 3; i += 2) {
        ctx.beginPath();
        ctx.moveTo(cw * (i / 4), -s * 1.22);
        ctx.quadraticCurveTo(cw * (i / 4) * 0.7, -s * 2.1, 0, -s * 2.3);
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = s * 0.05;
        ctx.stroke();
      }
      for (let i = -4; i <= 4; i += 2) line(ctx, cw * (i / 4), -s * 1.2, 0, -s * 0.02, 'rgba(40,40,50,0.7)', Math.max(1, s * 0.012));
      break;
    }
    case 'book':
      rect(ctx, -s * 0.38, -s, s * 0.76, s, col || '#c0392b', s * 0.04, out, ow);
      rect(ctx, -s * 0.38, -s, s * 0.1, s, shade(col || '#c0392b', -0.25));
      rect(ctx, -s * 0.15, -s * 0.8, s * 0.4, s * 0.08, 'rgba(255,255,255,0.6)', s * 0.02);
      break;
    case 'clipboard':
      rect(ctx, -s * 0.36, -s, s * 0.72, s, '#a0703f', s * 0.05, out, ow);
      rect(ctx, -s * 0.28, -s * 0.88, s * 0.56, s * 0.8, '#ffffff', s * 0.02);
      rect(ctx, -s * 0.14, -s * 1.04, s * 0.28, s * 0.12, '#9aa3ad', s * 0.03);
      for (let i = 0; i < 4; i++) rect(ctx, -s * 0.2, -s * (0.7 - i * 0.14), s * 0.4, s * 0.03, '#c3c9d2');
      break;
    case 'money':
    case 'cash':
      for (let i = 0; i < 5; i++) rect(ctx, -s * 0.45, -s * 0.12 * (i + 1), s * 0.9, s * 0.11, i === 4 ? '#43a047' : '#2e7d32', s * 0.02, out, ow * 0.6);
      text(ctx, '$', 0, -s * 0.54, { size: s * 0.12, color: '#c8f7c5', weight: 900, font: 'clean' });
      break;
    case 'trophy':
      rect(ctx, -s * 0.25, -s * 0.12, s * 0.5, s * 0.12, '#5a3a26', s * 0.02);
      rect(ctx, -s * 0.06, -s * 0.4, s * 0.12, s * 0.3, col || '#f5c242');
      ctx.beginPath();
      ctx.moveTo(-s * 0.32, -s);
      ctx.lineTo(s * 0.32, -s);
      ctx.quadraticCurveTo(s * 0.3, -s * 0.42, 0, -s * 0.4);
      ctx.quadraticCurveTo(-s * 0.3, -s * 0.42, -s * 0.32, -s);
      ctx.fillStyle = col || '#f5c242';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      break;
    case 'clock': {
      circle(ctx, 0, -s * 0.5, s * 0.48, '#ffffff', out, ow * 2);
      const hh = (t / 3600) * TAU + num(o.hour, 10) * (TAU / 12);
      const mm = (t / 60) * TAU * 6;
      line(ctx, 0, -s * 0.5, Math.sin(hh) * s * 0.22, -s * 0.5 - Math.cos(hh) * s * 0.22, out, s * 0.05);
      line(ctx, 0, -s * 0.5, Math.sin(mm) * s * 0.34, -s * 0.5 - Math.cos(mm) * s * 0.34, out, s * 0.03);
      break;
    }
    case 'sign': {
      line(ctx, 0, 0, 0, -s * 0.6, '#7a5a3a', s * 0.06);
      rect(ctx, -s * 0.55, -s, s * 1.1, s * 0.42, col || '#f6e7c1', s * 0.04, out, ow);
      if (o.text) text(ctx, String(o.text), 0, -s * 0.79, { size: s * 0.14, color: '#2b2118', weight: 800, font: 'condensed', maxWidth: s * 1 });
      break;
    }
    case 'bottle':
      rect(ctx, -s * 0.16, -s * 0.75, s * 0.32, s * 0.75, col || 'rgba(120,200,255,0.75)', s * 0.08, out, ow);
      rect(ctx, -s * 0.07, -s, s * 0.14, s * 0.28, col || 'rgba(120,200,255,0.75)', s * 0.03, out, ow);
      rect(ctx, -s * 0.16, -s * 0.5, s * 0.32, s * 0.2, '#ffffff');
      break;
    case 'trash':
    case 'bin':
      polygon(ctx, [[-s * 0.32, -s * 0.9], [s * 0.32, -s * 0.9], [s * 0.26, 0], [-s * 0.26, 0]], col || '#7d8a96', out, ow);
      rect(ctx, -s * 0.36, -s, s * 0.72, s * 0.12, shade(col || '#7d8a96', -0.2), s * 0.03, out, ow);
      break;
    case 'lamp':
      line(ctx, 0, 0, 0, -s * 0.8, '#2c2c2c', s * 0.04);
      polygon(ctx, [[-s * 0.22, -s * 0.72], [s * 0.22, -s * 0.72], [s * 0.13, -s], [-s * 0.13, -s]], col || '#f4d8a0', out, ow);
      break;
    case 'pizza':
      polygon(ctx, [[0, 0], [-s * 0.4, -s], [s * 0.4, -s]], '#f6c453', out, ow);
      rect(ctx, -s * 0.42, -s * 1.06, s * 0.84, s * 0.12, '#c8843a', s * 0.06);
      [[-0.12, -0.7], [0.1, -0.5], [0.0, -0.82]].forEach(([a, b]) => circle(ctx, s * a, s * b, s * 0.07, '#c0392b'));
      break;
    case 'extinguisher':
      rect(ctx, -s * 0.16, -s * 0.85, s * 0.32, s * 0.85, '#d32f2f', s * 0.12, out, ow);
      rect(ctx, -s * 0.06, -s, s * 0.12, s * 0.16, '#2b2b2b');
      line(ctx, s * 0.05, -s * 0.95, s * 0.3, -s * 0.6, '#2b2b2b', s * 0.05);
      break;
    case 'rock':
    case 'boulder': {
      const c = col || '#8a8f99';
      polygon(ctx, [[-s * 0.6, 0], [-s * 0.5, -s * 0.45], [-s * 0.15, -s * 0.75], [s * 0.3, -s * 0.65], [s * 0.6, -s * 0.25], [s * 0.55, 0]], c, out, ow);
      polygon(ctx, [[-s * 0.15, -s * 0.75], [s * 0.3, -s * 0.65], [s * 0.1, -s * 0.4], [-s * 0.3, -s * 0.45]], shade(c, 0.15));
      break;
    }
    case 'bush':
    case 'hedge': {
      const c = col || '#3f8f4a';
      for (const [dx, dy, r] of [[-0.35, -0.35, 0.38], [0.35, -0.35, 0.38], [0, -0.55, 0.45]]) circle(ctx, s * dx, s * dy, s * r, shade(c, dx * 0.2), out, ow);
      rect(ctx, -s * 0.6, -s * 0.35, s * 1.2, s * 0.35, shade(c, -0.05));
      break;
    }
    case 'flowers':
    case 'flower':
      for (let i = 0; i < 5; i++) {
        const fx2 = (i - 2) * s * 0.18;
        const fh = s * (0.6 + rand(i) * 0.4);
        line(ctx, fx2, 0, fx2 + Math.sin(t * 2 + i) * s * 0.03, -fh, '#3f8f4a', s * 0.03);
        for (let k = 0; k < 5; k++) circle(ctx, fx2 + Math.cos((k / 5) * TAU) * s * 0.06, -fh + Math.sin((k / 5) * TAU) * s * 0.06, s * 0.05, col || ['#ff6f91', '#ffd23f', '#c86dd7', '#ff8a5c', '#ffffff'][i]);
        circle(ctx, fx2, -fh, s * 0.04, '#ffb703');
      }
      break;
    case 'palm': {
      const sway = Math.sin(t * 1.2) * s * 0.02;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, 0);
      ctx.quadraticCurveTo(s * 0.12, -s * 0.5, s * 0.05 + sway, -s);
      ctx.lineTo(s * 0.11 + sway, -s);
      ctx.quadraticCurveTo(s * 0.2, -s * 0.5, s * 0.06, 0);
      ctx.closePath();
      ctx.fillStyle = '#9a6b3a';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let k = 0; k < 6; k++) {
        const a = -Math.PI / 2 + (k - 2.5) * 0.55 + Math.sin(t * 1.5 + k) * 0.05;
        ctx.save();
        ctx.translate(s * 0.08 + sway, -s);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(s * 0.25, -s * 0.12, s * 0.48, s * 0.06);
        ctx.quadraticCurveTo(s * 0.25, s * 0.02, 0, 0);
        ctx.fillStyle = k % 2 ? '#2f9e4a' : '#3fb55a';
        ctx.fill();
        ctx.strokeStyle = out;
        ctx.lineWidth = ow;
        ctx.stroke();
        ctx.restore();
      }
      for (let k = 0; k < 3; k++) circle(ctx, s * (0.04 + k * 0.04) + sway, -s * 0.96, s * 0.035, '#7a4a22');
      break;
    }
    case 'cactus': {
      const c = col || '#3f9a4a';
      const w = s * 0.18;
      rect(ctx, -w / 2, -s, w, s, c, w / 2, out, ow);
      rect(ctx, -w * 1.8, -s * 0.62, w * 0.7, s * 0.3, c, w * 0.35, out, ow);
      rect(ctx, -w * 1.8, -s * 0.42, w * 1.4, w * 0.6, c, w * 0.3, out, ow);
      rect(ctx, w * 1.1, -s * 0.78, w * 0.7, s * 0.32, c, w * 0.35, out, ow);
      rect(ctx, w * 0.4, -s * 0.52, w * 1.4, w * 0.6, c, w * 0.3, out, ow);
      for (let k = 0; k < 6; k++) line(ctx, -w * 0.15, -s * (0.15 + k * 0.14), w * 0.15, -s * (0.15 + k * 0.14), shade(c, -0.25), ow);
      break;
    }
    case 'mushroom':
      rect(ctx, -s * 0.12, -s * 0.5, s * 0.24, s * 0.5, '#f4ead8', s * 0.08, out, ow);
      ctx.beginPath();
      ctx.ellipse(0, -s * 0.5, s * 0.45, s * 0.38, 0, Math.PI, TAU);
      ctx.closePath();
      ctx.fillStyle = col || '#e53935';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (const [dx, dy] of [[-0.2, -0.65], [0.15, -0.72], [0.28, -0.56]]) circle(ctx, s * dx, s * dy, s * 0.06, '#ffffff');
      break;
    case 'fence':
      fenceRow(ctx, -s, s, 0, s * 0.6, col || '#f4f1ea');
      break;
    case 'mailbox':
      line(ctx, 0, 0, 0, -s * 0.6, '#7a5a3a', s * 0.07);
      rect(ctx, -s * 0.2, -s * 0.85, s * 0.4, s * 0.25, col || '#3e6fd8', s * 0.1, out, ow);
      rect(ctx, s * 0.12, -s * 0.98, s * 0.04, s * 0.15, '#e53935');
      break;
    case 'bench':
      rect(ctx, -s * 0.5, -s * 0.55, s, s * 0.08, '#8a5a3a', s * 0.02, out, ow);
      rect(ctx, -s * 0.5, -s * 0.32, s, s * 0.07, '#8a5a3a', s * 0.02, out, ow);
      line(ctx, -s * 0.42, -s * 0.25, -s * 0.42, 0, '#2b2f3a', s * 0.04);
      line(ctx, s * 0.42, -s * 0.25, s * 0.42, 0, '#2b2f3a', s * 0.04);
      break;
    case 'campfire':
    case 'fire': {
      for (let k = 0; k < 3; k++) rect(ctx, -s * 0.4, -s * (0.08 + k * 0.03), s * 0.8, s * 0.08, '#6b4423', s * 0.04, out, ow * 0.7);
      for (let k = 0; k < 4; k++) {
        const fl = 0.7 + 0.3 * Math.sin(t * 10 + k * 1.7);
        polygon(ctx, [[-s * 0.3 + k * s * 0.15, -s * 0.12], [-s * 0.22 + k * s * 0.15 + Math.sin(t * 6 + k) * s * 0.04, -s * (0.5 + 0.3 * fl)], [-s * 0.12 + k * s * 0.15, -s * 0.12]], k % 2 ? '#ffd23f' : '#ff7a3d');
      }
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(0, -s * 0.3, 0, 0, -s * 0.3, s * 1.5);
      g.addColorStop(0, 'rgba(255,160,60,0.35)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(-s * 1.5, -s * 1.8, s * 3, s * 3);
      ctx.restore();
      break;
    }
    case 'streetlight':
      line(ctx, 0, 0, 0, -s, '#2b2f3a', s * 0.04);
      line(ctx, 0, -s, s * 0.18, -s * 1.04, '#2b2f3a', s * 0.03);
      ellipse(ctx, s * 0.2, -s * 1.02, s * 0.07, s * 0.035, o.night ? '#fff2b0' : '#e8e3d0', 0, out, ow);
      break;
    case 'hydrant':
      rect(ctx, -s * 0.18, -s * 0.8, s * 0.36, s * 0.8, col || '#e53935', s * 0.1, out, ow);
      rect(ctx, -s * 0.3, -s * 0.55, s * 0.6, s * 0.12, col || '#e53935', s * 0.05, out, ow);
      break;
    case 'cone':
      polygon(ctx, [[-s * 0.3, 0], [-s * 0.08, -s], [s * 0.08, -s], [s * 0.3, 0]], col || '#ff7a1a', out, ow);
      rect(ctx, -s * 0.2, -s * 0.55, s * 0.4, s * 0.12, '#ffffff');
      break;
    case 'umbrella': {
      line(ctx, 0, 0, s * 0.05, -s, '#e8e3d8', s * 0.03);
      ctx.beginPath();
      ctx.moveTo(-s * 0.55, -s * 0.85);
      ctx.quadraticCurveTo(s * 0.05, -s * 1.35, s * 0.65, -s * 0.85);
      ctx.closePath();
      ctx.fillStyle = col || '#ff6f61';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let k = 0; k < 3; k++) polygon(ctx, [[-s * 0.55 + k * s * 0.4, -s * 0.85], [s * 0.05, -s * 1.1], [-s * 0.35 + k * s * 0.4, -s * 0.85]], '#ffffff');
      break;
    }
    case 'log':
      rect(ctx, -s * 0.6, -s * 0.3, s * 1.2, s * 0.3, '#8a5a3a', s * 0.15, out, ow);
      ellipse(ctx, s * 0.55, -s * 0.15, s * 0.1, s * 0.15, '#d9b07a', 0, out, ow);
      break;
    case 'snowman':
      circle(ctx, 0, -s * 0.25, s * 0.25, '#ffffff', out, ow);
      circle(ctx, 0, -s * 0.62, s * 0.18, '#ffffff', out, ow);
      circle(ctx, 0, -s * 0.9, s * 0.13, '#ffffff', out, ow);
      polygon(ctx, [[0, -s * 0.9], [s * 0.2, -s * 0.88], [0, -s * 0.86]], '#ff8a3d');
      circle(ctx, -s * 0.05, -s * 0.94, s * 0.02, out);
      circle(ctx, s * 0.05, -s * 0.94, s * 0.02, out);
      rect(ctx, -s * 0.1, -s * 1.12, s * 0.2, s * 0.12, '#1b1b1b');
      rect(ctx, -s * 0.15, -s * 1.02, s * 0.3, s * 0.03, '#1b1b1b');
      break;
    case 'chest':
    case 'treasure':
      rect(ctx, -s * 0.45, -s * 0.5, s * 0.9, s * 0.5, '#8a5a3a', s * 0.04, out, ow);
      ctx.beginPath();
      ctx.ellipse(0, -s * 0.5, s * 0.45, s * 0.22, 0, Math.PI, TAU);
      ctx.fillStyle = '#7a4a2a';
      ctx.fill();
      ctx.stroke();
      rect(ctx, -s * 0.06, -s * 0.56, s * 0.12, s * 0.14, '#f5c242', s * 0.02, out, ow);
      break;
    case 'gift':
    case 'present':
      rect(ctx, -s * 0.4, -s * 0.7, s * 0.8, s * 0.7, col || '#e63946', s * 0.03, out, ow);
      rect(ctx, -s * 0.06, -s * 0.7, s * 0.12, s * 0.7, '#ffd23f');
      rect(ctx, -s * 0.4, -s * 0.42, s * 0.8, s * 0.12, '#ffd23f');
      break;
    case 'ball':
      circle(ctx, 0, -s * 0.5, s * 0.5, col || '#ffffff', out, ow);
      polygon(ctx, Array.from({ length: 5 }, (_, i) => [Math.cos((i / 5) * TAU - Math.PI / 2) * s * 0.18, -s * 0.5 + Math.sin((i / 5) * TAU - Math.PI / 2) * s * 0.18]), '#1b1b1b');
      break;
    case 'guitar':
      ellipse(ctx, 0, -s * 0.25, s * 0.22, s * 0.25, col || '#c96f2a', 0, out, ow);
      ellipse(ctx, 0, -s * 0.5, s * 0.17, s * 0.18, col || '#c96f2a', 0, out, ow);
      circle(ctx, 0, -s * 0.38, s * 0.06, '#2b1d16');
      rect(ctx, -s * 0.03, -s, s * 0.06, s * 0.52, '#5a3a22');
      break;
    case 'phone':
      rect(ctx, -s * 0.25, -s, s * 0.5, s, '#1b1b22', s * 0.06, out, ow);
      rect(ctx, -s * 0.21, -s * 0.94, s * 0.42, s * 0.86, o.night ? '#3e6fd8' : '#8fd3ff', s * 0.03);
      break;
    case 'laptop':
      laptop(ctx, 0, 0, s, { screen: o.screen });
      break;
    default:
      kitNote(`prop("${kind}") does not exist. Props: coffee, flag, suitcase, briefcase, mask, vest, parachute, book, clipboard, money, trophy, clock, sign, bottle, trash, lamp, pizza, extinguisher, rock, bush, flowers, palm, cactus, mushroom, fence, mailbox, bench, campfire, streetlight, hydrant, cone, umbrella, log, snowman, chest, gift, ball, guitar, phone, laptop.`);
      icon(ctx, String(kind), 0, -s * 0.5, s, {});
  }
  ctx.restore();
}

function quad(ctx: C, pts: P[], fill: unknown, stroke?: string, lw = 1) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.fillStyle = fill as string;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
}

function shell(W: number, H: number, vxk: number, vyk: number, R: number, span = W, hk = 0.6, ck = 1): Shell {
  const vx = W * vxk;
  const vy = H * vyk;
  const Z = (z: number) => Math.max(0.4, 1 + clamp(z, -0.3, 1) * (R - 1));
  const roomH = (H - vy) + ck * vy;
  const spot = (u: number, z: number): Spot => {
    const zz = Z(z);
    const h = (roomH * hk) / zz;
    return { x: vx + (u * span) / 2 / zz, y: vy + (H - vy) / zz, s: 1 / zz, h, size: h, z } as Spot;
  };
  const wall = (side: number, z: number, v: number): P => {
    const zz = Z(z);
    return [vx + (side * span) / 2 / zz, lerp(vy + (H - vy) / zz, vy - (ck * vy) / zz, v)];
  };
  const back = (u: number, v: number): P => [vx + (u * span) / 2 / R, lerp(vy + (H - vy) / R, vy - (ck * vy) / R, v)];
  return { vx, vy, R, spot, wall, back, floorY: vy + (H - vy) / R };
}

const FLOOR_KINDS = ['wood', 'carpet', 'tiles', 'tile', 'concrete', 'stone', 'marble'];
function colorOr(ctx: C, v: unknown, def: string): string {
  if (typeof v !== 'string' || !v.trim()) return def;
  const prev = ctx.fillStyle;
  ctx.fillStyle = '#010203';
  ctx.fillStyle = v;
  const got = ctx.fillStyle;
  ctx.fillStyle = prev;
  return got === '#010203' && v.trim().toLowerCase() !== '#010203' ? def : String(got);
}

function roomShell(ctx: C, W: number, H: number, oIn: Opts, R0 = 3.2): Shell {
  const fk = typeof oIn.floor === 'string' && FLOOR_KINDS.includes(oIn.floor.toLowerCase()) ? oIn.floor.toLowerCase().replace('tile', 'tiles').replace('tiless', 'tiles') : oIn.floorKind;
  const o: Opts = { ...oIn, floorKind: fk === 'stone' || fk === 'marble' ? 'tiles' : fk ?? oIn.floorKind, wall: colorOr(ctx, oIn.wall, '#e9dfcf'), floor: colorOr(ctx, oIn.floor, fk === 'carpet' ? '#6b7a99' : fk === 'tiles' || fk === 'marble' ? '#d9d4cc' : fk === 'concrete' || fk === 'stone' ? '#9a9a9a' : '#a7744d'), ceiling: oIn.ceiling === undefined ? undefined : colorOr(ctx, oIn.ceiling, '#f4efe6'), rug: oIn.rug === true || oIn.rug === undefined || oIn.rug === false ? oIn.rug : colorOr(ctx, oIn.rug, '#7b3f5e') };
  void R0;
  const port = H > W * 1.05;
  const R = num(o.depth, port ? 1.9 : 2.2);
  const sh = shell(W, H, 0.5 + num(o.vx, 0), num(o.vy, port ? 0.5 : 0.45), R, W * R * (port ? 1 : 0.72), 0.62, port ? 1.6 : 1.5);
  const wallC = o.wall ?? '#e9dfcf';
  const floorC = o.floor ?? '#a7744d';
  const ceilC = o.ceiling ?? shade(wallC, 0.12);
  const bl = sh.back(-1, 0);
  const br = sh.back(1, 0);
  const tl = sh.back(-1, 1);
  const tr = sh.back(1, 1);
  quad(ctx, [[0, 0], [W, 0], tr, tl], ceilC);
  quad(ctx, [[0, 0], tl, bl, [0, H]], shade(wallC, -0.1));
  quad(ctx, [[W, 0], tr, br, [W, H]], shade(wallC, -0.06));
  quad(ctx, [tl, tr, br, bl], wallC);
  const fg = ctx.createLinearGradient(0, sh.floorY, 0, H);
  fg.addColorStop(0, shade(floorC, -0.15));
  fg.addColorStop(1, shade(floorC, 0.08));
  quad(ctx, [bl, br, [W, H], [0, H]], fg);
  const kind = String(o.floorKind ?? 'wood');
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(bl[0], bl[1]);
  ctx.lineTo(br[0], br[1]);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.clip();
  ctx.strokeStyle = shade(floorC, -0.28);
  ctx.lineWidth = Math.max(1, W * 0.0015);
  if (kind === 'wood' || kind === 'tiles') {
    for (let i = -8; i <= 8; i++) {
      const p0 = sh.spot(i / 8, 1);
      const p1 = sh.spot(i / 8, -0.15);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
  }
  if (kind === 'tiles' || kind === 'carpet') {
    for (let k = 0; k < 14; k++) {
      const z = 1 - k / 13;
      const a = sh.spot(-1.4, z);
      const b = sh.spot(1.4, z);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
  const base = Math.max(2, H * 0.012);
  quad(ctx, [bl, br, [br[0], br[1] - base / sh.R * 2], [bl[0], bl[1] - base / sh.R * 2]], shade(wallC, -0.28));
  quad(ctx, [[0, H], bl, [bl[0], bl[1] - base / sh.R * 2], [0, H - base * 2]], shade(wallC, -0.3));
  quad(ctx, [[W, H], br, [br[0], br[1] - base / sh.R * 2], [W, H - base * 2]], shade(wallC, -0.3));
  if (o.rug) {
    const c = typeof o.rug === 'string' ? o.rug : '#7b3f5e';
    const a = sh.spot(-0.55, 0.75);
    const b = sh.spot(0.55, 0.75);
    const cc = sh.spot(0.65, 0.2);
    const d = sh.spot(-0.65, 0.2);
    quad(ctx, [[a.x, a.y], [b.x, b.y], [cc.x, cc.y], [d.x, d.y]], c);
    quad(ctx, [[a.x, a.y], [b.x, b.y], [cc.x, cc.y], [d.x, d.y]], 'rgba(0,0,0,0)', shade(c, 0.3), Math.max(2, W * 0.004));
  }
  if (o.lights !== false) {
    for (let k = 0; k < 3; k++) {
      const z = 0.25 + k * 0.3;
      const c1 = sh.wall(-0.3, z, 1);
      const c2 = sh.wall(0.3, z, 1);
      ellipse(ctx, (c1[0] + c2[0]) / 2 + (sh.vx - W / 2) * 0, c1[1] + 2, (c2[0] - c1[0]) * 0.25, Math.max(2, H * 0.006 / (1 + z * (sh.R - 1))), '#fffbe6');
    }
  }
  const gl = ctx.createRadialGradient(sh.vx, sh.vy, 0, sh.vx, sh.vy, Math.max(W, H) * 0.8);
  gl.addColorStop(0, 'rgba(255,240,210,0.10)');
  gl.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = gl;
  ctx.fillRect(0, 0, W, H);
  return sh;
}

function wallWindow(ctx: C, sh: Shell, side: number, z0: number, z1: number, v0: number, v1: number, o: Opts = {}) {
  const pts: P[] = side === 0 ? [sh.back(z0, v1), sh.back(z1, v1), sh.back(z1, v0), sh.back(z0, v0)] : [sh.wall(side, z0, v1), sh.wall(side, z1, v1), sh.wall(side, z1, v0), sh.wall(side, z0, v0)];
  const night = !!o.night;
  const g = ctx.createLinearGradient(0, pts[0][1], 0, pts[3][1]);
  g.addColorStop(0, night ? '#0b1238' : o.storm ? '#3a3352' : '#7cc3ff');
  g.addColorStop(1, night ? '#2b2a6b' : o.storm ? '#5b5470' : '#d6efff');
  const frame = o.frame ?? '#ffffff';
  const fw = Math.max(3, Math.abs(pts[1][0] - pts[0][0]) * 0.06);
  quad(ctx, pts, frame);
  const inset = (p: P, c: P, k: number): P => [lerp(p[0], c[0], k), lerp(p[1], c[1], k)];
  const cx = (pts[0][0] + pts[2][0]) / 2;
  const cy = (pts[0][1] + pts[2][1]) / 2;
  const ip = pts.map((p) => inset(p, [cx, cy], 0.08)) as P[];
  quad(ctx, ip, g);
  ctx.save();
  ctx.beginPath();
  ip.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.clip();
  const w = Math.abs(ip[1][0] - ip[0][0]);
  const h = Math.abs(ip[3][1] - ip[0][1]);
  const t = num(o.t, 0);
  if (typeof o.view === 'function') (o.view as Paint)(ctx, Math.min(ip[0][0], ip[1][0]), Math.min(ip[0][1], ip[1][1]), w, h);
  else if (o.view === 'city' || o.city) {
    for (let i = 0; i < 9; i++) {
      const bw = w * (0.08 + rand(i * 3.3) * 0.1);
      const bh = h * (0.3 + rand(i * 7.1) * 0.5);
      const bx = Math.min(ip[0][0], ip[1][0]) + (i / 9) * w * 1.1;
      rect(ctx, bx, cy + h / 2 - bh, bw, bh, night ? '#1c2047' : '#9db4cf');
      for (let k = 0; k < 6; k++) if (rand(i * 11 + k) > 0.45) rect(ctx, bx + bw * 0.2, cy + h / 2 - bh + (k + 0.5) * bh / 7, bw * 0.6, bh / 20, night ? '#ffd76a' : 'rgba(255,255,255,0.6)');
    }
  } else if (night) {
    for (let i = 0; i < 14; i++) circle(ctx, Math.min(ip[0][0], ip[1][0]) + rand(i) * w, Math.min(ip[0][1], ip[1][1]) + rand(i * 3) * h * 0.6, Math.max(1, w * 0.008), '#ffffff');
  } else {
    cloud(ctx, Math.min(ip[0][0], ip[1][0]) + ((t * 18 + w * 0.3) % (w * 1.3)), cy - h * 0.1, w * 0.4, 'rgba(255,255,255,0.9)');
  }
  if (o.storm && Math.floor(t * 7) % 9 === 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(cx - w, cy - h, w * 2, h * 2);
  }
  ctx.restore();
  if (o.mullion !== false) {
    const m0 = inset(pts[0], pts[1], 0.5);
    const m1 = inset(pts[3], pts[2], 0.5);
    line(ctx, m0[0], m0[1], m1[0], m1[1], frame, fw * 0.6);
  }
  ctx.save();
  ctx.globalAlpha *= 0.12;
  quad(ctx, [pts[0], [lerp(pts[0][0], pts[1][0], 0.35), pts[0][1]], [lerp(pts[3][0], pts[2][0], 0.1), pts[3][1]], pts[3]], '#ffffff');
  ctx.restore();
}

function frameArt(ctx: C, p: P[], color: string) {
  quad(ctx, p, '#3a2a1e');
  const cx = (p[0][0] + p[2][0]) / 2;
  const cy = (p[0][1] + p[2][1]) / 2;
  const ip = p.map((q) => [lerp(q[0], cx, 0.12), lerp(q[1], cy, 0.12)] as P);
  quad(ctx, ip, color);
  const sp = ip.map((q) => [lerp(q[0], cx, 0.45), lerp(q[1], cy + (ip[3][1] - ip[0][1]) * 0.1, 0.45)] as P);
  quad(ctx, [sp[3], [(sp[0][0] + sp[1][0]) / 2, sp[0][1]], sp[2]], shade(color, -0.3));
}

function boxIn(ctx: C, sh: Shell, u0: number, u1: number, z0: number, z1: number, hgt: number, top: string, front: string, sideC: string) {
  const s00 = sh.spot(u0, z0);
  const s10 = sh.spot(u1, z0);
  const s01 = sh.spot(u0, z1);
  const s11 = sh.spot(u1, z1);
  const up = (s: Spot): P => [s.x, s.y - hgt * s.s * sh.floorY * 0];
  void up;
  const lift = (s: Spot): P => [s.x, s.y - s.h * hgt];
  const t00 = lift(s00);
  const t10 = lift(s10);
  const t01 = lift(s01);
  const t11 = lift(s11);
  if (s00.x > sh.vx) quad(ctx, [t00, t01, [s01.x, s01.y], [s00.x, s00.y]], sideC);
  if (s10.x < sh.vx) quad(ctx, [t10, t11, [s11.x, s11.y], [s10.x, s10.y]], sideC);
  quad(ctx, [t01, t11, t10, t00], top);
  quad(ctx, [t00, t10, [s10.x, s10.y], [s00.x, s00.y]], front);
  return { top: (t00[1] + t10[1]) / 2, frontTop: t00[1], left: t00[0], right: t10[0] };
}

function setOffice(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#ece3d4', floor: '#6e4b33', floorKind: 'carpet', rug: false, ...o });
  wallWindow(ctx, sh, 0, -0.62, 0.15, 0.3, 0.86, { t, city: true, night: o.night });
  const sx0 = sh.back(0.35, 0.05);
  const sx1 = sh.back(0.85, 0.78);
  rect(ctx, sx0[0], sx1[1], sx1[0] - sx0[0], sx0[1] - sx1[1], '#5a3a26', 4);
  const shelves = 4;
  const books = ['#c0392b', '#2e86de', '#f6b93b', '#38ada9', '#8e44ad', '#e58e26', '#1e3799'];
  for (let i = 0; i < shelves; i++) {
    const y = lerp(sx1[1], sx0[1], (i + 1) / (shelves + 0.2));
    rect(ctx, sx0[0], y, sx1[0] - sx0[0], Math.max(2, H * 0.006), '#3b2618');
    let bx = sx0[0] + (sx1[0] - sx0[0]) * 0.05;
    const bh = (sx0[1] - sx1[1]) / (shelves + 0.6);
    for (let k = 0; k < 9 && bx < sx1[0] - (sx1[0] - sx0[0]) * 0.1; k++) {
      const bw = (sx1[0] - sx0[0]) * (0.05 + rand(i * 9 + k) * 0.05);
      const hh = bh * (0.6 + rand(k * 3 + i) * 0.3);
      rect(ctx, bx, y - hh, bw, hh, books[(i * 3 + k) % books.length], 2);
      bx += bw + (sx1[0] - sx0[0]) * 0.01;
    }
  }
  frameArt(ctx, [sh.wall(-1, 0.45, 0.78), sh.wall(-1, 0.75, 0.78), sh.wall(-1, 0.75, 0.48), sh.wall(-1, 0.45, 0.48)], '#4f9da6');
  const dz0 = num(o.deskZ, 0.42);
  const desk = boxIn(ctx, sh, -0.42, 0.42, dz0, dz0 + 0.16, 0.44, '#8a5a3a', '#6d4429', '#5a3622');
  const pl = sh.spot(0.8, 0.85);
  plant(ctx, pl.x, pl.y, pl.h * 0.7);
  const deskTop = desk.top;
  const front = () => {
    boxIn(ctx, sh, -0.42, 0.42, dz0, dz0 + 0.16, 0.44, '#8a5a3a', '#6d4429', '#5a3622');
    if (o.items !== false) {
      const lp = sh.spot(-0.2, dz0 + 0.1);
      laptop(ctx, lp.x, lp.y - lp.h * 0.44, lp.h * 0.3, { screen: o.screen });
      const mg = sh.spot(0.25, dz0 + 0.08);
      prop(ctx, 'coffee', mg.x, mg.y - mg.h * 0.44, mg.h * 0.07);
    }
  };
  return { ...sh, seat: sh.spot(0, dz0 + 0.24), deskTop, front, stand: (u: number, z = 0.3) => sh.spot(u, z) };
}

function setMeeting(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#ddd6c8', floor: '#2f3e66', floorKind: 'carpet', ...o }, 4.2);
  wallWindow(ctx, sh, -1, 0.15, 0.4, 0.3, 0.88, { t, night: o.night });
  wallWindow(ctx, sh, -1, 0.55, 0.8, 0.3, 0.88, { t, night: o.night });
  wallWindow(ctx, sh, 1, 0.15, 0.4, 0.3, 0.88, { t, night: o.night });
  wallWindow(ctx, sh, 1, 0.55, 0.8, 0.3, 0.88, { t, night: o.night });
  const scr = [sh.back(-0.45, 0.85), sh.back(0.45, 0.85), sh.back(0.45, 0.4), sh.back(-0.45, 0.4)] as P[];
  quad(ctx, scr, '#11131a');
  const sx = scr[0][0];
  const sy = scr[0][1];
  const sw = scr[1][0] - scr[0][0];
  const shh = scr[3][1] - scr[0][1];
  ctx.save();
  ctx.beginPath();
  ctx.rect(sx + sw * 0.03, sy + shh * 0.05, sw * 0.94, shh * 0.9);
  ctx.clip();
  if (typeof o.screen === 'function') (o.screen as Paint)(ctx, sx + sw * 0.03, sy + shh * 0.05, sw * 0.94, shh * 0.9);
  else {
    gradient(ctx, W, H, ['#16234d', '#0b1230']);
  }
  ctx.restore();
  const flags = Array.isArray(o.flags) ? o.flags : o.flags === false ? [] : ['eu'];
  flags.slice(0, 3).forEach((f: unknown, i: number) => {
    const fp = sh.back(-0.85 + i * 0.12, 0.05);
    prop(ctx, 'flag', fp[0], fp[1], (W / sh.R) * 0.14, { kind: f, t: t + i, pole: true });
  });
  const tz0 = 0.12;
  const tz1 = 0.92;
  const seats = 5;
  const chairs: Spot[][] = [[], []];
  for (let side = 0; side < 2; side++) for (let i = 0; i < seats; i++) chairs[side].push(sh.spot(side ? 0.46 : -0.46, tz0 + ((i + 0.5) / seats) * (tz1 - tz0)));
  const chair = (s: Spot) => {
    rect(ctx, s.x - s.h * 0.13, s.y - s.h * 0.75, s.h * 0.26, s.h * 0.42, '#1d1f26', s.h * 0.05);
  };
  for (let i = seats - 1; i >= 0; i--) {
    chair(chairs[0][i]);
    chair(chairs[1][i]);
  }
  const table = () => {
    const a = sh.spot(-0.32, tz1);
    const b = sh.spot(0.32, tz1);
    const c = sh.spot(0.32, tz0);
    const d = sh.spot(-0.32, tz0);
    const lift = (s: Spot | { x: number; y: number; h: number }) => [s.x, s.y - s.h * 0.43] as P;
    quad(ctx, [lift(a), lift(b), lift(c), lift(d)], '#7a4e2d');
    quad(ctx, [lift(d), lift(c), [c.x, lift(c)[1] + c.h * 0.05], [d.x, lift(d)[1] + d.h * 0.05]], '#5a3820');
    for (let i = 0; i < seats; i++) {
      const pz = tz0 + ((i + 0.5) / seats) * (tz1 - tz0);
      for (const u of [-0.24, 0.24]) {
        const ps = sh.spot(u, pz);
        const pp = lift(ps);
        rect(ctx, pp[0] - ps.h * 0.05, pp[1] - ps.h * 0.012, ps.h * 0.1, ps.h * 0.024, '#f4f1ea', ps.h * 0.004);
      }
    }
  };
  table();
  return { ...sh, seats: chairs, table, front: table, head: sh.spot(0, tz1 + 0.02), podium: sh.spot(0.7, 0.95) };
}

function setClassroom(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#f1e6c8', floor: '#b98b5e', floorKind: 'wood', ...o }, 3.6);
  const bb = [sh.back(-0.7, 0.85), sh.back(0.7, 0.85), sh.back(0.7, 0.35), sh.back(-0.7, 0.35)] as P[];
  quad(ctx, bb, '#7a5a3a');
  const ib = bb.map((p) => [lerp(p[0], (bb[0][0] + bb[2][0]) / 2, 0.04), lerp(p[1], (bb[0][1] + bb[2][1]) / 2, 0.08)] as P);
  quad(ctx, ib, '#2f4f3e');
  if (o.board) text(ctx, String(o.board), (ib[0][0] + ib[1][0]) / 2, (ib[0][1] + ib[3][1]) / 2, { size: (ib[1][0] - ib[0][0]) * 0.08, color: '#f4f4ea', font: 'hand', maxWidth: (ib[1][0] - ib[0][0]) * 0.9 });
  wallWindow(ctx, sh, -1, 0.1, 0.35, 0.35, 0.9, { t });
  wallWindow(ctx, sh, -1, 0.5, 0.75, 0.35, 0.9, { t });
  const desks: Spot[] = [];
  for (let row = 3; row >= 0; row--) for (const u of [-0.55, -0.05, 0.45]) {
    const s = sh.spot(u + 0.05, 0.15 + row * 0.2);
    desks.push(s);
    boxIn(ctx, sh, u - 0.14, u + 0.24, 0.12 + row * 0.2, 0.2 + row * 0.2, 0.42, '#c99a62', '#a87c4a', '#8a6237');
  }
  return { ...sh, desks, teacher: sh.spot(0.5, 0.92) };
}

function setLiving(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#d9e4dc', floor: '#9a6b47', floorKind: 'wood', rug: '#a3485a', ...o }, 3);
  wallWindow(ctx, sh, 1, 0.25, 0.7, 0.3, 0.85, { t, night: o.night });
  frameArt(ctx, [sh.back(-0.35, 0.82), sh.back(0.1, 0.82), sh.back(0.1, 0.55), sh.back(-0.35, 0.55)], '#f2a65a');
  const sofa = boxIn(ctx, sh, -0.75, 0.15, 0.82, 0.98, 0.26, '#4a6fa5', '#3d5e8f', '#33507a');
  const back0 = sh.back(-0.75, 0.42);
  const back1 = sh.back(0.15, 0.42);
  rect(ctx, back0[0], back0[1], back1[0] - back0[0], sh.back(0, 0.2)[1] - back0[1], '#4a6fa5', (back1[0] - back0[0]) * 0.04);
  const lp = sh.spot(0.5, 0.88);
  line(ctx, lp.x, lp.y, lp.x, lp.y - lp.h * 0.75, '#2c2c2c', Math.max(2, lp.h * 0.02));
  polygon(ctx, [[lp.x - lp.h * 0.1, lp.y - lp.h * 0.72], [lp.x + lp.h * 0.1, lp.y - lp.h * 0.72], [lp.x + lp.h * 0.06, lp.y - lp.h * 0.88], [lp.x - lp.h * 0.06, lp.y - lp.h * 0.88]], '#f4d8a0');
  const tv = sh.spot(-0.95, 0.35);
  const pl = sh.spot(0.85, 0.3);
  plant(ctx, pl.x, pl.y, pl.h * 0.75);
  return { ...sh, sofa: sh.spot(-0.3, 0.88), sofaTop: sofa.top, tv, stand: (u: number, z = 0.4) => sh.spot(u, z) };
}

function setBedroom(ctx: C, W: number, H: number, t: number, o: Opts) {
  const night = o.night !== false;
  const sh = roomShell(ctx, W, H, { wall: night ? '#3b4470' : '#e8d9f0', floor: '#7a5238', floorKind: 'wood', rug: '#5a3d7a', lights: false, ...o }, 3);
  wallWindow(ctx, sh, 0, 0.25, 0.8, 0.45, 0.88, { t, night });
  boxIn(ctx, sh, -0.85, -0.05, 0.55, 0.98, 0.3, '#f2f2f7', '#c9c9d6', '#b0b0c0');
  const pil = sh.spot(-0.45, 0.93);
  ellipse(ctx, pil.x, pil.y - pil.h * 0.3, pil.h * 0.2, pil.h * 0.07, '#ffffff');
  boxIn(ctx, sh, -0.85, -0.05, 0.55, 0.8, 0.31, '#6c8cd5', '#5a78c0', '#4a65a8');
  const ns = boxIn(ctx, sh, 0.05, 0.25, 0.85, 0.98, 0.34, '#8a5a3a', '#6d4429', '#5a3622');
  const lamp = sh.spot(0.15, 0.92);
  circle(ctx, lamp.x, ns.top - lamp.h * 0.08, lamp.h * 0.07, night ? '#ffe9a8' : '#f6e7c1');
  if (night) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(lamp.x, ns.top - lamp.h * 0.08, 0, lamp.x, ns.top - lamp.h * 0.08, lamp.h * 1.2);
    g.addColorStop(0, 'rgba(255,200,120,0.35)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  return { ...sh, bed: sh.spot(-0.45, 0.75), stand: (u: number, z = 0.3) => sh.spot(u, z) };
}

function setKitchen(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#f4efe6', floor: '#d9d4cc', floorKind: 'tiles', ...o }, 3.2);
  wallWindow(ctx, sh, 0, -0.2, 0.35, 0.55, 0.9, { t });
  for (let i = 0; i < 4; i++) {
    const u0 = -0.95 + i * 0.25;
    if (u0 > -0.25 && u0 < 0.35) continue;
    const a = sh.back(u0, 0.95);
    const b = sh.back(u0 + 0.22, 0.6);
    rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#7fa7a3', (b[0] - a[0]) * 0.05, shade('#7fa7a3', -0.3), 2);
  }
  boxIn(ctx, sh, -1, 1, 0.82, 1, 0.52, '#e7e2d8', '#7fa7a3', '#6d918d');
  const fr = sh.spot(-0.85, 0.6);
  rect(ctx, fr.x - fr.h * 0.2, fr.y - fr.h * 1.05, fr.h * 0.4, fr.h * 1.05, '#dfe4ea', fr.h * 0.04, '#9aa3ad', 2);
  line(ctx, fr.x + fr.h * 0.12, fr.y - fr.h * 0.85, fr.x + fr.h * 0.12, fr.y - fr.h * 0.6, '#9aa3ad', Math.max(2, fr.h * 0.02));
  const st = sh.spot(0.55, 0.9);
  ellipse(ctx, st.x - st.h * 0.08, st.y - st.h * 0.52, st.h * 0.06, st.h * 0.02, '#2b2b2b');
  ellipse(ctx, st.x + st.h * 0.08, st.y - st.h * 0.52, st.h * 0.06, st.h * 0.02, '#2b2b2b');
  return { ...sh, counter: sh.spot(0, 0.82), stand: (u: number, z = 0.4) => sh.spot(u, z) };
}

function setHospital(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#dfeef0', floor: '#c7d3d6', floorKind: 'tiles', ...o }, 3);
  wallWindow(ctx, sh, 1, 0.3, 0.7, 0.35, 0.85, { t });
  boxIn(ctx, sh, -0.6, 0.15, 0.45, 0.95, 0.34, '#ffffff', '#b8c6cc', '#a0b0b8');
  boxIn(ctx, sh, -0.6, 0.15, 0.45, 0.75, 0.345, '#8fc1d4', '#7aa9bb', '#6b97a8');
  const m = sh.back(-0.85, 0.7);
  const mw = (W / sh.R) * 0.18;
  rect(ctx, m[0], m[1], mw, mw * 0.7, '#14181c', mw * 0.06, '#5f6b75', 2);
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const px = m[0] + mw * 0.08 + (i / 40) * mw * 0.84;
    const ph = ((i / 40) * 3 + t * 0.8) % 1;
    const spike = ph > 0.45 && ph < 0.55 ? Math.sin((ph - 0.45) * Math.PI * 10) * mw * 0.22 : 0;
    const py = m[1] + mw * 0.38 - spike;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.strokeStyle = '#38e07b';
  ctx.lineWidth = Math.max(1.5, mw * 0.025);
  ctx.stroke();
  const cur = sh.spot(0.6, 0.5);
  for (let i = 0; i < 6; i++) rect(ctx, cur.x + i * cur.h * 0.05, cur.y - cur.h * 1.3, cur.h * 0.05, cur.h * 1.3, i % 2 ? '#9fd3c7' : '#b7e0d6');
  return { ...sh, bed: sh.spot(-0.22, 0.7), stand: (u: number, z = 0.3) => sh.spot(u, z) };
}

const INK = '#1f1a29';
type Part = { p: Path2D; fill?: string; w?: number; c?: string };
const pEll = (x: number, y: number, rx: number, ry: number, rot = 0): Path2D => {
  const p = new Path2D();
  p.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot, 0, TAU);
  return p;
};
const pLine = (pts: number[][], close = false): Path2D => {
  const p = new Path2D();
  pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
  if (close) p.closePath();
  return p;
};
const pCurve = (x1: number, y1: number, cx: number, cy: number, x2: number, y2: number): Path2D => {
  const p = new Path2D();
  p.moveTo(x1, y1);
  p.quadraticCurveTo(cx, cy, x2, y2);
  return p;
};
function sil(ctx: C, parts: Part[], ow: number) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const q of parts) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = (q.w ?? 0) + ow * 2;
    ctx.stroke(q.p);
  }
  for (const q of parts) {
    if (q.w) {
      ctx.strokeStyle = q.c ?? '#888888';
      ctx.lineWidth = q.w;
      ctx.stroke(q.p);
    } else {
      ctx.fillStyle = q.fill ?? '#888888';
      ctx.fill(q.p);
    }
  }
}
function clipFill(ctx: C, clip: Path2D, fn: () => void) {
  ctx.save();
  ctx.clip(clip);
  fn();
  ctx.restore();
}

function animalEye(ctx: C, x: number, y: number, r: number, mood: string, t: number, seed: number) {
  const blink = (t * 0.31 + seed * 0.17) % 1 > 0.96;
  if (mood === 'sleep' || mood === 'sleepy' || blink) {
    ctx.beginPath();
    ctx.arc(x, y - r * 0.2, r * 0.8, Math.PI * 0.15, Math.PI * 0.85);
    ctx.strokeStyle = INK;
    ctx.lineWidth = r * 0.35;
    ctx.stroke();
    return;
  }
  if (mood === 'happy' || mood === 'laugh') {
    ctx.beginPath();
    ctx.arc(x, y + r * 0.3, r * 0.8, Math.PI * 1.15, Math.PI * 1.85);
    ctx.strokeStyle = INK;
    ctx.lineWidth = r * 0.35;
    ctx.stroke();
    return;
  }
  const big = mood === 'scared' || mood === 'surprised' || mood === 'shock' || mood === 'terrified';
  circle(ctx, x, y, r * (big ? 1.35 : 1), '#ffffff', INK, r * 0.22);
  circle(ctx, x + r * 0.15, y, r * (big ? 0.38 : 0.62), INK);
  circle(ctx, x + r * 0.3, y - r * 0.25, r * 0.2, '#ffffff');
  if (mood === 'angry') line(ctx, x - r * 1.1, y - r * 1.5, x + r * 1.1, y - r * 0.9, INK, r * 0.4);
  if (mood === 'sad' || mood === 'worried') line(ctx, x - r * 1.1, y - r * 1.0, x + r * 1.1, y - r * 1.5, INK, r * 0.4);
}

interface Beast {
  c: string; belly?: string; legC?: string; len: number; hgt: number; leg: number; legW: number; neck: number; head: number; snout: number;
  ear: string; earC?: string; tail: string; tailC?: string; nose?: string; spots?: string; stripes?: string; horns?: string; mane?: string;
  trunk?: boolean; hoof?: string; patch?: string; whiskers?: boolean; wool?: boolean; face?: string; hump?: boolean; tip?: string; ossicones?: boolean; antlers?: boolean;
}
const BEASTS: Record<string, Beast> = {
  dog: { c: '#c68642', belly: '#f1d3a8', len: 0.95, hgt: 0.36, leg: 0.32, legW: 0.1, neck: 0.12, head: 0.2, snout: 0.16, ear: 'floppy', earC: '#7a4a22', tail: 'thin', nose: '#2b1d16' },
  puppy: { c: '#e0b07a', belly: '#fbe8cc', len: 0.78, hgt: 0.38, leg: 0.24, legW: 0.1, neck: 0.08, head: 0.27, snout: 0.1, ear: 'floppy', earC: '#9a6a3a', tail: 'thin', nose: '#2b1d16' },
  dalmatian: { c: '#ffffff', len: 0.95, hgt: 0.36, leg: 0.34, legW: 0.09, neck: 0.12, head: 0.2, snout: 0.16, ear: 'floppy', earC: '#2b2b2b', tail: 'thin', nose: '#2b1d16', spots: '#222222' },
  husky: { c: '#8a94a6', belly: '#f4f6f8', len: 1.0, hgt: 0.38, leg: 0.33, legW: 0.1, neck: 0.12, head: 0.21, snout: 0.15, ear: 'pointy', tail: 'bushy', nose: '#1b1b1b' },
  cat: { c: '#f2a65a', belly: '#fbe3c4', len: 0.85, hgt: 0.3, leg: 0.28, legW: 0.075, neck: 0.1, head: 0.21, snout: 0.05, ear: 'pointy', tail: 'long', nose: '#e07a8a', whiskers: true, stripes: '#d9822b' },
  kitten: { c: '#b9b4ae', belly: '#f4f1ea', len: 0.7, hgt: 0.32, leg: 0.22, legW: 0.075, neck: 0.06, head: 0.27, snout: 0.04, ear: 'pointy', tail: 'long', nose: '#e07a8a', whiskers: true },
  blackcat: { c: '#2b2b33', len: 0.85, hgt: 0.3, leg: 0.28, legW: 0.075, neck: 0.1, head: 0.21, snout: 0.05, ear: 'pointy', tail: 'long', nose: '#e07a8a', whiskers: true },
  cow: { c: '#ffffff', belly: '#f4d0d6', len: 1.25, hgt: 0.5, leg: 0.32, legW: 0.11, neck: 0.1, head: 0.21, snout: 0.15, ear: 'side', tail: 'tuft', nose: '#f4a6b8', spots: '#2b2b2b', horns: '#f1e6c8', hoof: '#3a3a3a' },
  bull: { c: '#5a3a26', len: 1.25, hgt: 0.55, leg: 0.3, legW: 0.12, neck: 0.08, head: 0.22, snout: 0.14, ear: 'side', tail: 'tuft', nose: '#c98a7a', horns: '#f1e6c8', hoof: '#2b2b2b' },
  horse: { c: '#8b5a2b', len: 1.15, hgt: 0.4, leg: 0.5, legW: 0.09, neck: 0.3, head: 0.15, snout: 0.24, ear: 'pointy', tail: 'flow', mane: '#3b2414', hoof: '#2b2b2b', nose: '#5a3a22' },
  zebra: { c: '#ffffff', len: 1.1, hgt: 0.4, leg: 0.46, legW: 0.09, neck: 0.28, head: 0.15, snout: 0.22, ear: 'pointy', tail: 'tuft', mane: '#1b1b1b', hoof: '#1b1b1b', nose: '#2b2b2b', stripes: '#1b1b1b' },
  donkey: { c: '#8f8a86', belly: '#d9d4cf', len: 1.0, hgt: 0.4, leg: 0.4, legW: 0.09, neck: 0.22, head: 0.17, snout: 0.2, ear: 'long', tail: 'tuft', mane: '#4a4542', hoof: '#2b2b2b', nose: '#4a4542' },
  pig: { c: '#f7b5c0', len: 1.0, hgt: 0.48, leg: 0.18, legW: 0.1, neck: 0.04, head: 0.24, snout: 0.07, ear: 'pointy', tail: 'curly', nose: '#ee8fa0', hoof: '#c97a8a' },
  sheep: { c: '#f4f1ea', len: 1.0, hgt: 0.5, leg: 0.26, legW: 0.07, neck: 0.06, head: 0.17, snout: 0.1, ear: 'side', earC: '#2b2b2b', tail: 'stub', wool: true, face: '#2b2b2b', legC: '#2b2b2b', hoof: '#1b1b1b' },
  goat: { c: '#efe9df', len: 0.95, hgt: 0.38, leg: 0.34, legW: 0.08, neck: 0.16, head: 0.17, snout: 0.16, ear: 'side', tail: 'stub', horns: '#a89c86', hoof: '#3a3a3a', nose: '#c9b8a8' },
  rabbit: { c: '#d9cfc4', belly: '#ffffff', len: 0.7, hgt: 0.42, leg: 0.14, legW: 0.1, neck: 0.04, head: 0.24, snout: 0.04, ear: 'long', tail: 'stub', tailC: '#ffffff', nose: '#e07a8a', whiskers: true },
  bear: { c: '#6b4226', belly: '#a5754f', len: 1.15, hgt: 0.55, leg: 0.28, legW: 0.15, neck: 0.08, head: 0.25, snout: 0.12, ear: 'round', tail: 'stub', nose: '#1b1b1b' },
  polarbear: { c: '#f4f6f8', len: 1.2, hgt: 0.55, leg: 0.3, legW: 0.15, neck: 0.12, head: 0.23, snout: 0.15, ear: 'round', tail: 'stub', nose: '#1b1b1b' },
  panda: { c: '#ffffff', legC: '#1b1b1b', len: 1.05, hgt: 0.55, leg: 0.24, legW: 0.15, neck: 0.06, head: 0.27, snout: 0.08, ear: 'round', earC: '#1b1b1b', tail: 'stub', nose: '#1b1b1b', patch: '#1b1b1b' },
  lion: { c: '#d9a44a', belly: '#f1d39a', len: 1.15, hgt: 0.45, leg: 0.36, legW: 0.12, neck: 0.1, head: 0.21, snout: 0.12, ear: 'round', tail: 'tuft', tailC: '#7a4a1e', mane: '#a8571e', nose: '#5a3a22', whiskers: true },
  tiger: { c: '#f28c28', belly: '#fff4e6', len: 1.2, hgt: 0.42, leg: 0.36, legW: 0.12, neck: 0.1, head: 0.21, snout: 0.1, ear: 'round', tail: 'long', nose: '#e07a8a', stripes: '#1b1b1b', whiskers: true },
  fox: { c: '#e8702a', belly: '#ffffff', legC: '#3a2a22', len: 0.95, hgt: 0.32, leg: 0.3, legW: 0.075, neck: 0.12, head: 0.19, snout: 0.17, ear: 'pointy', tail: 'bushy', tip: '#ffffff', nose: '#1b1b1b' },
  wolf: { c: '#7d8590', belly: '#d9dde2', len: 1.1, hgt: 0.38, leg: 0.38, legW: 0.1, neck: 0.14, head: 0.2, snout: 0.18, ear: 'pointy', tail: 'bushy', nose: '#1b1b1b' },
  deer: { c: '#b07a45', belly: '#f1dcc0', len: 1.0, hgt: 0.36, leg: 0.48, legW: 0.07, neck: 0.26, head: 0.15, snout: 0.15, ear: 'side', tail: 'stub', tailC: '#ffffff', antlers: true, hoof: '#2b2b2b', nose: '#1b1b1b' },
  elephant: { c: '#9aa3ad', len: 1.35, hgt: 0.7, leg: 0.36, legW: 0.2, neck: 0.04, head: 0.3, snout: 0, ear: 'big', tail: 'tuft', trunk: true, hoof: '#d9dde2' },
  giraffe: { c: '#f2c14e', len: 0.95, hgt: 0.36, leg: 0.62, legW: 0.08, neck: 0.9, head: 0.12, snout: 0.16, ear: 'side', tail: 'tuft', spots: '#a8571e', ossicones: true, hoof: '#4a3a2a', nose: '#a8571e' },
  camel: { c: '#d6a867', len: 1.1, hgt: 0.42, leg: 0.52, legW: 0.08, neck: 0.32, head: 0.15, snout: 0.18, ear: 'small', tail: 'tuft', hump: true, hoof: '#8a6a4a', nose: '#8a6a4a' },
  mouse: { c: '#9aa0a8', belly: '#e8eaed', len: 0.75, hgt: 0.32, leg: 0.12, legW: 0.06, neck: 0.04, head: 0.24, snout: 0.12, ear: 'round', earC: '#f2a6b5', tail: 'long', tailC: '#f2a6b5', nose: '#e07a8a', whiskers: true },
  squirrel: { c: '#a8571e', belly: '#f1d39a', len: 0.6, hgt: 0.34, leg: 0.14, legW: 0.08, neck: 0.06, head: 0.22, snout: 0.08, ear: 'pointy', tail: 'squirrel', nose: '#1b1b1b', whiskers: true },
  raccoon: { c: '#8a8f99', belly: '#c9ccd2', legC: '#2b2b2b', len: 0.85, hgt: 0.38, leg: 0.2, legW: 0.09, neck: 0.06, head: 0.22, snout: 0.12, ear: 'pointy', tail: 'bushy', tip: '#2b2b2b', nose: '#1b1b1b', patch: '#2b2b2b', stripes: '#2b2b2b' },
  dinosaur: { c: '#5aa469', belly: '#c8e6a0', len: 1.3, hgt: 0.5, leg: 0.4, legW: 0.16, neck: 0.8, head: 0.13, snout: 0.1, ear: 'none', tail: 'dino', nose: '#2f6b3a' },
};
const BEAST_ALIAS: Record<string, string> = { doggo: 'dog', pup: 'puppy', kitty: 'cat', cattle: 'cow', calf: 'cow', pony: 'horse', piglet: 'pig', lamb: 'sheep', bunny: 'rabbit', hare: 'rabbit', grizzly: 'bear', tigers: 'tiger', brachiosaurus: 'dinosaur', dino: 'dinosaur', rat: 'mouse', moose: 'deer', reindeer: 'deer', puma: 'lion', cheetah: 'tiger', leopard: 'tiger', coyote: 'wolf', ox: 'bull' };

function quadruped(ctx: C, b: Beast, s: number, t: number, o: Opts) {
  const spd = num(o.speed, 0);
  const pose = String(o.pose ?? (spd > 0.6 ? 'run' : spd > 0 ? 'walk' : 'stand'));
  const walk = pose === 'walk';
  const run = pose === 'run';
  const sit = pose === 'sit';
  const sleep = pose === 'sleep' || pose === 'lie';
  const eat = pose === 'eat';
  const jump = pose === 'jump';
  const mood = String(o.mood ?? (sleep ? 'sleep' : 'neutral'));
  const seed = num(o.seed, 0);
  const ow = Math.max(1, s * 0.013);
  const ph = t * (run ? 11 : 6.5) * num(o.pace, 1) + seed;
  const legH = b.leg * s;
  const rx = (b.len * s) / 2;
  const ry = (b.hgt * s) / 2;
  const bob = walk ? Math.abs(Math.sin(ph)) * s * 0.012 : run ? Math.abs(Math.sin(ph)) * s * 0.05 : 0;
  const lift = jump ? Math.max(0, Math.sin(t * 4.5)) * s * 0.45 : 0;
  const by = sleep ? -ry * 0.85 : sit ? -ry * 0.75 : -(legH + ry * 0.8) - bob - lift;
  const pivot: P = [-rx * 0.75, by + ry * 0.7];
  const ang = sit ? -0.5 : run ? Math.sin(ph * 2) * 0.03 : 0;
  const T = (x: number, y: number): P => {
    if (!ang) return [x, y];
    const dx = x - pivot[0];
    const dy = y - pivot[1];
    return [pivot[0] + dx * Math.cos(ang) - dy * Math.sin(ang), pivot[1] + dx * Math.sin(ang) + dy * Math.cos(ang)];
  };
  const head = b.head * s;
  const legC = b.legC ?? b.c;
  const far = shade(legC, -0.25);
  const amp = (walk ? 0.38 : run ? 0.8 : 0) * (b.leg > 0.4 ? 0.6 : 1);
  const hips: [number, number, number, boolean][] = [
    [rx * 0.55 + rx * 0.08, by + ry * 0.4, run ? 0.6 : Math.PI, true],
    [-rx * 0.55 + rx * 0.08, by + ry * 0.4, run ? Math.PI + 0.6 : 0, true],
    [rx * 0.55, by + ry * 0.45, 0, false],
    [-rx * 0.55, by + ry * 0.45, Math.PI, false],
  ];
  const legPath = (hx: number, hy: number, off: number, front: boolean): Path2D => {
    const hp = T(hx, hy);
    if (sleep) return pLine([hp, [hp[0] + (front ? rx * 0.25 : rx * 0.1), -legH * 0.08]]);
    if (sit && !front) return pLine([hp, [hp[0] + rx * 0.3, -b.legW * s * 0.5]]);
    if (jump) {
      const a = front ? -0.9 : 0.9;
      const l = (legH + ry * 0.3) * 0.75;
      return pLine([hp, [hp[0] + Math.sin(a) * l, hp[1] + Math.cos(a) * l]]);
    }
    const a = Math.sin(ph + off) * amp;
    const l = -hp[1] - b.legW * s * 0.3;
    const knee: P = [hp[0] + Math.sin(a) * l * 0.5, hp[1] + Math.cos(a) * l * 0.5];
    const bend = (front ? 1 : -1) * Math.max(0, Math.sin(ph + off + 1.2)) * amp * 0.5;
    const foot: P = [knee[0] + Math.sin(a + bend) * l * 0.5, Math.min(-b.legW * s * 0.3, knee[1] + Math.cos(a + bend) * l * 0.5)];
    return pLine([hp, knee, foot]);
  };
  const feet: [Path2D, boolean][] = [];
  const lw = b.legW * s;
  const farParts: Part[] = [];
  const nearParts: Part[] = [];
  hips.forEach(([hx, hy, off, isFar], i) => {
    const front = i % 2 === 0;
    const p = legPath(hx, hy, off, front);
    (isFar ? farParts : nearParts).push({ p, w: lw, c: isFar ? far : legC });
    feet.push([p, isFar]);
  });
  const tailBase = T(-rx * 0.92, by - ry * 0.25);
  const tc = b.tailC ?? b.c;
  const wag = Math.sin(t * (b.tail === 'thin' ? 9 : 3)) * 0.25;
  const tailParts: Part[] = [];
  const tx = tailBase[0];
  const ty = tailBase[1];
  if (b.tail === 'thin') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.12, ty - s * 0.1, tx - s * 0.16 + wag * s * 0.1, ty - s * 0.26), w: s * 0.035, c: tc });
  else if (b.tail === 'long') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.35, ty + s * 0.05, tx - s * 0.28 + wag * s * 0.1, ty - s * 0.32), w: s * 0.045, c: tc });
  else if (b.tail === 'bushy') tailParts.push({ p: pEll(tx - s * 0.18, ty - s * 0.02, s * 0.2, s * 0.075, -0.5 + wag * 0.3), fill: tc });
  else if (b.tail === 'squirrel') tailParts.push({ p: pEll(tx - s * 0.12, ty - s * 0.28, s * 0.13, s * 0.3, -0.2 + wag * 0.2), fill: tc });
  else if (b.tail === 'curly') {
    const p = new Path2D();
    p.moveTo(tx, ty);
    for (let k = 0; k <= 20; k++) {
      const a = (k / 20) * TAU * 1.4;
      p.lineTo(tx - s * 0.05 - Math.cos(a) * s * 0.04 * (1 - k / 30), ty - Math.sin(a) * s * 0.04 * (1 - k / 30) - (k / 20) * s * 0.02);
    }
    tailParts.push({ p, w: s * 0.025, c: tc });
  } else if (b.tail === 'tuft') {
    tailParts.push({ p: pCurve(tx, ty, tx - s * 0.08, ty + s * 0.05, tx - s * 0.1 + wag * s * 0.05, ty + s * 0.28), w: s * 0.025, c: b.c });
    tailParts.push({ p: pEll(tx - s * 0.1 + wag * s * 0.05, ty + s * 0.31, s * 0.035, s * 0.06), fill: b.tailC ?? b.mane ?? shade(b.c, -0.35) });
  } else if (b.tail === 'flow') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.2, ty + s * 0.05, tx - s * 0.16 + wag * s * 0.08, ty + s * 0.38), w: s * 0.07, c: b.mane ?? tc });
  else if (b.tail === 'stub') tailParts.push({ p: pEll(tx - s * 0.02, ty, s * 0.05, s * 0.05), fill: tc });
  else if (b.tail === 'dino') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.5, ty + s * 0.05, tx - s * 0.75, ty + s * 0.25 + wag * s * 0.05), w: s * 0.09, c: b.c });
  const nb = T(rx * 0.72, by - ry * 0.35);
  let hc: P;
  if (sleep) hc = [rx * 1.0 + head * 0.7, -head * 0.95];
  else if (eat) hc = T(rx * 1.0 + head * 0.6, -head * 0.95 - by * 0.0);
  else hc = T(rx * 0.72 + b.neck * s * 0.45 + head * 0.3, by - ry * 0.45 - b.neck * s - head * 0.15);
  if (eat) hc = [rx * 1.05 + head * 0.6, -head * 0.95];
  if (sit) hc = [hc[0] - head * 0.2, hc[1]];
  const nod = mood === 'happy' ? Math.sin(t * 6) * head * 0.04 : 0;
  hc = [hc[0], hc[1] + nod];
  const neckW = b.neck > 0.25 ? head * 0.75 : head * 1.25;
  const bodyP = pEll(...T(0, by), rx, ry, ang);
  const headP = pEll(hc[0], hc[1], head, head * 0.95);
  const snoutC: P = [hc[0] + head * 0.62 + b.snout * s * 0.4, hc[1] + head * 0.3];
  const snRx = head * 0.3 + b.snout * s * 0.5;
  const snRy = head * 0.45;
  const main: Part[] = [...tailParts, { p: pLine([nb, hc]), w: neckW, c: b.c }];
  if (b.wool) {
    const p = new Path2D();
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU;
      const q = T(Math.cos(a) * rx * 0.92, by + Math.sin(a) * ry * 0.9);
      p.moveTo(q[0] + s * 0.09, q[1]);
      p.arc(q[0], q[1], s * 0.09, 0, TAU);
    }
    main.push({ p, fill: b.c }, { p: bodyP, fill: b.c });
  } else main.push({ p: bodyP, fill: b.c });
  if (b.hump) main.push({ p: pEll(...T(-rx * 0.05, by - ry * 0.9), rx * 0.42, ry * 0.65), fill: b.c });
  if (b.mane && b.mane !== b.c && b.tail !== 'dino' && b.ear === 'round') main.push({ p: pEll(hc[0] - head * 0.1, hc[1] + head * 0.05, head * 1.6, head * 1.55), fill: b.mane });
  const earC = b.earC ?? b.c;
  const earBack: Part[] = [];
  if (b.ear === 'pointy') {
    earBack.push({ p: pLine([[hc[0] - head * 0.6, hc[1] - head * 0.45], [hc[0] - head * 0.05, hc[1] - head * 0.8], [hc[0] - head * 0.42, hc[1] - head * 1.55]], true), fill: earC });
  } else if (b.ear === 'round') earBack.push({ p: pEll(hc[0] - head * 0.45, hc[1] - head * 0.78, head * 0.36, head * 0.36), fill: earC });
  else if (b.ear === 'long') earBack.push({ p: pEll(hc[0] - head * 0.3, hc[1] - head * 1.45, head * 0.22, head * 0.75, -0.25 + Math.sin(t * 2) * 0.05), fill: earC });
  else if (b.ear === 'side') earBack.push({ p: pEll(hc[0] - head * 0.8, hc[1] - head * 0.35, head * 0.42, head * 0.17, 0.35), fill: earC });
  else if (b.ear === 'small') earBack.push({ p: pEll(hc[0] - head * 0.5, hc[1] - head * 0.75, head * 0.18, head * 0.22), fill: earC });
  const faceC = b.face ?? b.c;
  main.push(...earBack, { p: headP, fill: faceC });
  if (b.snout > 0) main.push({ p: pEll(snoutC[0], snoutC[1], snRx, snRy), fill: b.belly && !b.face ? b.belly : faceC });
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  sil(ctx, farParts, ow);
  feet.filter((f) => f[1]).forEach(() => undefined);
  sil(ctx, [...nearParts, ...main], ow);
  if (b.belly && !b.wool) clipFill(ctx, bodyP, () => {
    const q = T(rx * 0.05, by + ry * 0.75);
    ctx.fillStyle = b.belly as string;
    ctx.beginPath();
    ctx.ellipse(q[0], q[1], rx * 0.85, ry * 0.55, ang, 0, TAU);
    ctx.fill();
  });
  if (b.spots || b.stripes) clipFill(ctx, bodyP, () => {
    for (let k = 0; k < 9; k++) {
      if (b.spots) {
        const q = T(-rx * 0.8 + rand(k * 3.3 + 1) * rx * 1.6, by - ry * 0.8 + rand(k * 7.1 + 2) * ry * 1.5);
        ctx.fillStyle = b.spots;
        ctx.beginPath();
        ctx.ellipse(q[0], q[1], rx * (0.1 + rand(k) * 0.1), ry * (0.16 + rand(k * 2) * 0.14), rand(k * 5) * 3, 0, TAU);
        ctx.fill();
      } else if (b.stripes) {
        const xk = -rx * 0.75 + (k / 8) * rx * 1.5;
        const a = T(xk, by - ry);
        const c2 = T(xk + rx * 0.08, by);
        const d = T(xk - rx * 0.02, by + ry * 0.4);
        ctx.strokeStyle = b.stripes;
        ctx.lineWidth = rx * 0.07;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.quadraticCurveTo(c2[0], c2[1], d[0], d[1]);
        ctx.stroke();
      }
    }
  });
  if (b.mane && b.ear !== 'round' && b.neck > 0.15) {
    ctx.strokeStyle = b.mane;
    ctx.lineWidth = head * 0.35;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(nb[0] - head * 0.2, nb[1] - head * 0.35);
    ctx.lineTo(hc[0] - head * 0.45, hc[1] - head * 0.55);
    ctx.stroke();
  }
  if (b.tip && b.tail === 'bushy') clipFill(ctx, pEll(tx - s * 0.18, ty - s * 0.02, s * 0.2, s * 0.075, -0.5 + wag * 0.3), () => circle(ctx, tx - s * 0.36 + s * 0.02, ty + s * 0.08, s * 0.1, b.tip as string));
  if (b.ear === 'floppy' || b.ear === 'big') {
    const big = b.ear === 'big';
    const ep = pEll(hc[0] - head * (big ? 0.4 : 0.45), hc[1] + head * (big ? 0.15 : 0.25), head * (big ? 0.7 : 0.26), head * (big ? 0.95 : 0.6), big ? 0.1 : 0.35 + Math.sin(t * 4) * 0.06);
    sil(ctx, [{ p: ep, fill: big ? shade(b.c, -0.08) : earC }], ow);
  }
  if (b.patch) {
    ellipse(ctx, hc[0] + head * 0.25, hc[1] - head * 0.12, head * 0.28, head * 0.22, b.patch, -0.4);
  }
  if (b.trunk) {
    const sw = Math.sin(t * 2) * head * 0.25;
    sil(ctx, [{ p: pCurve(hc[0] + head * 0.75, hc[1] + head * 0.15, hc[0] + head * 1.45, hc[1] + head * 0.6, hc[0] + head * 1.15 + sw, hc[1] + head * 1.7), w: head * 0.38, c: b.c }], ow);
    line(ctx, hc[0] + head * 0.55, hc[1] + head * 0.55, hc[0] + head * 0.7, hc[1] + head * 0.8, '#fffdf2', head * 0.12);
  }
  if (b.horns) {
    ctx.lineCap = 'round';
    for (const dx of [-0.15, 0.2]) {
      const hx = hc[0] + head * dx;
      const hy = hc[1] - head * 0.8;
      ctx.strokeStyle = INK;
      ctx.lineWidth = head * 0.2 + ow * 2;
      ctx.beginPath();
      ctx.moveTo(hx, hy + head * 0.1);
      ctx.quadraticCurveTo(hx - head * 0.25, hy - head * 0.3, hx - head * 0.1, hy - head * 0.5);
      ctx.stroke();
      ctx.strokeStyle = b.horns;
      ctx.lineWidth = head * 0.2;
      ctx.stroke();
    }
  }
  if (b.antlers) {
    ctx.strokeStyle = '#8a6a4a';
    ctx.lineWidth = head * 0.12;
    ctx.lineCap = 'round';
    for (const dx of [-0.2, 0.15]) {
      const ax = hc[0] + head * dx;
      const ay = hc[1] - head * 0.8;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - head * 0.3, ay - head * 1.1);
      ctx.moveTo(ax - head * 0.12, ay - head * 0.45);
      ctx.lineTo(ax + head * 0.3, ay - head * 0.85);
      ctx.moveTo(ax - head * 0.22, ay - head * 0.8);
      ctx.lineTo(ax - head * 0.7, ay - head * 1.05);
      ctx.stroke();
    }
  }
  if (b.ossicones) for (const dx of [-0.2, 0.15]) {
    line(ctx, hc[0] + head * dx, hc[1] - head * 0.8, hc[0] + head * dx - head * 0.05, hc[1] - head * 1.3, '#a8571e', head * 0.14);
    circle(ctx, hc[0] + head * dx - head * 0.05, hc[1] - head * 1.35, head * 0.13, '#7a3f16');
  }
  if (b.hoof) for (const [p, isFar] of feet) {
    void p;
    void isFar;
  }
  animalEye(ctx, hc[0] + head * 0.22, hc[1] - head * 0.18, head * 0.16, mood, t, seed);
  if (b.snout > 0 || b.nose) {
    const nx = b.snout > 0 ? snoutC[0] + snRx * 0.78 : hc[0] + head * 0.9;
    const ny = b.snout > 0 ? snoutC[1] - snRy * 0.35 : hc[1] + head * 0.1;
    if (b.nose) ellipse(ctx, nx, ny, head * 0.11, head * 0.08, b.nose);
    const mx = b.snout > 0 ? snoutC[0] + snRx * 0.35 : hc[0] + head * 0.6;
    const my = b.snout > 0 ? snoutC[1] + snRy * 0.45 : hc[1] + head * 0.45;
    if (o.talk || mood === 'angry' || mood === 'scared' || mood === 'surprised') {
      const open = o.talk ? Math.abs(Math.sin(t * 12)) * head * 0.18 : head * 0.15;
      ellipse(ctx, mx, my, head * 0.16, open + head * 0.03, '#5a1f2b', 0, INK, ow);
      if (mood === 'angry') for (let k = -1; k <= 1; k++) polygon(ctx, [[mx + k * head * 0.08 - head * 0.035, my - open], [mx + k * head * 0.08 + head * 0.035, my - open], [mx + k * head * 0.08, my - open + head * 0.08]], '#ffffff');
    } else {
      ctx.beginPath();
      ctx.arc(mx, my - head * 0.08, head * 0.14, Math.PI * 0.2, Math.PI * (mood === 'sad' ? 0.2 : 0.8), mood === 'sad');
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow * 1.2;
      ctx.stroke();
    }
    if (b.whiskers) for (let k = -1; k <= 1; k++) line(ctx, nx - head * 0.05, ny + head * 0.08, nx + head * 0.45, ny + head * 0.02 + k * head * 0.12, 'rgba(30,26,40,0.7)', Math.max(1, ow * 0.6));
  }
  if (mood === 'sleep' && pose === 'sleep') {
    const k = (t * 0.6) % 1;
    ctx.globalAlpha = 1 - k;
    text(ctx, 'z', hc[0] + head * 0.6 + k * head, hc[1] - head * 1.2 - k * head * 1.4, { size: head * (0.6 + k * 0.5), color: '#ffffff', weight: 900, font: 'clean', stroke: INK });
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

interface Avian { c: string; wing?: string; belly?: string; beak: string; beakL: number; up: number; legC: string; legL: number; crest?: string; tail?: string; neck?: number; eyeRing?: string; head?: number }
const BIRDS: Record<string, Avian> = {
  chicken: { c: '#f4f1ea', wing: '#e6e0d4', beak: '#f2a72e', beakL: 0.1, up: 0.2, legC: '#f2a72e', legL: 0.18, crest: 'comb', tail: 'fan' },
  rooster: { c: '#c2492f', wing: '#8a2f1e', belly: '#f2b233', beak: '#f2a72e', beakL: 0.1, up: 0.35, legC: '#f2a72e', legL: 0.2, crest: 'comb', tail: 'rooster' },
  duck: { c: '#ffffff', wing: '#e6e6e6', beak: '#ff9f1c', beakL: 0.16, up: 0.05, legC: '#ff9f1c', legL: 0.1, tail: 'short' },
  duckling: { c: '#ffd93b', wing: '#f2c21b', beak: '#ff9f1c', beakL: 0.12, up: 0.1, legC: '#ff9f1c', legL: 0.1, tail: 'short', head: 1.3 },
  owl: { c: '#8a6a4a', wing: '#6b4f36', belly: '#e6d2b5', beak: '#f2a72e', beakL: 0.06, up: 1, legC: '#f2a72e', legL: 0.05, crest: 'ears', eyeRing: '#f2c14e', head: 1.5 },
  penguin: { c: '#1f2430', wing: '#1f2430', belly: '#ffffff', beak: '#ff9f1c', beakL: 0.1, up: 1, legC: '#ff9f1c', legL: 0.05, tail: 'short' },
  parrot: { c: '#2fb35a', wing: '#2b6fd8', belly: '#f2d33b', beak: '#2b2b2b', beakL: 0.1, up: 0.6, legC: '#8a8f99', legL: 0.1, tail: 'long', crest: 'tuft' },
  eagle: { c: '#5a3a22', wing: '#4a2f1a', beak: '#f2c14e', beakL: 0.14, up: 0.4, legC: '#f2c14e', legL: 0.12, tail: 'fan', head: 1.05 },
  pigeon: { c: '#8a94a6', wing: '#6c7689', belly: '#a7b0c0', beak: '#3a3a3a', beakL: 0.08, up: 0.15, legC: '#e8707a', legL: 0.1, tail: 'short' },
  seagull: { c: '#ffffff', wing: '#a7b0c0', beak: '#f2c14e', beakL: 0.14, up: 0.1, legC: '#f2c14e', legL: 0.14, tail: 'short' },
  flamingo: { c: '#f48fb1', wing: '#ec6f9b', beak: '#2b2b2b', beakL: 0.14, up: 0.1, legC: '#ec6f9b', legL: 0.6, tail: 'short', neck: 0.45 },
  crow: { c: '#24242c', wing: '#1a1a20', beak: '#3a3a3a', beakL: 0.14, up: 0.15, legC: '#3a3a3a', legL: 0.12, tail: 'fan' },
};

function avian(ctx: C, b: Avian, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const fly = pose === 'fly';
  const swim = pose === 'swim';
  const walk = pose === 'walk';
  const mood = String(o.mood ?? 'neutral');
  const ow = Math.max(1, s * 0.013);
  const legL = swim || fly ? 0 : b.legL * s;
  const up = b.up;
  const rx = s * lerp(0.36, 0.26, up);
  const ry = s * lerp(0.24, 0.36, up);
  const hop = walk ? Math.abs(Math.sin(t * 8)) * s * 0.03 : fly ? Math.sin(t * 6) * s * 0.04 : 0;
  const by = -legL - ry - hop + (swim ? ry * 0.45 : 0);
  const hr = s * 0.14 * (b.head ?? 1);
  const neck = (b.neck ?? 0) * s;
  const hc: P = up > 0.8 ? [rx * 0.05, by - ry * 0.75 - hr * 0.3] : [rx * 0.75, by - ry * 0.75 - neck - hr * 0.2 + (walk ? Math.sin(t * 8) * s * 0.02 : 0)];
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (legL > 0) {
    const legs: Part[] = [];
    for (const dx of [-0.15, 0.15]) {
      const sw = walk ? Math.sin(t * 8 + (dx > 0 ? 0 : Math.PI)) * s * 0.05 : 0;
      const lx = dx * rx;
      if (b.neck && dx > 0 && pose === 'stand') legs.push({ p: pLine([[lx, by + ry * 0.8], [lx + s * 0.1, by + ry + legL * 0.5], [lx, by + ry + legL * 0.45]]), w: s * 0.025, c: b.legC });
      else legs.push({ p: pLine([[lx, by + ry * 0.8], [lx + sw, -s * 0.01], [lx + sw + s * 0.06, -s * 0.01]]), w: s * 0.03, c: b.legC });
    }
    sil(ctx, legs, ow * 0.7);
  }
  const parts: Part[] = [];
  const tail = b.tail ?? 'short';
  if (tail === 'fan') parts.push({ p: pLine([[-rx * 0.8, by - ry * 0.1], [-rx * 1.5, by - ry * 0.5], [-rx * 1.6, by + ry * 0.2], [-rx * 0.8, by + ry * 0.3]], true), fill: b.wing ?? b.c });
  else if (tail === 'long') parts.push({ p: pLine([[-rx * 0.5, by + ry * 0.5], [-rx * 0.7, by + ry * 2.2], [-rx * 0.3, by + ry * 2.1], [-rx * 0.1, by + ry * 0.6]], true), fill: b.wing ?? b.c });
  else if (tail === 'rooster') for (let k = 0; k < 3; k++) parts.push({ p: pCurve(-rx * 0.7, by - ry * 0.2, -rx * (1.6 + k * 0.1), by - ry * (1.6 - k * 0.4), -rx * (1.3 + k * 0.15), by + ry * (0.2 + k * 0.1)), w: s * 0.05, c: k === 1 ? '#2f6b3a' : '#1b3a2a' });
  else parts.push({ p: pLine([[-rx * 0.8, by - ry * 0.2], [-rx * 1.25, by - ry * 0.35], [-rx * 0.85, by + ry * 0.25]], true), fill: b.wing ?? b.c });
  if (neck > 0) parts.push({ p: pCurve(rx * 0.5, by - ry * 0.4, rx * 1.4, by - ry - neck * 0.5, hc[0], hc[1]), w: s * 0.06, c: b.c });
  const bodyP = pEll(0, by, rx, ry, up > 0.8 ? 0 : -0.15);
  parts.push({ p: bodyP, fill: b.c });
  if (up < 0.8 || b.head) parts.push({ p: pEll(hc[0], hc[1], hr, hr), fill: b.c });
  if (b.crest === 'ears') {
    parts.push({ p: pLine([[hc[0] - hr * 0.9, hc[1] - hr * 0.5], [hc[0] - hr * 0.8, hc[1] - hr * 1.3], [hc[0] - hr * 0.3, hc[1] - hr * 0.85]], true), fill: b.c });
    parts.push({ p: pLine([[hc[0] + hr * 0.9, hc[1] - hr * 0.5], [hc[0] + hr * 0.8, hc[1] - hr * 1.3], [hc[0] + hr * 0.3, hc[1] - hr * 0.85]], true), fill: b.c });
  }
  sil(ctx, parts, ow);
  if (b.belly) clipFill(ctx, bodyP, () => ellipse(ctx, rx * 0.25, by + ry * 0.25, rx * 0.75, ry * 0.8, b.belly as string));
  const flap = fly ? Math.sin(t * 14) : 0;
  if (fly) {
    const wp = pLine([[-rx * 0.2, by - ry * 0.3], [rx * 0.35, by - ry * 0.3], [-rx * 0.4, by - ry * 0.3 - s * 0.55 * flap]], true);
    sil(ctx, [{ p: wp, fill: b.wing ?? shade(b.c, -0.15) }], ow);
  } else if (b.wing) {
    sil(ctx, [{ p: pEll(-rx * 0.1, by, rx * (up > 0.8 ? 0.35 : 0.65), ry * (up > 0.8 ? 0.75 : 0.5), up > 0.8 ? 0.15 : -0.25 + (o.mood === 'happy' ? Math.sin(t * 10) * 0.2 : 0)), fill: b.wing }], ow);
  }
  if (b.crest === 'comb') {
    for (let k = 0; k < 3; k++) circle(ctx, hc[0] - hr * 0.3 + k * hr * 0.3, hc[1] - hr * 0.95, hr * 0.25, '#e53935', INK, ow * 0.8);
    ellipse(ctx, hc[0] + hr * 0.75, hc[1] + hr * 0.6, hr * 0.14, hr * 0.25, '#e53935', 0, INK, ow * 0.8);
  }
  if (b.crest === 'tuft') polygon(ctx, [[hc[0] - hr * 0.2, hc[1] - hr * 0.8], [hc[0] - hr * 0.6, hc[1] - hr * 1.6], [hc[0] + hr * 0.2, hc[1] - hr * 0.9]], b.wing ?? b.c, INK, ow);
  const eyeX = up > 0.8 ? [hc[0] - hr * 0.38, hc[0] + hr * 0.38] : [hc[0] + hr * 0.3];
  eyeX.forEach((ex) => {
    if (b.eyeRing) circle(ctx, ex, hc[1], hr * 0.38, b.eyeRing, INK, ow * 0.8);
    animalEye(ctx, ex, hc[1] - hr * 0.05, hr * (b.eyeRing ? 0.24 : 0.17), mood, t, num(o.seed, 0));
  });
  const bx = up > 0.8 ? hc[0] : hc[0] + hr * 0.85;
  const byy = up > 0.8 ? hc[1] + hr * 0.4 : hc[1] + hr * 0.1;
  const bl = b.beakL * s;
  const open = o.talk ? Math.abs(Math.sin(t * 12)) * bl * 0.4 : mood === 'scared' || mood === 'angry' ? bl * 0.3 : 0;
  if (up > 0.8) polygon(ctx, [[bx - hr * 0.18, byy - hr * 0.1], [bx + hr * 0.18, byy - hr * 0.1], [bx, byy + bl * 0.8]], b.beak, INK, ow);
  else {
    polygon(ctx, [[bx - hr * 0.1, byy - hr * 0.25], [bx + bl, byy - open * 0.3], [bx - hr * 0.1, byy + hr * 0.05]], b.beak, INK, ow);
    if (open) polygon(ctx, [[bx - hr * 0.1, byy + hr * 0.08], [bx + bl * 0.85, byy + open], [bx - hr * 0.1, byy + hr * 0.25]], shade(b.beak, -0.1), INK, ow);
  }
  ctx.restore();
}

function seaCreature(ctx: C, kind: string, s: number, t: number, o: Opts) {
  const ow = Math.max(1, s * 0.012);
  const mood = String(o.mood ?? 'neutral');
  const sw = Math.sin(t * 5 + num(o.seed, 0)) * 0.12;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (kind === 'shark' || kind === 'dolphin' || kind === 'whale' || kind === 'orca') {
    const isW = kind === 'whale';
    const c = (o.color as string) ?? (kind === 'shark' ? '#7d8fa3' : kind === 'dolphin' ? '#6fa3c9' : kind === 'orca' ? '#1b1d24' : '#3f6fb0');
    const L = s;
    const Hh = L * (isW ? 0.36 : 0.22);
    const body = new Path2D();
    body.moveTo(L * 0.5, -Hh * 0.05);
    body.bezierCurveTo(L * 0.45, -Hh * 0.75, L * 0.0, -Hh * 0.6, -L * 0.38, -Hh * 0.12);
    body.lineTo(-L * 0.38, Hh * 0.1);
    body.bezierCurveTo(-L * 0.05, Hh * 0.55, L * 0.42, Hh * 0.6, L * 0.5, -Hh * 0.05);
    const tailA = sw * 2;
    const tail = pLine([[-L * 0.36, 0], [-L * 0.55, -Hh * 0.6 + tailA * L * 0.1], [-L * 0.47, 0], [-L * 0.55, Hh * 0.55 + tailA * L * 0.1]], true);
    const fin = kind === 'dolphin' ? pLine([[L * 0.02, -Hh * 0.45], [-L * 0.12, -Hh * 1.05], [-L * 0.14, -Hh * 0.42]], true) : isW ? pLine([[-L * 0.12, -Hh * 0.38], [-L * 0.2, -Hh * 0.6], [-L * 0.24, -Hh * 0.32]], true) : pLine([[L * 0.08, -Hh * 0.5], [-L * 0.06, -Hh * 1.35], [-L * 0.12, -Hh * 0.42]], true);
    const flip = pLine([[L * 0.12, Hh * 0.2], [-L * 0.02, Hh * 0.75], [-L * 0.06, Hh * 0.25]], true);
    const parts: Part[] = [{ p: tail, fill: c }, { p: fin, fill: c }, { p: body, fill: c }];
    if (kind === 'dolphin') parts.push({ p: pEll(L * 0.55, Hh * 0.08, L * 0.09, Hh * 0.16), fill: c });
    sil(ctx, parts, ow);
    clipFill(ctx, body, () => ellipse(ctx, L * 0.1, Hh * 0.55, L * 0.5, Hh * 0.45, kind === 'orca' ? '#ffffff' : '#eef3f7'));
    if (kind === 'orca') ellipse(ctx, L * 0.28, -Hh * 0.18, L * 0.07, Hh * 0.12, '#ffffff');
    sil(ctx, [{ p: flip, fill: shade(c, -0.12) }], ow);
    animalEye(ctx, L * 0.36, -Hh * 0.12, Hh * 0.08, mood, t, 1);
    if (kind === 'shark') {
      for (let k = 0; k < 3; k++) line(ctx, L * (0.2 - k * 0.04), -Hh * 0.1, L * (0.18 - k * 0.04), Hh * 0.15, shade(c, -0.3), ow);
      const open = mood === 'angry' || mood === 'hungry' || o.talk ? Hh * 0.18 : Hh * 0.04;
      ctx.beginPath();
      ctx.moveTo(L * 0.28, Hh * 0.2);
      ctx.quadraticCurveTo(L * 0.4, Hh * 0.2 + open * 2, L * 0.47, Hh * 0.08);
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow * 1.5;
      ctx.stroke();
      if (open > Hh * 0.1) for (let k = 0; k < 5; k++) polygon(ctx, [[L * (0.3 + k * 0.035), Hh * 0.2], [L * (0.315 + k * 0.035), Hh * 0.3], [L * (0.33 + k * 0.035), Hh * 0.2]], '#ffffff');
    } else {
      ctx.beginPath();
      ctx.arc(L * 0.42, Hh * 0.0, Hh * 0.18, Math.PI * 0.3, Math.PI * 0.8);
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow * 1.2;
      ctx.stroke();
    }
    if (isW && o.spout !== false) {
      const k = (t * 0.8) % 1;
      ctx.globalAlpha = 1 - k;
      for (let i = -2; i <= 2; i++) circle(ctx, -L * 0.05 + i * L * 0.04 * k, -Hh * 0.8 - k * L * 0.25 - Math.abs(i) * -L * 0.02 * k, L * 0.03, '#d6f0ff');
      ctx.globalAlpha = 1;
    }
  } else if (kind === 'octopus') {
    const c = (o.color as string) ?? '#b05cc4';
    const parts: Part[] = [];
    for (let k = 0; k < 8; k++) {
      const bx = -s * 0.28 + (k / 7) * s * 0.56;
      const w = Math.sin(t * 3 + k) * s * 0.08;
      parts.push({ p: pCurve(bx, -s * 0.35, bx + w + (bx * 0.5), -s * 0.15, bx * 1.4 - w, 0), w: s * 0.07, c });
    }
    parts.push({ p: pEll(0, -s * 0.6, s * 0.3, s * 0.34), fill: c });
    sil(ctx, parts, ow);
    animalEye(ctx, -s * 0.1, -s * 0.55, s * 0.06, mood, t, 2);
    animalEye(ctx, s * 0.1, -s * 0.55, s * 0.06, mood, t, 2);
  } else if (kind === 'turtle') {
    const c = (o.color as string) ?? '#4caf50';
    const pad = Math.sin(t * 4) * 0.4;
    const fl = (x: number, a: number) => ({ p: pEll(x, -s * 0.1, s * 0.12, s * 0.05, a), fill: '#8bc34a' });
    sil(ctx, [fl(-s * 0.25, 0.4 + pad), fl(s * 0.25, -0.4 - pad), { p: pEll(s * 0.42, -s * 0.22, s * 0.1, s * 0.09), fill: '#8bc34a' }, { p: pEll(0, -s * 0.22, s * 0.38, s * 0.22), fill: c }], ow);
    clipFill(ctx, pEll(0, -s * 0.22, s * 0.38, s * 0.22), () => {
      for (let k = -1; k <= 1; k++) polygon(ctx, Array.from({ length: 6 }, (_, i) => [k * s * 0.2 + Math.cos((i / 6) * TAU) * s * 0.09, -s * 0.3 + Math.sin((i / 6) * TAU) * s * 0.08]), shade(c, -0.2));
      rect(ctx, -s * 0.4, -s * 0.12, s * 0.8, s * 0.12, shade(c, 0.25));
    });
    animalEye(ctx, s * 0.45, -s * 0.24, s * 0.025, mood, t, 3);
  } else if (kind === 'crab') {
    const c = (o.color as string) ?? '#e53935';
    const snap = Math.abs(Math.sin(t * 5)) * 0.4;
    const parts: Part[] = [];
    for (let k = 0; k < 3; k++) for (const sd of [-1, 1]) parts.push({ p: pLine([[sd * s * 0.2, -s * 0.15], [sd * s * (0.38 + k * 0.05), -s * (0.2 - k * 0.05)], [sd * s * (0.42 + k * 0.06), 0]]), w: s * 0.04, c });
    for (const sd of [-1, 1]) {
      parts.push({ p: pLine([[sd * s * 0.2, -s * 0.25], [sd * s * 0.38, -s * 0.5]]), w: s * 0.06, c });
      parts.push({ p: pEll(sd * s * 0.42, -s * 0.6, s * 0.12, s * 0.09, sd * (0.4 + snap)), fill: c });
    }
    parts.push({ p: pEll(0, -s * 0.22, s * 0.3, s * 0.18), fill: c });
    sil(ctx, parts, ow);
    for (const sd of [-1, 1]) {
      line(ctx, sd * s * 0.08, -s * 0.36, sd * s * 0.1, -s * 0.48, INK, ow * 1.5);
      animalEye(ctx, sd * s * 0.1, -s * 0.5, s * 0.04, mood, t, 4);
    }
  } else if (kind === 'jellyfish') {
    const c = (o.color as string) ?? 'rgba(255,140,200,0.75)';
    const pulseK = 1 + Math.sin(t * 3) * 0.08;
    for (let k = 0; k < 6; k++) {
      ctx.beginPath();
      const bx = -s * 0.2 + (k / 5) * s * 0.4;
      ctx.moveTo(bx, -s * 0.55);
      for (let i = 1; i <= 10; i++) ctx.lineTo(bx + Math.sin(t * 3 + i * 0.8 + k) * s * 0.04, -s * 0.55 + (i / 10) * s * 0.5);
      ctx.strokeStyle = c;
      ctx.lineWidth = s * 0.02;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.6, s * 0.3 * pulseK, s * 0.25 / pulseK, 0, Math.PI, TAU);
    ctx.closePath();
    ctx.fillStyle = c;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = ow;
    ctx.stroke();
  }
  ctx.restore();
}

function critter(ctx: C, kind: string, s: number, t: number, o: Opts) {
  const ow = Math.max(1, s * 0.013);
  const mood = String(o.mood ?? 'neutral');
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (kind === 'snake') {
    const c = (o.color as string) ?? '#4caf50';
    const p = new Path2D();
    for (let i = 0; i <= 30; i++) {
      const k = i / 30;
      const x = -s * 0.6 + k * s * 1.0;
      const y = -s * 0.08 - Math.sin(k * 9 - t * 4) * s * 0.08 * (1 - k * 0.6);
      if (i) p.lineTo(x, y);
      else p.moveTo(x, y);
    }
    const hy = -s * 0.08 - Math.sin(9 - t * 4) * s * 0.03 - s * 0.06;
    sil(ctx, [{ p, w: s * 0.09, c }, { p: pEll(s * 0.45, hy, s * 0.11, s * 0.075), fill: c }], ow);
    if (Math.sin(t * 7) > 0.3) line(ctx, s * 0.55, hy + s * 0.02, s * 0.65, hy + s * 0.03, '#e53935', ow * 1.5);
    animalEye(ctx, s * 0.48, hy - s * 0.02, s * 0.022, mood, t, 5);
  } else if (kind === 'frog') {
    const c = (o.color as string) ?? '#5cb85c';
    const hop = o.pose === 'jump' ? Math.max(0, Math.sin(t * 5)) * s * 0.5 : 0;
    ctx.translate(0, -hop);
    sil(ctx, [{ p: pEll(-s * 0.22, -s * 0.12, s * 0.2, s * 0.12), fill: shade(c, -0.1) }, { p: pEll(0, -s * 0.25, s * 0.35, s * 0.25), fill: c }, { p: pEll(-s * 0.15, -s * 0.48, s * 0.11, s * 0.11), fill: c }, { p: pEll(s * 0.15, -s * 0.48, s * 0.11, s * 0.11), fill: c }], ow);
    ellipse(ctx, 0, -s * 0.18, s * 0.22, s * 0.12, '#d4f2b0');
    animalEye(ctx, -s * 0.15, -s * 0.49, s * 0.06, mood, t, 6);
    animalEye(ctx, s * 0.15, -s * 0.49, s * 0.06, mood, t, 6);
    ctx.beginPath();
    ctx.arc(0, -s * 0.36, s * 0.16, Math.PI * 0.15, Math.PI * 0.85);
    ctx.strokeStyle = INK;
    ctx.lineWidth = ow * 1.3;
    ctx.stroke();
  } else if (kind === 'butterfly' || kind === 'bee') {
    const flap = Math.abs(Math.cos(t * (kind === 'bee' ? 30 : 9)));
    const c = (o.color as string) ?? (kind === 'bee' ? '#ffd23f' : '#ff7a3d');
    ctx.translate(0, -s * 0.5 + Math.sin(t * 3) * s * 0.05);
    if (kind === 'butterfly') {
      for (const sd of [-1, 1]) {
        ctx.save();
        ctx.scale(sd * flap, 1);
        sil(ctx, [{ p: pEll(s * 0.22, -s * 0.12, s * 0.2, s * 0.16, -0.4), fill: c }, { p: pEll(s * 0.18, s * 0.12, s * 0.13, s * 0.1, 0.4), fill: shade(c, -0.15) }], ow);
        circle(ctx, s * 0.25, -s * 0.15, s * 0.05, '#ffffff');
        ctx.restore();
      }
      sil(ctx, [{ p: pEll(0, 0, s * 0.035, s * 0.2), fill: '#2b2b2b' }], ow);
    } else {
      ctx.globalAlpha = 0.7;
      ellipse(ctx, -s * 0.05, -s * 0.22, s * 0.12, s * 0.2 * flap + s * 0.03, '#dff3ff', -0.3, INK, ow);
      ctx.globalAlpha = 1;
      const bp = pEll(0, 0, s * 0.3, s * 0.2);
      sil(ctx, [{ p: pLine([[-s * 0.3, 0], [-s * 0.42, s * 0.02]]), w: s * 0.03, c: INK }, { p: bp, fill: c }], ow);
      clipFill(ctx, bp, () => {
        for (let k = 0; k < 3; k++) rect(ctx, -s * 0.2 + k * s * 0.15, -s * 0.3, s * 0.07, s * 0.6, '#1b1b1b');
      });
      animalEye(ctx, s * 0.2, -s * 0.05, s * 0.04, mood, t, 7);
    }
  } else if (kind === 'trex') {
    const c = (o.color as string) ?? '#5aa469';
    const walkK = num(o.speed, 0) > 0 || o.pose === 'walk' || o.pose === 'run' ? 1 : 0;
    const ph = t * (o.pose === 'run' ? 10 : 6);
    const legs: Part[] = [];
    for (const sd of [0, Math.PI]) {
      const a = Math.sin(ph + sd) * 0.4 * walkK;
      legs.push({ p: pLine([[-s * 0.05, -s * 0.42], [-s * 0.05 + Math.sin(a) * s * 0.22, -s * 0.2], [-s * 0.05 + Math.sin(a) * s * 0.3, -s * 0.02]]), w: s * 0.11, c: sd ? shade(c, -0.2) : c });
    }
    sil(ctx, [legs[1]], ow);
    const roar = mood === 'angry' || o.talk ? Math.abs(Math.sin(t * 8)) * 0.5 + 0.3 : 0.05;
    const headP = pEll(s * 0.44, -s * 0.9, s * 0.26, s * 0.15, 0.1);
    const jaw = pEll(s * 0.44, -s * 0.78 + roar * s * 0.08, s * 0.22, s * 0.075, 0.1 + roar * 0.4);
    sil(ctx, [legs[0], { p: pCurve(-s * 0.15, -s * 0.55, -s * 0.5, -s * 0.5, -s * 0.75, -s * 0.35 + Math.sin(t * 3) * s * 0.03), w: s * 0.14, c }, { p: pEll(0, -s * 0.58, s * 0.26, s * 0.2, -0.5), fill: c }, { p: pLine([[s * 0.15, -s * 0.68], [s * 0.35, -s * 0.85]]), w: s * 0.16, c }, { p: jaw, fill: c }, { p: headP, fill: c }], ow);
    if (roar > 0.2) for (let k = 0; k < 4; k++) polygon(ctx, [[s * (0.36 + k * 0.06), -s * 0.83], [s * (0.39 + k * 0.06), -s * 0.78], [s * (0.42 + k * 0.06), -s * 0.83]], '#ffffff');
    line(ctx, s * 0.18, -s * 0.6, s * 0.27, -s * 0.55, c, s * 0.04);
    animalEye(ctx, s * 0.45, -s * 0.95, s * 0.03, mood, t, 8);
  }
  ctx.restore();
}

const SEA = ['shark', 'dolphin', 'whale', 'orca', 'octopus', 'turtle', 'crab', 'jellyfish'];
const CRITTERS = ['snake', 'frog', 'butterfly', 'bee', 'trex'];

function animal(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  const k0 = String(kind ?? 'dog').toLowerCase().replace(/[\s_-]+/g, '');
  const k = BEAST_ALIAS[k0] ?? k0;
  const s = Math.max(6, num(size, 200));
  const t = num(o.t, 0);
  ctx.save();
  if (Array.isArray(x)) x = num(key(t, x), 0);
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  const shadowW = s * 0.4;
  if (o.shadow !== false && o.pose !== 'fly' && o.pose !== 'swim') ellipse(ctx, 0, 0, shadowW, shadowW * 0.12, 'rgba(0,0,0,0.18)');
  if (BEASTS[k]) {
    const b = o.color ? { ...BEASTS[k], c: o.color as string } : BEASTS[k];
    const hn = Math.max(b.leg + b.hgt * 0.9, b.leg + b.hgt * 0.625 + b.neck + b.head * 1.15);
    quadruped(ctx, b, s / hn, t, o);
  } else if (BIRDS[k]) {
    const b = o.color ? { ...BIRDS[k], c: o.color as string } : BIRDS[k];
    const hn = b.legL + lerp(0.24, 0.36, b.up) * 1.75 + (b.neck ?? 0) + 0.14 * (b.head ?? 1) * 1.2;
    avian(ctx, b, s / hn, t, o);
  }
  else if (SEA.includes(k)) seaCreature(ctx, k, s, t, o);
  else if (CRITTERS.includes(k)) critter(ctx, k, s, t, o);
  else if (k === 'fish') fish(ctx, 0, -s * 0.3, s, t, (o.color as string) ?? '#ff9f1c', 1);
  else {
    kitNote(`animal("${kind}") does not exist, so a dog was drawn. Animals: ${[...Object.keys(BEASTS), ...Object.keys(BIRDS), ...SEA, ...CRITTERS, 'fish'].join(', ')}.`);
    quadruped(ctx, BEASTS.dog, s, t, o);
  }
  ctx.restore();
}

function wheel(ctx: C, x: number, y: number, r: number, spin: number, ow: number, hub = '#c9ced8') {
  circle(ctx, x, y, r, '#262630', INK, ow);
  circle(ctx, x, y, r * 0.55, hub, INK, ow * 0.6);
  for (let k = 0; k < 4; k++) {
    const a = spin + (k * Math.PI) / 2;
    line(ctx, x, y, x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, shade(hub, -0.3), Math.max(1, r * 0.08));
  }
  circle(ctx, x, y, r * 0.14, shade(hub, -0.4));
}

function vehicle(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  const k = String(kind ?? 'car').toLowerCase().replace(/[\s_-]+/g, '');
  const s = Math.max(10, num(size, 400));
  const t = num(o.t, 0);
  const ow = Math.max(1, s * 0.006);
  const spin = t * num(o.speed, 1) * 9;
  const glassC = o.night ? '#2b3560' : '#a9dcf5';
  ctx.save();
  if (Array.isArray(x)) x = num(key(t, x), 0);
  const bounce = num(o.speed, 0) > 0 ? Math.abs(Math.sin(t * 14)) * s * 0.004 : 0;
  ctx.translate(x, y);
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (o.shadow !== false && k !== 'helicopter') ellipse(ctx, 0, 0, s * 0.52, s * 0.035, 'rgba(0,0,0,0.22)');
  const driver = (wx: number, wy: number, r: number) => {
    if (!o.driver) return;
    const d = typeof o.driver === 'object' ? (o.driver as Opts) : {};
    circle(ctx, wx, wy, r, d.skin ?? '#f2c6a0', INK, ow);
    ctx.beginPath();
    ctx.arc(wx, wy - r * 0.15, r * 1.02, Math.PI, TAU);
    ctx.fillStyle = d.hair ?? '#3b2a20';
    ctx.fill();
    circle(ctx, wx + r * 0.45, wy, r * 0.12, INK);
  };
  const car = (c: string, roof = 0.5, body = 0.3) => {
    const p = new Path2D();
    p.moveTo(-s * 0.5, -s * 0.12);
    p.lineTo(-s * 0.5, -s * body);
    p.quadraticCurveTo(-s * 0.48, -s * (body + 0.03), -s * 0.3, -s * (body + 0.02));
    p.lineTo(-s * 0.2, -s * roof);
    p.lineTo(s * 0.1, -s * roof);
    p.lineTo(s * 0.26, -s * (body + 0.02));
    p.quadraticCurveTo(s * 0.48, -s * (body + 0.0), s * 0.5, -s * (body - 0.06));
    p.lineTo(s * 0.5, -s * 0.12);
    p.closePath();
    sil(ctx, [{ p, fill: c }], ow);
    polygon(ctx, [[-s * 0.27, -s * (body + 0.02)], [-s * 0.18, -s * (roof - 0.025)], [-s * 0.06, -s * (roof - 0.025)], [-s * 0.06, -s * (body + 0.02)]], glassC, INK, ow);
    polygon(ctx, [[-s * 0.02, -s * (body + 0.02)], [-s * 0.02, -s * (roof - 0.025)], [s * 0.08, -s * (roof - 0.025)], [s * 0.21, -s * (body + 0.02)]], glassC, INK, ow);
    driver(s * 0.05, -s * (body + 0.08), s * 0.05);
    line(ctx, -s * 0.04, -s * (body + 0.02), -s * 0.04, -s * 0.14, shade(c, -0.3), ow);
    rect(ctx, -s * 0.15, -s * (body - 0.04), s * 0.05, s * 0.012, shade(c, -0.35), s * 0.005);
    rect(ctx, s * 0.06, -s * (body - 0.04), s * 0.05, s * 0.012, shade(c, -0.35), s * 0.005);
    ellipse(ctx, s * 0.48, -s * (body - 0.08), s * 0.022, s * 0.03, '#fff2a8', 0, INK, ow);
    rect(ctx, -s * 0.5, -s * (body - 0.03), s * 0.025, s * 0.05, '#e53935', s * 0.005);
    rect(ctx, -s * 0.52, -s * 0.16, s * 1.04, s * 0.04, '#3a3d48', s * 0.02);
    wheel(ctx, -s * 0.3, -s * 0.1, s * 0.1, spin, ow);
    wheel(ctx, s * 0.3, -s * 0.1, s * 0.1, spin, ow);
  };
  const box = (x0: number, x1: number, top: number, c: string, r = 0.02) => {
    const p = new Path2D();
    p.roundRect(s * x0, -s * top, s * (x1 - x0), s * (top - 0.1), s * r);
    sil(ctx, [{ p, fill: c }], ow);
  };
  const siren = (cx: number, cy: number) => {
    const on = Math.floor(t * 6) % 2 === 0;
    rect(ctx, cx - s * 0.06, cy - s * 0.03, s * 0.06, s * 0.03, on ? '#ff2d2d' : '#7a1010', s * 0.01, INK, ow);
    rect(ctx, cx, cy - s * 0.03, s * 0.06, s * 0.03, on ? '#1d3fbf' : '#3d7bff', s * 0.01, INK, ow);
    if (on) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(cx - s * 0.03, cy, 0, cx - s * 0.03, cy, s * 0.25);
      g.addColorStop(0, 'rgba(255,60,60,0.5)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - s * 0.3, cy - s * 0.3, s * 0.6, s * 0.6);
      ctx.restore();
    }
  };
  ctx.translate(0, -bounce);
  switch (k) {
    case 'car': case 'sedan': default: {
      if (!['car', 'sedan'].includes(k) && !['taxi', 'police', 'van', 'ambulance', 'bus', 'schoolbus', 'truck', 'pickup', 'firetruck', 'tractor', 'bike', 'bicycle', 'motorbike', 'motorcycle', 'train', 'helicopter', 'sportscar', 'jeep'].includes(k)) kitNote(`vehicle("${kind}") does not exist. Vehicles: car, sportscar, jeep, taxi, police, van, ambulance, bus, schoolbus, truck, pickup, firetruck, tractor, bike, motorbike, train, helicopter (plane, boat and rocket have their own functions).`);
      car((o.color as string) ?? '#e63946');
      break;
    }
    case 'sportscar':
      car((o.color as string) ?? '#ff2d2d', 0.4, 0.24);
      break;
    case 'jeep':
      box(-0.5, 0.5, 0.4, (o.color as string) ?? '#5b7a3a', 0.03);
      rect(ctx, -s * 0.3, -s * 0.62, s * 0.55, s * 0.04, '#2b2b2b', s * 0.01);
      line(ctx, -s * 0.28, -s * 0.6, -s * 0.28, -s * 0.4, '#2b2b2b', ow * 2);
      line(ctx, s * 0.2, -s * 0.6, s * 0.28, -s * 0.4, '#2b2b2b', ow * 2);
      driver(s * 0.05, -s * 0.48, s * 0.06);
      wheel(ctx, -s * 0.3, -s * 0.12, s * 0.13, spin, ow);
      wheel(ctx, s * 0.3, -s * 0.12, s * 0.13, spin, ow);
      circle(ctx, -s * 0.53, -s * 0.28, s * 0.1, '#262630', INK, ow);
      break;
    case 'taxi':
      car((o.color as string) ?? '#ffcc00');
      rect(ctx, -s * 0.1, -s * 0.56, s * 0.14, s * 0.06, '#ffffff', s * 0.01, INK, ow);
      text(ctx, 'TAXI', -s * 0.03, -s * 0.53, { size: s * 0.035, color: '#1b1b1b', weight: 900, font: 'condensed' });
      for (let i = 0; i < 10; i++) rect(ctx, -s * 0.48 + i * s * 0.096, -s * 0.24, s * 0.048, s * 0.03, i % 2 ? '#1b1b1b' : '#ffffff');
      break;
    case 'police':
      car((o.color as string) ?? '#ffffff');
      rect(ctx, -s * 0.5, -s * 0.24, s, s * 0.06, '#1d3fbf');
      text(ctx, 'POLICE', -s * 0.02, -s * 0.21, { size: s * 0.04, color: '#ffffff', weight: 900, font: 'condensed' });
      siren(-s * 0.05, -s * 0.5);
      break;
    case 'van':
    case 'ambulance': {
      const amb = k === 'ambulance';
      const c = (o.color as string) ?? (amb ? '#ffffff' : '#4a7bd0');
      const p = new Path2D();
      p.moveTo(-s * 0.5, -s * 0.12);
      p.lineTo(-s * 0.5, -s * 0.6);
      p.lineTo(s * 0.22, -s * 0.6);
      p.lineTo(s * 0.4, -s * 0.38);
      p.lineTo(s * 0.5, -s * 0.34);
      p.lineTo(s * 0.5, -s * 0.12);
      p.closePath();
      sil(ctx, [{ p, fill: c }], ow);
      polygon(ctx, [[s * 0.12, -s * 0.55], [s * 0.22, -s * 0.55], [s * 0.36, -s * 0.38], [s * 0.12, -s * 0.38]], glassC, INK, ow);
      driver(s * 0.2, -s * 0.44, s * 0.05);
      if (amb) {
        rect(ctx, -s * 0.5, -s * 0.3, s, s * 0.05, '#e53935');
        rect(ctx, -s * 0.24, -s * 0.52, s * 0.04, s * 0.13, '#e53935');
        rect(ctx, -s * 0.285, -s * 0.475, s * 0.13, s * 0.04, '#e53935');
        siren(s * 0.0, -s * 0.6);
      } else {
        rect(ctx, -s * 0.4, -s * 0.52, s * 0.18, s * 0.12, glassC, s * 0.01, INK, ow);
        rect(ctx, -s * 0.15, -s * 0.52, s * 0.18, s * 0.12, glassC, s * 0.01, INK, ow);
      }
      ellipse(ctx, s * 0.48, -s * 0.27, s * 0.02, s * 0.03, '#fff2a8', 0, INK, ow);
      wheel(ctx, -s * 0.3, -s * 0.11, s * 0.11, spin, ow);
      wheel(ctx, s * 0.3, -s * 0.11, s * 0.11, spin, ow);
      break;
    }
    case 'bus':
    case 'schoolbus': {
      const school = k === 'schoolbus';
      const c = (o.color as string) ?? (school ? '#ffc72c' : '#2f9e6a');
      box(-0.5, 0.5, 0.46, c, 0.04);
      for (let i = 0; i < 6; i++) rect(ctx, -s * 0.44 + i * s * 0.13, -s * 0.42, s * 0.1, s * 0.1, glassC, s * 0.01, INK, ow);
      for (let i = 0; i < 6; i++) if (o.passengers !== false && rand(i * 3.7) > 0.3) {
        const px = -s * 0.39 + i * s * 0.13;
        circle(ctx, px, -s * 0.35, s * 0.025, SKINS[i % SKINS.length]);
        ctx.beginPath();
        ctx.arc(px, -s * 0.355, s * 0.026, Math.PI, TAU);
        ctx.fillStyle = HAIRS[i % HAIRS.length];
        ctx.fill();
      }
      rect(ctx, s * 0.36, -s * 0.42, s * 0.12, s * 0.28, glassC, s * 0.01, INK, ow);
      driver(s * 0.42, -s * 0.36, s * 0.035);
      if (school) {
        rect(ctx, -s * 0.5, -s * 0.28, s, s * 0.015, '#1b1b1b');
        rect(ctx, -s * 0.5, -s * 0.22, s, s * 0.015, '#1b1b1b');
        text(ctx, 'SCHOOL BUS', -s * 0.1, -s * 0.255, { size: s * 0.03, color: '#1b1b1b', weight: 900, font: 'condensed' });
      } else rect(ctx, -s * 0.5, -s * 0.26, s, s * 0.04, shade(c, -0.25));
      wheel(ctx, -s * 0.32, -s * 0.11, s * 0.09, spin, ow);
      wheel(ctx, s * 0.3, -s * 0.11, s * 0.09, spin, ow);
      break;
    }
    case 'truck':
    case 'firetruck': {
      const fire = k === 'firetruck';
      const c = (o.color as string) ?? (fire ? '#d32f2f' : '#3e6fd8');
      box(-0.5, 0.2, fire ? 0.4 : 0.62, fire ? c : (o.cargo as string) ?? '#e8e3d8', 0.02);
      box(0.23, 0.5, 0.46, c, 0.04);
      polygon(ctx, [[s * 0.3, -s * 0.42], [s * 0.42, -s * 0.42], [s * 0.47, -s * 0.3], [s * 0.3, -s * 0.3]], glassC, INK, ow);
      driver(s * 0.37, -s * 0.36, s * 0.04);
      if (fire) {
        for (let i = 0; i < 8; i++) line(ctx, -s * 0.45 + i * s * 0.08, -s * 0.47, -s * 0.45 + i * s * 0.08, -s * 0.43, '#c9ced8', ow * 2);
        line(ctx, -s * 0.48, -s * 0.47, s * 0.15, -s * 0.47, '#c9ced8', ow * 2.5);
        line(ctx, -s * 0.48, -s * 0.43, s * 0.15, -s * 0.43, '#c9ced8', ow * 2.5);
        rect(ctx, -s * 0.5, -s * 0.24, s, s * 0.03, '#ffffff');
        siren(s * 0.36, -s * 0.46);
      } else if (o.label) text(ctx, String(o.label), -s * 0.15, -s * 0.36, { size: s * 0.06, color: '#2b2b2b', weight: 900, font: 'condensed', maxWidth: s * 0.6 });
      wheel(ctx, -s * 0.36, -s * 0.1, s * 0.1, spin, ow);
      wheel(ctx, -s * 0.14, -s * 0.1, s * 0.1, spin, ow);
      wheel(ctx, s * 0.36, -s * 0.1, s * 0.1, spin, ow);
      break;
    }
    case 'pickup': {
      const c = (o.color as string) ?? '#c0392b';
      box(-0.5, 0.5, 0.32, c, 0.03);
      const p = pLine([[-s * 0.05, -s * 0.32], [-s * 0.02, -s * 0.52], [s * 0.18, -s * 0.52], [s * 0.3, -s * 0.32]], true);
      sil(ctx, [{ p, fill: c }], ow);
      polygon(ctx, [[s * 0.02, -s * 0.34], [s * 0.03, -s * 0.48], [s * 0.16, -s * 0.48], [s * 0.25, -s * 0.34]], glassC, INK, ow);
      driver(s * 0.12, -s * 0.4, s * 0.045);
      wheel(ctx, -s * 0.3, -s * 0.11, s * 0.12, spin, ow);
      wheel(ctx, s * 0.3, -s * 0.11, s * 0.12, spin, ow);
      break;
    }
    case 'tractor': {
      const c = (o.color as string) ?? '#3a9d3a';
      box(-0.1, 0.48, 0.36, c, 0.03);
      rect(ctx, -s * 0.32, -s * 0.72, s * 0.3, s * 0.04, c, s * 0.01, INK, ow);
      line(ctx, -s * 0.3, -s * 0.7, -s * 0.3, -s * 0.36, '#2b2b2b', ow * 2.5);
      line(ctx, -s * 0.05, -s * 0.7, -s * 0.05, -s * 0.36, '#2b2b2b', ow * 2.5);
      driver(-s * 0.16, -s * 0.5, s * 0.06);
      rect(ctx, s * 0.3, -s * 0.58, s * 0.03, s * 0.22, '#2b2b2b');
      for (let i = 0; i < 3; i++) {
        const kk = (t * 0.7 + i / 3) % 1;
        ctx.globalAlpha = 0.5 * (1 - kk);
        circle(ctx, s * 0.31 - kk * s * 0.1, -s * 0.6 - kk * s * 0.25, s * (0.03 + kk * 0.05), '#9aa0a8');
        ctx.globalAlpha = 1;
      }
      wheel(ctx, -s * 0.22, -s * 0.24, s * 0.24, spin * 0.5, ow, '#f2c14e');
      wheel(ctx, s * 0.35, -s * 0.12, s * 0.12, spin, ow, '#f2c14e');
      break;
    }
    case 'bike':
    case 'bicycle': {
      const c = (o.color as string) ?? '#e63946';
      for (const wx of [-0.3, 0.3]) {
        circle(ctx, s * wx, -s * 0.2, s * 0.2, 'rgba(0,0,0,0)', '#262630', s * 0.035);
        for (let kk = 0; kk < 6; kk++) line(ctx, s * wx, -s * 0.2, s * wx + Math.cos(spin + kk) * s * 0.18, -s * 0.2 + Math.sin(spin + kk) * s * 0.18, '#9aa0a8', Math.max(1, ow * 0.6));
      }
      ctx.lineCap = 'round';
      for (const [a, b2] of [[[-0.3, -0.2], [-0.05, -0.2]], [[-0.05, -0.2], [0.22, -0.48]], [[-0.3, -0.2], [-0.12, -0.48]], [[-0.12, -0.48], [0.22, -0.48]], [[-0.05, -0.2], [-0.14, -0.52]], [[0.3, -0.2], [0.22, -0.56]]] as number[][][]) line(ctx, s * a[0], s * a[1], s * b2[0], s * b2[1], c, s * 0.025);
      rect(ctx, -s * 0.2, -s * 0.55, s * 0.13, s * 0.03, '#2b2b2b', s * 0.015);
      line(ctx, s * 0.18, -s * 0.58, s * 0.28, -s * 0.58, '#2b2b2b', s * 0.025);
      break;
    }
    case 'motorbike':
    case 'motorcycle': {
      const c = (o.color as string) ?? '#1b1b1b';
      wheel(ctx, -s * 0.32, -s * 0.17, s * 0.17, spin, ow);
      wheel(ctx, s * 0.32, -s * 0.17, s * 0.17, spin, ow);
      sil(ctx, [{ p: pEll(0, -s * 0.36, s * 0.24, s * 0.1, -0.1), fill: c }, { p: pLine([[s * 0.32, -s * 0.17], [s * 0.2, -s * 0.52]]), w: s * 0.03, c: '#8a8f99' }], ow);
      rect(ctx, -s * 0.28, -s * 0.47, s * 0.26, s * 0.05, '#2b2b2b', s * 0.02);
      ellipse(ctx, s * 0.23, -s * 0.46, s * 0.04, s * 0.035, '#fff2a8', 0, INK, ow);
      break;
    }
    case 'train': {
      const c = (o.color as string) ?? '#c0392b';
      const cars = Math.max(0, Math.round(num(o.cars, 2)));
      for (let i = cars; i >= 1; i--) {
        ctx.save();
        ctx.translate(-i * s * 1.05, 0);
        box(-0.5, 0.5, 0.55, shade(c, 0.1), 0.03);
        for (let w = 0; w < 4; w++) rect(ctx, -s * 0.4 + w * s * 0.21, -s * 0.48, s * 0.15, s * 0.14, glassC, s * 0.01, INK, ow);
        wheel(ctx, -s * 0.3, -s * 0.08, s * 0.08, spin, ow);
        wheel(ctx, s * 0.3, -s * 0.08, s * 0.08, spin, ow);
        ctx.restore();
      }
      box(-0.5, 0.2, 0.62, c, 0.02);
      box(0.15, 0.5, 0.42, '#2b2b33', 0.12);
      rect(ctx, s * 0.3, -s * 0.62, s * 0.08, s * 0.2, '#2b2b33', s * 0.01, INK, ow);
      rect(ctx, -s * 0.4, -s * 0.54, s * 0.18, s * 0.14, glassC, s * 0.01, INK, ow);
      driver(-s * 0.31, -s * 0.45, s * 0.04);
      for (let i = 0; i < 4; i++) {
        const kk = (t * 0.8 + i / 4) % 1;
        ctx.globalAlpha = 0.6 * (1 - kk);
        circle(ctx, s * 0.34 - kk * s * 0.5, -s * 0.68 - kk * s * 0.3, s * (0.04 + kk * 0.08), '#e6e8ec');
        ctx.globalAlpha = 1;
      }
      for (let w = 0; w < 3; w++) wheel(ctx, -s * 0.35 + w * s * 0.3, -s * 0.1, s * 0.1, spin, ow, '#d32f2f');
      polygon(ctx, [[s * 0.5, -s * 0.12], [s * 0.62, -s * 0.02], [s * 0.5, -s * 0.02]], '#5a5d68', INK, ow);
      break;
    }
    case 'helicopter': {
      const c = (o.color as string) ?? '#e63946';
      ctx.translate(0, Math.sin(t * 2) * s * 0.02);
      line(ctx, -s * 0.22, -s * 0.02, s * 0.25, -s * 0.02, '#2b2b2b', ow * 3);
      line(ctx, -s * 0.1, -s * 0.02, -s * 0.12, -s * 0.12, '#2b2b2b', ow * 2);
      line(ctx, s * 0.12, -s * 0.02, s * 0.1, -s * 0.12, '#2b2b2b', ow * 2);
      sil(ctx, [{ p: pLine([[-s * 0.1, -s * 0.28], [-s * 0.55, -s * 0.3]]), w: s * 0.05, c }, { p: pEll(-s * 0.55, -s * 0.3, s * 0.06, s * 0.06), fill: c }, { p: pEll(0, -s * 0.24, s * 0.22, s * 0.14), fill: c }], ow);
      ellipse(ctx, s * 0.1, -s * 0.26, s * 0.1, s * 0.09, glassC, 0, INK, ow);
      driver(s * 0.07, -s * 0.25, s * 0.04);
      line(ctx, 0, -s * 0.38, 0, -s * 0.44, '#2b2b2b', ow * 3);
      const bl = Math.cos(t * 40);
      ellipse(ctx, 0, -s * 0.45, s * 0.55 * Math.abs(bl) + s * 0.05, s * 0.012, 'rgba(40,40,50,0.8)');
      ctx.globalAlpha = 0.18;
      ellipse(ctx, 0, -s * 0.45, s * 0.6, s * 0.03, '#2b2b2b');
      ctx.globalAlpha = 1;
      ellipse(ctx, -s * 0.55, -s * 0.3, s * 0.015, s * 0.09 * Math.abs(Math.sin(t * 40)) + s * 0.01, '#2b2b2b');
      break;
    }
  }
  if (num(o.speed, 0) > 1.2) {
    ctx.globalAlpha = 0.5;
    for (let i = 0; i < 4; i++) line(ctx, -s * (0.6 + rand(i + Math.floor(t * 10)) * 0.2), -s * (0.15 + i * 0.1), -s * (0.85 + rand(i * 3) * 0.3), -s * (0.15 + i * 0.1), '#ffffff', ow * 2);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function building(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  const k = String(kind ?? 'house').toLowerCase().replace(/[\s_-]+/g, '');
  const s = Math.max(10, num(size, 400));
  const t = num(o.t, 0);
  const ow = Math.max(1, s * 0.005);
  const night = !!o.night;
  const glass = (lit: boolean) => (lit ? '#ffd76a' : night ? '#2b3560' : '#a9d4f0');
  const win = (wx: number, wy: number, w: number, h: number, seed = 0) => {
    const lit = night && rand(seed * 7.3 + wx) > 0.35;
    rect(ctx, wx, wy, w, h, glass(lit), w * 0.06, INK, ow);
    line(ctx, wx + w / 2, wy, wx + w / 2, wy + h, '#ffffff', ow * 1.5);
    line(ctx, wx, wy + h / 2, wx + w, wy + h / 2, '#ffffff', ow * 1.5);
    rect(ctx, wx - w * 0.08, wy + h, w * 1.16, h * 0.08, '#ffffff', 0, INK, ow * 0.7);
  };
  const door = (dx: number, w: number, h: number, c: string) => {
    rect(ctx, dx - w / 2, -h, w, h, c, w * 0.08, INK, ow);
    circle(ctx, dx + w * 0.3, -h * 0.48, w * 0.06, '#e6cf8f');
  };
  const roofTri = (x0: number, x1: number, base: number, peak: number, c: string) => {
    sil(ctx, [{ p: pLine([[x0, base], [(x0 + x1) / 2, peak], [x1, base]], true), fill: c }], ow);
  };
  const walls = (x0: number, w: number, h: number, c: string, base = 0) => {
    const p = new Path2D();
    p.rect(x0, base - h, w, h);
    sil(ctx, [{ p, fill: c }], ow);
  };
  ctx.save();
  ctx.translate(x, y);
  switch (k) {
    case 'house': case 'suburban': default: {
      if (!BUILDINGS.includes(k)) kitNote(`building("${kind}") does not exist, so a house was drawn. Buildings: ${BUILDINGS.join(', ')}.`);
      const style = String(o.style ?? 'suburban');
      const wc = (o.color as string) ?? ['#f2e8cf', '#cfe3f0', '#f6d6c8', '#e3efd6', '#f4e3b5'][Math.floor(rand(num(o.seed, 0) + 2) * 5)];
      const rc = (o.roof as string) ?? ['#8a3b2e', '#4a5568', '#5a3a26', '#2f4858'][Math.floor(rand(num(o.seed, 0) + 5) * 4)];
      if (style === 'cottage') {
        walls(-s * 0.4, s * 0.8, s * 0.42, wc);
        roofTri(-s * 0.5, s * 0.5, -s * 0.4, -s * 0.82, rc);
        rect(ctx, s * 0.18, -s * 0.85, s * 0.08, s * 0.2, '#8a4b3a', 0, INK, ow);
        win(-s * 0.32, -s * 0.32, s * 0.16, s * 0.14, 1);
        win(s * 0.16, -s * 0.32, s * 0.16, s * 0.14, 2);
        door(0, s * 0.14, s * 0.26, (o.door as string) ?? '#5a7a3a');
      } else if (style === 'modern') {
        walls(-s * 0.5, s * 0.6, s * 0.5, wc);
        walls(s * 0.1, s * 0.4, s * 0.7, '#e8e8e8');
        rect(ctx, -s * 0.55, -s * 0.54, s * 0.7, s * 0.04, '#2b2b33', 0, INK, ow);
        rect(ctx, s * 0.05, -s * 0.74, s * 0.5, s * 0.04, '#2b2b33', 0, INK, ow);
        rect(ctx, s * 0.15, -s * 0.62, s * 0.3, s * 0.5, glass(night), 0, INK, ow);
        rect(ctx, -s * 0.42, -s * 0.38, s * 0.3, s * 0.2, glass(night), 0, INK, ow);
        door(-s * 0.03, s * 0.12, s * 0.28, '#3a3d48');
      } else if (style === 'cabin') {
        walls(-s * 0.45, s * 0.9, s * 0.42, '#9a6233');
        for (let i = 1; i < 7; i++) line(ctx, -s * 0.45, -i * s * 0.06, s * 0.45, -i * s * 0.06, '#6b4423', ow * 1.5);
        roofTri(-s * 0.55, s * 0.55, -s * 0.4, -s * 0.8, '#4a3a2a');
        win(-s * 0.32, -s * 0.32, s * 0.16, s * 0.14, 3);
        door(s * 0.1, s * 0.14, s * 0.28, '#5a3a22');
        rect(ctx, -s * 0.28, -s * 0.86, s * 0.1, s * 0.25, '#7d7d7d', 0, INK, ow);
      } else if (style === 'mansion') {
        walls(-s * 0.5, s, s * 0.6, wc);
        roofTri(-s * 0.55, s * 0.55, -s * 0.6, -s * 0.85, rc);
        for (let i = 0; i < 4; i++) {
          win(-s * 0.42 + i * s * 0.24 + (i > 1 ? s * 0.06 : 0), -s * 0.52, s * 0.12, s * 0.14, i);
          win(-s * 0.42 + i * s * 0.24 + (i > 1 ? s * 0.06 : 0), -s * 0.28, s * 0.12, s * 0.14, i + 4);
        }
        for (let i = 0; i < 4; i++) rect(ctx, -s * 0.14 + i * s * 0.09, -s * 0.5, s * 0.03, s * 0.5, '#ffffff', 0, INK, ow);
        door(0, s * 0.12, s * 0.24, '#5a3a22');
      } else {
        walls(-s * 0.42, s * 0.58, s * 0.62, wc);
        roofTri(-s * 0.5, s * 0.24, -s * 0.6, -s * 0.95, rc);
        walls(s * 0.16, s * 0.34, s * 0.36, shade(wc, -0.05));
        roofTri(s * 0.12, s * 0.54, -s * 0.36, -s * 0.52, rc);
        rect(ctx, s * 0.2, -s * 0.28, s * 0.26, s * 0.28, '#e8e3d8', s * 0.01, INK, ow);
        for (let i = 1; i < 5; i++) line(ctx, s * 0.2, -s * 0.28 + i * s * 0.056, s * 0.46, -s * 0.28 + i * s * 0.056, '#b8b2a6', ow);
        win(-s * 0.34, -s * 0.52, s * 0.14, s * 0.14, 1);
        win(-s * 0.02, -s * 0.52, s * 0.14, s * 0.14, 2);
        win(-s * 0.34, -s * 0.28, s * 0.14, s * 0.14, 3);
        rect(ctx, -s * 0.2, -s * 0.33, s * 0.22, s * 0.03, shade(rc, 0.2), 0, INK, ow);
        door(-s * 0.08, s * 0.12, s * 0.28, (o.door as string) ?? '#b23a48');
        circle(ctx, -s * 0.13, -s * 0.78, s * 0.04, glass(night), INK, ow);
      }
      break;
    }
    case 'apartment': {
      const c = (o.color as string) ?? '#b5654a';
      const floors = Math.round(num(o.floors, 5));
      walls(-s * 0.5, s, s * 0.22 * floors + s * 0.1, c);
      for (let f = 0; f < floors; f++) for (let i = 0; i < 4; i++) {
        win(-s * 0.4 + i * s * 0.23, -s * (0.26 + f * 0.22), s * 0.13, s * 0.13, f * 4 + i);
        if (f > 0 && i % 2 === 0) rect(ctx, -s * 0.43 + i * s * 0.23, -s * (0.12 + f * 0.22), s * 0.19, s * 0.02, '#3a3d48');
      }
      door(0, s * 0.14, s * 0.2, '#3a3d48');
      break;
    }
    case 'shop': case 'store': case 'cafe': case 'bakery': case 'restaurant': {
      const c = (o.color as string) ?? (k === 'cafe' ? '#5a7a5a' : k === 'bakery' ? '#f2c4a0' : '#3e6fd8');
      walls(-s * 0.5, s, s * 0.75, (o.wall as string) ?? '#ede4d3');
      rect(ctx, -s * 0.45, -s * 0.7, s * 0.9, s * 0.16, c, s * 0.02, INK, ow);
      text(ctx, String(o.sign ?? k.toUpperCase()), 0, -s * 0.62, { size: s * 0.09, color: '#ffffff', weight: 800, font: 'display', maxWidth: s * 0.8 });
      for (let i = 0; i < 6; i++) polygon(ctx, [[-s * 0.48 + i * s * 0.16, -s * 0.52], [-s * 0.32 + i * s * 0.16, -s * 0.52], [-s * 0.32 + i * s * 0.16, -s * 0.44], [-s * 0.4 + i * s * 0.16, -s * 0.4], [-s * 0.48 + i * s * 0.16, -s * 0.44]], i % 2 ? '#ffffff' : c, INK, ow);
      rect(ctx, -s * 0.42, -s * 0.36, s * 0.5, s * 0.3, glass(night), 0, INK, ow);
      for (let i = 0; i < 3; i++) circle(ctx, -s * 0.32 + i * s * 0.15, -s * 0.12, s * 0.04, ['#f2b233', '#e57373', '#81c784'][i]);
      door(s * 0.28, s * 0.16, s * 0.32, '#3a3d48');
      break;
    }
    case 'skyscraper': case 'tower': case 'office': {
      const c = (o.color as string) ?? '#5c7a99';
      const hgt = num(o.height, 3);
      walls(-s * 0.5, s, s * hgt, c);
      const rows = Math.round(hgt * 8);
      for (let r = 0; r < rows; r++) for (let i = 0; i < 5; i++) rect(ctx, -s * 0.44 + i * s * 0.18, -s * hgt + s * 0.06 + r * (s * hgt - s * 0.2) / rows, s * 0.14, (s * hgt) / rows * 0.6, glass(night && rand(r * 5 + i) > 0.4), 0);
      door(0, s * 0.2, s * 0.14, '#2b2f3a');
      break;
    }
    case 'school': case 'hospital': {
      const hosp = k === 'hospital';
      const c = (o.color as string) ?? (hosp ? '#eef3f7' : '#c96b4a');
      walls(-s * 0.5, s, s * 0.6, c);
      walls(-s * 0.15, s * 0.3, s * 0.85, shade(c, 0.05));
      if (hosp) {
        rect(ctx, -s * 0.03, -s * 0.8, s * 0.06, s * 0.18, '#e53935');
        rect(ctx, -s * 0.09, -s * 0.74, s * 0.18, s * 0.06, '#e53935');
      } else {
        roofTri(-s * 0.2, s * 0.2, -s * 0.85, -s * 1.05, '#5a3a26');
        circle(ctx, 0, -s * 0.72, s * 0.06, '#ffffff', INK, ow);
        prop(ctx, 'flag', s * 0.42, -s * 0.6, s * 0.35, { kind: o.flag ?? 'us', t });
      }
      for (let r = 0; r < 2; r++) for (let i = 0; i < 4; i++) win(i < 2 ? -s * 0.44 + i * s * 0.14 : s * 0.18 + (i - 2) * s * 0.14, -s * (0.5 - r * 0.24), s * 0.1, s * 0.12, r * 4 + i);
      door(0, s * 0.16, s * 0.24, hosp ? '#a9d4f0' : '#5a3a22');
      text(ctx, String(o.sign ?? (hosp ? 'HOSPITAL' : 'SCHOOL')), 0, -s * 0.52, { size: s * 0.05, color: hosp ? '#e53935' : '#ffffff', weight: 800, font: 'condensed' });
      break;
    }
    case 'church': {
      walls(-s * 0.35, s * 0.7, s * 0.5, (o.color as string) ?? '#f4efe6');
      roofTri(-s * 0.42, s * 0.42, -s * 0.5, -s * 0.8, '#5a3a26');
      walls(-s * 0.1, s * 0.2, s * 0.95, '#f4efe6');
      roofTri(-s * 0.14, s * 0.14, -s * 0.95, -s * 1.3, '#5a3a26');
      line(ctx, 0, -s * 1.3, 0, -s * 1.45, '#e6cf8f', ow * 4);
      line(ctx, -s * 0.05, -s * 1.39, s * 0.05, -s * 1.39, '#e6cf8f', ow * 4);
      circle(ctx, 0, -s * 0.72, s * 0.05, '#b5d3f0', INK, ow);
      door(0, s * 0.14, s * 0.24, '#5a3a22');
      break;
    }
    case 'castle': {
      const c = (o.color as string) ?? '#a8a29a';
      walls(-s * 0.4, s * 0.8, s * 0.5, c);
      for (const tx of [-0.45, 0.35]) {
        walls(s * tx, s * 0.12, s * 0.75, shade(c, -0.05));
        roofTri(s * (tx - 0.02), s * (tx + 0.14), -s * 0.75, -s * 0.95, '#3e6fd8');
      }
      for (let i = 0; i < 6; i++) rect(ctx, -s * 0.33 + i * s * 0.12, -s * 0.56, s * 0.06, s * 0.06, c, 0, INK, ow);
      ctx.beginPath();
      ctx.moveTo(-s * 0.1, 0);
      ctx.lineTo(-s * 0.1, -s * 0.2);
      ctx.arc(0, -s * 0.2, s * 0.1, Math.PI, TAU);
      ctx.lineTo(s * 0.1, 0);
      ctx.fillStyle = '#4a3a2a';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow;
      ctx.stroke();
      prop(ctx, 'flag', -s * 0.39, -s * 0.95, s * 0.25, { kind: o.flag ?? ['#d32f2f', '#f2c14e'], t });
      break;
    }
    case 'barn': {
      walls(-s * 0.45, s * 0.9, s * 0.55, (o.color as string) ?? '#b23a2e');
      roofTri(-s * 0.52, s * 0.52, -s * 0.55, -s * 0.9, '#4a4a52');
      rect(ctx, -s * 0.18, -s * 0.38, s * 0.36, s * 0.38, '#8a2a20', 0, '#ffffff', ow * 3);
      line(ctx, -s * 0.18, -s * 0.38, s * 0.18, 0, '#ffffff', ow * 3);
      line(ctx, s * 0.18, -s * 0.38, -s * 0.18, 0, '#ffffff', ow * 3);
      rect(ctx, -s * 0.08, -s * 0.66, s * 0.16, s * 0.14, '#8a2a20', 0, '#ffffff', ow * 2);
      walls(s * 0.48, s * 0.18, s * 0.8, '#c9ced8');
      ellipse(ctx, s * 0.57, -s * 0.8, s * 0.09, s * 0.06, '#9aa3ad', 0, INK, ow);
      break;
    }
    case 'lighthouse': {
      const p = pLine([[-s * 0.16, 0], [-s * 0.1, -s * 1.1], [s * 0.1, -s * 1.1], [s * 0.16, 0]], true);
      sil(ctx, [{ p, fill: '#ffffff' }], ow);
      clipFill(ctx, p, () => {
        for (let i = 0; i < 4; i++) rect(ctx, -s * 0.2, -s * (0.2 + i * 0.28), s * 0.4, s * 0.12, '#d32f2f');
      });
      rect(ctx, -s * 0.12, -s * 1.28, s * 0.24, s * 0.18, '#ffe9a8', 0, INK, ow);
      roofTri(-s * 0.15, s * 0.15, -s * 1.28, -s * 1.42, '#d32f2f');
      const a = t * 1.5;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.35 * Math.abs(Math.cos(a));
      polygon(ctx, [[0, -s * 1.19], [Math.sign(Math.cos(a)) * s * 2.5, -s * 1.4], [Math.sign(Math.cos(a)) * s * 2.5, -s * 0.95]], '#fff3b0');
      ctx.restore();
      door(0, s * 0.1, s * 0.18, '#5a3a22');
      break;
    }
    case 'windmill': {
      const p = pLine([[-s * 0.2, 0], [-s * 0.12, -s * 0.8], [s * 0.12, -s * 0.8], [s * 0.2, 0]], true);
      sil(ctx, [{ p, fill: (o.color as string) ?? '#e8dcc8' }], ow);
      roofTri(-s * 0.16, s * 0.16, -s * 0.78, -s * 1.0, '#8a4b3a');
      door(0, s * 0.1, s * 0.2, '#5a3a22');
      const a = t * 1.2;
      for (let i = 0; i < 4; i++) {
        const aa = a + (i * Math.PI) / 2;
        ctx.save();
        ctx.translate(0, -s * 0.85);
        ctx.rotate(aa);
        rect(ctx, -s * 0.03, -s * 0.6, s * 0.12, s * 0.5, 'rgba(240,232,215,0.95)', 0, INK, ow);
        line(ctx, 0, 0, 0, -s * 0.62, '#5a3a22', ow * 3);
        ctx.restore();
      }
      circle(ctx, 0, -s * 0.85, s * 0.04, '#5a3a22', INK, ow);
      break;
    }
    case 'tent': {
      const c = (o.color as string) ?? '#f28c28';
      sil(ctx, [{ p: pLine([[-s * 0.5, 0], [0, -s * 0.6], [s * 0.5, 0]], true), fill: c }], ow);
      polygon(ctx, [[-s * 0.12, 0], [0, -s * 0.42], [s * 0.12, 0]], shade(c, -0.4));
      break;
    }
    case 'igloo': {
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.45, Math.PI, TAU);
      ctx.closePath();
      ctx.fillStyle = '#eef6fb';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let r = 1; r < 4; r++) line(ctx, -Math.sqrt(1 - (r / 4) ** 2) * s * 0.45, -r * s * 0.11, Math.sqrt(1 - (r / 4) ** 2) * s * 0.45, -r * s * 0.11, '#b8d4e6', ow);
      ctx.beginPath();
      ctx.arc(s * 0.15, 0, s * 0.12, Math.PI, TAU);
      ctx.fillStyle = '#2b3446';
      ctx.fill();
      break;
    }
    case 'factory': {
      walls(-s * 0.5, s, s * 0.45, (o.color as string) ?? '#8a8f99');
      for (let i = 0; i < 4; i++) polygon(ctx, [[-s * 0.5 + i * s * 0.25, -s * 0.45], [-s * 0.5 + i * s * 0.25, -s * 0.62], [-s * 0.25 + i * s * 0.25, -s * 0.45]], '#6c7280', INK, ow);
      rect(ctx, s * 0.3, -s * 0.95, s * 0.1, s * 0.5, '#7a3f2e', 0, INK, ow);
      for (let i = 0; i < 4; i++) {
        const kk = (t * 0.4 + i / 4) % 1;
        ctx.globalAlpha = 0.6 * (1 - kk);
        circle(ctx, s * 0.35 + kk * s * 0.3, -s * 1.0 - kk * s * 0.4, s * (0.05 + kk * 0.1), '#9aa0a8');
        ctx.globalAlpha = 1;
      }
      for (let i = 0; i < 5; i++) win(-s * 0.44 + i * s * 0.18, -s * 0.34, s * 0.12, s * 0.12, i);
      break;
    }
    case 'garage': {
      walls(-s * 0.4, s * 0.8, s * 0.5, (o.color as string) ?? '#e3e0d8');
      roofTri(-s * 0.46, s * 0.46, -s * 0.5, -s * 0.7, '#4a5568');
      rect(ctx, -s * 0.3, -s * 0.38, s * 0.6, s * 0.38, '#d9d4cc', 0, INK, ow);
      for (let i = 1; i < 6; i++) line(ctx, -s * 0.3, -s * 0.38 + i * s * 0.064, s * 0.3, -s * 0.38 + i * s * 0.064, '#b8b2a6', ow);
      break;
    }
  }
  ctx.restore();
}
const BUILDINGS = ['house', 'apartment', 'shop', 'store', 'cafe', 'bakery', 'restaurant', 'skyscraper', 'tower', 'office', 'school', 'hospital', 'church', 'castle', 'barn', 'lighthouse', 'windmill', 'tent', 'igloo', 'factory', 'garage'];

const SKINS = ['#f2c6a0', '#e0ac85', '#c68d63', '#8d5a3b', '#5c3a24', '#f6d3b8'];
const HAIRS = ['#2a1d16', '#5a3a22', '#b5793a', '#e2c178', '#1b1b1b', '#8a8f99', '#7a2f1f'];
const TOPS = ['#3e6fd8', '#d84c3e', '#2f9e6a', '#f2b233', '#7b4fc9', '#e7e1d6', '#2b2f3a', '#e06b9a', '#3aa8c1', '#8a6a4a'];

function filler(i: number, o: Opts = {}): Opts {
  const r = (k: number) => rand(i * 13.7 + k * 3.1);
  const hairStyles = ['short', 'long', 'bob', 'bun', 'curly', 'bald', 'spiky', 'ponytail'];
  return {
    skin: SKINS[Math.floor(r(1) * SKINS.length)],
    hair: HAIRS[Math.floor(r(2) * HAIRS.length)],
    hairStyle: hairStyles[Math.floor(r(3) * hairStyles.length)],
    top: TOPS[Math.floor(r(4) * TOPS.length)],
    glasses: r(5) > 0.78 ? (r(6) > 0.5 ? 'round' : true) : undefined,
    body: r(7) > 0.8 ? 'round' : r(7) < 0.15 ? 'slim' : 'average',
    seed: i,
    ...o,
  };
}

function setCabin(ctx: C, W: number, H: number, t: number, o: Opts) {
  const R = 8;
  const span = Math.max(W * 1.12, H * 1.7);
  const sh = shell(W, H, 0.5 + num(o.vx, 0), num(o.vy, 0.27), R, span, 0.83);
  const night = !!o.night;
  const alarm = o.alarm || o.emergency ? 0.5 + 0.5 * Math.sin(t * 7) : 0;
  const wallC = night ? '#a9adb9' : '#eceef2';
  const binC = night ? '#9a9eaa' : '#dfe2e8';
  const ceilC = night ? '#8d919c' : '#f6f7f9';
  const carpet = colorOr(ctx, o.carpet, '#34457a');
  ctx.fillStyle = '#1b1c22';
  ctx.fillRect(0, 0, W, H);
  const zOf = (zz: number) => (zz - 1) / (R - 1);
  const B = (u: number, v: number) => sh.back(u, v);
  quad(ctx, [sh.wall(-0.62, -0.3, 1), sh.wall(0.62, -0.3, 1), B(0.62, 1), B(-0.62, 1)], ceilC);
  quad(ctx, [[0, 0], [W, 0], sh.wall(0.62, -0.3, 1), sh.wall(-0.62, -0.3, 1)], ceilC);
  for (const s of [-1, 1]) {
    quad(ctx, [s < 0 ? [0, H] : [W, H], sh.wall(s, -0.15, 0), B(s, 0), B(s, 0.62), sh.wall(s, -0.15, 0.62)], shade(wallC, s < 0 ? -0.08 : -0.04));
    quad(ctx, [sh.wall(s, -0.15, 0.62), B(s, 0.62), B(s * 0.82, 0.82), sh.wall(s * 0.82, -0.15, 0.82)], shade(binC, -0.12));
    quad(ctx, [sh.wall(s * 0.82, -0.15, 0.82), B(s * 0.82, 0.82), B(s * 0.62, 1), sh.wall(s * 0.62, -0.15, 1)], binC);
    for (let k = 0; k < 14; k++) {
      const p = sh.wall(s * 0.82, zOf(1.2 + k * 0.5), 0.82);
      const q = sh.wall(s * 0.62, zOf(1.2 + k * 0.5), 1);
      line(ctx, p[0], p[1], q[0], q[1], shade(binC, -0.2), Math.max(1, W * 0.0015));
    }
    const lightA = sh.wall(s * 0.62, -0.15, 0.995);
    const lightB = B(s * 0.62, 0.995);
    line(ctx, lightA[0], lightA[1], lightB[0], lightB[1], alarm ? `rgba(255,${80 + 80 * (1 - alarm)},70,0.9)` : night ? '#8fb6ff' : '#fffdf2', Math.max(2, H * 0.006));
  }
  const bw = B(-0.62, 1);
  const bw2 = B(0.62, 0);
  rect(ctx, bw[0], bw[1], bw2[0] - bw[0], bw2[1] - bw[1], night ? '#7b808c' : '#d4d8df');
  const door = [B(-0.16, 0.85), B(0.16, 0.85), B(0.16, 0), B(-0.16, 0)] as P[];
  quad(ctx, door, night ? '#5f6470' : '#bfc4cc');
  const cur = [B(-0.15, 0.84), B(0.15, 0.84), B(0.15, 0.02), B(-0.15, 0.02)] as P[];
  ctx.save();
  quad(ctx, cur, '#2c3f78');
  for (let i = 1; i < 6; i++) {
    const a = B(-0.15 + i * 0.05, 0.84);
    const b = B(-0.15 + i * 0.05, 0.02);
    line(ctx, a[0], a[1], b[0], b[1], 'rgba(0,0,0,0.18)', Math.max(1, W * 0.002));
  }
  ctx.restore();
  const sg = B(0, 0.93);
  rect(ctx, sg[0] - span * 0.02 / R, sg[1] - span * 0.008 / R, span * 0.04 / R, span * 0.016 / R, '#1aa35a', 2);
  const fl = [sh.wall(-1, -0.15, 0), sh.wall(1, -0.15, 0), B(1, 0), B(-1, 0)] as P[];
  quad(ctx, fl, night ? '#3a3d48' : '#5b5f6b');
  const aisle = [sh.spot(-0.15, -0.15), sh.spot(0.15, -0.15), sh.spot(0.15, 1), sh.spot(-0.15, 1)].map((s) => [s.x, s.y] as P);
  quad(ctx, aisle, carpet);
  ctx.save();
  ctx.beginPath();
  aisle.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.clip();
  for (let k = 0; k < 40; k++) {
    const a = sh.spot(-0.2, zOf(1 + k * 0.18));
    const b = sh.spot(0.2, zOf(1 + k * 0.18));
    line(ctx, a.x, a.y, b.x, b.y, shade(carpet, k % 2 ? 0.08 : -0.08), Math.max(1, H * 0.003 * a.s));
  }
  ctx.restore();
  const rows = Math.round(num(o.rows, 13));
  const rowZZ = (i: number) => (H > W ? 1.9 : 1.32) + i * 0.5;
  const seatU = [-0.79, -0.53, -0.27, 0.27, 0.53, 0.79];
  for (let i = rows - 1; i >= 0; i--) {
    for (const s of [-1, 1]) {
      const zz = rowZZ(i) + 0.18;
      const p = sh.wall(s, zOf(zz), 0.4);
      const q = sh.wall(s, zOf(zz), 0.53);
      const wv = (span / zz) * 0.035;
      const wx = p[0] - (s * wv) / 2;
      const wy = q[1];
      const wh = p[1] - q[1];
      const g = ctx.createLinearGradient(0, wy, 0, wy + wh);
      if (night) {
        g.addColorStop(0, '#050816');
        g.addColorStop(1, '#1a2350');
      } else if (o.storm) {
        g.addColorStop(0, '#2e2a3d');
        g.addColorStop(1, '#585068');
      } else if (o.fire) {
        g.addColorStop(0, '#ff9b3d');
        g.addColorStop(1, '#ffd36b');
      } else {
        g.addColorStop(0, '#5fa9ff');
        g.addColorStop(1, '#d9f0ff');
      }
      rect(ctx, wx - wv * 0.6, wy - wh * 0.12, wv * 1.2, wh * 1.24, shade(wallC, -0.12), wv * 0.5);
      rect(ctx, wx - wv / 2, wy, wv, wh, g as unknown as string, wv * 0.45);
      if (o.storm && Math.floor(t * 5 + i) % 11 === 0) rect(ctx, wx - wv / 2, wy, wv, wh, 'rgba(255,255,255,0.75)', wv * 0.45);
      const shadeK = rand(i * 5 + (s > 0 ? 1 : 0)) > 0.6 ? 0.55 : 0.08;
      rect(ctx, wx - wv / 2, wy, wv, wh * shadeK, shade(wallC, -0.05), wv * 0.45);
    }
  }
  const busy = o.passengers === false ? 0 : num(o.passengers, 0.85);
  const free = new Set<string>((Array.isArray(o.free) ? o.free : []).map((f: unknown) => (Array.isArray(f) ? `${f[0]},${f[1]}` : String(f))));
  const panic = o.panic === true ? 1 : num(o.panic, 0);
  const masks = num(o.masks, 0);
  const seatAt = (row: number, seat: number) => {
    const zz = rowZZ(row);
    const sp = sh.spot(seatU[clamp(Math.round(seat), 0, 5)], zOf(zz));
    return { x: sp.x, y: sp.y, size: sp.h, s: sp.s, z: sp.z };
  };
  const seatC = colorOr(ctx, o.seats, '#2a3b6e');
  const drawRow = (i: number) => {
    for (let k = 0; k < 6; k++) {
      const st = seatAt(i, k);
      const S = st.size;
      const w = S * 0.4;
      rect(ctx, st.x - w / 2, st.y - S * 0.86, w, S * 0.66, seatC, w * 0.22, shade(seatC, -0.35), Math.max(1, S * 0.006));
      rect(ctx, st.x - w * 0.36, st.y - S * 0.84, w * 0.72, S * 0.14, '#eef0f4', w * 0.12);
      rect(ctx, st.x - w * 0.5, st.y - S * 0.28, w, S * 0.08, shade(seatC, 0.08), w * 0.1);
      rect(ctx, st.x - w * 0.46, st.y - S * 0.22, w * 0.92, S * 0.22, shade(seatC, -0.2), w * 0.06);
      const taken = !free.has(`${i},${k}`) && (o.passengers === 'all' || i > 0) && rand(i * 31 + k * 7 + 0.5) < busy;
      if (taken) {
        const id = i * 6 + k;
        const scared = panic > 0 && rand(id * 1.9) < panic;
        const pose = scared ? (rand(id * 2.3) > 0.5 ? 'scared' : 'grab') : rand(id * 3.7) > 0.85 ? 'phone' : rand(id * 4.1) > 0.8 ? 'think' : 'stand';
        const mood = scared ? (rand(id * 5.3) > 0.5 ? 'terrified' : 'scared') : rand(id * 6.1) > 0.7 ? 'sleepy' : rand(id * 7.7) > 0.6 ? 'neutral' : 'smile';
        character(ctx, st.x, st.y, S, filler(id, { t: t + id * 0.37, seated: true, pose, mood, look: [rand(id) - 0.5, 0] }));
      }
      if (masks > 0) {
        const drop = easeOut(seg(masks, rand(i * 9 + k) * 0.3, 1));
        if (drop > 0) {
          const topY = sh.wall(0, zOf(rowZZ(i) - 0.1), 0.82)[1];
          const my = lerp(topY, st.y - S * 0.62, drop);
          const sw = Math.sin(t * 3 + i + k) * S * 0.03 * drop;
          line(ctx, st.x + sw * 0.3, topY, st.x + sw, my, '#d9dbe0', Math.max(1, S * 0.006));
          ellipse(ctx, st.x + sw, my + S * 0.035, S * 0.045, S * 0.05, '#ffd23f', 0, '#1f1a29', Math.max(1, S * 0.004));
        }
      }
    }
    for (const u of [-0.14, 0.14]) {
      const a = seatAt(i, u < 0 ? 2 : 3);
      rect(ctx, (u < 0 ? a.x + a.size * 0.2 : a.x - a.size * 0.26), a.y - a.size * 0.32, a.size * 0.06, a.size * 0.05, shade(seatC, -0.3), a.size * 0.02);
    }
  };
  for (let i = rows - 1; i >= 0; i--) drawRow(i);
  if (alarm) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = `rgba(255,${Math.round(120 + 80 * (1 - alarm))},${Math.round(110 + 80 * (1 - alarm))},1)`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (night && !alarm) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = 'rgba(150,160,210,1)';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  const aisleAt = (z = 0.1) => {
    const sp = sh.spot(0, z);
    return { x: sp.x, y: sp.y, size: sp.h, s: sp.s, z };
  };
  return {
    ...sh,
    seat: (row = 0, seat = 2) => seatAt(num(row, 0), num(seat, 2)),
    aisle: aisleAt,
    front: (row = 1) => {
      for (let i = Math.min(rows - 1, num(row, 1) - 1); i >= 0; i--) drawRow(i);
    },
    rows,
  };
}

function setStreet(ctx: C, W: number, H: number, t: number, o: Opts) {
  const night = !!o.night;
  const hy = H * (H > W ? 0.58 : 0.62);
  const sk = ctx.createLinearGradient(0, 0, 0, hy);
  sk.addColorStop(0, night ? '#0b1030' : o.sunset ? '#ff8a5c' : '#7ec3ff');
  sk.addColorStop(1, night ? '#2b2f66' : o.sunset ? '#ffd29a' : '#d9f0ff');
  ctx.fillStyle = sk;
  ctx.fillRect(0, 0, W, hy);
  if (!night) for (let i = 0; i < 3; i++) cloud(ctx, ((i * 0.37 + t * 0.01) % 1.3) * W * 1.1 - W * 0.1, H * (0.08 + i * 0.05), W * 0.16, 'rgba(255,255,255,0.85)');
  else for (let i = 0; i < 40; i++) circle(ctx, rand(i) * W, rand(i * 3) * hy * 0.6, Math.max(1, W * 0.0015), '#ffffff');
  city(ctx, W, H, hy - H * 0.12, t, 3, { night });
  const unit = Math.min(W, H) * 0.42;
  const pal = ['#c96b4a', '#e0b36a', '#7f9fb8', '#b48ead', '#8fb996', '#d98c6a', '#9c8a7a'];
  let x = -unit * 0.2;
  let i = 0;
  const base = hy;
  while (x < W) {
    const bw = unit * (0.75 + rand(i * 2.1) * 0.6);
    const bh = unit * (1.1 + rand(i * 3.7) * 0.9);
    const c = pal[i % pal.length];
    rect(ctx, x, base - bh, bw, bh, c);
    rect(ctx, x, base - bh, bw, bh * 0.05, shade(c, -0.2));
    const cols = Math.max(2, Math.round(bw / (unit * 0.22)));
    const rws = Math.max(2, Math.round((bh * 0.75) / (unit * 0.25)));
    for (let r = 0; r < rws; r++)
      for (let cc = 0; cc < cols; cc++) {
        const wx = x + bw * (0.1 + (cc / cols) * 0.85);
        const wy = base - bh + bh * 0.1 + r * unit * 0.25;
        if (wy > base - unit * 0.42) continue;
        const lit = night && rand(i * 17 + r * 5 + cc) > 0.45;
        rect(ctx, wx, wy, bw * 0.6 / cols, unit * 0.14, lit ? '#ffd76a' : night ? '#1d2140' : '#a9d4f0', unit * 0.012, shade(c, -0.35), Math.max(1, unit * 0.006));
      }
    rect(ctx, x + bw * 0.38, base - unit * 0.34, bw * 0.24, unit * 0.34, shade(c, -0.45), unit * 0.02);
    if (rand(i * 9.1) > 0.5) {
      polygon(ctx, [[x + bw * 0.05, base - unit * 0.42], [x + bw * 0.95, base - unit * 0.42], [x + bw * 0.9, base - unit * 0.34], [x + bw * 0.1, base - unit * 0.34]], i % 2 ? '#d84c3e' : '#2f9e6a');
    }
    x += bw;
    i++;
  }
  const walkH = H * 0.07;
  rect(ctx, 0, base, W, walkH, night ? '#5a5d68' : '#c9c4ba');
  for (let k = 0; k < 12; k++) line(ctx, (k / 12) * W, base, (k / 12) * W - W * 0.02, base + walkH, 'rgba(0,0,0,0.12)', Math.max(1, W * 0.0015));
  rect(ctx, 0, base + walkH, W, H * 0.012, '#8d8a84');
  const roadY = base + walkH + H * 0.012;
  rect(ctx, 0, roadY, W, H - roadY, night ? '#24262d' : '#3d4049');
  const dash = W * 0.08;
  const off = (t * num(o.traffic, 0) * W * 0.3) % (dash * 2);
  for (let k = -1; k < W / dash; k += 2) rect(ctx, k * dash - off, roadY + (H - roadY) * 0.45, dash * 0.8, H * 0.008, '#f2e6a0');
  for (let k = 0; k < 3; k++) {
    const lx = W * (0.18 + k * 0.33);
    line(ctx, lx, base + walkH * 0.4, lx, base - unit * 0.9, '#2b2f3a', Math.max(2, unit * 0.025));
    line(ctx, lx, base - unit * 0.9, lx + unit * 0.12, base - unit * 0.95, '#2b2f3a', Math.max(2, unit * 0.02));
    ellipse(ctx, lx + unit * 0.13, base - unit * 0.93, unit * 0.05, unit * 0.025, night ? '#fff2b0' : '#e8e3d0');
    if (night) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(lx + unit * 0.13, base, 0, lx + unit * 0.13, base, unit * 0.6);
      g.addColorStop(0, 'rgba(255,220,140,0.25)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }
  if (o.trees !== false) for (let k = 0; k < 2; k++) tree(ctx, W * (0.02 + k * 0.62), base + walkH * 0.3, unit * 0.9, t, {});
  return {
    floor: base + walkH * 0.6,
    road: roadY + (H - roadY) * 0.6,
    size: unit * 1.25,
    at: (u: number) => ({ x: u * W, y: base + walkH * 0.6, size: unit * 1.25 }),
    front: () => undefined,
  };
}

function setPark(ctx: C, W: number, H: number, t: number, o: Opts) {
  const night = !!o.night;
  const hy = H * (H > W ? 0.5 : 0.55);
  const sk = ctx.createLinearGradient(0, 0, 0, hy);
  sk.addColorStop(0, night ? '#0b1030' : o.sunset ? '#ff8a5c' : '#6fb8ff');
  sk.addColorStop(1, night ? '#2b2f66' : o.sunset ? '#ffd29a' : '#dff3ff');
  ctx.fillStyle = sk;
  ctx.fillRect(0, 0, W, hy + 2);
  if (!night) sun(ctx, W * 0.8, H * 0.12, Math.min(W, H) * 0.06, t);
  else moon(ctx, W * 0.8, H * 0.12, Math.min(W, H) * 0.05);
  city(ctx, W, H, hy, t, 5, { night });
  hills(ctx, W, H, hy + H * 0.02, night ? '#2c4a3a' : '#6fbf73', 2, 0.03);
  const gg = ctx.createLinearGradient(0, hy, 0, H);
  gg.addColorStop(0, night ? '#24432f' : '#5cb85f');
  gg.addColorStop(1, night ? '#1a3323' : '#3f9a48');
  ctx.fillStyle = gg;
  ctx.fillRect(0, hy + H * 0.04, W, H);
  ctx.beginPath();
  ctx.moveTo(W * 0.42, hy + H * 0.04);
  ctx.lineTo(W * 0.58, hy + H * 0.04);
  ctx.lineTo(W * 0.95, H);
  ctx.lineTo(W * 0.05, H);
  ctx.closePath();
  ctx.fillStyle = night ? '#6d6556' : '#d8c59a';
  ctx.fill();
  const unit = Math.min(W, H) * 0.42;
  for (let k = 0; k < 5; k++) tree(ctx, W * (0.05 + k * 0.23) + (k % 2 ? unit * 0.2 : 0), hy + H * 0.06 + (k % 2) * H * 0.02, unit * (0.7 + rand(k) * 0.3), t, {});
  for (let k = 0; k < 60; k++) {
    const gx = rand(k * 1.3) * W;
    const gy = hy + H * 0.06 + rand(k * 2.7) * (H - hy);
    if (Math.abs(gx - W / 2) < (gy - hy) * 0.5) continue;
    line(ctx, gx, gy, gx + Math.sin(t * 2 + k) * 2, gy - unit * 0.04, night ? '#2f5a3c' : '#3e8f45', Math.max(1, unit * 0.008));
  }
  const bx = W * 0.72;
  const by = hy + (H - hy) * 0.45;
  const bs = unit * 1.1;
  rect(ctx, bx - bs * 0.45, by - bs * 0.42, bs * 0.9, bs * 0.05, '#8a5a3a', bs * 0.01);
  rect(ctx, bx - bs * 0.45, by - bs * 0.34, bs * 0.9, bs * 0.05, '#8a5a3a', bs * 0.01);
  rect(ctx, bx - bs * 0.47, by - bs * 0.24, bs * 0.94, bs * 0.04, '#7a4b2a', bs * 0.01);
  for (const dx of [-0.4, 0.4]) rect(ctx, bx + dx * bs - bs * 0.02, by - bs * 0.24, bs * 0.04, bs * 0.24, '#2b2f3a');
  return {
    floor: hy + (H - hy) * 0.55,
    size: unit * 1.2,
    bench: { x: bx, y: by, size: bs },
    at: (u: number, depth = 0.5) => ({ x: u * W, y: hy + (H - hy) * (0.2 + depth * 0.7), size: unit * (0.8 + depth * 0.7) }),
    front: () => undefined,
  };
}

function timeOf(o: Opts): string {
  const v = String(o.time ?? (o.night ? 'night' : o.sunset ? 'sunset' : o.storm ? 'storm' : 'day')).toLowerCase();
  return ['day', 'sunset', 'night', 'dawn', 'storm', 'overcast'].includes(v) ? v : 'day';
}
function tone(c: string, time: string): string {
  if (time === 'night') return mix(c, '#141a44', 0.58);
  if (time === 'sunset') return mix(c, '#ff8a5c', 0.16);
  if (time === 'dawn') return mix(c, '#c9a6d8', 0.15);
  if (time === 'storm' || time === 'overcast') return mix(c, '#4a5060', 0.35);
  return c;
}

function world(W: number, H: number, o: Opts, hk?: number) {
  const hy = H * num(o.horizon, hk ?? (H > W ? 0.5 : 0.55));
  const gy = (d: number) => hy + (H * 0.97 - hy) / (1 + clamp(d, -0.1, 1) * 6);
  const sz = (d: number) => (gy(d) - hy) * 1.1;
  const at = (u = 0.5, d = 0.15) => ({ x: num(u, 0.5) * W, y: gy(num(d, 0.15)), size: sz(num(d, 0.15)), depth: num(d, 0.15) });
  return { hy, gy, sz, at };
}

function skyBox(ctx: C, W: number, H: number, hy: number, t: number, o: Opts) {
  const time = timeOf(o);
  const cols: Record<string, string[]> = {
    day: ['#4f9ff0', '#bfe3ff'], sunset: ['#2f3d84', '#ff8a5c', '#ffd29a'], night: ['#060a22', '#1b2457'], dawn: ['#6f7fd0', '#f7c6b8'], storm: ['#2e3344', '#5d6273'], overcast: ['#8f98a8', '#c9ced6'],
  };
  const g = ctx.createLinearGradient(0, 0, 0, hy);
  const list = cols[time];
  list.forEach((c, i) => g.addColorStop(i / (list.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, hy + 2);
  const m = Math.min(W, H);
  if (time === 'night') {
    starfield(ctx, W, hy, t, 90, 3);
    if (o.moon !== false) moon(ctx, W * 0.78, hy * 0.25, m * 0.05);
  } else if (time === 'day' && o.sun !== false) sun(ctx, W * 0.8, hy * 0.22, m * 0.05, t);
  else if (time === 'sunset' || time === 'dawn') {
    ctx.save();
    ctx.shadowColor = '#ffb36b';
    ctx.shadowBlur = m * 0.08;
    circle(ctx, W * 0.3, hy - m * 0.02, m * 0.08, '#ffd27a');
    ctx.restore();
  }
  const n = time === 'storm' || time === 'overcast' ? 7 : num(o.clouds, 3);
  for (let i = 0; i < n; i++) {
    const cs = m * (0.22 + rand(i * 4.1) * 0.2);
    const cx = ((rand(i * 2.3) * 1.3 + t * 0.008 * (1 + i * 0.3)) % 1.4) * W - W * 0.2;
    cloud(ctx, cx, hy * (0.12 + rand(i * 7.7) * 0.5), cs, time === 'storm' ? '#525868' : time === 'night' ? 'rgba(90,100,150,0.5)' : time === 'sunset' ? 'rgba(255,214,190,0.9)' : 'rgba(255,255,255,0.92)');
  }
  return time;
}

function weatherFx(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = String(o.weather ?? (timeOf(o) === 'storm' ? 'storm' : ''));
  if (w === 'rain' || w === 'storm') rain(ctx, W, H, t, 220);
  if (w === 'snow') snow(ctx, W, H, t, 160);
  if (w === 'storm' && Math.floor(t * 3) % 7 === 0 && (t * 3) % 1 < 0.25) {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(0, 0, W, H);
  }
  if (w === 'fog') {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(230,235,240,0.75)');
    g.addColorStop(1, 'rgba(230,235,240,0.25)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
}

function groundFill(ctx: C, W: number, H: number, hy: number, near: string, far: string) {
  const g = ctx.createLinearGradient(0, hy, 0, H);
  g.addColorStop(0, far);
  g.addColorStop(1, near);
  ctx.fillStyle = g;
  ctx.fillRect(0, hy, W, H - hy);
}

function treeLine(ctx: C, W: number, y: number, h: number, color: string, seed: number, pine = false) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, y + 2);
  let x = -h * 0.3;
  let i = 0;
  while (x < W + h) {
    const r = h * (0.25 + rand(seed + i) * 0.2);
    if (pine) {
      ctx.lineTo(x, y - h * 0.2);
      ctx.lineTo(x + r * 0.5, y - h * (0.7 + rand(seed + i * 2) * 0.3));
      ctx.lineTo(x + r, y - h * 0.2);
    } else ctx.arc(x + r, y - h * 0.35, r, Math.PI, TAU);
    x += r * (pine ? 1 : 1.5);
    i++;
  }
  ctx.lineTo(W, y + 2);
  ctx.closePath();
  ctx.fill();
}

function fenceRow(ctx: C, x0: number, x1: number, y: number, h: number, color = '#f4f1ea') {
  const ow = Math.max(1, h * 0.04);
  const step = h * 0.45;
  rect(ctx, x0, y - h * 0.7, x1 - x0, h * 0.1, color, 0, INK, ow);
  rect(ctx, x0, y - h * 0.35, x1 - x0, h * 0.1, color, 0, INK, ow);
  for (let x = x0; x <= x1; x += step) polygon(ctx, [[x, y], [x, y - h * 0.9], [x + h * 0.08, y - h], [x + h * 0.16, y - h * 0.9], [x + h * 0.16, y]], color, INK, ow);
}

function setSuburb(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  const night = time === 'night';
  treeLine(ctx, W, w.hy + 2, H * 0.07, tone('#4f8f5a', time), 3);
  groundFill(ctx, W, H, w.hy, tone('#5cae5e', time), tone('#7cc47a', time));
  const dH = 0.62;
  const hs = w.sz(dH);
  const hw = hs * 4;
  const baseY = w.gy(dH);
  const n = Math.ceil(W / (hw * 1.25)) + 2;
  const startX = W / 2 - Math.floor(n / 2) * hw * 1.25;
  const doors: { x: number; y: number; size: number }[] = [];
  const styles = ['suburban', 'cottage', 'suburban', 'modern', 'suburban'];
  for (let i = 0; i < n; i++) {
    const hx = startX + i * hw * 1.25;
    building(ctx, 'house', hx, baseY, hw, { style: o.style ?? styles[i % styles.length], seed: i + num(o.seed, 0), night, t });
    if (i < n - 1) tree(ctx, hx + hw * 0.62, baseY + hs * 0.05, hs * 2.2, t, { leaves: tone('#3f8f4a', time) });
    prop(ctx, 'mailbox', hx - hw * 0.3, w.gy(0.42), w.sz(0.42) * 0.55, {});
    doors.push({ x: hx - hw * 0.08, y: w.gy(0.5), size: w.sz(0.5) });
  }
  const sw0 = w.gy(0.4);
  const sw1 = w.gy(0.3);
  rect(ctx, 0, sw0, W, sw1 - sw0, tone('#d4cfc4', time));
  for (let k = 0; k < 14; k++) line(ctx, (k / 14) * W, sw0, (k / 14) * W - W * 0.01, sw1, 'rgba(0,0,0,0.12)', Math.max(1, W * 0.0012));
  const curb = w.gy(0.28);
  rect(ctx, 0, sw1, W, curb - sw1, tone('#9a958a', time));
  if (o.road !== false) {
    rect(ctx, 0, curb, W, H - curb, tone('#454852', time));
    const dash = W * 0.07;
    const off = (t * num(o.traffic, 0) * W * 0.4) % (dash * 2);
    for (let k = -1; k < W / dash + 1; k += 2) rect(ctx, k * dash - off, curb + (H - curb) * 0.45, dash, H * 0.008, '#f2e6a0');
  }
  if (o.car !== false) vehicle(ctx, 'car', W * 0.15, w.gy(0.36), w.sz(0.36) * 2.4, { color: '#3e6fd8', t: 0, speed: 0, night });
  weatherFx(ctx, W, H, t, o);
  return { ...w, sidewalk: (sw0 + sw1) / 2, floor: (sw0 + sw1) / 2, size: w.sz(0.35), road: curb + (H - curb) * 0.5, doors, front: () => undefined };
}

function setFarm(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  hills(ctx, W, H, w.hy - H * 0.01, tone('#8cc97a', time), 4, 0.04);
  hills(ctx, W, H, w.hy + H * 0.01, tone('#6db35e', time), 7, 0.03);
  groundFill(ctx, W, H, w.hy + H * 0.015, tone('#5aa34f', time), tone('#7cbf6a', time));
  const fy0 = w.gy(0.95);
  const fy1 = w.gy(0.55);
  ctx.save();
  ctx.beginPath();
  ctx.rect(W * 0.45, fy0, W * 0.6, fy1 - fy0);
  ctx.clip();
  rect(ctx, W * 0.45, fy0, W * 0.6, fy1 - fy0, tone('#c9a25a', time));
  for (let k = 0; k < 16; k++) line(ctx, W * (0.5 + k * 0.04), fy0, W * (0.3 + k * 0.08), fy1, tone('#a8823e', time), Math.max(1, W * 0.003));
  ctx.restore();
  const bs = w.sz(0.85);
  building(ctx, 'barn', W * 0.22, w.gy(0.85), bs * 5, { t });
  fenceRow(ctx, 0, W, w.gy(0.4), w.sz(0.4) * 0.6, tone('#d8c3a0', time));
  for (let k = 0; k < 3; k++) tree(ctx, W * (0.1 + k * 0.4), w.gy(0.7), w.sz(0.7) * 2.6, t, { leaves: tone('#3f8f4a', time) });
  const herd = Array.isArray(o.animals) ? (o.animals as string[]) : o.animals === false ? [] : ['cow', 'sheep', 'chicken'];
  herd.slice(0, 6).forEach((a, i) => {
    const d = 0.5 + (i % 3) * 0.08;
    const big = ['cow', 'horse', 'bull', 'donkey'].includes(a) ? 0.9 : ['sheep', 'goat', 'pig'].includes(a) ? 0.6 : 0.35;
    animal(ctx, a, W * (0.62 + (i % 3) * 0.13), w.gy(d), w.sz(d) * big, { t: t + i, pose: i % 2 ? 'eat' : 'stand', facing: i % 2 ? -1 : 1, seed: i });
  });
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setForest(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, clouds: 1 });
  treeLine(ctx, W, w.hy + H * 0.02, H * 0.3, tone('#3d6b52', time), 1, true);
  treeLine(ctx, W, w.hy + H * 0.04, H * 0.24, tone('#2f5a43', time), 5, true);
  groundFill(ctx, W, H, w.hy + H * 0.03, tone('#3f7a3a', time), tone('#4e8a45', time));
  ctx.beginPath();
  ctx.moveTo(W * 0.47, w.hy + H * 0.04);
  ctx.quadraticCurveTo(W * 0.62, w.gy(0.3), W * 0.35, H);
  ctx.lineTo(W * 0.85, H);
  ctx.quadraticCurveTo(W * 0.72, w.gy(0.3), W * 0.53, w.hy + H * 0.04);
  ctx.closePath();
  ctx.fillStyle = tone('#a8855a', time);
  ctx.fill();
  const spots: [number, number][] = [];
  for (let i = 0; i < 14; i++) {
    const d = 0.95 - (i / 14) * 0.75;
    const side = i % 2 ? 1 : -1;
    spots.push([0.5 + side * (0.22 + rand(i * 3.3) * 0.3), d]);
  }
  spots.forEach(([u, d], i) => {
    const kind = rand(i * 5.1) > 0.4 ? 'pine' : 'round';
    tree(ctx, u * W, w.gy(d), w.sz(d) * (kind === 'pine' ? 3.4 : 2.6), t, { kind, leaves: tone(kind === 'pine' ? '#2f6b45' : '#3f8f4a', time), trunk: tone('#6b4423', time) });
    if (rand(i * 9.7) > 0.6) prop(ctx, rand(i) > 0.5 ? 'mushroom' : 'rock', u * W + w.sz(d) * 0.6, w.gy(d - 0.02), w.sz(d) * 0.2, {});
  });
  if (time === 'day') rays(ctx, W * 0.7, -H * 0.05, t, { length: H * 0.9, color: 'rgba(255,250,210,0.12)' });
  if (time === 'night') for (let i = 0; i < 20; i++) {
    const a = 0.5 + 0.5 * Math.sin(t * 3 + i);
    circle(ctx, rand(i * 2.2) * W + Math.sin(t + i) * W * 0.02, w.hy + rand(i * 3.1) * (H - w.hy) * 0.8, Math.max(2, W * 0.004), `rgba(230,255,120,${a})`);
  }
  weatherFx(ctx, W, H, t, o);
  return {
    ...w,
    floor: w.gy(0.15),
    size: w.sz(0.15),
    front: () => {
      tree(ctx, -W * 0.06, H * 1.02, H * 0.9, t, { kind: 'pine', leaves: tone('#244d36', time) });
      prop(ctx, 'bush', W * 1.02, H * 1.0, H * 0.18, { color: tone('#2f6b3a', time) });
    },
  };
}

function setBeach(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  const shore = w.gy(0.5);
  const sg = ctx.createLinearGradient(0, w.hy, 0, shore);
  sg.addColorStop(0, tone('#1f6fb5', time));
  sg.addColorStop(1, tone('#3fb7d9', time));
  ctx.fillStyle = sg;
  ctx.fillRect(0, w.hy, W, shore - w.hy);
  for (let k = 0; k < 6; k++) {
    const y = lerp(w.hy, shore, (k + 0.5) / 6);
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const x = (i / 40) * W;
      const yy = y + Math.sin(i * 0.9 + t * 2 + k) * H * 0.003 * (k + 1);
      if (i) ctx.lineTo(x, yy);
      else ctx.moveTo(x, yy);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, H * 0.002 * (k + 1));
    ctx.stroke();
  }
  groundFill(ctx, W, H, shore, tone('#f2d9a0', time), tone('#e8c98a', time));
  const surf = shore + Math.sin(t * 1.2) * H * 0.008;
  ctx.beginPath();
  ctx.moveTo(0, shore - 1);
  for (let i = 0; i <= 40; i++) ctx.lineTo((i / 40) * W, surf + Math.sin(i * 1.3 + t * 2) * H * 0.006 + H * 0.01);
  ctx.lineTo(W, shore - 1);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fill();
  rect(ctx, 0, surf + H * 0.016, W, H * 0.02, tone('#d9b97a', time));
  if (o.boat !== false) boat(ctx, W * 0.75, lerp(w.hy, shore, 0.3), w.sz(0.85) * 2, { t });
  prop(ctx, 'palm', W * 0.08, w.gy(0.3), w.sz(0.3) * 2.4, { t });
  prop(ctx, 'umbrella', W * 0.78, w.gy(0.25), w.sz(0.25) * 1.1, { t });
  rect(ctx, W * 0.66, w.gy(0.22) - w.sz(0.22) * 0.02, w.sz(0.22) * 0.9, w.sz(0.22) * 0.12, '#e63946', w.sz(0.22) * 0.02);
  for (let i = 0; i < 3; i++) animal(ctx, 'seagull', ((t * 0.04 + i * 0.3) % 1.2) * W - W * 0.1, w.hy * (0.3 + i * 0.12), H * 0.04, { pose: 'fly', t: t + i, shadow: false });
  weatherFx(ctx, W, H, t, o);
  return { ...w, shore, floor: w.gy(0.15), size: w.sz(0.15), water: (w.hy + shore) / 2, front: () => undefined };
}

function setMountains(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o, H > W ? 0.55 : 0.6);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  mountains(ctx, W, H, w.hy, tone('#8a9ac0', time), 2, true);
  mountains(ctx, W, H, w.hy + H * 0.02, tone('#64759c', time), 5, time !== 'night');
  treeLine(ctx, W, w.hy + H * 0.03, H * 0.08, tone('#2f5a43', time), 9, true);
  groundFill(ctx, W, H, w.hy + H * 0.03, tone('#5a9a4a', time), tone('#76b45f', time));
  if (o.lake !== false) {
    const ly = w.gy(0.6);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(W * 0.6, ly, W * 0.4, (ly - w.hy) * 0.5, 0, 0, TAU);
    ctx.fillStyle = tone('#4fa3d1', time);
    ctx.fill();
    ctx.clip();
    for (let k = 0; k < 8; k++) line(ctx, W * (0.3 + rand(k) * 0.5), ly + (k - 4) * H * 0.006, W * (0.35 + rand(k) * 0.5), ly + (k - 4) * H * 0.006, 'rgba(255,255,255,0.35)', Math.max(1, H * 0.002));
    ctx.restore();
  }
  for (let i = 0; i < 4; i++) tree(ctx, W * (0.05 + i * 0.3), w.gy(0.45 + (i % 2) * 0.2), w.sz(0.45 + (i % 2) * 0.2) * 3, t, { kind: 'pine', leaves: tone('#2f6b45', time) });
  prop(ctx, 'rock', W * 0.85, w.gy(0.25), w.sz(0.25) * 0.4, {});
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setDesert(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, clouds: 0 });
  for (let i = 0; i < 3; i++) {
    const mx = W * (0.15 + i * 0.35);
    const mw = W * (0.14 + rand(i) * 0.1);
    const mh = H * (0.06 + rand(i * 3) * 0.05);
    polygon(ctx, [[mx - mw, w.hy + 2], [mx - mw * 0.7, w.hy - mh], [mx + mw * 0.7, w.hy - mh], [mx + mw, w.hy + 2]], tone('#c96f4a', time));
  }
  hills(ctx, W, H, w.hy + H * 0.02, tone('#e8b87a', time), 3, 0.03);
  groundFill(ctx, W, H, w.hy + H * 0.02, tone('#f0c88a', time), tone('#e9b979', time));
  hills(ctx, W, H, w.gy(0.4), tone('#e3ae6c', time), 8, 0.02);
  for (let i = 0; i < 4; i++) {
    const d = 0.25 + i * 0.18;
    prop(ctx, 'cactus', W * (0.12 + ((i * 0.37) % 1) * 0.8), w.gy(d), w.sz(d) * 1.4, { t });
  }
  const tw = ((t * 0.15) % 1.3) - 0.15;
  ctx.save();
  ctx.translate(tw * W, w.gy(0.2) - w.sz(0.2) * 0.12);
  ctx.rotate(t * 4);
  for (let k = 0; k < 8; k++) ellipse(ctx, 0, 0, w.sz(0.2) * 0.12, w.sz(0.2) * 0.05, 'rgba(0,0,0,0)', k * 0.4, tone('#8a6a3a', time), Math.max(1, W * 0.002));
  ctx.restore();
  prop(ctx, 'rock', W * 0.7, w.gy(0.12), w.sz(0.12) * 0.35, { color: '#b5835a' });
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setSnow(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, time: o.time ?? 'overcast' });
  mountains(ctx, W, H, w.hy, tone('#b8c6da', time), 4, true);
  groundFill(ctx, W, H, w.hy, '#f4f8fc', tone('#dfe8f2', time));
  hills(ctx, W, H, w.gy(0.5), '#ffffff', 6, 0.02);
  for (let i = 0; i < 6; i++) {
    const d = 0.3 + (i % 3) * 0.22;
    const x = W * (0.05 + i * 0.18);
    tree(ctx, x, w.gy(d), w.sz(d) * 3, t, { kind: 'pine', leaves: tone('#2f5a43', time) });
    const s = w.sz(d) * 3;
    polygon(ctx, [[x - s * 0.3, w.gy(d) - s * 0.5], [x, w.gy(d) - s * 0.82], [x + s * 0.3, w.gy(d) - s * 0.5], [x, w.gy(d) - s * 0.6]], '#ffffff');
  }
  if (o.cabin !== false) building(ctx, 'house', W * 0.72, w.gy(0.7), w.sz(0.7) * 4, { style: 'cabin', t, night: time === 'night' });
  if (o.snowman !== false) prop(ctx, 'snowman', W * 0.25, w.gy(0.2), w.sz(0.2) * 0.8, { t });
  snow(ctx, W, H, t, 140);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setUnderwater(ctx: C, W: number, H: number, t: number, o: Opts) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, o.deep ? '#0a2a52' : '#2b8fd0');
  g.addColorStop(1, o.deep ? '#03101f' : '#0b3d6e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  rays(ctx, W * 0.5, -H * 0.1, t, { length: H * 1.1, color: 'rgba(200,240,255,0.10)', count: 7 });
  const floor = H * 0.82;
  hills(ctx, W, H, floor, '#d9c08a', 2, 0.02);
  for (let i = 0; i < 9; i++) {
    const kx = W * (0.04 + i * 0.12);
    const kh = H * (0.25 + rand(i) * 0.25);
    ctx.beginPath();
    ctx.moveTo(kx, floor + H * 0.02);
    for (let k = 1; k <= 12; k++) ctx.lineTo(kx + Math.sin(t * 1.5 + k * 0.6 + i) * W * 0.012 * (k / 12), floor - (k / 12) * kh);
    ctx.strokeStyle = i % 2 ? '#2e8b57' : '#3fa66a';
    ctx.lineWidth = Math.max(3, W * 0.012);
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  const coral = ['#ff6f61', '#ffb347', '#c86dd7', '#ff8fb1'];
  for (let i = 0; i < 6; i++) {
    const cx = W * (0.08 + i * 0.17);
    const cs = Math.min(W, H) * (0.08 + rand(i * 3) * 0.06);
    const col = coral[i % coral.length];
    if (i % 2) for (let k = 0; k < 5; k++) line(ctx, cx, floor, cx + (k - 2) * cs * 0.25, floor - cs * (0.6 + rand(k + i) * 0.5), col, cs * 0.12);
    else {
      circle(ctx, cx, floor - cs * 0.3, cs * 0.45, col, INK, Math.max(1, cs * 0.03));
      for (let k = 0; k < 6; k++) circle(ctx, cx + Math.cos(k) * cs * 0.25, floor - cs * 0.3 + Math.sin(k) * cs * 0.25, cs * 0.06, shade(col, -0.2));
    }
  }
  prop(ctx, 'rock', W * 0.85, floor + H * 0.02, Math.min(W, H) * 0.12, { color: '#6b7280' });
  if (o.fish !== false) for (let i = 0; i < 7; i++) fish(ctx, ((t * 0.05 * (1 + (i % 3) * 0.3) + i * 0.17) % 1.2) * W - W * 0.1, H * (0.2 + (i % 4) * 0.13), Math.min(W, H) * 0.06, t + i, ['#ffb703', '#fb8500', '#8ecae6', '#ff6f91'][i % 4], 1);
  for (let i = 0; i < 25; i++) {
    const k = (t * (0.08 + rand(i) * 0.08) + rand(i * 7)) % 1;
    circle(ctx, rand(i * 3) * W + Math.sin(t * 2 + i) * W * 0.01, H - k * H * 1.1, Math.max(2, W * (0.003 + rand(i) * 0.005)), 'rgba(255,255,255,0.45)');
  }
  return { floor: floor + H * 0.03, size: H * 0.3, at: (u = 0.5, d = 0) => ({ x: num(u, 0.5) * W, y: floor + H * 0.03 - num(d, 0) * H * 0.3, size: H * 0.3 }), front: () => undefined };
}

function setSpace(ctx: C, W: number, H: number, t: number, o: Opts) {
  gradient(ctx, W, H, ['#05030f', '#120a2e']);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 3; i++) {
    const g = ctx.createRadialGradient(W * (0.2 + i * 0.3), H * (0.3 + i * 0.2), 0, W * (0.2 + i * 0.3), H * (0.3 + i * 0.2), Math.max(W, H) * 0.4);
    g.addColorStop(0, ['rgba(140,60,200,0.25)', 'rgba(40,120,220,0.2)', 'rgba(220,60,120,0.18)'][i]);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
  starfield(ctx, W, H, t, 260, 7);
  const m = Math.min(W, H);
  if (o.earth !== false) {
    const ex = W * 0.5;
    const ey = H * 1.15;
    const er = Math.max(W, H) * 0.55;
    circle(ctx, ex, ey, er, '#2a6fd6');
    ctx.save();
    ctx.beginPath();
    ctx.arc(ex, ey, er, 0, TAU);
    ctx.clip();
    for (let i = 0; i < 6; i++) ellipse(ctx, ex + (rand(i) - 0.5) * er * 1.6, ey - er * (0.75 + rand(i * 3) * 0.2), er * 0.2, er * 0.06, '#3fa34d', rand(i) * 2);
    for (let i = 0; i < 6; i++) ellipse(ctx, ex + ((rand(i * 5) - 0.5 + t * 0.01) % 1) * er * 1.6, ey - er * (0.85 + rand(i * 9) * 0.12), er * 0.15, er * 0.03, 'rgba(255,255,255,0.75)');
    ctx.restore();
    ctx.save();
    ctx.shadowColor = '#8fd3ff';
    ctx.shadowBlur = m * 0.05;
    ctx.beginPath();
    ctx.arc(ex, ey, er, 0, TAU);
    ctx.strokeStyle = 'rgba(143,211,255,0.7)';
    ctx.lineWidth = m * 0.008;
    ctx.stroke();
    ctx.restore();
  }
  planet(ctx, W * 0.8, H * 0.18, m * 0.07, '#e0a45a', true);
  moon(ctx, W * 0.15, H * 0.12, m * 0.04);
  return { floor: H * 0.6, size: H * 0.3, center: { x: W / 2, y: H * 0.5 }, at: (u = 0.5, v = 0.5) => ({ x: num(u, 0.5) * W, y: num(v, 0.5) * H, size: H * 0.3 }), front: () => undefined };
}

function setSkyFall(ctx: C, W: number, H: number, t: number, o: Opts) {
  const time = timeOf(o);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, tone('#3d8ee8', time));
  g.addColorStop(1, tone('#bfe3ff', time));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const fall = num(o.fall, 0);
  const fly = num(o.fly, fall ? 0 : 0.5);
  if (o.ground) {
    const gy = H * (0.95 - clamp(num(o.ground, 0.5), 0, 1) * 0.5);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, gy, W, H - gy);
    ctx.clip();
    const cols = ['#6db35e', '#8cc97a', '#c9a25a', '#5aa34f', '#a8c96a'];
    const cell = W * 0.12;
    for (let i = 0; i < 12; i++) for (let k = 0; k < 8; k++) rect(ctx, i * cell - cell, gy + k * cell * 0.4, cell * 0.98, cell * 0.38, tone(cols[(i * 3 + k) % cols.length], time));
    ctx.restore();
    ctx.fillStyle = 'rgba(190,225,255,0.45)';
    ctx.fillRect(0, gy, W, H - gy);
  }
  for (let i = 0; i < 12; i++) {
    const sp = 0.6 + rand(i) * 0.8;
    const cy = (((rand(i * 3) - t * fall * 0.25 * sp) % 1.3) + 1.3) % 1.3;
    const cx = (((rand(i * 5) - t * fly * 0.08 * sp) % 1.3) + 1.3) % 1.3;
    cloud(ctx, cx * W - W * 0.15, cy * H * 1.2 - H * 0.1, Math.min(W, H) * (0.2 + rand(i * 7) * 0.3) * sp, time === 'storm' ? 'rgba(90,96,110,0.9)' : 'rgba(255,255,255,0.9)');
  }
  if (fall) speedLines(ctx, W, H, t, { color: 'rgba(255,255,255,0.35)' });
  return { center: { x: W / 2, y: H / 2 }, size: H * 0.35, at: (u = 0.5, v = 0.6) => ({ x: num(u, 0.5) * W, y: num(v, 0.6) * H, size: H * 0.35 }), front: () => undefined };
}

function setJungle(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, clouds: 1 });
  treeLine(ctx, W, w.hy + H * 0.05, H * 0.35, tone('#1f5a3a', time), 2);
  treeLine(ctx, W, w.hy + H * 0.08, H * 0.28, tone('#2a7044', time), 6);
  groundFill(ctx, W, H, w.hy + H * 0.07, tone('#3a6b2a', time), tone('#4f8a35', time));
  if (o.river !== false) {
    ctx.beginPath();
    ctx.moveTo(W * 0.45, w.hy + H * 0.08);
    ctx.quadraticCurveTo(W * 0.3, w.gy(0.4), W * 0.5, H);
    ctx.lineTo(W * 0.85, H);
    ctx.quadraticCurveTo(W * 0.5, w.gy(0.4), W * 0.55, w.hy + H * 0.08);
    ctx.closePath();
    ctx.fillStyle = tone('#3f9aa8', time);
    ctx.fill();
  }
  for (let i = 0; i < 6; i++) {
    const vx = W * (0.05 + i * 0.18);
    ctx.beginPath();
    ctx.moveTo(vx, 0);
    ctx.quadraticCurveTo(vx + Math.sin(t + i) * W * 0.02, H * 0.15, vx + W * 0.01, H * (0.18 + rand(i) * 0.2));
    ctx.strokeStyle = tone('#2f6b2a', time);
    ctx.lineWidth = Math.max(2, W * 0.005);
    ctx.stroke();
    circle(ctx, vx + W * 0.01, H * (0.18 + rand(i) * 0.2), W * 0.012, tone('#4caf50', time));
  }
  for (let i = 0; i < 5; i++) prop(ctx, 'palm', W * (0.05 + i * 0.24), w.gy(0.3 + (i % 2) * 0.3), w.sz(0.3 + (i % 2) * 0.3) * 2.6, { t });
  weatherFx(ctx, W, H, t, o);
  return {
    ...w,
    floor: w.gy(0.15),
    size: w.sz(0.15),
    front: () => {
      for (const sd of [0, 1]) for (let k = 0; k < 4; k++) {
        const lx = sd ? W * 1.02 : -W * 0.02;
        const ly = H * (0.55 + k * 0.12);
        ellipse(ctx, lx, ly, W * 0.16, H * 0.035, tone(k % 2 ? '#2f7a3a' : '#256b30', time), (sd ? 1 : -1) * (0.5 + k * 0.2) + Math.sin(t + k) * 0.05);
      }
    },
  };
}

function setField(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o, H > W ? 0.4 : 0.45);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  const standTop = w.hy - H * 0.12;
  rect(ctx, 0, standTop, W, w.hy - standTop + H * 0.02, tone('#3a3f52', time));
  crowd(ctx, W / 2, w.hy, W * 1.1, H * 0.045, 60, t, { cheer: o.cheer ?? true });
  for (const fx2 of [0.1, 0.9]) {
    line(ctx, W * fx2, standTop, W * fx2, standTop - H * 0.15, '#c9ced8', Math.max(2, W * 0.004));
    rect(ctx, W * fx2 - W * 0.04, standTop - H * 0.18, W * 0.08, H * 0.03, '#fffbe6', 3, INK, 1);
  }
  groundFill(ctx, W, H, w.hy + H * 0.02, tone('#3f9a48', time), tone('#5cb85f', time));
  for (let k = 0; k < 8; k++) if (k % 2) {
    const a = w.gy(1 - k / 8);
    const b = w.gy(1 - (k + 1) / 8);
    rect(ctx, 0, a, W, b - a, 'rgba(255,255,255,0.06)');
  }
  line(ctx, 0, w.gy(0.5), W, w.gy(0.5), '#ffffff', Math.max(2, H * 0.004));
  ctx.beginPath();
  ctx.ellipse(W / 2, w.gy(0.5), W * 0.18, (w.gy(0.45) - w.gy(0.55)) * 1.2, 0, 0, TAU);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(2, H * 0.004);
  ctx.stroke();
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setRoad(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  mountains(ctx, W, H, w.hy, tone('#7d8fb8', time), 6, false);
  groundFill(ctx, W, H, w.hy, tone('#5aa34f', time), tone('#7cbf6a', time));
  const vx = W / 2;
  ctx.beginPath();
  ctx.moveTo(vx - W * 0.01, w.hy);
  ctx.lineTo(vx + W * 0.01, w.hy);
  ctx.lineTo(W * 1.1, H);
  ctx.lineTo(-W * 0.1, H);
  ctx.closePath();
  ctx.fillStyle = tone('#3d4049', time);
  ctx.fill();
  const spd = num(o.speed, 1);
  for (let k = 0; k < 12; k++) {
    const z = (((k / 12 - t * spd * 0.4) % 1) + 1) % 1;
    const y0 = w.hy + (H - w.hy) * Math.pow(z, 2.2);
    const y1 = w.hy + (H - w.hy) * Math.pow(Math.min(1, z + 0.04), 2.2);
    const wd = (y: number) => ((y - w.hy) / (H - w.hy)) * W * 0.015;
    polygon(ctx, [[vx - wd(y0), y0], [vx + wd(y0), y0], [vx + wd(y1), y1], [vx - wd(y1), y1]], '#f2e6a0');
  }
  for (let k = 0; k < 8; k++) {
    const z = (((k / 8 - t * spd * 0.4) % 1) + 1) % 1;
    const y = w.hy + (H - w.hy) * Math.pow(z, 2.2);
    const off = ((y - w.hy) / (H - w.hy)) * W * 0.75;
    const sz = ((y - w.hy) / (H - w.hy)) * H * 0.5;
    if (sz < 4) continue;
    tree(ctx, vx - off - sz * 0.3, y, sz, t, { leaves: tone('#3f8f4a', time) });
    tree(ctx, vx + off + sz * 0.3, y, sz, t, { kind: 'pine', leaves: tone('#2f6b45', time) });
  }
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), lane: (side = 1) => ({ x: vx + num(side, 1) * W * 0.18, y: H * 0.9, size: H * 0.35 }), front: () => undefined };
}

const ITEM_W: Record<string, number> = { window: 0.34, door: 0.24, sofa: 0.5, armchair: 0.24, tv: 0.34, bed: 0.55, desk: 0.38, table: 0.42, shelf: 0.3, bookshelf: 0.3, plant: 0.14, lamp: 0.1, fridge: 0.2, counter: 0.5, stove: 0.22, sink: 0.24, painting: 0.24, clock: 0.12, wardrobe: 0.28, fireplace: 0.34, whiteboard: 0.44, poster: 0.18, cabinet: 0.24, storeshelf: 0.4, register: 0.3, piano: 0.36, bathtub: 0.45, toilet: 0.14 };

function setRoomBuilt(ctx: C, W: number, H: number, t: number, o: Opts) {
  const fk = String(o.floor ?? 'wood');
  const floorC = (o.floorColor as string) ?? (fk === 'tiles' ? '#d9d4cc' : fk === 'carpet' ? '#6b7a99' : fk === 'concrete' ? '#9a9a9a' : '#a7744d');
  const sh = roomShell(ctx, W, H, { wall: o.wall ?? '#e9dfcf', floor: floorC, floorKind: fk === 'concrete' ? 'none' : fk, rug: o.rug, lights: o.lights, night: o.night });
  const items: string[] = (Array.isArray(o.items) ? o.items : ['window', 'sofa', 'plant']).map((s: unknown) => String(s).toLowerCase().replace(/[\s_-]+/g, ''));
  const total = items.reduce((a, it) => a + (ITEM_W[it] ?? 0.24) + 0.06, -0.06);
  const span = Math.min(1.9, total);
  let u = -span / 2;
  const scale = total > 1.9 ? 1.9 / total : 1;
  const anchors: Record<string, Spot> = {};
  const later: (() => void)[] = [];
  const night = !!o.night;
  const wood = '#8a5a3a';
  for (const it of items) {
    const iw = (ITEM_W[it] ?? 0.24) * scale;
    const u0 = u;
    const u1 = u + iw;
    const mid = (u0 + u1) / 2;
    const bp = (uu: number, v: number) => sh.back(uu, v);
    const z = 0.9;
    const spot = sh.spot(mid, 0.72);
    anchors[it] = spot;
    switch (it) {
      case 'window':
        wallWindow(ctx, sh, 0, u0, u1, 0.32, 0.82, { t, night, view: o.view, city: o.view === 'city' });
        break;
      case 'door':
        quad(ctx, [bp(u0, 0.72), bp(u1, 0.72), bp(u1, 0), bp(u0, 0)], '#7a4a2a', INK, 2);
        circle(ctx, bp(u1 - iw * 0.18, 0.35)[0], bp(u1, 0.35)[1], Math.max(2, W * 0.004), '#e6cf8f');
        break;
      case 'painting':
      case 'poster':
        frameArt(ctx, [bp(u0, 0.78), bp(u1, 0.78), bp(u1, 0.5), bp(u0, 0.5)], ['#4f9da6', '#f2a65a', '#c86dd7'][Math.floor(rand(u0 * 10) * 3)]);
        break;
      case 'clock': {
        const c = bp(mid, 0.7);
        prop(ctx, 'clock', c[0], c[1] + (W / sh.R) * 0.03, (W / sh.R) * 0.07 * (W > H ? 1 : 1.6), { t });
        break;
      }
      case 'whiteboard': {
        quad(ctx, [bp(u0, 0.8), bp(u1, 0.8), bp(u1, 0.42), bp(u0, 0.42)], '#ffffff', '#9aa3ad', 3);
        if (o.board) {
          const a = bp(u0, 0.8);
          const b = bp(u1, 0.42);
          text(ctx, String(o.board), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { size: (b[0] - a[0]) * 0.09, color: '#1e3a8a', font: 'hand', maxWidth: (b[0] - a[0]) * 0.9 });
        }
        break;
      }
      case 'tv': {
        const a = bp(u0, 0.66);
        const b = bp(u1, 0.38);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#111318', (b[0] - a[0]) * 0.02, INK, 2);
        ctx.save();
        ctx.beginPath();
        ctx.rect(a[0] + 4, a[1] + 4, b[0] - a[0] - 8, b[1] - a[1] - 8);
        ctx.clip();
        if (typeof o.screen === 'function') (o.screen as Paint)(ctx, a[0] + 4, a[1] + 4, b[0] - a[0] - 8, b[1] - a[1] - 8);
        else gradient(ctx, W, H, ['#1d4ed8', '#9333ea']);
        ctx.restore();
        boxIn(ctx, sh, u0, u1, z, z + 0.08, 0.28, wood, shade(wood, -0.2), shade(wood, -0.35));
        break;
      }
      case 'shelf':
      case 'bookshelf': {
        const a = bp(u0, 0.85);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#5a3a26', 3, INK, 2);
        for (let r = 0; r < 4; r++) {
          const y = lerp(a[1], b[1], (r + 1) / 4.2);
          rect(ctx, a[0], y, b[0] - a[0], Math.max(2, H * 0.005), '#3b2618');
          let bx = a[0] + (b[0] - a[0]) * 0.06;
          for (let k = 0; k < 8 && bx < b[0] - (b[0] - a[0]) * 0.12; k++) {
            const bw = (b[0] - a[0]) * (0.06 + rand(r * 9 + k) * 0.05);
            const hh = (b[1] - a[1]) * (0.13 + rand(k * 3 + r) * 0.06);
            rect(ctx, bx, y - hh, bw, hh, ['#c0392b', '#2e86de', '#f6b93b', '#38ada9', '#8e44ad'][(r + k) % 5], 2);
            bx += bw + (b[0] - a[0]) * 0.015;
          }
        }
        break;
      }
      case 'storeshelf': {
        const a = bp(u0, 0.7);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#e8e8ec', 2, INK, 2);
        for (let r = 0; r < 4; r++) {
          const y = lerp(a[1], b[1], (r + 1) / 4.3);
          rect(ctx, a[0], y, b[0] - a[0], Math.max(2, H * 0.006), '#9aa3ad');
          for (let k = 0; k < 7; k++) {
            const bw = (b[0] - a[0]) / 8.5;
            rect(ctx, a[0] + (k + 0.4) * bw * 1.15, y - (b[1] - a[1]) * 0.15, bw * 0.85, (b[1] - a[1]) * 0.15, ['#e63946', '#f2b233', '#2a9d8f', '#3e6fd8', '#ff8fb1'][(r * 3 + k) % 5], 2);
          }
        }
        break;
      }
      case 'fridge': {
        const a = bp(u0, 0.78);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#dfe4ea', (b[0] - a[0]) * 0.08, INK, 2);
        line(ctx, a[0], lerp(a[1], b[1], 0.35), b[0], lerp(a[1], b[1], 0.35), '#9aa3ad', 2);
        line(ctx, b[0] - (b[0] - a[0]) * 0.15, lerp(a[1], b[1], 0.15), b[0] - (b[0] - a[0]) * 0.15, lerp(a[1], b[1], 0.28), '#9aa3ad', 3);
        break;
      }
      case 'wardrobe':
      case 'cabinet': {
        const a = bp(u0, it === 'wardrobe' ? 0.8 : 0.4);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#7a4e2d', 3, INK, 2);
        line(ctx, (a[0] + b[0]) / 2, a[1], (a[0] + b[0]) / 2, b[1], INK, 2);
        break;
      }
      case 'fireplace': {
        const a = bp(u0, 0.5);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#b5654a', 2, INK, 2);
        rect(ctx, a[0] - (b[0] - a[0]) * 0.05, a[1], (b[0] - a[0]) * 1.1, (b[1] - a[1]) * 0.1, '#7a3f2e', 2, INK, 2);
        const fx0 = a[0] + (b[0] - a[0]) * 0.2;
        const fw = (b[0] - a[0]) * 0.6;
        const fy = lerp(a[1], b[1], 0.35);
        rect(ctx, fx0, fy, fw, b[1] - fy, '#2b1d16');
        for (let k = 0; k < 3; k++) {
          const fl = 0.7 + 0.3 * Math.sin(t * 9 + k * 2);
          polygon(ctx, [[fx0 + fw * (0.2 + k * 0.25), b[1]], [fx0 + fw * (0.3 + k * 0.25), b[1] - (b[1] - fy) * 0.8 * fl], [fx0 + fw * (0.4 + k * 0.25), b[1]]], k === 1 ? '#ffd23f' : '#ff7a3d');
        }
        break;
      }
      case 'piano': {
        const a = bp(u0, 0.42);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#1b1b22', 3, INK, 2);
        rect(ctx, a[0], lerp(a[1], b[1], 0.45), b[0] - a[0], (b[1] - a[1]) * 0.1, '#ffffff');
        for (let k = 0; k < 14; k++) if (k % 7 !== 2 && k % 7 !== 6) rect(ctx, a[0] + ((k + 0.7) / 14) * (b[0] - a[0]), lerp(a[1], b[1], 0.45), (b[0] - a[0]) * 0.03, (b[1] - a[1]) * 0.06, '#111111');
        break;
      }
      default:
        later.push(() => {
          if (it === 'sofa' || it === 'armchair') {
            const back0 = sh.spot(u0, 0.98);
            const back1 = sh.spot(u1, 0.98);
            rect(ctx, back0.x, back0.y - back0.h * 0.5, back1.x - back0.x, back0.h * 0.32, (o.sofa as string) ?? '#4a6fa5', (back1.x - back0.x) * 0.06, INK, 2);
            boxIn(ctx, sh, u0, u1, 0.82, 0.98, 0.26, (o.sofa as string) ?? '#4a6fa5', shade((o.sofa as string) ?? '#4a6fa5', -0.15), shade((o.sofa as string) ?? '#4a6fa5', -0.3));
            anchors[it] = sh.spot(mid, 0.86);
          } else if (it === 'bed') {
            boxIn(ctx, sh, u0, u1, 0.5, 0.98, 0.3, '#f2f2f7', '#c9c9d6', '#b0b0c0');
            boxIn(ctx, sh, u0, u1, 0.5, 0.78, 0.31, '#6c8cd5', '#5a78c0', '#4a65a8');
            const pil = sh.spot(mid, 0.92);
            ellipse(ctx, pil.x, pil.y - pil.h * 0.33, (sh.spot(u1, 0.92).x - sh.spot(u0, 0.92).x) * 0.3, pil.h * 0.05, '#ffffff', 0, INK, 1);
            anchors[it] = sh.spot(mid, 0.72);
          } else if (it === 'desk' || it === 'table' || it === 'counter' || it === 'register') {
            const h = it === 'counter' || it === 'register' ? 0.52 : 0.44;
            const c = it === 'counter' ? '#e7e2d8' : wood;
            boxIn(ctx, sh, u0, u1, 0.62, 0.8, h, c, shade(c, -0.2), shade(c, -0.35));
            if (it === 'register') {
              const r = sh.spot(mid, 0.72);
              rect(ctx, r.x - r.h * 0.08, r.y - r.h * 0.62, r.h * 0.16, r.h * 0.1, '#2b2f3a', 3, INK, 1);
            }
            anchors[it] = sh.spot(mid, 0.55);
          } else if (it === 'stove' || it === 'sink') {
            boxIn(ctx, sh, u0, u1, 0.82, 0.98, 0.52, it === 'stove' ? '#3a3d48' : '#e7e2d8', '#c9ced8', '#aeb4bd');
          } else if (it === 'plant') {
            const p = sh.spot(mid, 0.9);
            plant(ctx, p.x, p.y, p.h * 0.6);
          } else if (it === 'lamp') {
            const p = sh.spot(mid, 0.9);
            prop(ctx, 'lamp', p.x, p.y, p.h * 0.85, {});
          } else if (it === 'bathtub') {
            boxIn(ctx, sh, u0, u1, 0.72, 0.98, 0.3, '#ffffff', '#e8eef2', '#cfd8de');
          } else if (it === 'toilet') {
            const p = sh.spot(mid, 0.92);
            rect(ctx, p.x - p.h * 0.1, p.y - p.h * 0.5, p.h * 0.2, p.h * 0.22, '#ffffff', p.h * 0.03, INK, 1);
            ellipse(ctx, p.x, p.y - p.h * 0.22, p.h * 0.13, p.h * 0.06, '#ffffff', 0, INK, 1);
            rect(ctx, p.x - p.h * 0.07, p.y - p.h * 0.22, p.h * 0.14, p.h * 0.22, '#ffffff', 0, INK, 1);
          } else kitNote(`Room item "${it}" does not exist. Items: ${Object.keys(ITEM_W).join(', ')}.`);
        });
    }
    u = u1 + 0.06 * scale;
  }
  later.forEach((f) => f());
  return { ...sh, items: anchors, stand: (uu = 0, z = 0.4) => sh.spot(num(uu, 0), num(z, 0.4)), at: (uu = 0.5, z = 0.4) => sh.spot((num(uu, 0.5) - 0.5) * 2 * (W / (W * sh.R)) * sh.R * 0.95, num(z, 0.4)), floor: sh.spot(0, 0.4).y, size: sh.spot(0, 0.4).h, front: () => undefined };
}

const SETS: Record<string, (ctx: C, W: number, H: number, t: number, o: Opts) => Record<string, unknown>> = {
  room: setRoomBuilt, interior: setRoomBuilt, store: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#f4f1ea', items: ['storeshelf', 'storeshelf', 'register'], ...o }),
  shop: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#f4f1ea', items: ['storeshelf', 'storeshelf', 'register'], ...o }),
  cafe: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'wood', wall: '#e8d5bf', items: ['window', 'counter', 'painting', 'plant'], ...o }),
  restaurant: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#7a2f2a', items: ['painting', 'window', 'table', 'plant'], ...o }),
  bathroom: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#cfe6ee', items: ['bathtub', 'sink', 'toilet'], ...o }),
  library: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'carpet', wall: '#e9dfcf', items: ['bookshelf', 'bookshelf', 'window', 'bookshelf'], ...o }),
  garage: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'concrete', wall: '#c9c4ba', items: ['cabinet', 'shelf', 'door'], ...o }),
  suburb: setSuburb, neighborhood: setSuburb, houses: setSuburb, farm: setFarm, countryside: setFarm, village: setFarm,
  forest: setForest, woods: setForest, beach: setBeach, island: setBeach, mountains: setMountains, mountain: setMountains, lake: setMountains,
  desert: setDesert, snow: setSnow, winter: setSnow, underwater: setUnderwater, ocean: setUnderwater, sea: setUnderwater, space: setSpace,
  sky: setSkyFall, air: setSkyFall, clouds: setSkyFall, jungle: setJungle, rainforest: setJungle, field: setField, stadium: setField, road: setRoad, highway: setRoad,
  cabin: setCabin, plane: setCabin, airplane: setCabin,
  office: setOffice, meeting: setMeeting, boardroom: setMeeting, parliament: setMeeting, conference: setMeeting,
  classroom: setClassroom, school: setClassroom, living: setLiving, livingroom: setLiving, home: setLiving,
  bedroom: setBedroom, kitchen: setKitchen, hospital: setHospital, street: setStreet, city: setStreet, park: setPark,
};

function set(ctx: C, W: number, H: number, t: number, kind: string, o: Opts = {}): Record<string, unknown> {
  const k = String(kind ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  const fn = SETS[k];
  if (!fn) {
    kitNote(`set("${kind}") does not exist, so an office was drawn. Sets: ${Object.keys(SETS).join(', ')}. For any other indoor place use set 'room' with items.`);
    return setOffice(ctx, W, H, t, o);
  }
  if (o.draw === false) {
    scratch = scratch ?? (document.createElement('canvas').getContext('2d') as C);
    scratch.save();
    const a = fn(scratch, W, H, t, { ...o, t, passengers: 0, masks: 0 });
    scratch.restore();
    return a;
  }
  ctx.save();
  const out = fn(ctx, W, H, t, { ...o, t });
  ctx.restore();
  return out;
}
let scratch: C | null = null;

export const KIT: Record<string, unknown> = {
  shader,
  noise,
  ease, easeIn, easeOut, easeBack, bounce, elastic, lerp, clamp, seg, rand, pulse, scenes, fade, along, typewriter, fmtNum, compact, shade, mix, hsl,
  circle, ellipse, rect, line, arrow, polygon, star, heart, at, text, bubble,
  person, crowd, bird, fish,
  sky, ground, hills, mountains, sun, moon, cloud, tree, house, city, starfield, car, rocket, planet,
  burst, fireworks, confetti, rain, snow, sparkle, vignette,
  barChart, pieChart, lineChart, progressBar, PALETTE,
  key, camera, shots, character, toon, smoothPath, icon, badge, card, glass,
  title, captions, counter, lowerThird, steps, callout, connector, split,
  appWindow, codeBlock, promptBox, cursor, notification, messages,
  laptop, phone, screen, podium, desk, plant, mic, plane, boat,
  stage, studio, room, gradient, blobs, water, spotlight, contact,
  grade, glow, rays, bokeh, particles, speedLines, shine, rgbaOf: alpha, fx,
  set, prop, animal, vehicle, building,
};

export const KIT_ICONS = Object.keys(ICON);
export const KIT_ANIMALS = [...Object.keys(BEASTS), ...Object.keys(BIRDS), ...SEA, ...CRITTERS, 'fish', 'kitten', 'puppy'];

export function wrapText(ctx: C, str: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of String(str ?? '').split('\n')) {
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && ctx.measureText(next).width > maxWidth) {
        out.push(cur);
        cur = w;
      } else cur = next;
    }
    out.push(cur);
  }
  return out;
}
