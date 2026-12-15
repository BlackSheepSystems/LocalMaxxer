import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

interface LockFile {
  v: 1;
  salt: string;
  check: string;
  fails: number;
}

export type UnlockResult = { ok: true; data: Record<string, unknown> } | { ok: false; left: number; wipe: boolean };

const MAX_FAILS = 3;
const MARKER = path.join(os.tmpdir(), 'localmaxxer-panic.json');

function derive(pin: string, salt: Buffer): Buffer {
  return crypto.scryptSync(pin, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
}

function checkOf(key: Buffer): string {
  return crypto.createHmac('sha256', key).update('localmaxxer-pin-check-v1').digest('hex');
}

function writeAtomic(file: string, data: Buffer | string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export function validPin(pin: unknown): pin is string {
  return typeof pin === 'string' && /^\d{4,8}$/.test(pin);
}

export class Vault {
  private key: Buffer | null = null;

  constructor(private dir: () => string) {}

  private get lockPath(): string {
    return path.join(this.dir(), 'lock.json');
  }

  private get vaultPath(): string {
    return path.join(this.dir(), 'vault.bin');
  }

  private readLock(): LockFile | null {
    try {
      const l = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')) as LockFile;
      return l && l.v === 1 && l.salt && l.check ? l : null;
    } catch {
      return null;
    }
  }

  state(): { enabled: boolean; unlocked: boolean; fails: number; max: number } {
    const l = this.readLock();
    return { enabled: !!l, unlocked: !!l && !!this.key, fails: l?.fails ?? 0, max: MAX_FAILS };
  }

  private encrypt(data: Record<string, unknown>): Buffer {
    if (!this.key) throw new Error('locked');
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
    return Buffer.concat([Buffer.from('LMXV1'), iv, c.getAuthTag(), ct]);
  }

  private decrypt(buf: Buffer, key: Buffer): Record<string, unknown> {
    if (buf.subarray(0, 5).toString() !== 'LMXV1') throw new Error('not a LocalMaxxer vault');
    const iv = buf.subarray(5, 17);
    const tag = buf.subarray(17, 33);
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(buf.subarray(33)), d.final()]).toString('utf8')) as Record<string, unknown>;
  }

  seal(buf: Buffer): Buffer {
    if (!this.key) return Buffer.concat([Buffer.from('LMXP1'), buf]);
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ct = Buffer.concat([c.update(buf), c.final()]);
    return Buffer.concat([Buffer.from('LMXF1'), iv, c.getAuthTag(), ct]);
  }

  open(buf: Buffer): Buffer | null {
    const head = buf.subarray(0, 5).toString();
    if (head === 'LMXP1') return buf.subarray(5);
    if (head !== 'LMXF1' || !this.key) return null;
    try {
      const d = crypto.createDecipheriv('aes-256-gcm', this.key, buf.subarray(5, 17));
      d.setAuthTag(buf.subarray(17, 33));
      return Buffer.concat([d.update(buf.subarray(33)), d.final()]);
    } catch {
      return null;
    }
  }

  private reseal(files: string[], encrypt: boolean): void {
    for (const f of files) {
      try {
        const plain = this.open(fs.readFileSync(f));
        if (!plain) continue;
        const k = this.key;
        if (!encrypt) this.key = null;
        writeAtomic(f, this.seal(plain));
        this.key = k;
      } catch {
      }
    }
  }

  enable(pin: string, data: Record<string, unknown>, files: string[] = []): void {
    const salt = crypto.randomBytes(16);
    const key = derive(pin, salt);
    this.key = key;
    this.reseal(files, true);
    writeAtomic(this.vaultPath, this.encrypt(data));
    writeAtomic(this.lockPath, JSON.stringify({ v: 1, salt: salt.toString('base64'), check: checkOf(key), fails: 0 } satisfies LockFile));
  }

  unlock(pin: string): UnlockResult {
    const l = this.readLock();
    if (!l) return { ok: true, data: {} };
    const key = derive(pin, Buffer.from(l.salt, 'base64'));
    const good = crypto.timingSafeEqual(Buffer.from(checkOf(key), 'hex'), Buffer.from(l.check, 'hex'));
    if (!good) {
      l.fails += 1;
      writeAtomic(this.lockPath, JSON.stringify(l));
      return { ok: false, left: Math.max(0, MAX_FAILS - l.fails), wipe: l.fails >= MAX_FAILS };
    }
    let data: Record<string, unknown> = {};
    try {
      data = this.decrypt(fs.readFileSync(this.vaultPath), key);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    this.key = key;
    if (l.fails) writeAtomic(this.lockPath, JSON.stringify({ ...l, fails: 0 }));
    return { ok: true, data };
  }

  save(data: Record<string, unknown>): boolean {
    if (!this.key) return false;
    writeAtomic(this.vaultPath, this.encrypt(data));
    return true;
  }

  disable(pin: string, files: string[] = []): UnlockResult {
    const r = this.unlock(pin);
    if (!r.ok) return r;
    this.reseal(files, false);
    fs.rmSync(this.lockPath, { force: true });
    fs.rmSync(this.vaultPath, { force: true });
    this.key = null;
    return r;
  }

  lock(): void {
    this.key = null;
  }
}

export function scheduleWipe(targets: string[]): void {
  fs.writeFileSync(MARKER, JSON.stringify({ targets, at: Date.now() }));
}

export function runPendingWipe(): void {
  let m: { targets?: string[] };
  try {
    m = JSON.parse(fs.readFileSync(MARKER, 'utf8'));
  } catch {
    return;
  }
  const left: string[] = [];
  for (const t of m.targets ?? []) {
    if (typeof t !== 'string' || t.length < 8) continue;
    try {
      fs.rmSync(t, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    } catch {
      left.push(t);
    }
  }
  try {
    if (left.length) fs.writeFileSync(MARKER, JSON.stringify({ targets: left, at: Date.now() }));
    else fs.rmSync(MARKER, { force: true });
  } catch {
  }
}
