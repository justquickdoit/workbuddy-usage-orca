import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { assert, mockHost, mountWorker, test } from 'orca/testing';
import type { JsonValue } from 'orca';
import { sampleState } from './fixture';
import * as main from './worker';
import type { PanelState } from './protocol';
import { fromStorage } from './core/runtime';
import { openWorkbuddyPanel, resolveOrcaCli } from './core/panelOpener';

const SAFE_SETTINGS = {
  'workbuddyUsage.mode': 'local',
  'workbuddyUsage.credentialSource': 'none',
  'workbuddyUsage.autoRefresh': false,
  'workbuddyUsage.autoCheckin': false,
  'workbuddyUsage.autoTravel': false,
  'workbuddyUsage.traceDir': 'I:/workbuddy-usage-nonexistent-test/traces',
  'workbuddyUsage.projectsDir': 'I:/workbuddy-usage-nonexistent-test/projects',
  'workbuddyUsage.scanCliProjects': false,
  'workbuddyUsage.scanVscodeLogs': false
};

const TEST_TOKEN = 'synthetic-test-token-not-a-real-secret-12345';

test('serves panel state, stores credentials without logging them, and clears them', async () => {
  const host = mockHost({ settings: SAFE_SETTINGS });
  const worker = await mountWorker(main, { host });

  const initial = await worker.request('usage.get') as PanelState;
  assert.equal(initial.loaded, true);
  assert.equal(initial.mode, 'local');
  assert.equal(initial.credentialStored, false);

  const saved = await worker.request('usage.setCredentials', {
    uid: 'test-uid',
    accessToken: TEST_TOKEN
  }) as PanelState;
  assert.equal(saved.credentialStored, true);
  assert.equal(host.data().secrets['workbuddyUsage.uid'], 'test-uid');
  assert.equal(host.data().secrets['workbuddyUsage.accessToken'], TEST_TOKEN);

  const diag = await worker.request('usage.showDiagnostics') as { diagnostics: string };
  assert.ok(!diag.diagnostics.includes(TEST_TOKEN));
  assert.ok(!worker.logs.join('\n').includes(TEST_TOKEN));

  const cleared = await worker.request('usage.clearCredentials') as PanelState;
  assert.equal(cleared.credentialStored, false);
  assert.equal(host.data().secrets['workbuddyUsage.accessToken'], undefined);

  await worker.command('workbuddyUsage.rewardsStatus');
  assert.equal(host.callsOf('notifications.show').length, 1);
  assert.deepEqual(worker.refusals, []);
  await worker.deactivate();
});

/** 与 Orca 宿主对 storage.set / panels.post 的严格 JSON schema 等价的断言。 */
function assertStrictJson(value: unknown, label = 'value'): void {
  const walk = (node: unknown, at: string): void => {
    if (node === null) return;
    if (typeof node === 'number') {
      assert.ok(Number.isFinite(node), `${at} 不是有限数字`);
      return;
    }
    if (typeof node === 'string' || typeof node === 'boolean') return;
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, `${at}[${index}]`));
      return;
    }
    assert.equal(typeof node, 'object', `${at} 不是严格 JSON 值`);
    for (const [key, item] of Object.entries(node as Record<string, unknown>)) {
      assert.notEqual(item, undefined, `${at}.${key} 为 undefined`);
      walk(item, `${at}.${key}`);
    }
  };
  walk(value, label);
  assert.deepEqual(JSON.parse(JSON.stringify(value)), value, `${label} 无法无损 JSON 往返`);
}

/** 真实感脏数据：复现本机 snapshot / reward snapshot 中的 undefined、NaN、Infinity。 */
function dirtySnapshots() {
  const base = sampleState();
  const snapshot = {
    ...base.snapshot!,
    generatedAt: NaN,
    credits: {
      ...base.snapshot!.credits!,
      percent: Infinity,
      packages: [
        { name: '基础额度包', code: 'BASE', remaining: 250, total: 400, expireAt: undefined, kind: 'base' },
        { name: '赠送积分', code: 'GIFT', remaining: Number.NaN, total: 100, kind: 'gift' }
      ]
    },
    today: { ...base.snapshot!.today, credit: NaN, tokens: Infinity },
    totals: { ...base.snapshot!.totals, totalTokens: NaN },
    health: [{ key: 'local', ok: true, message: '扫描 3 个文件（0 个复用缓存），提取 12 条用量记录', code: undefined, checkedAt: Date.now() }]
  };
  const rewards = {
    ...base.rewards!,
    nextCheckAt: Infinity,
    checkin: {
      ...base.rewards!.checkin,
      season: undefined,
      endTime: undefined,
      streakDays: NaN
    },
    travel: { ...base.rewards!.travel, lastCredit: Infinity }
  };
  return { snapshot, rewards };
}

