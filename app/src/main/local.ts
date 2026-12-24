import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { VariantSpec } from './downloads';

// Finds model files the user already has inside the model folder and makes them loadable.
// The engine only looks in <models>/<model id>/<variant>/, so each file found elsewhere is
// hard-linked into <models>/<model id>/local-<name>/. A link takes no extra disk space.

export const LOCAL_PREFIX = 'local-';

interface Shape {
  model: string;
  layers: number;
  experts: number;
  needs: string[];
}

const SHAPES: Record<string, Shape> = {
  qwen4exp: { model: 'qwen4-35b-a3b', layers: 40, experts: 256, needs: ['token_embd.weight', 'output.weight', 'per_layer_token_embd.weight'] },
  lfm2moe: { model: 'lfm2.5-8b-a1b', layers: 24, experts: 32, needs: ['token_embd.weight'] },
};

// ggml type id -> [block size, bytes per block], limited to the types the engine can read (quant.rs).
const TYPES: Record<number, [number, number]> = {
  0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24], 8: [32, 34], 10: [256, 84], 11: [256, 110], 12: [256, 144], 13: [256, 176],
  14: [256, 210], 16: [256, 66], 17: [256, 74], 18: [256, 98], 20: [32, 18], 21: [256, 110], 22: [256, 82], 23: [256, 136], 30: [1, 2], 39: [32, 17],
};

const HELPER = /(^|[-_.])(mtp|dflash|draft|eagle|mmproj|imatrix)([-_.]|$)/i;
const SHARD = /-(\d{5})-of-(\d{5})\.gguf$/i;
const MAX_DEPTH = 4;
const MAX_ENTRIES = 20_000;
const MAX_HEADER = 128 << 20;
const SIZES: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class More extends Error {}

class Cursor {
  o = 0;
  constructor(private b: Buffer) {}
  take(n: number): number {
    if (!Number.isSafeInteger(n) || n < 0) throw new Error('bad length');
    const at = this.o;
    if (at + n > this.b.length) throw new More();
    this.o += n;
    return at;
  }
  u32(): number {
    return this.b.readUInt32LE(this.take(4));
  }
  u64(): number {
    return Number(this.b.readBigUInt64LE(this.take(8)));
  }
  str(): string {
    const n = this.u64();
    const at = this.take(n);
    return this.b.toString('utf8', at, at + n);
  }
  skip(type: number, depth = 0): void {
    if (type === 8) {
      this.take(this.u64());
    } else if (type === 9) {
      if (depth > 2) throw new Error('nested too deep');
      const et = this.u32();
      const n = this.u64();
      if (SIZES[et]) this.take(SIZES[et] * n);
      else for (let i = 0; i < n; i++) this.skip(et, depth + 1);
    } else {
      if (!SIZES[type]) throw new Error('bad type');
      this.take(SIZES[type]);
    }
  }
}

interface Header {
  meta: Map<string, string | number>;
  tensors: Set<string>;
  usable: boolean;
}

function parse(b: Buffer, fileSize: number): Header {
  const c = new Cursor(b);
  if (c.u32() !== 0x46554747) throw new Error('not a GGUF file');
  const version = c.u32();
  if (version < 2 || version > 3) throw new Error('unsupported GGUF version');
  const nTensors = c.u64();
  const nKv = c.u64();
  if (nTensors > 1_000_000 || nKv > 100_000) throw new Error('implausible header');
  const meta = new Map<string, string | number>();
  for (let i = 0; i < nKv; i++) {
    const k = c.str();
    const t = c.u32();
    if (t === 8) meta.set(k, c.str());
    else if (t === 4) meta.set(k, c.u32());
    else if (t === 10) meta.set(k, c.u64());
    else c.skip(t);
  }
  const tensors = new Set<string>();
  let usable = true;
  let end = 0;
  for (let i = 0; i < nTensors; i++) {
    const name = c.str();
    const dims = c.u32();
    if (dims < 1 || dims > 4) throw new Error('bad dimensions');
    let n = 1;
    for (let d = 0; d < dims; d++) n *= c.u64();
    const ty = TYPES[c.u32()];
    const off = c.u64();
    tensors.add(name);
    if (ty) end = Math.max(end, off + (n / ty[0]) * ty[1]);
    else usable = false;
  }
  const align = Number(meta.get('general.alignment') ?? 32);
  if (!(align > 0)) throw new Error('bad alignment');
  if (Math.ceil(c.o / align) * align + end > fileSize) usable = false;
  return { meta, tensors, usable };
}

const headers = new Map<string, Header | null>();

