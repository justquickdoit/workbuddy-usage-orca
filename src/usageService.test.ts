// 先加载插件入口，让 Orca 测试加载器放行入口依赖树里的 Node 内建模块（config 使用 os/path）。
import './worker';
import { assert, test } from 'orca/testing';
import { configureSettings, getSettings, reloadSettings } from './core/config';
import { renderStatusBar } from './core/statusBar';
import { UsageService } from './core/usageService';

interface CollectResult {
  records: unknown[];
  health: { key: string; ok: boolean; message: string; checkedAt: number };
}

type Collect = () => Promise<CollectResult>;

function emptyCollect(): Promise<CollectResult> {
  return Promise.resolve({
    records: [],
    health: { key: 'local', ok: true, message: 'ok', checkedAt: Date.now() }
  });
}

async function createService(options: { autoRefresh?: boolean; refreshTimeoutMs?: number } = {}) {
  configureSettings(async () => ({
    'workbuddyUsage.mode': 'local',
    'workbuddyUsage.autoRefresh': options.autoRefresh !== false,
    'workbuddyUsage.refreshIntervalSeconds': 60,
    'workbuddyUsage.scanVscodeLogs': false,
    'workbuddyUsage.scanCliProjects': false,
    'workbuddyUsage.scanProjects': false
  }));
  await reloadSettings();

  const state: { localCollect: Collect } = { localCollect: emptyCollect };
  const stored: Record<string, unknown> = {};
  const events = { starts: 0, finishes: 0, updates: 0 };
  const startStates: Array<{ refreshing: boolean; tooltip: string }> = [];
  const finishStates: Array<{ refreshing: boolean; nextRefreshAt: number | undefined }> = [];

  const service = new UsageService(
    { collect: () => state.localCollect() } as never,
    {
      collect: async () => ({
        records: [],
        health: { key: 'vscode', ok: true, message: 'ok', checkedAt: Date.now() }
      }),
      reset() {}
    } as never,
    {
      collect: async () => ({
        billing: [],
        health: { key: 'api', ok: true, message: 'ok', checkedAt: Date.now() }
      })
    } as never,
    {
      async get(key) {
        return stored[key] as never;
      },
      async set(key, value) {
        stored[key] = value;
      },
      async delete(key) {
        delete stored[key];
      }
    },
    { info() {}, warn() {}, error() {} } as never,
    options.refreshTimeoutMs !== undefined ? { refreshTimeoutMs: options.refreshTimeoutMs } : {}
  );

  service.onDidStartRefresh(() => {
    events.starts += 1;
    const info = service.getRefreshInfo();
    startStates.push({
      refreshing: info.refreshing,
      tooltip: renderStatusBar(service.getSnapshot(), undefined, getSettings(), Date.now(), info).tooltip
    });
  });
  service.onDidUpdate(() => {
    events.updates += 1;
  });
  service.onDidFinishRefresh(() => {
    events.finishes += 1;
    const info = service.getRefreshInfo();
    finishStates.push({ refreshing: info.refreshing, nextRefreshAt: info.nextRefreshAt });
  });

  return { service, state, stored, events, startStates, finishStates };
}

test('刷新完成后清除刷新中并恢复真实下次刷新时间，并发刷新复用同一次执行', async () => {
  const { service, events, startStates, finishStates } = await createService({ autoRefresh: true });
  try {
    await service.start();
    const first = service.refresh('manual');
    const second = service.refresh('manual');
    assert.equal(first, second, '并发刷新应复用同一个进行中的 Promise');
    await first;

    assert.equal(events.starts, 1);
    assert.equal(events.finishes, 1);
    assert.equal(events.updates, 1);
    assert.equal(startStates.length, 1);
    assert.equal(startStates[0].refreshing, true);
    assert.ok(startStates[0].tooltip.includes('刷新中…'), startStates[0].tooltip);

    assert.equal(finishStates.length, 1);
    assert.equal(finishStates[0].refreshing, false);
    assert.ok((finishStates[0].nextRefreshAt ?? 0) > Date.now());

    const info = service.getRefreshInfo();
    assert.equal(info.refreshing, false);
    assert.ok((info.nextRefreshAt ?? 0) > Date.now());
    const tooltip = renderStatusBar(service.getSnapshot(), undefined, getSettings(), Date.now(), info).tooltip;
    assert.equal(tooltip.includes('刷新中'), false, tooltip);
    assert.match(tooltip, /下次刷新 \d{2}:\d{2}/);
    assert.equal(tooltip.includes('下次刷新时间待定'), false);
  } finally {
    service.dispose();
  }
});

