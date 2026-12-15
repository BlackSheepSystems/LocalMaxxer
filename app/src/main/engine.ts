import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';

const MAX_FRAME = 16 * 1024 * 1024;

export class EngineProcess extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private restarts = 0;
  private stopping = false;

  constructor(public readonly exe: string, private readonly env: Record<string, string> = {}) {
    super();
  }

  get running(): boolean {
    return this.child !== null;
  }

  start(): void {
    if (!fs.existsSync(this.exe)) {
      this.emit('status', { running: false, error: `Engine not found at ${this.exe}. Build it with tools\\dev.ps1.` });
      return;
    }
    this.stopping = false;
    const child = spawn(this.exe, ['serve', '--parent-pid', String(process.pid)], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, ...this.env } });
    this.child = child;
    this.buf = Buffer.alloc(0);
    child.stdout.on('data', (d: Buffer) => this.onData(d));
    child.stderr.on('data', (d: Buffer) => this.emit('log', d.toString('utf8').trimEnd()));
    child.on('error', (err) => this.emit('status', { running: false, error: String(err) }));
    child.on('exit', (code) => {
      this.child = null;
      this.emit('status', { running: false, error: this.stopping ? null : `Engine exited (code ${code})` });
      if (!this.stopping && this.restarts < 5) {
        this.restarts += 1;
        setTimeout(() => this.start(), 400 * this.restarts);
      }
    });
    this.emit('status', { running: true, error: null });
  }

  private onData(chunk: Buffer): void {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 4) {
      const n = this.buf.readUInt32LE(0);
      if (n > MAX_FRAME) {
        this.emit('log', 'engine sent an oversized frame; restarting it');
        this.child?.kill();
        return;
      }
      if (this.buf.length < 4 + n) break;
      const body = this.buf.subarray(4, 4 + n).toString('utf8');
      this.buf = this.buf.subarray(4 + n);
      try {
        this.emit('message', JSON.parse(body));
      } catch {
        this.emit('log', 'engine sent invalid JSON');
      }
    }
  }

  send(msg: unknown): boolean {
    if (!this.child) return false;
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    if (body.length > MAX_FRAME) return false;
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    this.child.stdin.write(Buffer.concat([head, body]));
    return true;
  }

  stop(): void {
    this.stopping = true;
    const child = this.child;
    if (!child) return;
    this.send({ type: 'shutdown' });
    child.stdin.end();
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 800);
  }

  killNow(): void {
    this.stopping = true;
    if (this.child && this.child.exitCode === null) this.child.kill();
  }
}