async function readHeader(file: string, st: fs.BigIntStats): Promise<Header | null> {
  const k = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}`;
  const hit = headers.get(k);
  if (hit !== undefined) return hit;
  let out: Header | null = null;
  const size = Number(st.size);
  const fh = await fsp.open(file, 'r');
  try {
    for (let want = 16 << 20; ; want *= 2) {
      const b = Buffer.alloc(Math.min(want, size));
      let got = 0;
      while (got < b.length) {
        const { bytesRead } = await fh.read(b, got, b.length - got, got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      try {
        out = parse(b.subarray(0, got), size);
        break;
      } catch (e) {
        if (e instanceof More && want < size && want < MAX_HEADER) continue;
        break;
      }
    }
  } finally {
    await fh.close();
  }
  headers.set(k, out);
  return out;
}

async function walk(root: string, skip: Set<string>): Promise<string[]> {
  const out: string[] = [];
  let seen = 0;
  const visit = async (dir: string, depth: number): Promise<void> => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !skip.has(p)) await visit(p, depth + 1);
      } else if (e.isFile() && /\.gguf$/i.test(e.name) && !HELPER.test(e.name)) out.push(p);
    }
  };
  await visit(root, 0);
  return out;
}

function shardsOf(file: string): string[] | null {
  const m = SHARD.exec(file);
  if (!m) return [file];
  if (Number(m[1]) !== 1) return null;
  const total = Number(m[2]);
  if (total < 1 || total > 200) return null;
  return Array.from({ length: total }, (_, i) => file.replace(SHARD, `-${String(i + 1).padStart(5, '0')}-of-${m[2]}.gguf`));
}

interface Found {
  shape: Shape;
  files: { path: string; st: fs.BigIntStats }[];
}

async function check(files: string[]): Promise<Found | null> {
  const list: Found['files'] = [];
  const names = new Set<string>();
  let shape: Shape | undefined;
  for (const f of files) {
    const st = await fsp.stat(f, { bigint: true });
    const h = await readHeader(f, st);
    if (!h?.usable) return null;
    if (!shape) {
      const arch = String(h.meta.get('general.architecture') ?? '');
      shape = Object.hasOwn(SHAPES, arch) ? SHAPES[arch] : undefined;
      if (!shape || Number(h.meta.get(`${arch}.expert_count`)) !== shape.experts) return null;
      const layers = Number(h.meta.get(`${arch}.block_count`)) - Number(h.meta.get(`${arch}.nextn_predict_layers`) ?? 0);
      if (layers !== shape.layers) return null;
    }
    h.tensors.forEach((t) => names.add(t));
    list.push({ path: f, st });
  }
  return shape && shape.needs.every((n) => names.has(n)) ? { shape, files: list } : null;
}

// The engine only opens names ending in lowercase .gguf, and reads "-of-" in a name as a split file.
function linkName(file: string): string {
  const n = path.basename(file).replace(/\.gguf$/i, '.gguf');
  return SHARD.test(n) ? n : n.replace(/-of-/g, '_of_');
}

// The engine opens the first model in a folder, so a version folder must hold that one model only.
async function holdsOnly(dir: string, names: string[]): Promise<boolean> {
  const all = await fsp.readdir(dir).catch(() => [] as string[]);
  return all.filter((n) => /\.gguf$/i.test(n)).every((n) => names.includes(n));
}

// NTFS file ids do not fit in a JS number, so ids are compared as bigint.
const same = (a: fs.BigIntStats, b: fs.BigIntStats) => a.dev === b.dev && a.ino === b.ino;

async function link(found: Found, dir: string): Promise<boolean> {
  if (!(await holdsOnly(dir, found.files.map((f) => linkName(f.path))))) return false;
  await fsp.mkdir(dir, { recursive: true });
  for (const f of found.files) {
    const to = path.join(dir, linkName(f.path));
    const cur = await fsp.stat(to, { bigint: true }).catch(() => null);
    if (cur && same(cur, f.st)) continue;
    // A different file with this name is someone's data, not a stale link of ours: leave it alone.
    if (cur) return false;
    await fsp.link(f.path, to);
  }
  return true;
}

function describe(found: Found, dir: string): VariantSpec {
  const name = path.basename(found.files[0].path).replace(SHARD, '').replace(/\.gguf$/i, '');
  return {
    model: found.shape.model,
    id: path.basename(dir),
    label: name.replace(/^(qwen4-35b-a3b|lfm2\.5-8b-a1b)-/i, ''),
    note: `Already on this PC: ${name}`,
    repo: '',
    revision: '',
    dir: path.basename(dir),
    files: found.files.map((f) => ({ path: linkName(f.path), bytes: Number(f.st.size), sha256: '' })),
    local: true,
  };
}

/** `known` lists the folders that belong to LocalMaxxer's own downloads. */
export async function scanLocal(root: string, known: string[], log: (s: string) => void = () => {}): Promise<VariantSpec[]> {
  const files = await walk(root, new Set(known));
  const ours = (f: string) => path.basename(path.dirname(f)).startsWith(LOCAL_PREFIX);
  const out = new Map<string, VariantSpec>();
  const taken = new Set<string>();
  // Existing links first, so a file that was renamed or moved is not linked twice.
  for (const f of [...files.filter(ours), ...files.filter((x) => !ours(x))]) {
    const shards = shardsOf(f);
    if (!shards) continue;
    try {
      const found = await check(shards);
      if (!found) continue;
      const inode = `${found.files[0].st.dev}:${found.files[0].st.ino}`;
      if (taken.has(inode)) continue;
      const base = path.join(root, found.shape.model);
      let dir = path.dirname(f);
      if (!ours(f) || path.dirname(dir) !== base) {
        const stem = path.basename(f).replace(SHARD, '').replace(/\.gguf$/i, '').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 70);
        dir = path.join(base, LOCAL_PREFIX + stem);
        let ok = await link(found, dir);
        for (let n = 2; n < 10 && !ok; n++) {
          dir = path.join(base, `${LOCAL_PREFIX}${stem}-${n}`);
          ok = await link(found, dir);
        }
        if (!ok) continue;
      } else if (!(await holdsOnly(dir, found.files.map((x) => path.basename(x.path))))) continue;
      const v = describe(found, dir);
      taken.add(inode);
      out.set(`${v.model}/${v.id}`, v);
    } catch (e) {
      log(`could not use ${f}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return [...out.values()];
}
