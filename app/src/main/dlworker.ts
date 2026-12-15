import { net } from 'electron';
import { createHash, Hash } from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';

interface Job {
  id: number;
  url: string;
  final: string;
  name: string;
  bytes: number;
  sha256: string;
}

type Stage = 'checking' | 'downloading' | 'verifying';

const port = (process as unknown as { parentPort: Electron.ParentPort }).parentPort;
const aborts = new Map<number, () => void>();

function post(m: unknown): void {
  port.postMessage(m);
}

async function size(p: string): Promise<number> {
  try {
    return (await fsp.stat(p)).size;
  } catch {
    return -1;
  }
}

function progress(id: number) {
  let last = 0;
  return (status: Stage, got: number, speed: number, force = false) => {
    const now = Date.now();
    if (!force && now - last < 200) return;
    last = now;
    post({ type: 'progress', id, status, got, speed });
  };
}

function hashExisting(file: string, upto: number, hash: Hash, tick: (n: number) => void, isAborted: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(file, { start: 0, end: upto - 1, highWaterMark: 4 << 20 });
    let n = 0;
    rs.on('data', (chunk) => {
      if (isAborted()) {
        rs.destroy();
        resolve();
        return;
      }
      hash.update(chunk as Buffer);
      n += chunk.length;
      tick(n);
    });
    rs.on('end', () => resolve());
    rs.on('error', reject);
  });
}

function stream(j: Job, part: string, have: number, hash: Hash, tick: (got: number, speed: number) => void, isAborted: () => boolean, setAbort: (fn: () => void) => void): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = net.request({ url: j.url, method: 'GET', redirect: 'follow' });
    req.setHeader('User-Agent', 'LocalMaxxer');
    if (have > 0) req.setHeader('Range', `bytes=${have}-`);
    let out: fs.WriteStream | null = null;
    let got = have;
    let settled = false;
    let window0 = Date.now();
    let windowBytes = 0;
    let speed = 0;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      const done = () => (err ? reject(err) : resolve(got));
      if (out) out.end(done);
      else done();
    };
    setAbort(() => {
      req.abort();
      finish(null);
    });
    req.on('response', (res) => {
      const code = res.statusCode;
      if (code !== 200 && code !== 206) {
        finish(new Error(`The download server answered ${code}. Check your connection and press Download to retry.`));
        return;
      }
      if (have > 0 && code === 200) {
        req.abort();
        fs.rmSync(part, { force: true });
        finish(new Error('The download could not resume and was reset. Press Download to start it again.'));
        return;
      }
      out = fs.createWriteStream(part, { flags: have > 0 ? 'a' : 'w' });
      out.on('error', (e) => {
        req.abort();
        finish(e);
      });
      res.on('data', (chunk: Buffer) => {
        if (settled) return;
        if (got + chunk.length > j.bytes) {
          req.abort();
          finish(new Error(`${j.name} is larger than expected. The download was stopped.`));
          return;
        }
        hash.update(chunk);
        got += chunk.length;
        windowBytes += chunk.length;
        const now = Date.now();
        if (now - window0 >= 1000) {
          speed = (windowBytes * 1000) / (now - window0);
          window0 = now;
          windowBytes = 0;
        }
        tick(got, speed);
        if (out && !out.write(chunk)) {
          const flow = res as unknown as NodeJS.ReadableStream;
          flow.pause();
          out.once('drain', () => flow.resume());
        }
      });
      res.on('end', () => finish(null));
      res.on('error', (e: Error) => finish(isAborted() ? null : e));
    });
    req.on('error', (e) => finish(isAborted() ? null : new Error(`Network error: ${e.message}`)));
    req.end();
  });
}

async function run(j: Job): Promise<void> {
  let aborted = false;
  let abortCurrent: (() => void) | null = null;
  aborts.set(j.id, () => {
    aborted = true;
    abortCurrent?.();
  });
  const isAborted = () => aborted;
  const tick = progress(j.id);
  const end = (ok: boolean, error: string | null) => post({ type: 'end', id: j.id, ok, aborted, error });
  try {
    const part = j.final + '.part';
    let have = await size(part);
    if (have > j.bytes) {
      await fsp.rm(part, { force: true });
      have = -1;
    }
    if (have < 0) have = 0;
    const hash = createHash('sha256');
    if (have > 0) {
      tick('checking', 0, 0, true);
      await hashExisting(part, have, hash, (n) => tick('checking', n, 0), isAborted);
      if (aborted) return end(false, null);
    }
    if (have < j.bytes) {
      tick('downloading', have, 0, true);
      have = await stream(j, part, have, hash, (got, speed) => tick('downloading', got, speed), isAborted, (fn) => (abortCurrent = fn));
      if (aborted) return end(false, null);
    }
    tick('verifying', have, 0, true);
    if (have !== j.bytes) throw new Error(`Download of ${j.name} ended early. Press Download to resume.`);
    if (hash.digest('hex') !== j.sha256) {
      await fsp.rm(part, { force: true });
      throw new Error(`${j.name} failed its integrity check and was deleted. Press Download to try again.`);
    }
    await fsp.rename(part, j.final);
    end(true, null);
  } catch (e) {
    end(false, aborted ? null : (e as Error).message || String(e));
  } finally {
    aborts.delete(j.id);
  }
}

port.on('message', (e) => {
  const m = e.data as { type?: string; id?: number; job?: Job };
  if (m?.type === 'fetch' && m.job) void run(m.job);
  else if (m?.type === 'abort' && typeof m.id === 'number') aborts.get(m.id)?.();
});
