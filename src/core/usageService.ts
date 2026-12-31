import { getSettings } from './config';
import type {
  BillingRow,
  CreditSummary,
  DayBucket,
  RecentRow,
  SourceHealth,
  TodayModelBucket,
  TodayUsage,
  UsageRecord,
  UsageSnapshot,
  UsageTotals
} from './types';
import type { LocalTraceProvider } from './localTraceProvider';
import type { VscodeLogProvider } from './vscodeLogProvider';
import type { WorkbuddyApiProvider } from './apiProvider';
import type { SafeLogger } from './logger';
import { Emitter, type Disposable, type KeyValueStore } from './runtime';

const SNAPSHOT_KEY = 'workbuddyUsage.lastSnapshot.v1';
const WATERMARK_KEY = 'workbuddyUsage.watermarks.v1';

export interface RefreshScheduleInfo {
  autoRefresh: boolean;
  refreshing: boolean;
  /** 调度器下一次实际执行时间（毫秒时间戳），已计入失败指数退避；无定时器时省略。 */
  nextRefreshAt?: number;
  /** 连续失败后的指数退避中。 */
  backoff: boolean;
}

export interface UsageServiceOptions {
  /** 单次刷新硬超时（毫秒）；默认按接口超时推算，测试可缩短以验证超时后清除“刷新中”。 */
  refreshTimeoutMs?: number;
}

export class UsageService implements Disposable {
  private snapshot: UsageSnapshot | undefined;
  private timer: NodeJS.Timeout | undefined;
  private nextRefreshAt: number | undefined;
  private lastRefreshAt: number | undefined;
  private running: Promise<UsageSnapshot> | undefined;
  private refreshWatchdog: NodeJS.Timeout | undefined;
  /** 每次刷新开始/结束都会递增；用于丢弃超时后才返回的旧采集结果，避免旧请求覆盖新状态。 */
  private refreshEpoch = 0;
  private disposed = false;
  private failures = 0;
  private readonly refreshTimeoutOverride: number | undefined;
  private readonly emitter = new Emitter<UsageSnapshot>();
  private readonly startEmitter = new Emitter<void>();
  private readonly settleEmitter = new Emitter<void>();

  readonly onDidUpdate = this.emitter.event;
  readonly onDidStartRefresh = this.startEmitter.event;
  /** 刷新结束（成功、失败或超时）后触发；此时“刷新中”已清除且下一次调度已重排。 */
  readonly onDidFinishRefresh = this.settleEmitter.event;

  constructor(
    private readonly local: LocalTraceProvider,
    private readonly vscodeLogs: VscodeLogProvider,
    private readonly api: WorkbuddyApiProvider,
    private readonly state: KeyValueStore,
    private readonly logger: SafeLogger,
    options: UsageServiceOptions = {}
  ) {
    this.refreshTimeoutOverride = options.refreshTimeoutMs;
  }

  async start(): Promise<void> {
    const cached = await this.state.get<UsageSnapshot>(SNAPSHOT_KEY);
    if (cached) {
      this.snapshot = cached;
      this.lastRefreshAt = cached.generatedAt;
    }
    // 先建立调度再广播缓存，保证首次状态栏 tooltip 就能读到真实的下次刷新时间。
    this.schedule();
    if (cached) {
      this.emitter.fire(cached);
    }
  }

  getSnapshot(): UsageSnapshot | undefined {
    return this.snapshot;
  }

  /** 当前自动刷新调度的真实状态，供状态栏 tooltip 展示下次刷新时间/刷新中状态。 */
  getRefreshInfo(): RefreshScheduleInfo {
    const settings = getSettings();
    const info: RefreshScheduleInfo = {
      autoRefresh: settings.autoRefresh,
      refreshing: this.running !== undefined,
      backoff: this.failures > 0
    };
    if (this.nextRefreshAt !== undefined) {
      info.nextRefreshAt = this.nextRefreshAt;
    }
    return info;
  }

  /**
   * 激活时是否需要后台刷新：从未有缓存快照时首次加载；
   * 已有缓存快照时仅在开启自动刷新且已超过自动刷新间隔时才后台刷新，
   * 否则直接展示缓存快照并交给自动刷新定时器。
   */
  shouldRefreshOnStart(now = Date.now()): boolean {
    if (!this.snapshot) {
      return true;
    }
    if (!getSettings().autoRefresh) {
      return false;
    }
    const last = this.lastRefreshAt ?? 0;
    return now >= last + this.intervalMs();
  }

  refresh(reason: 'auto' | 'manual'): Promise<UsageSnapshot> {
    if (this.disposed) {
      return Promise.reject(new Error('WorkBuddy Usage 服务已停止'));
    }
    if (this.running) {
      return this.running;
    }
    const generation = ++this.refreshEpoch;
    const run = this.executeRefresh(reason, generation);
    this.running = run;
    this.startEmitter.fire();
    return run;
  }

