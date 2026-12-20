export interface VideoTrack {
  codec: 'avc' | 'vp9';
  w: number;
  h: number;
  fps: number;
  config: Uint8Array;
  samples: { data: Uint8Array; key: boolean; ts: number }[];
}

export interface AudioTrack {
  codec: 'aac' | 'opus';
  rate: number;
  channels: number;
  bitrate: number;
  config: Uint8Array;
  samples: { data: Uint8Array; frames: number }[];
  preSkip: number;
}

type Bytes = ArrayLike<number>;

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
const str = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
const zeros = (n: number): number[] => new Array(n).fill(0);

function cat(parts: Bytes[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

const box = (type: string, ...parts: Bytes[]): Uint8Array => {
  const body = cat(parts);
  return cat([u32(body.length + 8), str(type), body]);
};
const full = (type: string, version: number, flags: number, ...parts: Bytes[]): Uint8Array => box(type, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
const MATRIX = [...u32(0x00010000), ...zeros(12), ...u32(0x00010000), ...zeros(12), ...u32(0x40000000)];
const LANG = u16(0x55c4);
const desc = (tag: number, body: number[]): number[] => [tag, body.length, ...body];

interface Table {
  count: number;
  deltas: [number, number][];
  sizes: number[];
  offset: number;
  sync?: number[];
  ctts?: [number, number][] | null;
}

function stbl(entry: Uint8Array, s: Table): Uint8Array {
  const parts: Uint8Array[] = [full('stsd', 0, 0, u32(1), entry)];
  parts.push(full('stts', 0, 0, u32(s.deltas.length), ...s.deltas.map(([c, d]) => [...u32(c), ...u32(d)])));
  if (s.ctts) parts.push(full('ctts', 0, 0, u32(s.ctts.length), ...s.ctts.map(([c, o]) => [...u32(c), ...u32(o)])));
  if (s.sync) parts.push(full('stss', 0, 0, u32(s.sync.length), ...s.sync.map(u32)));
  parts.push(full('stsc', 0, 0, u32(1), u32(1), u32(s.count), u32(1)));
  parts.push(full('stsz', 0, 0, u32(0), u32(s.count), ...s.sizes.map(u32)));
  parts.push(full('stco', 0, 0, u32(1), u32(s.offset)));
  return box('stbl', ...parts);
}

function trak(id: number, kind: 'vide' | 'soun', durMs: number, timescale: number, durUnits: number, entry: Uint8Array, s: Table, w = 0, h = 0): Uint8Array {
  const tkhd = full('tkhd', 0, 3, zeros(8), u32(id), zeros(4), u32(durMs), zeros(8), u16(0), u16(0), u16(kind === 'soun' ? 0x0100 : 0), zeros(2), MATRIX, u32(kind === 'vide' ? w << 16 : 0), u32(kind === 'vide' ? h << 16 : 0));
  const mdhd = full('mdhd', 0, 0, zeros(8), u32(timescale), u32(durUnits), LANG, zeros(2));
  const hdlr = full('hdlr', 0, 0, zeros(4), str(kind), zeros(12), str(kind === 'vide' ? 'VideoHandler' : 'SoundHandler'), [0]);
  const xmhd = kind === 'vide' ? full('vmhd', 0, 1, zeros(8)) : full('smhd', 0, 0, zeros(4));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
  return box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', xmhd, dinf, stbl(entry, s))));
}

function runs(values: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const v of values) {
    const last = out[out.length - 1];
    if (last && last[1] === v) last[0] += 1;
    else out.push([1, v]);
  }
  return out;
}

function videoEntry(v: VideoTrack): Uint8Array {
  const compressor = [9, ...str('lmx-video'), ...zeros(22)];
  const head = [zeros(6), u16(1), zeros(16), u16(v.w), u16(v.h), u32(0x00480000), u32(0x00480000), zeros(4), u16(1), compressor, u16(0x18), u16(0xffff)];
  if (v.codec === 'avc') return box('avc1', ...head, box('avcC', v.config));
  return box('vp09', ...head, full('vpcC', 1, 0, v.config));
}

function audioEntry(a: AudioTrack): Uint8Array {
  const head = [zeros(6), u16(1), zeros(8), u16(a.channels), u16(16), zeros(4), u32(Math.min(a.rate, 65535) * 65536)];
  if (a.codec === 'aac') {
    const decSpecific = desc(0x05, [...a.config]);
    const decConfig = desc(0x04, [0x40, 0x15, 0, 0x18, 0, ...u32(a.bitrate), ...u32(a.bitrate), ...decSpecific]);
    const esDesc = desc(0x03, [...u16(2), 0, ...decConfig, ...desc(0x06, [0x02])]);
    return box('mp4a', ...head, full('esds', 0, 0, esDesc));
  }
  const dops = box('dOps', [0, a.channels, ...u16(a.preSkip), ...u32(a.rate), ...u16(0), 0]);
  return box('Opus', ...head, dops);
}

export function vp9Config(): Uint8Array {
  return new Uint8Array([0, 40, (8 << 4) | (1 << 1), 1, 1, 1, 0, 0]);
}

export function mux(v: VideoTrack, a: AudioTrack | null): Blob {
  const vTs = Math.round(v.fps * 1000);
  const vDelta = 1000;
  const vDurUnits = v.samples.length * vDelta;
  const vMs = Math.round((vDurUnits / vTs) * 1000);
  const vSizes = v.samples.map((x) => x.data.length);
  const vBytes = vSizes.reduce((p, q) => p + q, 0);
  const sync: number[] = [];
  v.samples.forEach((x, i) => {
    if (x.key) sync.push(i + 1);
  });
  let ctts: [number, number][] | null = null;
  const pts = v.samples.map((x) => Math.round((x.ts / 1e6) * vTs));
  if (pts.some((p, i) => p !== i * vDelta)) ctts = runs(pts.map((p, i) => Math.max(0, p - i * vDelta)));
  const aSizes = a ? a.samples.map((x) => x.data.length) : [];
  const aBytes = aSizes.reduce((p, q) => p + q, 0);
  const aDurUnits = a ? a.samples.reduce((p, x) => p + x.frames, 0) : 0;
  const aMs = a ? Math.round((aDurUnits / a.rate) * 1000) : 0;
  const ftyp = box('ftyp', str('isom'), u32(0x200), str('isom'), str('iso2'), str(v.codec === 'avc' ? 'avc1' : 'vp09'), str('mp41'));
  const build = (vOff: number, aOff: number): Uint8Array => {
    const mvhd = full('mvhd', 0, 0, zeros(8), u32(1000), u32(Math.max(vMs, aMs)), u32(0x00010000), u16(0x0100), zeros(10), MATRIX, zeros(24), u32(a ? 3 : 2));
    const tv = trak(1, 'vide', vMs, vTs, vDurUnits, videoEntry(v), { count: v.samples.length, deltas: [[v.samples.length, vDelta]], sizes: vSizes, offset: vOff, sync, ctts }, v.w, v.h);
    if (!a) return box('moov', mvhd, tv);
    const ta = trak(2, 'soun', aMs, a.rate, aDurUnits, audioEntry(a), { count: a.samples.length, deltas: runs(a.samples.map((x) => x.frames)), sizes: aSizes, offset: aOff });
    return box('moov', mvhd, tv, ta);
  };
  const moovLen = build(0, 0).length;
  const vOff = ftyp.length + moovLen + 8;
  const moov = build(vOff, vOff + vBytes);
  const mdatHead = cat([u32(8 + vBytes + aBytes), str('mdat')]);
  const part = (x: Uint8Array): BlobPart => x as unknown as BlobPart;
  const parts: BlobPart[] = [part(ftyp), part(moov), part(mdatHead), ...v.samples.map((x) => part(x.data))];
  if (a) parts.push(...a.samples.map((x) => part(x.data)));
  return new Blob(parts, { type: 'video/mp4' });
}

export function avcLevel(w: number, h: number, fps: number): string {
  const mbs = Math.ceil(w / 16) * Math.ceil(h / 16);
  const rate = mbs * fps;
  if (mbs <= 8192 && rate <= 245760) return '28';
  if (mbs <= 8704 && rate <= 522240) return '2a';
  if (mbs <= 22080 && rate <= 589824) return '32';
  return '33';
}