test('fromStorage 净化真实感 snapshot 与 reward snapshot 的非严格 JSON 值', async () => {
  const writes: Array<{ key: string; value: unknown }> = [];
  const store = fromStorage({
    async get() { return undefined; },
    async set(key, value) { writes.push({ key, value }); },
    async delete() {}
  });
  const { snapshot, rewards } = dirtySnapshots();

  await store.set('workbuddyUsage.lastSnapshot.v1', snapshot);
  await store.set('workbuddyUsage.rewardSnapshot.v1', rewards);
  assert.equal(writes.length, 2);
  for (const write of writes) {
    assertStrictJson(write.value, write.key);
  }

  const cleanSnapshot = writes[0].value as any;
  assert.equal(cleanSnapshot.generatedAt, 0);
  assert.equal(cleanSnapshot.totals.totalTokens, 0);
  assert.equal('code' in cleanSnapshot.health[0], false);
  assert.equal('expireAt' in cleanSnapshot.credits.packages[0], false);
  assert.equal(cleanSnapshot.credits.packages[1].remaining, 0);
  const cleanRewards = writes[1].value as any;
  assert.equal('season' in cleanRewards.checkin, false);
  assert.equal('endTime' in cleanRewards.checkin, false);
  assert.equal(cleanRewards.checkin.streakDays, 0);
  assert.equal(cleanRewards.travel.lastCredit, 0);

  const cyclic: Record<string, unknown> = {
    ok: true,
    bad: NaN,
    fn: () => 1,
    set: new Set([1]),
    map: new Map([['a', 1]])
  };
  cyclic.self = cyclic;
  await store.set('workbuddyUsage.edge.v1', cyclic);
  assertStrictJson(writes[2].value, 'workbuddyUsage.edge.v1');
});

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('waitFor 超时');
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('状态栏点击命令打开用量面板，不触发刷新或冷却通知', async () => {
  const cached = sampleState().snapshot!;
  let calls = 0;
  main.setPanelOpenerForTests(async () => {
    calls += 1;
    return { opened: true, message: '已打开 WorkBuddy 用量面板' };
  });
  const host = mockHost({
    settings: SAFE_SETTINGS,
    storage: { 'workbuddyUsage.lastSnapshot.v1': cached as unknown as JsonValue }
  });
  const worker = await mountWorker(main, { host });
  try {
    const result = await worker.command('workbuddyUsage.statusClicked');
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(calls, 1);
    assert.equal(result, 'WorkBuddy Usage：已打开 WorkBuddy 用量面板');
    assert.equal(host.callsOf('notifications.show').length, 0);
    assert.ok(worker.logs.every((line) => !line.includes('刷新完成')), '点击状态栏不应触发刷新');
    const state = await worker.request('usage.get') as PanelState;
    assert.equal(state.snapshot?.generatedAt, cached.generatedAt);
    assert.deepEqual(worker.refusals, []);
    assert.deepEqual(host.refusals, []);
  } finally {
    main.setPanelOpenerForTests(undefined);
    await worker.deactivate();
  }
});

test('有缓存快照且未过期时 worker 激活只广播缓存、不触发刷新', async () => {
  const cached = sampleState().snapshot!;
  const host = mockHost({
    settings: {
      ...SAFE_SETTINGS,
      'workbuddyUsage.autoRefresh': true,
      'workbuddyUsage.refreshIntervalSeconds': 600
    },
    storage: { 'workbuddyUsage.lastSnapshot.v1': cached as unknown as JsonValue }
  });
  const worker = await mountWorker(main, { host });
  try {
    await new Promise((resolve) => setTimeout(resolve, 60));
    const state = await worker.request('usage.get') as PanelState;
    assert.equal(state.snapshot?.generatedAt, cached.generatedAt);
    assert.ok(worker.logs.every((line) => !line.includes('刷新完成')), '未过期缓存不应触发后台刷新');
    assert.ok(worker.posts.some((post) => post.event === 'usage.changed'), '激活时应广播缓存快照');
    assert.ok(worker.logs.every((line) => !line.includes('刷新完成（manual）')));
    assert.deepEqual(worker.refusals, []);
  } finally {
    await worker.deactivate();
  }
});

