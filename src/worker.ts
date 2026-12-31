import type { OrcaWorkerApi } from 'orca/worker';
import { configureSettings, getSettings, reloadSettings } from './core/config';
import { WorkbuddyApiProvider } from './core/apiProvider';
import { CredentialManager } from './core/credentials';
import { LocalTraceProvider } from './core/localTraceProvider';
import { SafeLogger } from './core/logger';
import { RewardsService } from './core/rewardsService';
import { openWorkbuddyPanel, type PanelOpenResult } from './core/panelOpener';
import { fromSecrets, fromStorage, strictJson, type Disposable } from './core/runtime';
import { renderStatusBar } from './core/statusBar';
import { UsageService } from './core/usageService';
import { VscodeLogProvider } from './core/vscodeLogProvider';
import type { UsageSnapshot } from './core/types';
import type { CredentialsInput, PanelState } from './protocol';

const STATUS_ID = 'workbuddy-usage-status';

let cleanup: (() => void) | undefined;
let panelOpenerOverride: (() => Promise<PanelOpenResult>) | undefined;

/** 测试注入点：替换真正调用 Orca CLI 的打开面板动作。 */
export function setPanelOpenerForTests(opener: (() => Promise<PanelOpenResult>) | undefined): void {
  panelOpenerOverride = opener;
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  configureSettings(() => orca.settings.get());
  const settings = await reloadSettings();
  const logger = new SafeLogger((line) => orca.log(line));
  const storage = fromStorage(orca.storage);

  const credentials = new CredentialManager(fromSecrets(orca.secrets), logger);
  const local = new LocalTraceProvider(storage, logger);
  const vscodeLogs = new VscodeLogProvider(logger);
  const api = new WorkbuddyApiProvider(credentials, logger);
  const service = new UsageService(local, vscodeLogs, api, storage, logger);
  const rewards = await RewardsService.create(api, storage, logger, (text) => {
    if (getSettings().rewardNotifyOnClaim) {
      void orca.host.call('notifications.show', { title: 'WorkBuddy 每日福利', body: text }).catch(
        (err) => logger.warn(`通知发送失败：${err instanceof Error ? err.message : String(err)}`)
      );
    }
  });

  let configTimer: NodeJS.Timeout | undefined;

  /** Bound the payload posted to panels (256 KiB ceiling) and keep the UI compact. */
  function trim(snapshot: UsageSnapshot | null): UsageSnapshot | null {
    if (!snapshot) {
      return null;
    }
    const trimmed: UsageSnapshot = {
      ...snapshot,
      today: { ...snapshot.today, byModel: snapshot.today.byModel.slice(0, 20) },
      byDay: snapshot.byDay.slice(-30),
      byModel: snapshot.byModel.slice(0, 10),
      recent: snapshot.recent.slice(0, 30)
    };
    if (snapshot.credits) {
      trimmed.credits = { ...snapshot.credits, packages: snapshot.credits.packages.slice(0, 30) };
    }
    return trimmed;
  }

  function diagnosticsText(hasStored: boolean): string {
    const current = getSettings();
    const snap = service.getSnapshot();
    return logger.sanitize(JSON.stringify({
      generatedAt: new Date().toISOString(),
      runtime: 'orca',
      settings: {
        mode: current.mode,
        credentialSource: current.credentialSource,
        scanDays: current.scanDays,
        traceDir: current.traceDir,
        projectsDir: current.projectsDir,
        scanVscodeLogs: current.scanVscodeLogs,
        vscodeLogDir: current.vscodeLogDir,
        refreshIntervalSeconds: current.refreshIntervalSeconds
      },
      health: snap?.health,
      totals: snap?.totals,
      hasStoredCredentials: hasStored
    }, null, 2));
  }

  async function buildState(): Promise<PanelState> {
    const current = getSettings();
    const hasStored = await credentials.hasStoredCredentials();
    return strictJson({
      loaded: true,
      snapshot: trim(service.getSnapshot() ?? null),
      rewards: rewards.getSnapshot(),
      credentialStored: hasStored,
      diagnostics: diagnosticsText(hasStored),
      officialUsageUrl: current.officialUsageUrl,
      mode: current.mode,
      credentialSource: current.credentialSource,
      scanDays: current.scanDays
    });
  }

  function updateStatusBar(): void {
    const state = renderStatusBar(
      service.getSnapshot(),
      rewards.getSnapshot(),
      getSettings(),
      Date.now(),
      service.getRefreshInfo()
    );
    void orca.host.call('statusBar.update', strictJson({
      id: STATUS_ID,
      text: state.text,
      tooltip: state.tooltip,
      tone: state.tone,
      visible: state.visible
    })).catch((err) => logger.warn(`状态栏更新失败：${err instanceof Error ? err.message : String(err)}`));
  }

  function broadcast(): void {
    updateStatusBar();
    void buildState().then((state) => orca.panels.post('usage.changed', state));
  }

  async function openUsagePanel(): Promise<PanelOpenResult> {
    const opener = panelOpenerOverride ?? (() => openWorkbuddyPanel());
    let result: PanelOpenResult;
    try {
      result = await opener();
    } catch (err) {
      result = {
        opened: false,
        message: `打开用量面板失败；可手动点击右侧栏 WorkBuddy 图标（${logger.sanitize(err instanceof Error ? err.message : String(err))}）`
      };
    }
    if (result.opened) {
      logger.info(`已打开 WorkBuddy 用量面板：${result.message}`);
    } else {
      logger.warn(`打开 WorkBuddy 用量面板失败：${result.message}`);
      void orca.host.call('notifications.show', {
        title: 'WorkBuddy Usage',
        body: result.message
      }).catch((err) => logger.warn(`通知发送失败：${err instanceof Error ? err.message : String(err)}`));
    }
    return result;
  }

  // Panel requests.
  orca.panels.handle('usage.get', () => buildState());
  orca.panels.handle('usage.refresh', async () => {
    await service.refresh('manual');
    return buildState();
  });
  orca.panels.handle('usage.clearCache', async () => {
    await service.clearCache();
    return buildState();
  });
  orca.panels.handle('usage.setCredentials', async (input: CredentialsInput) => {
    const uid = (input?.uid ?? '').trim();
    const accessToken = (input?.accessToken ?? '').trim();
    const refreshToken = (input?.refreshToken ?? '').trim();
    if (!uid || !accessToken) {
      throw new Error('uid 与 accessToken 均不能为空');
    }
    await credentials.store(uid, accessToken, refreshToken || undefined);
    orca.log('INFO  凭据已保存到 Orca 加密存储');
    await service.refresh('manual');
    return buildState();
  });
  orca.panels.handle('usage.clearCredentials', async () => {
    await credentials.clear();
    orca.log('INFO  已清除保存的凭据');
    await service.refresh('manual');
    return buildState();
  });
  orca.panels.handle('usage.runRewardsNow', async () => {
    await rewards.runNow(true);
    return buildState();
  });
  orca.panels.handle('usage.showDiagnostics', async () => {
    const hasStored = await credentials.hasStoredCredentials();
    return { diagnostics: diagnosticsText(hasStored) };
  });

  // Command palette entries.
  const register = (id: string, handler: () => Promise<string>): Disposable =>
    orca.commands.register(id, async () => {
      try {
        return await handler();
      } catch (err) {
        const message = logger.sanitize(err instanceof Error ? err.message : String(err));
        logger.error(`命令 ${id} 执行失败`, err);
        return `WorkBuddy Usage：操作失败（${message}）`;
      }
    });

  register('workbuddyUsage.statusClicked', async () => {
    const result = await openUsagePanel();
    return `WorkBuddy Usage：${result.message}`;
  });
  register('workbuddyUsage.refresh', async () => {
    await service.refresh('manual');
    return 'WorkBuddy Usage：已刷新';
  });
  register('workbuddyUsage.clearCache', async () => {
    await service.clearCache();
    return 'WorkBuddy Usage：缓存已清除并重新采集';
  });
  register('workbuddyUsage.clearCredentials', async () => {
    await credentials.clear();
    await service.refresh('manual');
    return 'WorkBuddy Usage：凭据已清除';
  });
  register('workbuddyUsage.runRewardsNow', async () => {
    const snap = await rewards.runNow(true);
    return `WorkBuddy 每日福利已执行：签到=${snap.checkin.lastAction}，旅行=${snap.travel.lastAction}`;
  });
  register('workbuddyUsage.rewardsStatus', async () => {
    const snap = rewards.getSnapshot();
    const text = `签到：${snap.checkin.lastAction} · ${snap.checkin.message}\n旅行：${snap.travel.lastAction} · ${snap.travel.message}`;
    await orca.host.call('notifications.show', { title: 'WorkBuddy 每日福利状态', body: text });
    return text;
  });
  register('workbuddyUsage.showDiagnostics', async () => {
    const hasStored = await credentials.hasStoredCredentials();
    const text = diagnosticsText(hasStored);
    logger.info(`脱敏诊断信息\n${text}`);
    return 'WorkBuddy Usage：脱敏诊断信息已写入插件日志';
  });

  const subs: Disposable[] = [
    service.onDidUpdate(() => broadcast()),
    service.onDidStartRefresh(() => updateStatusBar()),
    // 成功/失败/超时结束后都重绘状态栏，确保 tooltip 从“刷新中…”恢复为真实的下次刷新时间。
    service.onDidFinishRefresh(() => updateStatusBar()),
    rewards.onDidUpdate(() => broadcast()),
    orca.settings.onDidChange(() => {
      void reloadSettings().then(() => broadcast());
      if (configTimer) {
        clearTimeout(configTimer);
      }
      configTimer = setTimeout(() => {
        configTimer = undefined;
        void service.refresh('manual');
      }, 800);
    })
  ];

  cleanup = () => {
    if (configTimer) {
      clearTimeout(configTimer);
    }
    subs.forEach((s) => s.dispose());
    service.dispose();
    rewards.dispose();
    logger.dispose();
    cleanup = undefined;
  };

  logger.info(`WorkBuddy Usage Orca worker 已启动（mode=${settings.mode}，credentialSource=${settings.credentialSource}）`);
  await service.start();
  rewards.start();
  updateStatusBar();
  // 激活时优先展示 storage 中的缓存快照：仅在无缓存（首次加载）或自动刷新已到期时才后台采集，
  // 避免点击状态栏/打开面板触发 worker 激活时每次强制 manual 刷新。
  if (service.shouldRefreshOnStart()) {
    void service.refresh('auto').catch((err) => logger.error('启动后台刷新异常', err));
  }
}

export function deactivate(): void {
  cleanup?.();
}
