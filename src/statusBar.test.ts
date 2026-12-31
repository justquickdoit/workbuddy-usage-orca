import { assert, test } from 'orca/testing';
import type { ExtensionSettings } from './core/types';
import {
  STATUS_BAR_TEXT_MAX,
  STATUS_BAR_TOOLTIP_MAX,
  buildCreditBar,
  checkinMark,
  describeNextCheck,
  formatExpiry,
  renderStatusBar,
  shortExpiry,
  travelMark
} from './core/statusBar';
import { sampleState } from './fixture';

const NOW = new Date(2026, 11, 30, 16, 50, 23).getTime();

function testSettings(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
  return {
    mode: 'hybrid',
    autoRefresh: false,
    refreshIntervalSeconds: 120,
    credentialSource: 'localSnapshot',
    homeDir: '',
    traceDir: '',
    projectsDir: '',
    cliProjectsDir: '',
    scanCliProjects: false,
    vscodeLogDir: '',
    scanVscodeLogs: false,
    authDir: '',
    scanProjects: false,
    scanDays: 30,
    statusBarEnabled: true,
    statusBarFormat: 'creditsAndTokens',
    warnCreditsBelow: 200,
    warnUsagePercent: 80,
    maxRecentRows: 30,
    requestTimeoutMs: 10000,
    apiRemainingPath: '',
    apiTotalPath: '',
    apiUsedPath: '',
    officialUsageUrl: '',
    autoCheckin: false,
    checkinHour: 9,
    autoTravel: false,
    rewardCheckIntervalMinutes: 30,
    travelLocationId: 1,
    rewardNotifyOnClaim: false,
    ...overrides
  };
}

function fixtureAtNow() {
  const state = sampleState();
  const shift = (ts: number) => NOW + (ts - state.snapshot!.generatedAt);
  const snapshot = {
    ...state.snapshot!,
    generatedAt: NOW,
    credits: {
      ...state.snapshot!.credits!,
      updatedAt: NOW,
      packages: state.snapshot!.credits!.packages.map((p) => ({
        ...p,
        expireAt: p.expireAt === undefined ? undefined : shift(p.expireAt)
      }))
    }
  };
  const rewards = {
    ...state.rewards!,
    generatedAt: NOW,
    nextCheckAt: NOW + 30 * 60000,
    checkin: { ...state.rewards!.checkin, updatedAt: NOW },
    travel: { ...state.rewards!.travel, updatedAt: NOW }
  };
  return { snapshot, rewards };
}

test('状态栏 tooltip 只保留简短关键信息，详细用量留给面板', () => {
  const { snapshot, rewards } = fixtureAtNow();
  const state = renderStatusBar(snapshot, rewards, testSettings(), NOW);

  assert.ok(state.text.length <= STATUS_BAR_TEXT_MAX, `text=${state.text.length}`);
  assert.ok(state.tooltip.length <= STATUS_BAR_TOOLTIP_MAX, `tooltip=${state.tooltip.length}`);
  assert.ok(state.tooltip.length <= 100, `tooltip 应精简，实际 ${state.tooltip.length}`);
  assert.equal(state.tooltip.includes('\n'), false, 'tooltip 为单行');
  assert.equal(state.visible, true);
  assert.equal(state.tone, 'neutral');

  const tip = state.tooltip;
  assert.ok(tip.startsWith('WorkBuddy 用量｜'), '标题在最前');
  assert.ok(tip.includes('余额 312.50/500.00（剩 62.5%）'), '余额与剩余百分比');
  assert.ok(tip.includes('自动刷新已关闭'), '关闭自动刷新时显示简短状态');
  assert.match(tip, /点击打开面板看详情$/, '操作提示');
  for (const detail of ['额度包', '赠送积分', '今日', 'Token', '输入', '缓存', '更新', '福利', '签到', '旅行', '▰', '▱']) {
    assert.equal(tip.includes(detail), false, `tooltip 不应包含详情：${detail}`);
  }
});

