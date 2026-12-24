import * as crypto from 'node:crypto';
import * as http from 'node:http';
import * as net from 'node:net';

// A small OpenAI-compatible server, so other programs and devices on the local network can use the loaded model.
//
// Every engine message is built here from the fields below and never copied from the request. In particular it never
// has an `agent` field, which is what gives a chat LocalMaxxer's own file, command, browser and computer tools.
// Tools sent by a caller are only described to the model. The calls go back to the caller, which runs them itself.

type Dict = Record<string, unknown>;

export interface ApiModel {
  id: string;
  model: string;
  variant: string;
}

export interface ApiDeps {
  send(m: Dict): boolean;
  models(): ApiModel[];
  loaded(): { model: string; variant: string | null; context: number } | null;
  /** Smallest context to load a model with. */
  context(): number;
  key(): string;
  /** The app is answering its own chat. Switching models now would cut that reply off. */
  /** A model is being loaded or turned off right now. */
  switching(): boolean;
  chatBusy(): boolean;
  imageBusy(): boolean;
  engineTools(): boolean;
  active(on: boolean): void;
}

const MAX_BODY = 8 << 20;
const MAX_DEPTH = 48;
const MAX_WAITING = 16;
const MAX_UPLOADS = 4;
const BIG_UPLOAD = 1 << 20;
const MAX_PER_DEVICE = 16;
// Real text is far below this many bytes per token, so more can never fit. Refusing it here saves minutes of work.
const BYTES_PER_TOKEN = 16;
const MAX_TOOLS = 256;
const BEAT_MS = 10_000;
const WAIT_MS = 15 * 60_000;
const ID = 'api-';

class HttpError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
  }
}
const bad = (message: string, code = 'invalid_request') => new HttpError(400, message, code);
const isDict = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);

/** Loopback, private, link-local, and the shared range that VPN meshes use. Anything else is the internet. */
export function isLocalAddress(raw: string | undefined): boolean {
  if (!raw) return false;
  const a = raw.toLowerCase().replace(/^::ffff:/, '').replace(/%.*$/, '');
  if (net.isIPv4(a)) {
    const [x, y] = a.split('.').map(Number);
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127);
  }
  return a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

export function sameKey(given: string, want: string): boolean {
  const h = (s: string) => crypto.createHash('sha256').update(s).digest();
  return want.length > 0 && crypto.timingSafeEqual(h(given), h(want));
}

/** Copies a request with half characters replaced (left when text is cut inside an emoji) and its nesting limited. */
export function tidy(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return Buffer.from(v, 'utf8').toString('utf8');
  if (!v || typeof v !== 'object') return v;
  if (depth >= MAX_DEPTH) throw bad(`The request is nested more than ${MAX_DEPTH} levels deep`);
  if (Array.isArray(v)) return v.map((x) => tidy(x, depth + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [tidy(k), tidy(x, depth + 1)]));
}

/** JSON with the ", " and ": " spacing that the model's own tool descriptions use. */
function spaced(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(spaced).join(', ')}]`;
  if (isDict(v)) return `{${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${spaced(x)}`).join(', ')}}`;
  return JSON.stringify(v) ?? 'null';
}

function textOf(content: unknown): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) throw bad('message content must be text');
  return content.map((p) => {
    if (typeof p === 'string') return p;
    if (isDict(p) && typeof p.text === 'string') return p.text;
    throw bad('This server only accepts text. Images, audio and files are not supported.', 'unsupported_content');
  }).join('');
}

export interface ToolDef {
  name: string;
  schema: Dict;
  line: string;
}

export function readTools(raw: unknown): ToolDef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw bad('tools must be a list');
  if (raw.length > MAX_TOOLS) throw bad(`At most ${MAX_TOOLS} tools are supported`);
  return raw.map((t) => {
    const f = isDict(t) && t.type === 'function' && isDict(t.function) ? t.function : null;
    if (!f || typeof f.name !== 'string' || !/^[\w.:/-]{1,128}$/.test(f.name)) throw bad('Every tool needs type "function" and a function with a name');
    const schema = isDict(f.parameters) ? f.parameters : { type: 'object', properties: {} };
    return { name: f.name, schema, line: spaced({ type: 'function', function: { name: f.name, description: typeof f.description === 'string' ? f.description : '', parameters: schema } }) };
  });
}

