import type { PanelState } from './protocol';

/** Deterministic sample state for check scenarios and panel tests (no real data or credentials). */
export function sampleState(overrides: Partial<PanelState> = {}): PanelState {
  const now = Date.now();
  return {
    loaded: true,
    snapshot: {
      generatedAt: now,
      mode: 'hybrid',
      credits: {
        remaining: 312.5,
        total: 500,
        used: 187.5,
        percent: 37.5,
        packages: [
          { name: '基础额度包', code: 'BASE', remaining: 250, total: 400, expireAt: now + 15 * 86400000, kind: 'base' },
          { name: '赠送积分', code: 'GIFT', remaining: 62.5, total: 100, kind: 'gift' }
        ],
        updatedAt: now
      },
      today: {
        credit: 4.27,
        tokens: 152300,
        input: 140000,
        output: 12300,
        calls: 12,
        byModel: [
          { model: 'hy4.1-flash', credit: 3.1, tokens: 110000, calls: 8 },
          { model: 'claude-sonnet', credit: 1.17, tokens: 42300, calls: 4 }
        ]
      },
      totals: { inputTokens: 1400000, outputTokens: 123000, cachedTokens: 980000, totalTokens: 1523000, calls: 96 },
      byDay: [
        { date: '2026-12-29', tokens: 420000, input: 390000, output: 30000, cached: 260000, calls: 22, credit: 10.5 },
        { date: '2026-12-30', tokens: 152300, input: 140000, output: 12300, cached: 98000, calls: 12, credit: 4.27 }
      ],
      byModel: [
        { model: 'hy4.1-flash', tokens: 1100000, calls: 70 },
        { model: 'claude-sonnet', tokens: 423000, calls: 26 }
      ],
      recent: [
        { time: now - 60000, requestId: 'req-1', model: 'hy4.1-flash', tokens: 12500, credit: 0.35, source: 'trace' },
        { time: now - 360000, requestId: 'req-2', model: 'claude-sonnet', tokens: 8400, credit: 0.62, source: 'cli-projects' }
      ],
      health: [{ key: 'api', ok: true, message: '余额与账单读取成功（账单 96 条）', checkedAt: now }],
      degraded: false
    },
    rewards: {
      generatedAt: now,
      enabled: { checkin: true, travel: true },
      nextCheckAt: now + 1800000,
      pausedUntilTomorrow: false,
      checkin: {
        lastDate: '2026-12-30', streakDays: 12, lastCredit: 100, active: true,
        lastAction: 'already', message: '今日已签到', updatedAt: now
      },
      travel: {
        state: 'idle', lastDepartDate: '2026-12-30', lastClaimDate: '2026-12-30',
        dailyLimitReached: false, lastCredit: 8, lastAction: 'claimed', message: '已领取旅行积分', updatedAt: now
      }
    },
    credentialStored: false,
    diagnostics: '{\n  "runtime": "orca",\n  "hasStoredCredentials": false\n}',
    officialUsageUrl: 'https://www.codebuddy.cn/profile/usage',
    mode: 'hybrid',
    credentialSource: 'localSnapshot',
    scanDays: 30,
    ...overrides
  };
}
