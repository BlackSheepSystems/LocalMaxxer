export {};

type Phase = 'start' | 'load' | 'listen' | 'hear' | 'think' | 'act' | 'question' | 'done' | 'stopped' | 'error';

interface PcState {
  phase: Phase;
  call?: string;
  mic?: string;
  progress?: number;
}

interface Caption {
  text: string;
  kind: 'ai' | 'ask' | 'note' | 'status';
  up?: boolean;
}

interface PcBridge {
  state(): Promise<PcState | null>;
  on(cb: (s: PcState) => void): void;
  onCaption(cb: (c: Caption) => void): void;
  stop(): void;
  end(): void;
  newInstruction(): void;
  hit(on: boolean): void;
  drag(dx: number, dy: number): void;
  speech(): void;
  early(pcm: string, n: number): void;
  commit(n: number): void;
}

const bridge = (window as unknown as { pcx?: PcBridge }).pcx;
const params = new URLSearchParams(location.search);
const mode = params.has('glow') ? 'glow' : params.has('caption') ? 'caption' : 'orb';
document.body.classList.add(`mode-${mode}`);

const NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, ...kids: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  for (const k of kids) if (k !== null) e.append(k);
  return e;
}

function toBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const FRAME = 1024;
const RATE = 16000;
const PAUSE_SECS = 0.3;
const END_SECS = 0.75;

class Ear {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: ScriptProcessorNode | null = null;
  private pre: Float32Array[] = [];
  private chunks: Float32Array[] = [];
  private floor = 0.008;
  private talking = false;
  private quiet = 0;
  private spoken = 0;
  private voiced = 0;
  private sent = false;
  private starting = false;
  private live = false;
  level = 0;
  constructor(private onSpeech: (on: boolean) => void, private onPause: (pcm: Int16Array) => void, private onDone: () => void) {}

  async listen(deviceId?: string): Promise<void> {
    if (!this.live) this.clear();
    this.live = true;
    if (this.ctx || this.starting) return;
    this.starting = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(deviceId && deviceId !== 'default' ? { deviceId: { exact: deviceId } } : {}) } });
      this.stream = stream;
      stream.getAudioTracks()[0]?.addEventListener('ended', () => this.close());
      this.ctx = new AudioContext({ sampleRate: RATE });
      if (this.ctx.state === 'suspended') await this.ctx.resume();
      const src = this.ctx.createMediaStreamSource(stream);
      this.node = this.ctx.createScriptProcessor(FRAME, 1, 1);
      this.node.onaudioprocess = (e) => this.take(new Float32Array(e.inputBuffer.getChannelData(0)));
      src.connect(this.node);
      this.node.connect(this.ctx.destination);
    } finally {
      this.starting = false;
    }
  }

  private take(d: Float32Array): void {
    if (!this.live) return;
    let s = 0;
    for (let i = 0; i < d.length; i++) s += d[i] * d[i];
    const rms = Math.sqrt(s / d.length);
    this.level = rms;
    const secs = FRAME / RATE;
    const loud = Math.max(0.018, this.floor * 3.2);
    if (!this.talking) {
      this.pre.push(d);
      if (this.pre.length > 8) this.pre.shift();
      if (rms > loud) {
        this.talking = true;
        this.chunks = [...this.pre];
        this.pre = [];
        this.quiet = 0;
        this.spoken = 0;
        this.voiced = secs;
        this.sent = false;
        this.onSpeech(true);
      } else {
        this.floor = this.floor * 0.985 + Math.min(rms, 0.05) * 0.015;
      }
      return;
    }
    this.chunks.push(d);
    this.spoken += secs;
    if (rms < loud * 0.8) {
      this.quiet += secs;
    } else {
      this.quiet = 0;
      this.voiced += secs;
      this.sent = false;
    }
    const enough = this.voiced > 0.18;
    const over = this.quiet >= END_SECS || this.spoken > 30;
    if (enough && !this.sent && (over || this.quiet >= PAUSE_SECS)) {
      this.sent = true;
      this.onPause(this.audio());
    }
    if (over) {
      this.clear();
      if (enough) {
        this.live = false;
        this.onDone();
      }
    }
  }

  private audio(): Int16Array {
    const out = new Int16Array(this.chunks.reduce((a, c) => a + c.length, 0));
    let o = 0;
    for (const c of this.chunks) for (let i = 0; i < c.length; i++) out[o++] = Math.max(-32768, Math.min(32767, Math.round(c[i] * 32767)));
    return out;
  }

  private clear(): void {
    this.chunks = [];
    this.pre = [];
    this.quiet = 0;
    if (this.talking) {
      this.talking = false;
      this.onSpeech(false);
    }
  }

  rest(): void {
    this.live = false;
    this.level = 0;
    this.clear();
  }

  close(): void {
    this.rest();
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close();
    this.node = null;
    this.stream = null;
    this.ctx = null;
  }
}
function bigArrow(size: number): SVGSVGElement {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  const p = document.createElementNS(NS, 'path');
  for (const [k, v] of Object.entries({ d: 'M18.26 5.74L12.95 18.26L11.52 12.48L5.74 13.9Z', fill: '#141413', stroke: '#141413', 'stroke-width': '1.3', 'stroke-linejoin': 'round', class: 'pcm-arrow' })) p.setAttribute(k, v);
  s.append(p);
  return s;
}

