import * as os from 'os';
import * as path from 'path';
import type { ExtensionSettings } from './types';

type SettingsReader = () => Promise<Record<string, unknown>>;
let readRaw: SettingsReader = async () => ({});
let cache: Record<string, unknown> = {};

/** Orca settings get their defaults from orca-plugin.json; this caches them for sync callers. */
export function configureSettings(reader: SettingsReader): void {
  readRaw = reader;
}

export async function reloadSettings(): Promise<ExtensionSettings> {
  cache = await readRaw();
  return getSettings();
}

/** Expand ~ to the home directory; relative paths resolve against the current working directory. */
export function resolveUserPath(input: string): string {
  const raw = (input || '').trim();
  if (!raw) {
    return '';
  }
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(os.homedir(), raw.slice(2));
  }
  if (path.isAbsolute(raw)) {
    return raw;
  }
  return path.resolve(raw);
}

function get<K extends keyof ExtensionSettings>(key: K, fallback: ExtensionSettings[K]): ExtensionSettings[K] {
  const value = cache[`workbuddyUsage.${key}`];
  return (value === undefined || value === null ? fallback : value) as ExtensionSettings[K];
}

function str(key: keyof ExtensionSettings, fallback = ''): string {
  const value = get(key, fallback as never);
  return typeof value === 'string' ? value : fallback;
}

function bool(key: keyof ExtensionSettings, fallback = false): boolean {
  const value = get(key, fallback as never);
  return typeof value === 'boolean' ? value : fallback;
}

function num(key: keyof ExtensionSettings, fallback: number): number {
  const value = get(key, fallback as never);
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function getSettings(): ExtensionSettings {
  const home = resolveUserPath(str('homeDir')) || path.join(os.homedir(), '.workbuddy');
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const defaultAuth = path.join(localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  const defaultVscodeLogs = path.join(localAppData, 'CodeBuddyExtension', 'Logs', 'VSCode');

  return {
    mode: str('mode', 'hybrid') as ExtensionSettings['mode'],
    autoRefresh: bool('autoRefresh', true),
    refreshIntervalSeconds: Math.max(10, num('refreshIntervalSeconds', 120)),
    credentialSource: str('credentialSource', 'localSnapshot') as ExtensionSettings['credentialSource'],
    homeDir: home,
    traceDir: resolveUserPath(str('traceDir')) || path.join(home, 'traces'),
    projectsDir: resolveUserPath(str('projectsDir')) || path.join(home, 'projects'),
    cliProjectsDir: resolveUserPath(str('cliProjectsDir')) || path.join(os.homedir(), '.codebuddy', 'projects'),
    scanCliProjects: bool('scanCliProjects', true),
    vscodeLogDir: resolveUserPath(str('vscodeLogDir')) || defaultVscodeLogs,
    scanVscodeLogs: bool('scanVscodeLogs', true),
    authDir: resolveUserPath(str('authDir')) || defaultAuth,
    scanProjects: bool('scanProjects', true),
    scanDays: Math.max(0, num('scanDays', 30)),
    statusBarEnabled: bool('statusBarEnabled', true),
    statusBarFormat: str('statusBarFormat', 'creditsAndTokens') as ExtensionSettings['statusBarFormat'],
    warnCreditsBelow: Math.max(0, num('warnCreditsBelow', 200)),
    warnUsagePercent: num('warnUsagePercent', 80),
    maxRecentRows: Math.max(1, num('maxRecentRows', 30)),
    requestTimeoutMs: Math.max(1000, num('requestTimeoutMs', 10000)),
    apiRemainingPath: str('apiRemainingPath').trim(),
    apiTotalPath: str('apiTotalPath').trim(),
    apiUsedPath: str('apiUsedPath').trim(),
    officialUsageUrl: str('officialUsageUrl', 'https://www.codebuddy.cn/profile/usage'),
    autoCheckin: bool('autoCheckin', true),
    checkinHour: Math.max(0, Math.min(23, num('checkinHour', 9))),
    autoTravel: bool('autoTravel', true),
    rewardCheckIntervalMinutes: Math.max(5, num('rewardCheckIntervalMinutes', 30)),
    travelLocationId: Math.max(1, num('travelLocationId', 1)),
    rewardNotifyOnClaim: bool('rewardNotifyOnClaim', false)
  };
}