  private refreshTimeoutMs(): number {
    if (this.refreshTimeoutOverride !== undefined) {
      return Math.max(1, this.refreshTimeoutOverride);
    }
    // 一次刷新会顺序访问多个接口并扫描本机文件，给接口超时的 6 倍余量，范围 60 秒 ~ 5 分钟。
    return Math.max(60_000, Math.min(5 * 60_000, Math.max(1000, getSettings().requestTimeoutMs) * 6));
  }

  /**
   * 刷新生命周期：无论成功、失败还是超时，都先清掉 running（tooltip 的刷新中标记）
   * 并确保自动刷新定时链已重排，再发出结束事件，避免状态栏一直停在“刷新中…”。
   */
  private async executeRefresh(reason: 'auto' | 'manual', generation: number): Promise<UsageSnapshot> {
    let watchdog: NodeJS.Timeout | undefined;
    let snapshot: UsageSnapshot | undefined;
    try {
      const timeoutMs = this.refreshTimeoutMs();
      const timeout = new Promise<never>((_, reject) => {
        watchdog = setTimeout(() => {
          reject(new Error(`刷新超时（${Math.ceil(timeoutMs / 1000)} 秒）`));
        }, timeoutMs);
      });
      this.refreshWatchdog = watchdog;
      snapshot = await Promise.race([this.performRefresh(reason, generation), timeout]);
      return snapshot;
    } catch (err) {
      if (!this.disposed && generation === this.refreshEpoch) {
        if (reason === 'auto') {
          this.failures += 1;
        }
        this.logger.error(`刷新失败（${reason}）`, err);
      }
      throw err;
    } finally {
      if (watchdog) {
        clearTimeout(watchdog);
      }
      if (this.refreshWatchdog === watchdog) {
        this.refreshWatchdog = undefined;
      }
      const current = !this.disposed && generation === this.refreshEpoch;
      if (current) {
        // 先清除“刷新中”，并让未决的旧采集结果过期，再通知状态栏，保证监听者读到真实的下次刷新时间。
        this.running = undefined;
        this.refreshEpoch += 1;
        if (!this.timer && getSettings().autoRefresh) {
          this.schedule();
        }
        if (snapshot) {
          try {
            this.emitter.fire(snapshot);
          } catch (err) {
            this.logger.warn(`刷新结果广播异常：${err instanceof Error ? err.message : String(err)}`);
          }
        }
        try {
          this.settleEmitter.fire();
        } catch (err) {
          this.logger.warn(`刷新完成通知异常：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  async clearCache(): Promise<void> {
    await Promise.all([
      this.state.delete(SNAPSHOT_KEY),
      this.state.set(WATERMARK_KEY, {})
    ]);
    this.snapshot = undefined;
    this.vscodeLogs.reset();
    await this.refresh('manual');
  }

  private async performRefresh(reason: 'auto' | 'manual', generation: number): Promise<UsageSnapshot> {
    const settings = getSettings();
    const stamp = Date.now();
    const records: UsageRecord[] = [];
    const billing: BillingRow[] = [];
    const health: SourceHealth[] = [];
    let credits: CreditSummary | undefined;

    if (settings.mode === 'local' || settings.mode === 'hybrid') {
      const local = await this.local.collect(settings);
      records.push(...local.records);
      health.push(local.health);
    }
    if (settings.mode === 'api' || settings.mode === 'hybrid') {
      const api = await this.api.collect(settings);
      billing.push(...api.billing);
      credits = api.credits;
      health.push(api.health);
    }
    if (settings.scanVscodeLogs && (settings.mode === 'local' || settings.mode === 'hybrid')) {
      const logs = await this.vscodeLogs.collect(settings);
      if (logs.records.length > 0) {
        // 账单接口带模型名，日志只有 requestId；按 requestId 回填，保证「最近请求」显示正确模型。
        const modelById = new Map(billing.filter((r) => r.requestId).map((r) => [r.requestId, r.model] as const));
        for (const record of logs.records) {
          const model = record.requestId ? modelById.get(record.requestId) : undefined;
          if (model && model !== 'unknown') {
            record.model = model;
          }
        }
      }
      records.push(...logs.records);
      health.push(logs.health);
    }

    const snapshot = this.aggregate(records, billing, credits, health, settings.mode, settings.scanDays, settings.maxRecentRows, stamp);
    if (this.disposed || generation !== this.refreshEpoch) {
      throw new Error('刷新已过期');
    }
    await this.state.set(SNAPSHOT_KEY, snapshot);
    if (this.disposed || generation !== this.refreshEpoch) {
      throw new Error('刷新已过期');
    }

    this.snapshot = snapshot;
    if (health.every((h) => h.ok)) {
      this.failures = 0;
    } else if (reason === 'auto') {
      this.failures++;
    }
    this.logger.info(
      `刷新完成（${reason}）：token=${snapshot.totals.totalTokens}，积分剩余=${credits?.remaining ?? 'N/A'}，数据源异常=${health.filter((h) => !h.ok).length}`
    );
    this.lastRefreshAt = Date.now();
    this.schedule();
    return snapshot;
  }

  private aggregate(
    records: UsageRecord[],
    billing: BillingRow[],
    creditsInput: CreditSummary | undefined,
    health: SourceHealth[],
    mode: UsageSnapshot['mode'],
    scanDays: number,
    maxRecentRows: number,
    stamp: number
  ): UsageSnapshot {
    const cutoff = scanDays > 0 ? stamp - scanDays * 24 * 60 * 60 * 1000 : 0;
    const inRange = records.filter((r) => !cutoff || r.ts >= cutoff);

    const totals: UsageTotals = inRange.reduce(
      (acc, r) => {
        acc.inputTokens += r.inputTokens;
        acc.outputTokens += r.outputTokens;
        acc.cachedTokens += r.cachedTokens;
        acc.totalTokens += r.totalTokens;
        acc.calls += 1;
        return acc;
      },
      { inputTokens: 0, outputTokens: 0, cachedTokens: 0, totalTokens: 0, calls: 0 }
    );

    const dayMap = new Map<string, DayBucket>();
    const ensureDay = (date: string): DayBucket => {
      let bucket = dayMap.get(date);
      if (!bucket) {
        bucket = { date, tokens: 0, input: 0, output: 0, cached: 0, calls: 0, credit: 0 };
        dayMap.set(date, bucket);
      }
      return bucket;
    };
    const dateKey = (ts: number): string => {
      const d = new Date(ts);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    for (const r of inRange) {
      const bucket = ensureDay(dateKey(r.ts));
      bucket.tokens += r.totalTokens;
      bucket.input += r.inputTokens;
      bucket.output += r.outputTokens;
      bucket.cached += r.cachedTokens;
      bucket.calls += 1;
    }
    const billingInRange = billing.filter((r) => !cutoff || r.requestTime >= cutoff);
    const billingTotal = billingInRange.reduce((sum, r) => sum + r.credit, 0);
    for (const r of billingInRange) {
      ensureDay(dateKey(r.requestTime)).credit += r.credit;
    }

    // 今日（本机时区）维度：按日桶取今天，积分来自账单、Token 来自本地记录。
    const todayKey = dateKey(stamp);
    const todayBucket = dayMap.get(todayKey);

    // 今日按模型聚合：积分来自今日账单行，Token/请求数来自今日本地记录，按模型名合并。
    const todayByModel = new Map<string, TodayModelBucket>();
    const ensureTodayModel = (model: string) => {
      const key = model || 'unknown';
      let item = todayByModel.get(key);
      if (!item) {
        item = { model: key, credit: 0, tokens: 0, calls: 0 };
        todayByModel.set(key, item);
      }
      return item;
    };
    for (const r of inRange) {
      if (dateKey(r.ts) !== todayKey) continue;
      const item = ensureTodayModel(r.model || 'unknown');
      item.tokens += r.totalTokens;
      item.calls += 1;
    }
    for (const r of billingInRange) {
      if (dateKey(r.requestTime) !== todayKey) continue;
      ensureTodayModel(r.model || 'unknown').credit += r.credit;
    }

    const today: TodayUsage = {
      credit: todayBucket?.credit ?? 0,
      tokens: todayBucket?.tokens ?? 0,
      input: todayBucket?.input ?? 0,
      output: todayBucket?.output ?? 0,
      calls: todayBucket?.calls ?? 0,
      byModel: [...todayByModel.values()].sort((a, b) => (b.credit - a.credit) || (b.tokens - a.tokens))
    };

    const modelMap = new Map<string, { tokens: number; calls: number }>();
    for (const r of inRange) {
      const key = r.model || 'unknown';
      const item = modelMap.get(key) ?? { tokens: 0, calls: 0 };
      item.tokens += r.totalTokens;
      item.calls += 1;
      modelMap.set(key, item);
    }
    const byModel = [...modelMap.entries()]
      .map(([model, value]) => ({ model, ...value }))
      .sort((a, b) => b.tokens - a.tokens);

    const recentMap = new Map<string, RecentRow>();
    const localByRequestId = new Map<string, RecentRow>();
    for (const r of inRange) {
      const key = r.requestId ? `local|${r.requestId}` : `local|${r.ts}-${r.model}-${r.totalTokens}`;
      const row: RecentRow = {
        time: r.ts,
        requestId: r.requestId ?? '',
        model: r.model ?? 'unknown',
        tokens: r.totalTokens,
        source: r.source
      };
      const prev = recentMap.get(key);
      if (!prev || row.time >= prev.time) {
        recentMap.set(key, row);
      }
      if (r.requestId) {
        const prevById = localByRequestId.get(r.requestId);
        if (!prevById || row.time >= prevById.time) {
          localByRequestId.set(r.requestId, row);
        }
      }
    }
    // 账单同一 requestId 可能对应多条不同时间/积分的分期记录：按 (requestId, requestTime) 分别保留，
    // 本地 Token 只挂到时间最接近的那一条，避免积分被覆盖或 Token 被重复显示。
    const billingByRequestId = new Map<string, BillingRow[]>();
    for (const r of billingInRange) {
      const key = r.requestId
        ? `billing|${r.requestId}|${r.requestTime}`
        : `billing|${r.requestTime}-${r.model}-${r.credit}`;
      recentMap.set(key, {
        time: r.requestTime,
        requestId: r.requestId,
        model: r.model,
        tokens: 0,
        credit: r.credit,
        source: 'billing'
      });
      if (r.requestId) {
        const list = billingByRequestId.get(r.requestId) ?? [];
        list.push(r);
        billingByRequestId.set(r.requestId, list);
      }
    }
    for (const [requestId, rows] of billingByRequestId) {
      const local = localByRequestId.get(requestId);
      if (!local || rows.length === 0) continue;
      let best: BillingRow | undefined;
      let bestDiff = Infinity;
      for (const row of rows) {
        const diff = Math.abs(row.requestTime - local.time);
        if (diff < bestDiff) {
          bestDiff = diff;
          best = row;
        }
      }
      if (!best) continue;
      const target = recentMap.get(`billing|${best.requestId}|${best.requestTime}`);
      if (target) {
        target.tokens = local.tokens;
        if (local.model && local.model !== 'unknown') {
          target.model = local.model;
        }
        target.source = local.source;
      }
      recentMap.delete(`local|${requestId}`);
    }
    const recent = [...recentMap.values()].sort((a, b) => b.time - a.time).slice(0, maxRecentRows);

    let credits = creditsInput;
    if (credits && !credits.used && billingTotal > 0) {
      credits = {
        ...credits,
        used: billingTotal,
        percent: credits.total > 0 ? Math.min(100, (billingTotal / credits.total) * 100) : credits.percent
      };
    }

    const snapshot: UsageSnapshot = {
      generatedAt: stamp,
      mode,
      today,
      totals,
      byDay: [...dayMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
      byModel,
      recent,
      health,
      degraded: health.some((h) => !h.ok)
    };
    if (credits) {
      snapshot.credits = credits;
    }
    return snapshot;
  }

  private intervalMs(): number {
    const settings = getSettings();
    const base = settings.refreshIntervalSeconds * 1000;
    const backoff = this.failures > 0 ? Math.min(64, 2 ** this.failures) : 1;
    return Math.min(30 * 60 * 1000, base * backoff);
  }

  /** 距下一次自动刷新到期的剩余毫秒数；无历史记录时按完整间隔计。 */
  private remainingMs(): number {
    if (!this.lastRefreshAt) {
      return this.intervalMs();
    }
    return Math.max(0, this.lastRefreshAt + this.intervalMs() - Date.now());
  }

  private schedule(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.nextRefreshAt = undefined;
    const settings = getSettings();
    if (!settings.autoRefresh) {
      return;
    }
    const delay = this.remainingMs();
    this.nextRefreshAt = Date.now() + delay;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.nextRefreshAt = undefined;
      void this.onTimer();
    }, delay);
  }

  private async onTimer(): Promise<void> {
    if (!getSettings().autoRefresh) {
      return;
    }
    await this.runAutoRefresh();
  }

  private async runAutoRefresh(): Promise<void> {
    try {
      await this.refresh('auto');
    } catch {
      // executeRefresh 已记录失败并清除“刷新中”状态，事件循环也不应因未处理的拒绝而中断。
    }
    // 成功路径已在 executeRefresh 中重排；这里兜底，避免去重或异常导致定时链中断。
    if (!this.disposed && !this.timer && getSettings().autoRefresh) {
      this.schedule();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.refreshEpoch += 1;
    this.running = undefined;
    if (this.refreshWatchdog) {
      clearTimeout(this.refreshWatchdog);
      this.refreshWatchdog = undefined;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.nextRefreshAt = undefined;
    this.emitter.dispose();
    this.startEmitter.dispose();
    this.settleEmitter.dispose();
  }
}
