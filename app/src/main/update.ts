import { app } from 'electron';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawn } from 'node:child_process';

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  notes: string;
  asset: { name: string; url: string; size: number } | null;
  configured: boolean;
  installable: boolean;
  error?: string;
}

const SETUP = 'LocalMaxxer-Win64-Setup.exe';

const ASSET: Record<string, string> = { win32: 'LocalMaxxer-windows-x64.zip', darwin: `LocalMaxxer-macos-${process.arch}.zip`, linux: `LocalMaxxer-linux-${process.arch}.tar.gz` };

function pkg(): { version: string; updateRepo?: string } {
  try {
    return JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
  } catch {
    return { version: app.getVersion() };
  }
}

function newer(a: string, b: string): boolean {
  const p = (v: string) => v.replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

function installRoot(): string | null {
  if (!app.isPackaged) return null;
  return path.dirname(process.execPath);
}

function viaSetup(): boolean {
  const root = installRoot();
  return process.platform === 'win32' && !!root && fs.existsSync(path.join(root, 'unins000.exe'));
}

export async function checkUpdate(): Promise<UpdateInfo> {
  const p = pkg();
  const current = p.version;
  const repo = p.updateRepo ?? '';
  const base: UpdateInfo = { current, latest: null, newer: false, notes: '', asset: null, configured: /^[\w.-]+\/[\w.-]+$/.test(repo) && !repo.startsWith('OWNER/'), installable: !!installRoot() && process.platform === 'win32' };
  if (!base.configured) return { ...base, error: 'The update source is not set up yet.' };
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'LocalMaxxer-updater' } });
    if (res.status === 404) return { ...base, error: 'No releases published yet.' };
    if (!res.ok) return { ...base, error: `GitHub answered ${res.status}.` };
    const j = (await res.json()) as { tag_name: string; body?: string; assets?: { name: string; browser_download_url: string; size: number }[] };
    const want = viaSetup() ? SETUP : ASSET[process.platform];
    const a = j.assets?.find((x) => x.name === want) ?? null;
    return { ...base, latest: j.tag_name.replace(/^v/i, ''), newer: newer(j.tag_name, current), notes: (j.body ?? '').slice(0, 2000), asset: a ? { name: a.name, url: a.browser_download_url, size: a.size } : null };
  } catch (e) {
    return { ...base, error: `Could not reach GitHub: ${(e as Error).message}` };
  }
}

export async function installUpdate(info: UpdateInfo, progress: (done: number, total: number) => void): Promise<string | null> {
  const root = installRoot();
  if (!root || process.platform !== 'win32') return 'Updates install automatically only on installed Windows copies. Run the install command again to update.';
  if (!info.asset || !info.newer) return 'Nothing to install.';
  const host = new URL(info.asset.url).hostname;
  if (host !== 'github.com' && !host.endsWith('.githubusercontent.com')) return 'The update did not come from GitHub.';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-update-'));
  const zip = path.join(dir, info.asset.name);
  const res = await fetch(info.asset.url, { headers: { 'User-Agent': 'LocalMaxxer-updater' } });
  if (!res.ok || !res.body) return `Download failed (${res.status}).`;
  const out = fs.createWriteStream(zip);
  let done = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    done += value.length;
    out.write(Buffer.from(value));
    progress(done, info.asset.size);
  }
  await new Promise<void>((r) => out.end(r));
  if (info.asset.size && done !== info.asset.size) return 'The download was incomplete.';
  if (info.asset.name === SETUP) {
    const setup = spawn(zip, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/CLOSEAPPLICATIONS', '/UPDATE=1', `/DIR=${root}`], { detached: true, stdio: 'ignore' });
    setup.unref();
    setTimeout(() => app.quit(), 400);
    return null;
  }
  const script = path.join(dir, 'apply.ps1');
  fs.writeFileSync(script, [
    'param([int]$ParentPid, [string]$Zip, [string]$Root, [string]$Exe)',
    'while (Get-Process -Id $ParentPid -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 300 }',
    '$stage = Join-Path (Split-Path $Zip) "stage"',
    'Expand-Archive -LiteralPath $Zip -DestinationPath $stage -Force',
    '$src = Join-Path $stage "LocalMaxxer"',
    'if (-not (Test-Path $src)) { $src = $stage }',
    'robocopy $src $Root /MIR /XD models /XF unins000.exe unins000.dat /R:3 /W:1 /NFL /NDL /NJH /NJS | Out-Null',
    'Start-Process -FilePath $Exe',
  ].join('\r\n'));
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', script, String(process.pid), zip, root, process.execPath], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  setTimeout(() => app.quit(), 400);
  return null;
}