function micSvg(): SVGSVGElement {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '18');
  s.setAttribute('height', '18');
  for (const d of ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3']) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.9');
    p.setAttribute('stroke-linecap', 'round');
    s.append(p);
  }
  return s;
}

function runOrb(b: PcBridge, voice: boolean): void {
  const ring = el('div', 'orb-ring');
  const prog = el('div', 'orb-prog');
  const orb = el('div', 'orb', prog, ring, el('div', 'orb-mark', bigArrow(32)));
  const micBtn = el('button', 'orb-btn orb-mic', micSvg());
  micBtn.type = 'button';
  micBtn.append(el('span', 'otip otip-left', 'New instruction'));
  micBtn.setAttribute('aria-label', 'New instruction');
  const stopBtn = el('button', 'orb-btn orb-stop', el('span', 'orb-stop-sq'));
  stopBtn.type = 'button';
  const stopTip = voice ? 'Stop and offload the model' : 'Stop';
  stopBtn.append(el('span', 'otip otip-right', stopTip));
  stopBtn.setAttribute('aria-label', stopTip);
  const wrap = voice ? el('div', 'orb-wrap', micBtn, orb, stopBtn) : el('div', 'orb-wrap solo', orb, stopBtn);
  document.body.append(wrap);
  let inside = false;
  const hit = (on: boolean) => {
    if (inside === on) return;
    inside = on;
    b.hit(on);
  };
  wrap.addEventListener('mouseenter', () => hit(true));
  wrap.addEventListener('mouseleave', () => {
    if (!drag) hit(false);
  });
  let state: PcState | null = null;
  let talking = false;
  let part = 0;
  const ear = new Ear(
    (on) => {
      talking = on;
      if (on) b.speech();
      paint();
    },
    (pcm) => b.early(toBase64(pcm), ++part),
    () => b.commit(part),
  );
  const listening = () => voice && !!state && (state.phase === 'listen' || state.phase === 'question');
  const paint = () => {
    wrap.dataset.state = !state || state.phase === 'load' ? 'load' : state.phase === 'error' || state.phase === 'stopped' ? 'error' : state.phase === 'done' ? 'done' : talking ? 'talk' : state.phase === 'question' ? 'ask' : state.phase === 'listen' ? 'listen' : 'work';
    prog.style.setProperty('--p', String(Math.max(0, Math.min(1, state?.progress ?? 0))));
  };
  micBtn.addEventListener('click', () => b.newInstruction());
  stopBtn.addEventListener('click', () => {
    if (!voice) {
      b.stop();
      return;
    }
    ear.close();
    b.end();
  });
  let drag: { x: number; y: number; moved: number } | null = null;
  orb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    orb.setPointerCapture(e.pointerId);
    drag = { x: e.screenX, y: e.screenY, moved: 0 };
  });
  orb.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.screenX - drag.x;
    const dy = e.screenY - drag.y;
    if (!dx && !dy) return;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = e.screenX;
    drag.y = e.screenY;
    if (drag.moved > 3) {
      wrap.classList.add('dragging');
      b.drag(dx, dy);
    }
  });
  const endDrag = (click: boolean) => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    wrap.classList.remove('dragging');
    if (!wrap.matches(':hover')) hit(false);
    if (voice && click && moved <= 3) b.newInstruction();
  };
  orb.addEventListener('pointerup', () => endDrag(true));
  orb.addEventListener('pointercancel', () => endDrag(false));
  const tick = () => {
    ring.style.setProperty('--lvl', Math.min(1, ear.level * 14).toFixed(3));
    requestAnimationFrame(tick);
  };
  if (voice) requestAnimationFrame(tick);
  const render = (s: PcState) => {
    state = s;
    if (listening()) {
      void ear.listen(s.mic).catch(() => {
        wrap.dataset.state = 'error';
      });
    } else ear.rest();
    paint();
  };
  b.on(render);
  void b.state().then((s) => {
    if (s) render(s);
  });
}
function runCaption(b: PcBridge): void {
  const text = el('div', 'cap-text');
  const box = el('div', 'cap', text);
  document.body.append(box);
  let typing: number | undefined;
  let hide: number | undefined;
  b.onCaption((c) => {
    window.clearInterval(typing);
    window.clearTimeout(hide);
    if (c.kind === 'status') {
      box.dataset.kind = c.kind;
      box.classList.remove('out');
      box.classList.add('in');
      text.textContent = c.text;
      document.body.classList.toggle('up', !!c.up);
      return;
    }
    box.dataset.kind = c.kind;
    document.body.classList.toggle('up', !!c.up);
    box.classList.remove('out');
    box.classList.add('in');
    text.textContent = '';
    const chars = Array.from(c.text);
    let i = 0;
    typing = window.setInterval(() => {
      i = Math.min(chars.length, i + 2);
      text.textContent = chars.slice(0, i).join('');
      if (i >= chars.length) {
        window.clearInterval(typing);
        const hold = c.kind === 'ask' ? 20000 : c.kind === 'note' ? 1800 : Math.min(8000, 2600 + chars.length * 55);
        hide = window.setTimeout(() => {
          box.classList.remove('in');
          box.classList.add('out');
        }, hold);
      }
    }, 28);
  });
}

if (bridge && mode === 'orb') runOrb(bridge, params.get('orb') === 'voice');
else if (bridge && mode === 'caption') runCaption(bridge);