test('自动刷新开启时状态栏 tooltip 使用调度器真实的下次刷新时间', async () => {
  const cached = sampleState().snapshot!;
  const host = mockHost({
    settings: {
      ...SAFE_SETTINGS,
      'workbuddyUsage.autoRefresh': true,
      'workbuddyUsage.refreshIntervalSeconds': 600
    },
    storage: { 'workbuddyUsage.lastSnapshot.v1': cached as unknown as JsonValue }
  });
  const worker = await mountWorker(main, { host });
  try {
    await waitFor(() => host.callsOf('statusBar.update').length > 0);
    const updates = host.callsOf('statusBar.update') as Array<{ tooltip?: string; text?: string }>;
    const latest = updates[updates.length - 1];
    assert.match(String(latest.tooltip), /WorkBuddy 用量｜.*｜下次刷新 \d{2}:\d{2}｜点击打开面板看详情$/);
    assert.equal(String(latest.tooltip).includes('\n'), false);
    assert.ok(String(latest.tooltip).length <= 256);
    assert.equal(String(latest.tooltip).includes('退避'), false);
    assert.deepEqual(worker.refusals, []);
  } finally {
    await worker.deactivate();
  }
});

test('自动刷新完成后状态栏 tooltip 不再显示刷新中并恢复下次刷新时间', async () => {
  const host = mockHost({
    settings: {
      ...SAFE_SETTINGS,
      'workbuddyUsage.autoRefresh': true,
      'workbuddyUsage.refreshIntervalSeconds': 600
    }
  });
  const worker = await mountWorker(main, { host });
  try {
    const updates = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
    assert.ok(updates.some((update) => String(update.tooltip).includes('刷新中…')), '刷新开始时 tooltip 应显示刷新中');
    await waitFor(() => worker.logs.some((line) => line.includes('刷新完成（auto）')));
    await waitFor(() => {
      const list = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
      const latest = list[list.length - 1];
      return Boolean(latest) &&
        !String(latest.tooltip).includes('刷新中') &&
        /下次刷新 \d{2}:\d{2}/.test(String(latest.tooltip));
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    const list = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
    const latest = list[list.length - 1];
    const tooltip = String(latest.tooltip);
    assert.equal(tooltip.includes('刷新中'), false, tooltip);
    assert.match(tooltip, /下次刷新 \d{2}:\d{2}(（退避）)?｜点击打开面板看详情$/);
    assert.ok(tooltip.length <= 256);
    assert.deepEqual(worker.refusals, []);
  } finally {
    await worker.deactivate();
  }
});

test('手动刷新完成后状态栏 tooltip 清除刷新中并显示真实下次刷新时间', async () => {
  const cached = sampleState().snapshot!;
  const host = mockHost({
    settings: {
      ...SAFE_SETTINGS,
      'workbuddyUsage.autoRefresh': true,
      'workbuddyUsage.refreshIntervalSeconds': 600
    },
    storage: { 'workbuddyUsage.lastSnapshot.v1': cached as unknown as JsonValue }
  });
  const worker = await mountWorker(main, { host });
  try {
    await waitFor(() => host.callsOf('statusBar.update').length > 0);
    const before = host.callsOf('statusBar.update').length;
    await worker.request('usage.refresh');
    const list = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
    assert.ok(list.slice(before).some((update) => String(update.tooltip).includes('刷新中…')), '手动刷新开始时应显示刷新中');
    await waitFor(() => {
      const updates = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
      const latest = updates[updates.length - 1];
      return Boolean(latest) &&
        !String(latest.tooltip).includes('刷新中') &&
        /下次刷新 \d{2}:\d{2}/.test(String(latest.tooltip));
    });
    const updates = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
    const latest = updates[updates.length - 1];
    const tooltip = String(latest.tooltip);
    assert.equal(tooltip.includes('刷新中'), false, tooltip);
    assert.match(tooltip, /下次刷新 \d{2}:\d{2}(（退避）)?｜点击打开面板看详情$/);
    assert.deepEqual(worker.refusals, []);
  } finally {
    await worker.deactivate();
  }
});

test('刷新失败后状态栏 tooltip 清除刷新中并恢复下次刷新时间', async () => {
  const cached = sampleState().snapshot!;
  const host = mockHost({
    settings: {
      ...SAFE_SETTINGS,
      'workbuddyUsage.autoRefresh': true,
      'workbuddyUsage.refreshIntervalSeconds': 600
    },
    storage: { 'workbuddyUsage.lastSnapshot.v1': cached as unknown as JsonValue },
    results: {
      'storage.set': (params: unknown) => {
        const key = (params as { key?: string } | undefined)?.key;
        if (key === 'workbuddyUsage.lastSnapshot.v1') {
          throw new Error('simulated storage failure');
        }
        return { ok: true };
      }
    }
  });
  const worker = await mountWorker(main, { host });
  try {
    await waitFor(() => host.callsOf('statusBar.update').length > 0);
    const before = host.callsOf('statusBar.update').length;
    await assert.rejects(worker.request('usage.refresh'));
    const list = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
    assert.ok(list.slice(before).some((update) => String(update.tooltip).includes('刷新中…')), '刷新开始时应显示刷新中');
    await waitFor(() => {
      const updates = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
      const latest = updates[updates.length - 1];
      return Boolean(latest) &&
        !String(latest.tooltip).includes('刷新中') &&
        /下次刷新 \d{2}:\d{2}/.test(String(latest.tooltip));
    });
    const updates = host.callsOf('statusBar.update') as Array<{ tooltip?: string }>;
    const latest = updates[updates.length - 1];
    const tooltip = String(latest.tooltip);
    assert.equal(tooltip.includes('刷新中'), false, tooltip);
    assert.match(tooltip, /下次刷新 \d{2}:\d{2}｜点击打开面板看详情$/);
    assert.ok(worker.logs.some((line) => line.includes('刷新失败（manual）')));
  } finally {
    await worker.deactivate();
  }
});

test('缓存快照超过自动刷新间隔时 worker 激活仅后台 auto 刷新一次', async () => {
  const stale = {
    ...sampleState().snapshot!,
    generatedAt: Date.now() - 10 * 60 * 1000
  };
  const host = mockHost({
    settings: {
      ...SAFE_SETTINGS,
      'workbuddyUsage.autoRefresh': true,
      'workbuddyUsage.refreshIntervalSeconds': 10
    },
    storage: { 'workbuddyUsage.lastSnapshot.v1': stale as unknown as JsonValue }
  });
  const worker = await mountWorker(main, { host });
  try {
    await waitFor(() => worker.logs.some((line) => line.includes('刷新完成（auto）')));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(worker.logs.filter((line) => line.includes('刷新完成（manual）')).length, 0);
    assert.equal(worker.logs.filter((line) => line.includes('刷新完成（auto）')).length, 1);
    const state = await worker.request('usage.get') as PanelState;
    assert.ok((state.snapshot?.generatedAt ?? 0) > stale.generatedAt);
    assert.deepEqual(worker.refusals, []);
  } finally {
    await worker.deactivate();
  }
});

test('无缓存快照时 worker 激活正常执行首次后台加载', async () => {
  const host = mockHost({ settings: SAFE_SETTINGS });
  const worker = await mountWorker(main, { host });
  try {
    await waitFor(() => worker.logs.some((line) => line.includes('刷新完成（auto）')));
    assert.equal(worker.logs.filter((line) => line.includes('刷新完成（manual）')).length, 0);
    const stored = host.data().storage['workbuddyUsage.lastSnapshot.v1'] as { generatedAt?: number } | undefined;
    assert.ok(stored && typeof stored.generatedAt === 'number');
    const state = await worker.request('usage.get') as PanelState;
    assert.ok(state.snapshot);
    assert.equal(state.snapshot?.generatedAt, stored.generatedAt);
    assert.deepEqual(worker.refusals, []);
  } finally {
    await worker.deactivate();
  }
});

test('状态栏点击打开面板失败时降级通知且 worker 继续可用', async () => {
  main.setPanelOpenerForTests(async () => ({
    opened: false,
    message: '当前没有可显示用量面板的工作区（no_workspace）；请先打开工作区或可手动点击右侧栏 WorkBuddy 图标'
  }));
  const host = mockHost({ settings: SAFE_SETTINGS });
  const worker = await mountWorker(main, { host });
  try {
    const result = await worker.command('workbuddyUsage.statusClicked');
    assert.match(String(result), /当前没有可显示用量面板的工作区/);
    const notifications = host.callsOf('notifications.show');
    assert.equal(notifications.length, 1);
    assert.match(String((notifications[0] as { body?: string }).body), /no_workspace/);
    // 失败后 worker 仍能响应面板请求，不崩溃
    const state = await worker.request('usage.get') as PanelState;
    assert.equal(state.loaded, true);
    assert.ok(worker.logs.some((line) => line.includes('打开 WorkBuddy 用量面板失败')));
    assert.deepEqual(worker.refusals, []);
  } finally {
    main.setPanelOpenerForTests(undefined);
    await worker.deactivate();
  }
});

test('resolveOrcaCli 解析 ORCA_CLI_COMMAND、安装目录与 PATH', () => {
  const cli = 'C:/Orca/resources/bin/orca.exe';
  const norm = (file: string): string => file.replace(/\\/g, '/');
  const exists = (file: string): boolean => norm(file) === cli;
  assert.equal(
    norm(resolveOrcaCli({
      platform: 'win32',
      env: { ORCA_CLI_COMMAND: cli } as NodeJS.ProcessEnv,
      execPath: 'C:/Orca/Orca.exe',
      exists
    }) ?? ''),
    cli
  );
  assert.equal(
    norm(resolveOrcaCli({
      platform: 'win32',
      env: {} as NodeJS.ProcessEnv,
      execPath: 'C:/Orca/Orca.exe',
      exists
    }) ?? ''),
    cli
  );
  assert.equal(
    norm(resolveOrcaCli({
      platform: 'win32',
      env: { PATH: 'C:/Missing;C:/Orca/resources/bin' } as NodeJS.ProcessEnv,
      execPath: 'C:/Nowhere/node.exe',
      exists
    }) ?? ''),
    cli
  );
  assert.equal(
    resolveOrcaCli({
      platform: 'win32',
      env: {} as NodeJS.ProcessEnv,
      execPath: 'C:/Nowhere/node.exe',
      exists: () => false
    }),
    undefined
  );
});

test('openWorkbuddyPanel 通过 Orca CLI 打开 WorkBuddy 面板并传入精确参数', async () => {
  const cli = 'C:/Orca/resources/bin/orca.exe';
  const calls: Array<{ file: string; args: string[]; timeoutMs: number }> = [];
  const result = await openWorkbuddyPanel({
    platform: 'win32',
    env: { ORCA_CLI_COMMAND: cli } as NodeJS.ProcessEnv,
    exists: (file) => file === cli,
    run: async (file, args, options) => {
      calls.push({ file, args, timeoutMs: options.timeoutMs });
      return {
        stdout: JSON.stringify({
          ok: true,
          result: { pluginKey: 'local.workbuddy-usage', kind: 'panel', panelId: 'workbuddy-usage', title: 'WorkBuddy 用量' }
        }),
        stderr: ''
      };
    }
  });
  assert.equal(result.opened, true);
  assert.equal(result.message, '已打开 WorkBuddy 用量面板');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, cli);
  assert.deepEqual(calls[0].args, [
    'plugin',
    'open',
    'local.workbuddy-usage',
    '--panel',
    'workbuddy-usage',
    '--json'
  ]);
  assert.equal(calls[0].timeoutMs, 5000);
});

test('openWorkbuddyPanel 失败路径返回可读降级消息且不抛出', async () => {
  const missing = await openWorkbuddyPanel({
    platform: 'win32',
    env: {} as NodeJS.ProcessEnv,
    execPath: 'C:/Nowhere/Orca.exe',
    exists: () => false
  });
  assert.equal(missing.opened, false);
  assert.match(missing.message, /未找到 Orca CLI/);
  assert.match(missing.message, /手动点击右侧栏/);

  const cli = 'C:/Orca/resources/bin/orca.exe';
  const base = {
    platform: 'win32' as const,
    env: { ORCA_CLI_COMMAND: cli } as NodeJS.ProcessEnv,
    exists: (file: string) => file === cli
  };

  const noWorkspace = await openWorkbuddyPanel({
    ...base,
    run: async () => {
      throw Object.assign(new Error('Command failed'), {
        code: 1,
        stdout: JSON.stringify({
          ok: false,
          error: { code: 'no_workspace', message: 'Orca shows plugin panels beside an open workspace' }
        }),
        stderr: ''
      });
    }
  });
  assert.equal(noWorkspace.opened, false);
  assert.match(noWorkspace.message, /no_workspace/);
  assert.match(noWorkspace.message, /手动点击右侧栏/);

  const timeout = await openWorkbuddyPanel({
    ...base,
    timeoutMs: 1200,
    run: async () => {
      throw Object.assign(new Error('Timed out'), { killed: true, signal: 'SIGTERM', code: null });
    }
  });
  assert.equal(timeout.opened, false);
  assert.match(timeout.message, /超时（1\.2s）/);

  const enoent = await openWorkbuddyPanel({
    ...base,
    run: async () => {
      throw Object.assign(new Error('spawn orca.exe ENOENT'), { code: 'ENOENT' });
    }
  });
  assert.equal(enoent.opened, false);
  assert.match(enoent.message, /未找到 Orca CLI/);

  const denied = await openWorkbuddyPanel({
    ...base,
    run: async () => ({
      stdout: JSON.stringify({ ok: false, error: { code: 'panel_unavailable', message: 'This window does not list the panel yet.' } }),
      stderr: ''
    })
  });
  assert.equal(denied.opened, false);
  assert.match(denied.message, /panel_unavailable/);
  assert.match(denied.message, /手动点击右侧栏/);
});

test('mountWorker 在真实本机数据路径下写入宿主与广播面板均为严格 JSON', async () => {
  const traceDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wb-usage-trace-'));
  const traceFile = path.join(traceDir, 'trace_test.jsonl');
  await fs.writeFile(traceFile, JSON.stringify({
    timestamp: '2026-12-30T08:00:00.000Z',
    model: 'hy4.1-flash',
    totalTokens: 1200,
    inputTokens: 1000,
    outputTokens: 200
  }) + '\n', 'utf8');

  const originalFetch = globalThis.fetch;
  // 模拟本机真实响应：额度包没有 expireAt、签到状态没有 season/endTime（undefined 字段来源）。
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    let body: unknown = {};
    if (url.endsWith('/billing/meter/get-user-resource-summary')) {
      body = {
        data: {
          TotalCredits: '312.5',
          CreditGroups: [{ CycleUsedCapacity: 187.5, CycleTotalCapacity: 500 }],
          Packages: [{ Name: '基础额度包', PackageCode: 'BASE', CycleRemainCapacity: 250, CycleTotalCapacity: 400 }]
        }
      };
    } else if (url.endsWith('/v2/billing/meter/get-user-resource')) {
      body = { data: { Accounts: [] } };
    } else if (url.endsWith('/billing/meter/get-user-request-usage')) {
      body = { data: { Response: { Data: { List: [] } } } };
    } else if (url.endsWith('/v2/billing/meter/checkin-activity-status')) {
      body = { data: { active: true, today_checked_in: true, streak_days: 48 } };
    } else if (url.endsWith('/activity/growth/buddy/travel/status')) {
      body = { data: { state: 'idle', daily_limit_reached: true } };
    }
    void init;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    const host = mockHost({
      settings: {
        ...SAFE_SETTINGS,
        'workbuddyUsage.mode': 'hybrid',
        'workbuddyUsage.credentialSource': 'secret',
        'workbuddyUsage.traceDir': traceDir.replace(/\\/g, '/')
      }
    });
    const worker = await mountWorker(main, { host });
    await worker.request('usage.setCredentials', { uid: 'test-uid', accessToken: TEST_TOKEN });
    const state = await worker.request('usage.get') as PanelState;
    assertStrictJson(state, 'usage.get');
    assert.ok(state.snapshot?.credits?.packages.length === 1);
    assert.equal('code' in state.snapshot!.health[0], false);
    assert.equal('expireAt' in state.snapshot!.credits!.packages[0], false);

    const rewards = await worker.request('usage.runRewardsNow') as PanelState;
    assertStrictJson(rewards, 'usage.runRewardsNow');
    assert.equal('season' in rewards.rewards!.checkin, false);
    assert.equal('endTime' in rewards.rewards!.checkin, false);

    for (const call of host.callsOf('storage.set')) {
      const params = call as { key?: string; value?: unknown };
      assertStrictJson(params.value, `storage.set(${params.key})`);
    }
    for (const post of worker.posts) {
      assertStrictJson(post.payload, `panels.post(${post.event})`);
    }
    assert.deepEqual(worker.refusals, []);
    assert.deepEqual(host.refusals, []);
    await worker.deactivate();
  } finally {
    globalThis.fetch = originalFetch;
    await fs.rm(traceDir, { recursive: true, force: true });
  }
});
