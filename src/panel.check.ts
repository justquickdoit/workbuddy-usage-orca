import { defineCheck } from 'orca/testing';
import { sampleState } from './fixture';

const { credits: _unused, ...degradedSnapshot } = sampleState().snapshot!;

export default defineCheck({
  offline: {
    requests: {
      'usage.get': () => { throw new Error('worker unavailable'); }
    }
  },
  empty: {
    requests: {
      'usage.get': () => sampleState({
        snapshot: null,
        rewards: null,
        diagnostics: '{\n  "runtime": "orca",\n  "hasStoredCredentials": false\n}'
      })
    }
  },
  loaded: {
    requests: { 'usage.get': () => sampleState() }
  },
  degraded: {
    requests: {
      'usage.get': () => sampleState({
        snapshot: {
          ...degradedSnapshot,
          degraded: true,
          health: [
            { key: 'api', ok: false, code: 'AUTH_REQUIRED', message: '未找到可用凭据', checkedAt: Date.now() }
          ]
        }
      })
    }
  },
  rich: {
    requests: {
      'usage.get': () => {
        const base = sampleState();
        const now = Date.now();
        const packages = Array.from({ length: 6 }, (_, index) => ({
          name: `企业定制基础额度包（年度订阅赠送部分）${index + 1}`,
          code: `PKG${index}`,
          remaining: 12.34 + index,
          total: 100 + index,
          expireAt: now + (index + 1) * 86400000,
          kind: 'base' as const
        }));
        return sampleState({
          snapshot: {
            ...base.snapshot!,
            credits: { ...base.snapshot!.credits!, packages }
          },
          rewards: {
            ...base.rewards!,
            pausedUntilTomorrow: true,
            nextCheckAt: now + 16 * 3600000,
            checkin: {
              ...base.rewards!.checkin,
              lastAction: 'error',
              lastCredit: 0,
              message: '网络波动，稍后重试'
            },
            travel: {
              ...base.rewards!.travel,
              state: 'traveling',
              lastAction: 'traveling',
              lastCredit: 0,
              message: '猫猫正在长途旅行中'
            }
          }
        });
      }
    }
  }
});
