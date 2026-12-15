const SECURE = new Set(['chats', 'jobs', 'lastFolder', 'tasksCleared']);
let vault: Record<string, unknown> | null = null;
let flushTimer: number | undefined;

function flush(): void {
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => {
    if (vault) void window.lmx.vaultSave(JSON.parse(JSON.stringify(vault)));
  }, 400);
}

export function load<T>(key: string, fallback: T): T {
  if (vault && SECURE.has(key)) return key in vault ? (vault[key] as T) : fallback;
  try {
    const raw = localStorage.getItem(`lmx.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  if (vault && SECURE.has(key)) {
    vault[key] = value;
    flush();
    return;
  }
  try {
    localStorage.setItem(`lmx.${key}`, JSON.stringify(value));
  } catch {
  }
}

export function remove(key: string): void {
  if (vault && SECURE.has(key)) {
    delete vault[key];
    flush();
    return;
  }
  try {
    localStorage.removeItem(`lmx.${key}`);
  } catch {
  }
}

export function secureData(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SECURE) {
    const v = load<unknown>(k, undefined);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function useVault(data: Record<string, unknown>): void {
  vault = { ...data };
  for (const k of SECURE) {
    try {
      localStorage.removeItem(`lmx.${k}`);
    } catch {
    }
  }
}

export function leaveVault(data: Record<string, unknown>): void {
  vault = null;
  for (const [k, v] of Object.entries(data)) save(k, v);
}

export function vaultOn(): boolean {
  return vault !== null;
}

export function flushNow(): void {
  window.clearTimeout(flushTimer);
  if (vault) void window.lmx.vaultSave(JSON.parse(JSON.stringify(vault)));
}

export function plainSnapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('lmx.') || SECURE.has(k.slice(4))) continue;
    const v = localStorage.getItem(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

export function restorePlain(map: Record<string, string>): void {
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === 'string' && k.startsWith('lmx.') && !SECURE.has(k.slice(4))) localStorage.setItem(k, v);
  }
}