test('额度到期与进度条格式化', () => {
  const day = new Date(NOW + 15 * 86400000);
  const ymd = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  assert.equal(formatExpiry(NOW + 15 * 86400000, NOW), `${ymd}（15天后）`);
  assert.equal(shortExpiry(NOW + 15 * 86400000, NOW), '15天后');
  assert.equal(formatExpiry(NOW - 1000, NOW), `${new Date(NOW - 1000).getFullYear()}-${String(new Date(NOW - 1000).getMonth() + 1).padStart(2, '0')}-${String(new Date(NOW - 1000).getDate()).padStart(2, '0')} 已到期`);
  assert.equal(shortExpiry(NOW - 1000, NOW), '已到期');
  assert.match(formatExpiry(NOW + 5 * 3600000, NOW), /（5小时后）$/);
  assert.equal(buildCreditBar(62.5), '▰▰▰▰▰▰▱▱▱▱');
  assert.equal(buildCreditBar(0), '▱▱▱▱▱▱▱▱▱▱');
  assert.equal(buildCreditBar(100), '▰▰▰▰▰▰▰▰▰▰');
  assert.equal(buildCreditBar(Number.NaN).length, 10);
});

test('福利符号与下次检查文案覆盖已暂停、完成、错误与即将检查', () => {
  assert.equal(checkinMark('claimed'), '✓');
  assert.equal(checkinMark('already'), '✓');
  assert.equal(checkinMark('error'), '⚠');
  assert.equal(checkinMark('skipped'), '○');
  assert.equal(travelMark('claimed'), '✓');
  assert.equal(travelMark('traveling'), '…');
  assert.equal(travelMark('error'), '⚠');
  assert.equal(travelMark('skipped'), '○');

  const { rewards } = fixtureAtNow();
  assert.match(describeNextCheck(rewards, NOW, false), /^\d{2}:\d{2} · 约 30 分钟后$/);
  assert.match(describeNextCheck(rewards, NOW, true), /检查$/);
  assert.match(
    describeNextCheck({ ...rewards, pausedUntilTomorrow: true, nextCheckAt: NOW + 16 * 3600000 }, NOW, false),
    /今日福利已完成，明日 .* 恢复/
  );
  assert.equal(describeNextCheck({ ...rewards, nextCheckAt: NOW - 1 }, NOW, false), '即将检查');
});

test('多包长名称不进入 tooltip，异常提醒仍简短且不超限', () => {
  const { snapshot, rewards } = fixtureAtNow();
  const longName = '超长名称的企业定制基础额度包（年度订阅赠送部分）';
  const packages = Array.from({ length: 6 }, (_, index) => ({
    name: `${longName}${index + 1}`,
    code: `PKG${index}`,
    remaining: 12.34 + index,
    total: 100 + index,
    expireAt: NOW + (index + 1) * 86400000,
    kind: 'base' as const
  }));
  const state = renderStatusBar(
    {
      ...snapshot,
      credits: { ...snapshot.credits!, remaining: 50, used: 450, percent: 90, packages }
    },
    {
      ...rewards,
      checkin: { ...rewards.checkin, lastAction: 'error', message: '网络波动，稍后重试失败' },
      travel: { ...rewards.travel, state: 'traveling', lastAction: 'traveling', message: '猫猫正在长途旅行中' }
    },
    testSettings({ warnCreditsBelow: 200, warnUsagePercent: 80 }),
    NOW
  );
  assert.ok(state.text.length <= STATUS_BAR_TEXT_MAX, `text=${state.text.length}`);
  assert.ok(state.tooltip.length <= STATUS_BAR_TOOLTIP_MAX, `tooltip=${state.tooltip.length}`);
  assert.ok(state.tooltip.length <= 100, `tooltip 应精简，实际 ${state.tooltip.length}`);
  assert.ok(state.tooltip.includes('余额 50.00/500.00（剩 10.0%）'));
  assert.ok(state.tooltip.includes('⚠ 积分偏低'));
  assert.ok(state.tooltip.includes('⚠ 额度已用 90.0%'));
  assert.ok(state.tooltip.includes('⚠ 每日福利异常'));
  assert.ok(state.tooltip.includes('点击打开面板看详情'));
  assert.equal(state.tooltip.includes(longName), false, '长额度包名不应进入 tooltip');
  assert.equal(state.tooltip.includes('网络波动'), false, '福利详情不应进入 tooltip');
  assert.equal(state.tone, 'warning');
});

