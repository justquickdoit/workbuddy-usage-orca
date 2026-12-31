import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

/** Orca 的运行时 RPC `plugins.open` 通过 CLI 暴露为 `orca plugin open`，这里固定本插件的 key 与面板 id。 */
export const WORKBUDDY_PLUGIN_KEY = 'local.workbuddy-usage';
export const WORKBUDDY_PANEL_ID = 'workbuddy-usage';
export const OPEN_PANEL_TIMEOUT_MS = 5000;

export interface PanelOpenResult {
  opened: boolean;
  message: string;
}

export interface PanelCommandOutput {
  stdout: string;
  stderr: string;
}

export type PanelCommandRunner = (
  file: string,
  args: string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv; windowsHide: boolean }
) => Promise<PanelCommandOutput>;

export interface OpenWorkbuddyPanelDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  argv0?: string;
  resourcesPath?: string;
  exists?: (file: string) => boolean;
  run?: PanelCommandRunner;
  timeoutMs?: number;
}

const PANEL_ARGS = ['plugin', 'open', WORKBUDDY_PLUGIN_KEY, '--panel', WORKBUDDY_PANEL_ID, '--json'];
const MANUAL_HINT = '可手动点击右侧栏 WorkBuddy 图标';

function cliBinaryName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'orca.exe' : 'orca';
}

function executableCandidates(executable: string | undefined, platform: NodeJS.Platform): string[] {
  if (!executable) {
    return [];
  }
  const dir = path.dirname(executable);
  if (platform === 'darwin') {
    return [
      path.resolve(dir, '..', 'Resources', 'bin', 'orca'),
      path.join(dir, 'resources', 'bin', 'orca'),
      path.join(dir, 'bin', 'orca')
    ];
  }
  const name = cliBinaryName(platform);
  return [
    path.join(dir, 'resources', 'bin', name),
    path.join(dir, 'bin', name)
  ];
}

function envPathValue(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return env.PATH || env.Path || env.path || '';
  }
  return env.PATH || '';
}

function findInPath(dirs: string, platform: NodeJS.Platform, exists: (file: string) => boolean): string | undefined {
  const separator = platform === 'win32' ? ';' : ':';
  const name = cliBinaryName(platform);
  for (const raw of dirs.split(separator)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) {
      continue;
    }
    const candidate = path.join(dir, name);
    if (exists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * 解析 Orca CLI 可执行文件：
 * 1. `ORCA_CLI_COMMAND`（Orca 注入的 CLI 路径，且必须是实际存在的文件）；
 * 2. Electron `process.resourcesPath` / `process.execPath` 旁的 `resources/bin/orca[.exe]`；
 * 3. PATH 中直接存在的 `orca.exe` / `orca`（不通过 shell，避免 .cmd 注入与转义问题）。
 */
export function resolveOrcaCli(deps: OpenWorkbuddyPanelDeps = {}): string | undefined {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? ((file: string) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  });

  const explicit = env.ORCA_CLI_COMMAND?.trim().replace(/^"(.*)"$/, '$1');
  if (explicit && exists(explicit)) {
    return explicit;
  }

  const name = cliBinaryName(platform);
  const candidates: string[] = [];
  const resourcesPath = deps.resourcesPath ?? (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'bin', name));
  }
  const execPath = deps.execPath ?? process.execPath;
  candidates.push(...executableCandidates(execPath, platform));
  if (deps.argv0 && deps.argv0 !== execPath) {
    candidates.push(...executableCandidates(deps.argv0, platform));
  }
  for (const candidate of candidates) {
    if (exists(candidate)) {
      return candidate;
    }
  }
  return findInPath(envPathValue(env, platform), platform, exists);
}

function runCommand(
  file: string,
  args: string[],
  options: { timeoutMs: number; env: NodeJS.ProcessEnv; windowsHide: boolean }
): Promise<PanelCommandOutput> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      timeout: options.timeoutMs,
      windowsHide: options.windowsHide,
      env: options.env,
      encoding: 'utf8',
      maxBuffer: 512 * 1024
    }, (error, stdout, stderr) => {
      const output: PanelCommandOutput = {
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? '')
      };
      if (error) {
        reject(Object.assign(error, output));
        return;
      }
      resolve(output);
    });
  });
}

interface CliFailure {
  code?: string;
  message?: string;
}

