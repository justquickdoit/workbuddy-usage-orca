import { compact, creditCnySuffix, formatCredit, formatPercent } from './format';
import type { CreditSummary, ExtensionSettings, RewardSnapshot, UsageSnapshot } from './types';

export type StatusBarTone = 'neutral' | 'accent' | 'warning' | 'danger';

export interface StatusBarState {
  text: string;
  tooltip: string;
  tone: StatusBarTone;
  visible: boolean;
}

/**
 * 自动刷新调度器的真实状态：下一次实际执行时间（已计入指数退避）、
 * 当前是否正在刷新、自动刷新开关与是否处于失败退避。
 */
export interface StatusBarRefreshInfo {
  autoRefresh: boolean;
  refreshing?: boolean;
  nextRefreshAt?: number;
  backoff?: boolean;
}

/** Orca 宿主对状态栏文本与 tooltip 的硬上限（见 plugin-status-bar-item-contribution）。 */
export const STATUS_BAR_TEXT_MAX = 64;
export const STATUS_BAR_TOOLTIP_MAX = 256;

function remainPercent(credit: CreditSummary | undefined): number {
  if (!credit || credit.total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, (credit.remaining / credit.total) * 100));
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatDate(ts: number): string {
  if (!Number.isFinite(ts)) {
    return '-';
  }
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatClock(ts: number): string {
  if (!Number.isFinite(ts)) {
    return '--:--';
  }
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatDateTime(ts: number, withSeconds = true): string {
  if (!Number.isFinite(ts)) {
    return '-';
  }
  const d = new Date(ts);
  const base = `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return withSeconds ? `${base}:${pad2(d.getSeconds())}` : base;
}

/** 额度到期时间：YYYY-MM-DD（N天后）/（N小时后）/ 已到期，与 VS Code 版一致。 */
export function formatExpiry(ts: number, now = Date.now()): string {
  const day = formatDate(ts);
  const diff = ts - now;
  if (diff <= 0) {
    return `${day} 已到期`;
  }
  const days = Math.ceil(diff / 86400000);
  if (days <= 1) {
    const hours = Math.max(1, Math.ceil(diff / 3600000));
    return `${day}（${hours}小时后）`;
  }
  return `${day}（${days}天后）`;
}

export function shortExpiry(ts: number, now = Date.now()): string {
  const diff = ts - now;
  if (diff <= 0) {
    return '已到期';
  }
  const days = Math.ceil(diff / 86400000);
  if (days <= 1) {
    return `${Math.max(1, Math.ceil(diff / 3600000))}小时后`;
  }
  return `${days}天后`;
}

/** 纯文本进度条：▰ 表示剩余额度，▱ 表示已用额度（10 段）。 */
export function buildCreditBar(remainPct: number): string {
  const segments = 10;
  const safe = Math.max(0, Math.min(100, Number.isFinite(remainPct) ? remainPct : 0));
  const filled = Math.round((safe / 100) * segments);
  return '▰'.repeat(filled) + '▱'.repeat(segments - filled);
}

export function checkinMark(action: string): string {
  if (action === 'claimed' || action === 'already') {
    return '✓';
  }
  return action === 'error' ? '⚠' : '○';
}

export function travelMark(action: string): string {
  if (action === 'claimed') {
    return '✓';
  }
  if (action === 'traveling') {
    return '…';
  }
  return action === 'error' ? '⚠' : '○';
}

export function describeNextCheck(reward: RewardSnapshot, now: number, compactMode: boolean): string {
  if (!Number.isFinite(reward.nextCheckAt) || reward.nextCheckAt <= 0) {
    return '';
  }
  const leftMs = reward.nextCheckAt - now;
  if (reward.pausedUntilTomorrow) {
    const resume = new Date(reward.nextCheckAt);
    const midnight = new Date(resume.getFullYear(), resume.getMonth(), resume.getDate()).getTime();
    if (now >= midnight) {
      return compactMode ? '新的一天,待恢复' : '新的一天，等待恢复检查';
    }
    return compactMode
      ? `明日${formatClock(reward.nextCheckAt)}恢复`
      : `今日福利已完成，明日 ${formatClock(reward.nextCheckAt)} 恢复`;
  }
  if (leftMs <= 0) {
    return '即将检查';
  }
  const mins = Math.max(1, Math.ceil(leftMs / 60000));
  const at = formatClock(reward.nextCheckAt);
  return compactMode ? `${at}检查` : `${at} · 约 ${mins} 分钟后`;
}

/** 每日福利异常提醒：仅在签到/旅行任一动作报错时出现，正常状态留给右侧栏面板展示。 */
function rewardAlert(reward: RewardSnapshot | undefined): string | undefined {
  if (!reward) {
    return undefined;
  }
  return reward.checkin.lastAction === 'error' || reward.travel.lastAction === 'error'
    ? '⚠ 每日福利异常'
    : undefined;
}

/** 自动刷新状态文案：显示调度器真实的下一次执行时间，退避/刷新中/关闭时给出对应状态。 */
export function describeAutoRefresh(
  settings: ExtensionSettings,
  refresh: StatusBarRefreshInfo | undefined
): string {
  const enabled = refresh ? refresh.autoRefresh : settings.autoRefresh;
  if (!enabled) {
    return '自动刷新已关闭';
  }
  if (refresh?.refreshing) {
    return '刷新中…';
  }
  if (refresh && Number.isFinite(refresh.nextRefreshAt) && (refresh.nextRefreshAt ?? 0) > 0) {
    return `下次刷新 ${formatClock(refresh.nextRefreshAt as number)}${refresh.backoff ? '（退避）' : ''}`;
  }
  return '下次刷新时间待定';
}

/**
 * Orca 状态栏 tooltip 是 Radix Tooltip 的纯文本节点（无 Markdown / 富文本 / 换行排版），
 * 且宿主硬限制 256 字符。tooltip 只保留关键/紧急信息：标题、余额与剩余百分比、异常提醒、
 * 自动刷新状态（下次刷新时间/关闭/刷新中）、打开面板提示；额度包、今日消耗、Token 统计、
 * 福利状态等详细用量一律留给右侧栏面板展示。正常数据下为一段短单行文案，远低于宿主上限。
 */
export function renderStatusBar(
  snapshot: UsageSnapshot | undefined,
  rewards: RewardSnapshot | undefined,
  settings: ExtensionSettings,
  _now = Date.now(),
  refresh?: StatusBarRefreshInfo
): StatusBarState {
  const credit = snapshot?.credits;
  const remainPct = remainPercent(credit);
  const usedPercent = credit?.percent ?? 0;
  const warn = Boolean(snapshot?.degraded) ||
    (settings.warnCreditsBelow > 0 && credit !== undefined && credit.remaining < settings.warnCreditsBelow) ||
    usedPercent >= settings.warnUsagePercent;
  const tone: StatusBarTone = warn ? 'warning' : snapshot ? 'neutral' : 'accent';
  const hint = '点击打开面板看详情';
  const refreshNote = describeAutoRefresh(settings, refresh);

  if (!snapshot) {
    return {
      text: clip('WB 加载中…', STATUS_BAR_TEXT_MAX),
      tooltip: clip(`WorkBuddy 用量｜加载中…｜${refreshNote}｜${hint}`, STATUS_BAR_TOOLTIP_MAX),
      tone,
      visible: settings.statusBarEnabled
    };
  }

  const today = snapshot.today;
  const todayCny = creditCnySuffix(today.credit);
  const todayText = `今${formatCredit(today.credit)}${todayCny}/${compact(today.tokens)}tok`;
  let text: string;
  switch (settings.statusBarFormat) {
    case 'credits':
      text = credit ? `WB ${formatCredit(credit.remaining)} (${formatPercent(remainPct)}) · ${todayText}` : `WB 余额N/A · ${todayText}`;
      break;
    case 'tokens':
      text = `WB ${compact(snapshot.totals.totalTokens)}tok · ${todayText}`;
      break;
    case 'percent':
      text = credit ? `WB 剩余${formatPercent(remainPct)} · ${todayText}` : `WB 余额N/A · ${todayText}`;
      break;
    default:
      text = credit
        ? `WB ${formatCredit(credit.remaining)}/${formatCredit(credit.total)} · ${todayText}`
        : `WB 余额N/A · ${todayText}`;
  }

  const balance = credit
    ? `余额 ${formatCredit(credit.remaining)}/${formatCredit(credit.total)}（剩 ${formatPercent(remainPct)}）`
    : '余额未获取（检查凭据）';
  const alerts: string[] = [];
  if (credit && settings.warnCreditsBelow > 0 && credit.remaining < settings.warnCreditsBelow) {
    alerts.push('⚠ 积分偏低');
  }
  if (credit && usedPercent >= settings.warnUsagePercent) {
    alerts.push(`⚠ 额度已用 ${formatPercent(usedPercent)}`);
  }
  if (snapshot.degraded) {
    alerts.push('⚠ 部分数据源异常');
  }
  const rewardNote = rewardAlert(rewards);
  if (rewardNote) {
    alerts.push(rewardNote);
  }
  const tooltip = clip(['WorkBuddy 用量', balance, ...alerts, refreshNote, hint].join('｜'), STATUS_BAR_TOOLTIP_MAX);

  return {
    text: clip(text, STATUS_BAR_TEXT_MAX),
    tooltip,
    tone,
    visible: settings.statusBarEnabled
  };
}