function typesOf(s: unknown, root: unknown, seen = new Set<unknown>()): Set<string> {
  const out = new Set<string>();
  if (!isDict(s) || seen.has(s)) return out;
  seen.add(s);
  if (typeof s.$ref === 'string' && s.$ref.startsWith('#/')) {
    let at: unknown = root;
    for (const k of s.$ref.slice(2).split('/')) at = isDict(at) && Object.hasOwn(at, k) ? at[k] : undefined;
    return typesOf(at, root, seen);
  }
  for (const t of Array.isArray(s.type) ? s.type : [s.type]) if (typeof t === 'string' && /^(string|number|integer|boolean|object|array|null)$/.test(t)) out.add(t);
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(s[k])) for (const x of s[k] as unknown[]) typesOf(x, root, seen).forEach((t) => out.add(t));
  if (!out.size && Array.isArray(s.enum)) for (const e of s.enum) out.add(e === null ? 'null' : typeof e);
  return out;
}

/** The model writes every argument as plain text, so turn each one into the type its schema asks for. */
export function typedArg(text: string, schema: unknown, root: unknown = schema): unknown {
  const types = typesOf(schema, root);
  const t = text.trim();
  const json = (): unknown => {
    try {
      return JSON.parse(t);
    } catch {
      return undefined;
    }
  };
  if (types.has('null') && t === 'null') return null;
  if (types.has('boolean') && /^(true|false)$/i.test(t)) return t.toLowerCase() === 'true';
  if ((types.has('integer') || types.has('number')) && t !== '' && Number.isFinite(Number(t)) && !types.has('string')) return Number(t);
  if (types.has('object') || types.has('array') || !types.size) {
    const v = /^[[{]/.test(t) ? json() : undefined;
    if (v !== undefined && (!types.size || types.has(Array.isArray(v) ? 'array' : 'object'))) return v;
  }
  return text;
}

export function readMessages(raw: unknown): Dict[] {
  if (!Array.isArray(raw) || !raw.length) throw bad('messages must be a list with at least one message');
  return raw.map((m) => {
    if (!isDict(m)) throw bad('Every message must be an object');
    const content = textOf(m.content);
    switch (m.role) {
      case 'system':
      case 'developer':
        return { role: 'system', content };
      case 'user':
        return { role: 'user', content };
      case 'tool':
      case 'function':
        return { role: 'tool', content };
      case 'assistant': {
        const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        return {
          role: 'assistant',
          content,
          reasoning: typeof m.reasoning_content === 'string' ? m.reasoning_content : '',
          tool_calls: calls.map((c) => {
            const f = isDict(c) && isDict(c.function) ? c.function : null;
            if (!f || typeof f.name !== 'string') throw bad('Every tool call needs a function name');
            let args: unknown = f.arguments ?? {};
            if (typeof args === 'string') {
              try {
                args = args.trim() ? JSON.parse(args) : {};
              } catch {
                throw bad(`The arguments of the call to ${f.name} are not valid JSON`);
              }
            }
            if (!isDict(args)) throw bad(`The arguments of the call to ${f.name} must be an object`);
            return { name: f.name, args: tidy(args, 6) };
          }),
        };
      }
      default:
        throw bad(`Unknown message role ${JSON.stringify(m.role)}`);
    }
  });
}

function effortOf(b: Dict): string {
  const kw = isDict(b.chat_template_kwargs) ? b.chat_template_kwargs.enable_thinking : undefined;
  if (kw === true) return 'high';
  if (kw === false) return 'off';
  const r = b.reasoning_effort ?? (isDict(b.reasoning) ? b.reasoning.effort : undefined);
  if (r === undefined || r === null || r === 'none' || r === 'off' || r === 'minimal') return 'off';
  if (r === 'low' || r === 'high' || r === 'xhigh') return r;
  if (r === 'medium') return 'high';
  if (r === 'max') return 'xhigh';
  throw bad(`Unknown reasoning_effort ${JSON.stringify(r)}`);
}

function numberIn(b: Dict, k: string, lo: number, hi: number): number | undefined {
  const v = b[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw bad(`${k} must be a number from ${lo} to ${hi}`);
  return v;
}

/** Cuts the reply at the first stop text, holding back just enough to notice one that is split across tokens. */
export class StopCutter {
  private held = '';
  hit = false;
  constructor(private stops: string[]) {}
  push(s: string): string {
    if (this.hit) return '';
    this.held += s;
    const at = this.stops.map((x) => this.held.indexOf(x)).filter((i) => i >= 0);
    if (at.length) {
      this.hit = true;
      return this.held.slice(0, Math.min(...at));
    }
    let keep = 0;
    for (const x of this.stops) for (let n = Math.min(x.length - 1, this.held.length); n > keep; n--) if (this.held.endsWith(x.slice(0, n))) keep = n;
    const out = this.held.slice(0, this.held.length - keep);
    this.held = this.held.slice(this.held.length - keep);
    return out;
  }
  end(): string {
    const s = this.hit ? '' : this.held;
    this.held = '';
    return s;
  }
}

/** The engine's own explanation, unless it names a file: paths on this PC are not for other devices. */
function plainReason(raw: unknown, fallback: string): string {
  const s = typeof raw === 'string' && raw ? raw : fallback;
  if (!/[\\/]/.test(s)) return s;
  console.log(`[server] ${s}`);
  return `${fallback} The reason is in LocalMaxxer's log on that PC.`;
}

interface Ask {
  model: ApiModel;
  name: unknown;
  messages: Dict[];
  tools: ToolDef[];
  effort: string;
  stops: string[];
  stream: boolean;
  usage: boolean;
  maxTokens?: number;
  temp?: number;
  topP?: number;
  topK?: number;
}

type Waiter = (m: Dict | null) => void;

export class ApiServer {
  private server: http.Server | null = null;
  private tail: Promise<void> = Promise.resolve();
  private waiting = 0;
  private uploads = 0;
  private devices = new Map<string, number>();
  private listeners = new Map<string, Waiter>();
  private seq = 0;

  constructor(private deps: ApiDeps) {}

  get running(): boolean {
    return !!this.server?.listening;
  }

  start(port: number, lan: boolean): Promise<void> {
    this.stop();
    const s = http.createServer({ requestTimeout: 60_000, headersTimeout: 10_000, connectionsCheckingInterval: 2_000, keepAliveTimeout: 5_000, maxHeaderSize: 16 << 10 }, (q, r) => void this.route(q, r));
    s.maxConnections = 64;
    s.on('connection', (c: net.Socket) => {
      const from = c.remoteAddress ?? '';
      if (!isLocalAddress(from)) {
        c.destroy();
        return;
      }
      // One device must not be able to use up every connection. Programs on this PC are not limited.
      if (net.isIPv4(from) ? from.startsWith('127.') : from === '::1') return;
      const n = (this.devices.get(from) ?? 0) + 1;
      if (n > MAX_PER_DEVICE) {
        c.destroy();
        return;
      }
      this.devices.set(from, n);
      c.on('close', () => {
        const left = (this.devices.get(from) ?? 1) - 1;
        if (left > 0) this.devices.set(from, left);
        else this.devices.delete(from);
      });
    });
    s.on('clientError', (_e, c) => c.destroy());
    this.server = s;
    return new Promise((resolve, reject) => {
      s.once('error', (e) => {
        if (this.server === s) this.server = null;
        reject(e);
      });
      s.listen(port, lan ? '0.0.0.0' : '127.0.0.1', () => {
        s.removeAllListeners('error');
        s.on('error', () => undefined);
        resolve();
      });
    });
  }

  stop(): void {
    const s = this.server;
    this.server = null;
    s?.close();
    s?.closeAllConnections();
  }

  /** Give every engine message to this first. True means it belongs to a request here, not to the app's own chats. */
  onEngine(m: Dict): boolean {
    if (typeof m.id !== 'string' || !m.id.startsWith(ID)) return false;
    this.listeners.get(m.id)?.(m);
    return m.type !== 'model_state';
  }

  engineStopped(): void {
    for (const f of [...this.listeners.values()]) f(null);
  }

  private async route(q: http.IncomingMessage, r: http.ServerResponse): Promise<void> {
    try {
      const auth = q.headers.authorization ?? '';
      const given = /^bearer\s+/i.test(auth) ? auth.replace(/^bearer\s+/i, '').trim() : String(q.headers['x-api-key'] ?? '');
      if (!sameKey(given, this.deps.key())) throw new HttpError(401, 'Wrong or missing API key. Copy it from LocalMaxxer: Settings > Local server.', 'invalid_api_key');
      const url = (q.url ?? '').split('?')[0].replace(/\/+$/, '');
      if (q.method === 'GET' && url === '/v1/models') return this.json(r, 200, { object: 'list', data: this.deps.models().map((m) => this.modelCard(m)) });
      if (q.method === 'GET' && url.startsWith('/v1/models/')) {
        let name = '';
        try {
          name = decodeURIComponent(url.slice(11));
        } catch {
          throw bad('That address is not valid');
        }
        return this.json(r, 200, this.modelCard(this.findModel(name)));
      }
      if (q.method === 'POST' && url === '/v1/chat/completions') return await this.chat(q, r);
      throw new HttpError(404, 'This server has /v1/models and /v1/chat/completions.', 'not_found');
    } catch (e) {
      this.fail(r, e);
    }
  }

  private modelCard(m: ApiModel): Dict {
    const on = this.deps.loaded();
    return { id: m.id, object: 'model', created: 0, owned_by: 'localmaxxer', loaded: on?.model === m.model && on.variant === m.variant };
  }

  private findModel(name: unknown): ApiModel {
    const all = this.deps.models();
    const on = this.deps.loaded();
    const isOn = (m: ApiModel) => m.model === on?.model && m.variant === on.variant;
    const want = typeof name === 'string' ? name.trim().toLowerCase() : '';
    const any = !want || want === 'default' || want === 'auto' || want === 'localmaxxer';
    const fits = any ? all : all.filter((m) => m.id.toLowerCase() === want || m.model === want);
    const hit = fits.find(isOn) ?? fits[0];
    if (hit) return hit;
    if (!all.length) throw new HttpError(503, 'No model is ready in LocalMaxxer. Add one in Settings > Models.', 'no_model');
    throw new HttpError(404, `No model called ${JSON.stringify(name)}. Use "default", or one of: ${all.map((m) => m.id).join(', ')}`, 'model_not_found');
  }

  private json(r: http.ServerResponse, status: number, body: unknown): void {
    if (r.headersSent || r.destroyed) return;
    r.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(body));
  }

  private fail(r: http.ServerResponse, e: unknown): void {
    const h = e instanceof HttpError ? e : new HttpError(500, 'Something went wrong in LocalMaxxer.', 'server_error');
    if (!(e instanceof HttpError)) console.log(`[server] ${e instanceof Error ? e.stack : String(e)}`);
    const body = { error: { message: h.message, type: h.status < 500 ? 'invalid_request_error' : 'server_error', code: h.code } };
    if (r.headersSent) {
      if (!r.destroyed) r.end(`data: ${JSON.stringify(body)}\n\n`);
      return;
    }
    // The rest of a refused upload is not read, so the connection cannot be reused.
    if (h.status === 401 || h.status === 413) r.setHeader('connection', 'close');
    this.json(r, h.status, body);
  }

  private body(q: http.IncomingMessage): Promise<Dict> {
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let n = 0;
      q.on('data', (c: Buffer) => {
        n += c.length;
        if (n > MAX_BODY) {
          q.removeAllListeners('data');
          q.resume();
          reject(new HttpError(413, `The request is larger than ${MAX_BODY >> 20} MB.`, 'too_large'));
        } else parts.push(c);
      });
      q.on('error', reject);
      q.on('aborted', () => reject(bad('The request was cut off')));
      q.on('end', () => {
        try {
          const v: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
          if (isDict(v)) resolve(tidy(v) as Dict);
          else reject(bad('The request body must be a JSON object'));
        } catch (e) {
          reject(e instanceof HttpError ? e : bad('The request body is not valid JSON'));
        }
      });
    });
  }

  private read(b: Dict): Ask {
    if (b.n !== undefined && b.n !== null && b.n !== 1) throw bad('Only n = 1 is supported');
    let tools = readTools(b.tools);
    const messages = readMessages(b.messages);
    const extra: string[] = [];
    const choice = b.tool_choice;
    if (choice === 'none') tools = [];
    else if (choice === 'required') extra.push('You must answer by calling one of the available functions.');
    else if (isDict(choice) && isDict(choice.function) && typeof choice.function.name === 'string') {
      const name = choice.function.name;
      tools = tools.filter((t) => t.name === name);
      if (!tools.length) throw bad(`tool_choice names ${JSON.stringify(name)}, which is not in tools`);
      extra.push(`You must answer by calling the function ${name}.`);
    }
    if (tools.length && !this.deps.engineTools()) throw bad('This version of the LocalMaxxer engine cannot use tools sent by other programs.', 'tools_not_supported');
    if (isDict(b.response_format) && b.response_format.type !== 'text') {
      const s = isDict(b.response_format.json_schema) ? b.response_format.json_schema.schema : undefined;
      extra.push(`Answer with one valid JSON value and nothing else: no explanation and no code fence.${s ? ` It must match this JSON schema: ${JSON.stringify(s)}` : ''}`);
    }
    if (extra.length) {
      const lead = messages.findIndex((m) => m.role !== 'system');
      messages.splice(lead < 0 ? messages.length : lead, 0, { role: 'system', content: extra.join('\n') });
    }
    const stops = (Array.isArray(b.stop) ? b.stop : [b.stop]).filter((s): s is string => typeof s === 'string' && s.length > 0);
    if (stops.length > 16 || stops.some((s) => s.length > 500)) throw bad('Too many or too long stop texts');
    const max = numberIn(b, b.max_completion_tokens !== undefined && b.max_completion_tokens !== null ? 'max_completion_tokens' : 'max_tokens', 1, 1 << 24);
    return {
      model: this.findModel(b.model),
      name: b.model,
      messages,
      tools,
      effort: effortOf(b),
      stops,
      stream: b.stream === true,
      usage: isDict(b.stream_options) && b.stream_options.include_usage === true,
      maxTokens: max === undefined ? undefined : Math.floor(max),
      temp: numberIn(b, 'temperature', 0, 2),
      topP: numberIn(b, 'top_p', 0, 1),
      topK: numberIn(b, 'top_k', 1, 100_000),
    };
  }

  private async chat(q: http.IncomingMessage, r: http.ServerResponse): Promise<void> {
    const full = () => new HttpError(429, 'Too many requests are waiting. Try again in a moment.', 'busy');
    // Only large uploads are limited to a few at a time, so agents that send many small requests at once are fine.
    const size = Number(q.headers['content-length'] ?? Infinity);
    const big = !(size <= BIG_UPLOAD) ? 1 : 0;
    if (this.waiting >= MAX_WAITING || (big && this.uploads >= MAX_UPLOADS)) throw full();
    this.uploads += big;
    let ask: Ask;
    try {
      ask = this.read(await this.body(q));
    } finally {
      this.uploads -= big;
    }
    if (this.waiting >= MAX_WAITING) throw full();
    let gone = false;
    let counted = true;
    const uncount = () => {
      if (counted) this.waiting--;
      counted = false;
    };
    const leave = new Set<() => void>();
    r.on('close', () => {
      if (r.writableFinished) return;
      gone = true;
      uncount();
      leave.forEach((f) => f());
    });
    // One at a time: the engine writes one answer at a time, and a model switch would cut off a running one.
    this.waiting++;
    const before = this.tail;
    let done = () => {};
    this.tail = new Promise((res) => (done = res));
    const beat = ask.stream ? setInterval(() => {
      if (!gone) this.openStream(r).write(': waiting\n\n');
    }, BEAT_MS) : null;
    try {
      await before;
      if (gone) return;
      this.deps.active(true);
      await this.answer(ask, r, () => gone, leave);
    } finally {
      if (beat) clearInterval(beat);
      this.deps.active(false);
      uncount();
      done();
    }
  }

  private openStream(r: http.ServerResponse): http.ServerResponse {
    if (!r.headersSent) r.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    return r;
  }

  private async prepare(ask: Ask, id: string, gone: () => boolean): Promise<void> {
    if (!this.deps.switching()) ask.model = this.findModel(ask.name);
    const start = Date.now();
    const right = () => {
      const on = this.deps.loaded();
      return on?.model === ask.model.model && on.variant === ask.model.variant && on.context >= this.deps.context();
    };
    for (let loads = 0; ; loads++) {
      while (!gone() && (this.deps.switching() || this.deps.imageBusy() || (!right() && this.deps.chatBusy()))) {
        if (Date.now() - start > WAIT_MS) throw new HttpError(503, 'LocalMaxxer is busy with something else.', 'busy');
        await new Promise((res) => setTimeout(res, 200));
        // "default" means whichever model is loaded once it is this request's turn.
        if (!this.deps.switching()) ask.model = this.findModel(ask.name);
      }
      if (gone() || right()) return;
      if (loads >= 3 || Date.now() - start > WAIT_MS) throw new HttpError(503, 'LocalMaxxer is busy with something else.', 'busy');
      const on = this.deps.loaded();
      // Never shrink the context of a model that the user loaded with a larger one.
      const context = Math.max(this.deps.context(), on?.model === ask.model.model ? on.context : 0);
      let why = 'The model could not be loaded.';
      await new Promise<void>((resolve, reject) => {
        const lid = `${id}-load`;
        const end = (e?: Error) => {
          this.listeners.delete(lid);
          if (e) reject(e);
          else resolve();
        };
        this.listeners.set(lid, (m) => {
          if (!m) end(new HttpError(503, 'The engine stopped.', 'engine_stopped'));
          else if (m.type === 'error') why = plainReason(m.message, why);
          else if (m.type === 'model_state') end(m.loaded ? undefined : new HttpError(503, why, 'load_failed'));
        });
        if (!this.deps.send({ type: 'load', id: lid, model: ask.model.model, variant: ask.model.variant, context, turbo: true })) end(new HttpError(503, 'The engine is not running.', 'engine_stopped'));
      });
      // The engine falls back to another version when a file is missing or damaged. Asking again would not change that.
      const now = this.deps.loaded();
      if (!this.deps.switching() && now?.model === ask.model.model && now.variant !== ask.model.variant) {
        throw new HttpError(503, `The files of ${ask.model.id} are missing or damaged, so another version was loaded.`, 'load_failed');
      }
      // The user may have sent a chat meanwhile, for another model. Look again rather than cut it off.
    }
  }

  private async answer(ask: Ask, r: http.ServerResponse, gone: () => boolean, leave: Set<() => void>): Promise<void> {
    const id = `${ID}${process.pid}-${++this.seq}`;
    await this.prepare(ask, id, gone);
    if (gone()) return;
    const context = this.deps.loaded()?.context ?? this.deps.context();
    const lines = ask.tools.map((t) => t.line).join('\n');
    if (Buffer.byteLength(JSON.stringify(ask.messages)) + Buffer.byteLength(lines) > context * BYTES_PER_TOKEN) throw bad(`This request is far longer than the context length of ${context} tokens.`, 'context_length_exceeded');
    const cid = `chatcmpl-${crypto.randomBytes(12).toString('hex')}`;
    const base = { id: cid, created: Math.floor(Date.now() / 1000), model: ask.model.id };
    const cut = new StopCutter(ask.stops);
    let text = '';
    let think = '';
    let begun = false;
    let calls: Dict[] = [];
    const chunk = (delta: Dict, finish: string | null = null, more: Dict = {}) => {
      if (!gone()) this.openStream(r).write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }], ...more })}\n\n`);
    };
    const say = (s: string) => {
      const t = text ? s : s.trimStart();
      if (!t) return;
      text += t;
      if (ask.stream) chunk({ content: t });
    };
    const cancel = () => this.deps.send({ type: 'cancel', id });
    const stats = await new Promise<Dict>((resolve, reject) => {
      let give: NodeJS.Timeout | undefined;
      const end = (e: Error | null, v: Dict = {}) => {
        clearTimeout(give);
        leave.delete(quit);
        this.listeners.delete(id);
        if (e) reject(e);
        else resolve(v);
      };
      // Keep the turn until the engine confirms, so that the next request does not run into this one.
      const quit = () => {
        cancel();
        give = setTimeout(() => end(null), 60_000);
      };
      this.listeners.set(id, (m) => {
        if (!m) return end(new HttpError(503, 'The engine stopped.', 'engine_stopped'));
        if (m.type === 'tokens') {
          if (ask.stream && !begun) {
            begun = true;
            chunk({ role: 'assistant', content: '' });
          }
          const s = String(m.text ?? '');
          if (!s) return;
          if (m.think) {
            think += s;
            if (ask.stream) chunk({ reasoning_content: s });
            return;
          }
          const was = cut.hit;
          say(cut.push(s));
          if (cut.hit && !was) cancel();
        } else if (m.type === 'api_calls' && Array.isArray(m.calls)) {
          calls = m.calls as Dict[];
        } else if (m.type === 'error') {
          const why = plainReason(m.message, 'The engine could not answer.');
          end(/context length/i.test(why) ? bad(why, 'context_length_exceeded') : new HttpError(503, why, 'engine_error'));
        } else if (m.type === 'done') {
          if (m.cancelled && !cut.hit && !gone()) end(new HttpError(503, 'The answer was interrupted because the model was changed or turned off in LocalMaxxer.', 'interrupted'));
          else end(null, isDict(m.stats) ? m.stats : {});
        }
      });
      leave.add(quit);
      const ok = this.deps.send({
        type: 'generate', id, model: ask.model.model, variant: ask.model.variant, context, turbo: true,
        messages: ask.messages, effort: ask.effort, max_tokens: ask.maxTokens, temp: ask.temp, top_p: ask.topP, top_k: ask.topK,
        // After earlier calls the model may write another one even when no tools are offered, and that would be an empty answer.
        no_tools: (!lines && ask.messages.some((m) => m.role === 'tool' || (m.tool_calls as unknown[] | undefined)?.length)) || undefined,
        api_tools: lines ? `${lines}\n` : undefined,
      });
      if (!ok) end(new HttpError(503, 'The engine is not running.', 'engine_stopped'));
    });
    if (gone()) return;
    say(cut.end());
    const made = Number(stats.tokens ?? 0);
    const long = !cut.hit && (stats.context_full === true || (ask.maxTokens !== undefined && made >= ask.maxTokens));
    // An answer that ran out of room can end inside a call. Half a command is worse than none, so leave it out.
    const toolCalls = long || cut.hit ? [] : calls.map((c) => {
      const schema = ask.tools.find((t) => t.name === c.name)?.schema;
      const props = schema?.properties;
      const args: Dict = {};
      for (const [k, v] of (Array.isArray(c.args) ? c.args : []) as [string, string][]) {
        Object.defineProperty(args, k, { value: typedArg(v, isDict(props) && Object.hasOwn(props, k) ? props[k] : undefined, schema), enumerable: true, configurable: true, writable: true });
      }
      return { id: `call_${crypto.randomBytes(12).toString('hex')}`, type: 'function', function: { name: String(c.name), arguments: JSON.stringify(args) } };
    });
    const finish = toolCalls.length ? 'tool_calls' : long ? 'length' : 'stop';
    const prompt = Number(stats.prompt_tokens ?? 0);
    const usage = { prompt_tokens: prompt, completion_tokens: made, total_tokens: prompt + made, prompt_tokens_details: { cached_tokens: Number(stats.prefilled_tokens ?? 0) } };
    if (!ask.stream) {
      const message: Dict = { role: 'assistant', content: text || (toolCalls.length ? null : '') };
      if (think) message.reasoning_content = think;
      if (toolCalls.length) message.tool_calls = toolCalls;
      this.json(r, 200, { ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage });
      return;
    }
    if (!begun) chunk({ role: 'assistant', content: '' });
    if (toolCalls.length) chunk({ tool_calls: toolCalls.map((c, index) => ({ index, ...c })) });
    chunk({}, finish);
    if (ask.usage) this.openStream(r).write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [], usage })}\n\n`);
    this.openStream(r).end('data: [DONE]\n\n');
  }
}