function parseCliFailure(text: string): CliFailure | undefined {
  const trimmed = text.trim();
  if (!trimmed) {
    return undefined;
  }
  const starts = [0, trimmed.indexOf('{'), trimmed.lastIndexOf('{')].filter((at, index, all) => at >= 0 && all.indexOf(at) === index);
  for (const start of starts) {
    try {
      const parsed = JSON.parse(trimmed.slice(start)) as { ok?: unknown; error?: unknown };
      if (!parsed || typeof parsed !== 'object') {
        continue;
      }
      if (parsed.ok === true) {
        return undefined;
      }
      const error = parsed.error;
      if (error && typeof error === 'object') {
        const record = error as { code?: unknown; message?: unknown };
        return {
          code: typeof record.code === 'string' ? record.code : undefined,
          message: typeof record.message === 'string' ? record.message : undefined
        };
      }
      if (parsed.ok === false) {
        return {};
      }
    } catch {
      // Keep trying the next JSON start; a plain-text line is handled by the caller.
    }
  }
  return undefined;
}

function clipDetail(value: string, max = 160): string {
  const oneLine = value.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

function formatCliFailure(failure: CliFailure): string {
  const code = failure.code;
  const detail = failure.message ? clipDetail(failure.message) : '';
  if (code === 'no_workspace' || /no workspace/i.test(detail)) {
    return `当前没有可显示用量面板的工作区（no_workspace）；请先打开工作区或${MANUAL_HINT}`;
  }
  if (code === 'panel_unavailable') {
    return `Orca 尚未列出 WorkBuddy 用量面板（panel_unavailable）；请确认插件已启用，或${MANUAL_HINT}`;
  }
  if (detail) {
    return `打开用量面板失败（${code ? `${code}: ` : ''}${detail}）；${MANUAL_HINT}`;
  }
  if (code) {
    return `打开用量面板失败（${code}）；${MANUAL_HINT}`;
  }
  return `打开用量面板失败；${MANUAL_HINT}`;
}

/**
 * 通过 `orca plugin open local.workbuddy-usage --panel workbuddy-usage --json` 打开/聚焦右侧栏面板。
 * 该命令走 Orca 桌面端运行时 RPC `plugins.open`，不新增任何 host 权限；失败时返回可读消息而不抛出。
 */
export async function openWorkbuddyPanel(deps: OpenWorkbuddyPanelDeps = {}): Promise<PanelOpenResult> {
  const env = deps.env ?? process.env;
  const timeoutMs = deps.timeoutMs ?? OPEN_PANEL_TIMEOUT_MS;
  const cli = resolveOrcaCli(deps);
  if (!cli) {
    return { opened: false, message: `未找到 Orca CLI，无法自动打开用量面板；${MANUAL_HINT}` };
  }

  const runner = deps.run ?? runCommand;
  try {
    const output = await runner(cli, PANEL_ARGS, { timeoutMs, env, windowsHide: true });
    const fromStdout = parseCliFailure(output.stdout);
    const fromStderr = parseCliFailure(output.stderr);
    const failure = fromStdout ?? fromStderr;
    if (failure) {
      return { opened: false, message: formatCliFailure(failure) };
    }
    return { opened: true, message: '已打开 WorkBuddy 用量面板' };
  } catch (err) {
    const failure = err as {
      code?: string | number | null;
      killed?: boolean;
      signal?: string | null;
      message?: string;
      stdout?: string;
      stderr?: string;
    };
    if (failure?.killed || failure?.signal === 'SIGTERM' || failure?.code === 'ETIMEDOUT') {
      return { opened: false, message: `打开用量面板超时（${Math.round(timeoutMs / 100) / 10}s）；${MANUAL_HINT}` };
    }
    const cliFailure = parseCliFailure([failure?.stderr, failure?.stdout].filter(Boolean).join('\n'));
    if (cliFailure && (cliFailure.code || cliFailure.message)) {
      return { opened: false, message: formatCliFailure(cliFailure) };
    }
    if (failure?.code === 'ENOENT') {
      return { opened: false, message: `未找到 Orca CLI（${cli}），无法自动打开用量面板；${MANUAL_HINT}` };
    }
    const raw = clipDetail(failure?.message ?? failure?.stderr ?? failure?.stdout ?? '');
    return {
      opened: false,
      message: raw ? `打开用量面板失败（${raw}）；${MANUAL_HINT}` : `打开用量面板失败；${MANUAL_HINT}`
    };
  }
}
