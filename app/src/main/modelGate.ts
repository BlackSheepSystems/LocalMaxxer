// Sits between the app and the engine for messages that load or unload a chat model.
//
// The engine can load any version folder, but it only reports names from its built-in list. For any other
// version it answers `variant: null`, and then reloads the whole model on every message that names it.
// The gate remembers which version is loaded and leaves the name out while that version stays loaded.
// To know that for certain it lets one load or unload finish before passing on anything sent after it. The
// engine handles messages one at a time and is busy during a load, so nothing is slower because of this.

type Msg = Record<string, unknown>;

interface Loaded {
  model: string;
  variant: string | null;
  context: number;
  turbo: boolean;
}

// Only a safety net for a reply that never comes: big files on slow drives can take minutes to load.
const GIVE_UP_MS = 900_000;

export class ModelGate {
  private loaded: Loaded | null = null;
  private asked: Loaded | null = null;
  private waiting: { type: string; id: unknown; timer: NodeJS.Timeout } | null = null;
  private queue: Msg[] = [];

  constructor(private raw: (m: Msg) => boolean, private pickReady: (model: string, variant: string | undefined) => string | undefined) {}

  send(msg: unknown): boolean {
    const m = msg as Msg;
    if (this.waiting) {
      this.queue.push(m);
      return true;
    }
    return this.pass(m);
  }

  reset(): void {
    if (this.waiting) clearTimeout(this.waiting.timer);
    this.waiting = this.loaded = this.asked = null;
    this.queue = [];
  }

  private pass(m: Msg): boolean {
    if (m.type === 'unload' || m.type === 'image_load') return this.sendAndWait(m);
    if ((m.type !== 'load' && m.type !== 'generate') || typeof m.model !== 'string') return this.raw(m);
    const variant = this.pickReady(m.model, typeof m.variant === 'string' ? m.variant : undefined);
    const want: Loaded = { model: m.model, variant: variant ?? null, context: typeof m.context === 'number' ? m.context : 32768, turbo: m.turbo !== false };
    const on = this.loaded;
    const same = !!on && on.model === want.model && (!variant || on.variant === variant);
    if (m.type === 'generate' && same) return this.raw({ ...m, variant: undefined });
    this.asked = want;
    // A load with a new context or Turbo setting really reloads, so it must keep the version name.
    const settled = same && on.context === want.context && on.turbo === want.turbo;
    return this.sendAndWait({ ...m, variant: settled ? undefined : variant });
  }

  private sendAndWait(m: Msg): boolean {
    this.waiting = { type: String(m.type), id: m.id ?? null, timer: setTimeout(() => this.release(), GIVE_UP_MS) };
    const ok = this.raw(m);
    if (!ok) this.release();
    return ok;
  }

  private release(): void {
    if (!this.waiting) return;
    clearTimeout(this.waiting.timer);
    this.waiting = null;
    while (this.queue.length && !this.waiting) this.pass(this.queue.shift()!);
  }

  /** Call with every engine message first. Fills in the version name the engine leaves out. */
  note(m: Msg): void {
    const w = this.waiting;
    if (m.type === 'error') {
      // A failed load is followed by a model_state; the others answer with the error alone.
      if (w && w.type !== 'load' && (m.id ?? null) === w.id) this.release();
      return;
    }
    if (m.type !== 'model_state') return;
    const answers = !!w && m.reason === (w.type === 'generate' ? 'auto' : 'user');
    if (!m.loaded || typeof m.model !== 'string') {
      this.loaded = null;
    } else {
      // 'auto' with nothing asked for means the engine chose a version itself: leave it unknown, so the next message reloads the right one.
      const from = answers ? this.asked : m.reason === 'auto' ? null : this.loaded;
      const known = from?.model === m.model ? from : null;
      if (typeof m.variant !== 'string') m.variant = known?.variant ?? null;
      this.loaded = { model: m.model, variant: m.variant as string | null, context: known?.context ?? -1, turbo: known?.turbo ?? true };
    }
    if (answers) this.release();
  }
}