test('状态栏 tooltip 按调度器真实状态展示下次自动刷新时间、退避、刷新中与关闭', () => {
  const { snapshot, rewards } = fixtureAtNow();
  const auto = testSettings({ autoRefresh: true });
  const nextAt = NOW + 95 * 1000;

  const scheduled = renderStatusBar(snapshot, rewards, auto, NOW, {
    autoRefresh: true,
    refreshing: false,
    nextRefreshAt: nextAt,
    backoff: false
  });
  assert.ok(scheduled.tooltip.length <= 100, `tooltip=${scheduled.tooltip.length}`);
  const nextClock = `${String(new Date(nextAt).getHours()).padStart(2, '0')}:${String(new Date(nextAt).getMinutes()).padStart(2, '0')}`;
  assert.ok(scheduled.tooltip.includes(`下次刷新 ${nextClock}`), scheduled.tooltip);
  assert.ok(scheduled.tooltip.endsWith('点击打开面板看详情'));
  assert.equal(scheduled.tooltip.includes('\n'), false);

  const backoff = renderStatusBar(snapshot, rewards, auto, NOW, {
    autoRefresh: true,
    refreshing: false,
    nextRefreshAt: nextAt + 8 * 60000,
    backoff: true
  });
  assert.ok(backoff.tooltip.length <= STATUS_BAR_TOOLTIP_MAX);
  assert.ok(backoff.tooltip.includes('（退避）'), backoff.tooltip);
  assert.equal(backoff.tooltip.includes('下次刷新'), true);

  const refreshing = renderStatusBar(snapshot, rewards, auto, NOW, {
    autoRefresh: true,
    refreshing: true,
    backoff: false
  });
  assert.ok(refreshing.tooltip.includes('刷新中…'), refreshing.tooltip);
  assert.equal(refreshing.tooltip.includes('下次刷新'), false);

  const pending = renderStatusBar(snapshot, rewards, auto, NOW, {
    autoRefresh: true,
    refreshing: false
  });
  assert.ok(pending.tooltip.includes('下次刷新时间待定'));

  const off = renderStatusBar(snapshot, rewards, testSettings(), NOW, {
    autoRefresh: false,
    refreshing: false
  });
  assert.ok(off.tooltip.includes('自动刷新已关闭'));
});

test('无快照、降级与无额度时状态栏仍为安全单行文本', () => {
  const settings = testSettings();
  const loading = renderStatusBar(undefined, undefined, settings, NOW);
  assert.ok(loading.text.length <= STATUS_BAR_TEXT_MAX);
  assert.ok(loading.tooltip.length <= STATUS_BAR_TOOLTIP_MAX);
  assert.equal(loading.tooltip, 'WorkBuddy 用量｜加载中…｜自动刷新已关闭｜点击打开面板看详情');
  assert.equal(loading.tone, 'accent');

  const { snapshot, rewards } = fixtureAtNow();
  const { credits: _missing, ...withoutCredits } = snapshot;
  const degraded = renderStatusBar(
    { ...withoutCredits, degraded: true },
    rewards,
    { ...settings, statusBarFormat: 'percent' },
    NOW
  );
  assert.ok(degraded.tooltip.length <= STATUS_BAR_TOOLTIP_MAX);
  assert.ok(degraded.tooltip.includes('余额未获取'));
  assert.ok(degraded.tooltip.includes('部分数据源异常') || degraded.tooltip.includes('异常'));
  assert.equal(degraded.tone, 'warning');
  assert.match(degraded.text, /^WB 余额N\/A · 今/);
});