test('刷新失败后清除刷新中并按失败退避重排下次刷新时间', async () => {
  const { service, state, events, startStates, finishStates } = await createService({ autoRefresh: true });
  try {
    await service.start();
    state.localCollect = async () => {
      throw new Error('collector boom');
    };
    await assert.rejects(service.refresh('auto'), /collector boom/);

    assert.equal(events.starts, 1);
    assert.equal(events.finishes, 1);
    assert.equal(events.updates, 0);
    assert.equal(startStates[0].refreshing, true);
    assert.ok(startStates[0].tooltip.includes('刷新中…'));
    assert.equal(finishStates[0].refreshing, false);
    assert.ok((finishStates[0].nextRefreshAt ?? 0) > Date.now());

    const failedInfo = service.getRefreshInfo();
    assert.equal(failedInfo.refreshing, false);
    assert.equal(failedInfo.backoff, true);
    const failedTip = renderStatusBar(service.getSnapshot(), undefined, getSettings(), Date.now(), failedInfo).tooltip;
    assert.equal(failedTip.includes('刷新中'), false, failedTip);
    assert.match(failedTip, /下次刷新 \d{2}:\d{2}（退避）/);

    state.localCollect = emptyCollect;
    await service.refresh('auto');
    const okInfo = service.getRefreshInfo();
    assert.equal(okInfo.refreshing, false);
    assert.equal(okInfo.backoff, false);
    const okTip = renderStatusBar(service.getSnapshot(), undefined, getSettings(), Date.now(), okInfo).tooltip;
    assert.equal(okTip.includes('刷新中'), false, okTip);
    assert.match(okTip, /下次刷新 \d{2}:\d{2}｜/);
    assert.equal(okTip.includes('退避'), false);
  } finally {
    service.dispose();
  }
});

test('刷新超时后清除刷新中、退避重排并丢弃迟到的旧采集结果', async () => {
  const { service, state, events, startStates, finishStates } = await createService({
    autoRefresh: true,
    refreshTimeoutMs: 30
  });
  let release: ((value: CollectResult) => void) | undefined;
  state.localCollect = () => new Promise<CollectResult>((resolve) => {
    release = resolve;
  });
  try {
    await service.start();
    await assert.rejects(service.refresh('auto'), /刷新超时/);

    assert.equal(events.starts, 1);
    assert.equal(events.finishes, 1);
    assert.equal(events.updates, 0);
    assert.equal(startStates[0].refreshing, true);
    assert.ok(startStates[0].tooltip.includes('刷新中…'));
    assert.equal(finishStates[0].refreshing, false);
    assert.ok((finishStates[0].nextRefreshAt ?? 0) > Date.now());

    const info = service.getRefreshInfo();
    assert.equal(info.refreshing, false);
    assert.equal(info.backoff, true);
    const tip = renderStatusBar(service.getSnapshot(), undefined, getSettings(), Date.now(), info).tooltip;
    assert.equal(tip.includes('刷新中'), false, tip);
    assert.match(tip, /下次刷新 \d{2}:\d{2}（退避）/);

    // 超时之后才返回的旧采集不能回写快照、触发广播或覆盖已重排的调度。
    release?.({
      records: [],
      health: { key: 'local', ok: true, message: 'late', checkedAt: Date.now() }
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(service.getSnapshot(), undefined, '超时后的旧结果应被丢弃');
    assert.equal(events.updates, 0);
    assert.equal(service.getRefreshInfo().backoff, true);
    assert.equal(service.getRefreshInfo().refreshing, false);
  } finally {
    service.dispose();
  }
});
