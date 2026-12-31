import {
  atom,
  Badge,
  Button,
  Callout,
  Card,
  CodeView,
  Collapsible,
  EmptyState,
  Heading,
  Input,
  Link,
  List,
  ListItem,
  plugin,
  Progress,
  read,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Table,
  Text,
  type PanelContext,
  type TableColumn,
  type TableRow,
  type Tone
} from 'orca';
import { compact, creditCnySuffix, formatCredit, formatPercent } from './core/format';
import {
  checkinMark,
  describeNextCheck,
  formatDateTime,
  formatExpiry,
  travelMark
} from './core/statusBar';
import type { PanelState } from './protocol';
import type { RewardSnapshot } from './core/types';

const state = atom<PanelState | null>(null);
const busy = atom(false);
const refreshing = atom(false);
const refreshResult = atom<{ ok: true; time: string } | { ok: false; error: string } | null>(null);
const errorText = atom('');
const uid = atom('uid', '', { persist: 'plugin' });
// Tokens are deliberately unkeyed: they never persist in storage or across reloads.
const accessToken = atom('');
const refreshToken = atom('');

async function run<T>(fn: () => Promise<T>, setBusy = true): Promise<T | undefined> {
  if (setBusy) {
    set(busy, true);
  }
  set(errorText, '');
  try {
    return await fn();
  } catch (err) {
    set(errorText, err instanceof Error ? err.message : String(err));
    return undefined;
  } finally {
    if (setBusy) {
      set(busy, false);
    }
  }
}

function clockTime(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

async function refresh(): Promise<void> {
  if (read(refreshing) || read(busy)) {
    return;
  }
  set(refreshing, true);
  set(refreshResult, null);
  set(errorText, '');
  try {
    const next = await plugin.request('usage.refresh');
    if (next) {
      set(state, next);
    }
    set(refreshResult, { ok: true, time: clockTime() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    set(refreshResult, { ok: false, error: message || '未知错误' });
  } finally {
    set(refreshing, false);
  }
}

function runRewards(): void {
  void run(() => plugin.request('usage.runRewardsNow')).then((next) => {
    if (next) {
      set(state, next);
    }
  });
}

function saveCredentials(): void {
  void run(() => plugin.request('usage.setCredentials', {
    uid: read(uid),
    accessToken: read(accessToken),
    refreshToken: read(refreshToken)
  })).then((next) => {
    if (next) {
      set(state, next);
      set(accessToken, '');
      set(refreshToken, '');
    }
  });
}

function clearCredentials(): void {
  void run(() => plugin.request('usage.clearCredentials')).then((next) => {
    if (next) {
      set(state, next);
      set(uid, '');
      set(accessToken, '');
      set(refreshToken, '');
    }
  });
}

function clearCache(): void {
  void run(() => plugin.request('usage.clearCache')).then((next) => {
    if (next) {
      set(state, next);
    }
  });
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('usage.changed', (payload) => set(state, payload)));
  void run(() => plugin.request('usage.get'), false).then((next) => {
    if (next) {
      set(state, next);
    }
  });
}

const MODEL_COLUMNS: readonly TableColumn[] = [
  { key: 'model', label: '模型', minWidth: 'sm' },
  { key: 'credit', label: '积分', align: 'end' },
  { key: 'tokens', label: 'Token', align: 'end' },
  { key: 'calls', label: '请求', align: 'end', hideBelow: 'md' }
];

const DAY_COLUMNS: readonly TableColumn[] = [
  { key: 'date', label: '日期' },
  { key: 'tokens', label: 'Token', align: 'end' },
  { key: 'credit', label: '积分', align: 'end' },
  { key: 'calls', label: '请求', align: 'end', hideBelow: 'md' }
];

const RECENT_COLUMNS: readonly TableColumn[] = [
  { key: 'time', label: '时间' },
  { key: 'model', label: '模型', minWidth: 'sm' },
  { key: 'tokens', label: 'Token', align: 'end' },
  { key: 'credit', label: '积分', align: 'end' },
  { key: 'source', label: '来源', align: 'end', hideBelow: 'md' }
];

function todayModelRows(s: PanelState): TableRow[] {
  return (s.snapshot?.today.byModel ?? []).map((m) => ({
    key: m.model,
    cells: {
      model: m.model,
      credit: formatCredit(m.credit),
      tokens: compact(m.tokens),
      calls: m.calls
    }
  }));
}

function dayRows(s: PanelState): TableRow[] {
  return [...(s.snapshot?.byDay ?? [])].reverse().slice(0, 14).map((d) => ({
    key: d.date,
    cells: {
      date: d.date,
      tokens: compact(d.tokens),
      credit: formatCredit(d.credit),
      calls: d.calls
    }
  }));
}

function recentRows(s: PanelState): TableRow[] {
  return (s.snapshot?.recent ?? []).map((r, i) => ({
    key: `${r.time}-${r.requestId}-${i}`,
    cells: {
      time: new Date(r.time).toLocaleString(),
      model: r.model,
      tokens: r.tokens ? compact(r.tokens) : '-',
      credit: r.credit !== undefined ? formatCredit(r.credit) : '-',
      source: r.source
    }
  }));
}

function markTone(mark: string): Tone {
  if (mark === '✓') {
    return 'success';
  }
  return mark === '⚠' ? 'danger' : 'neutral';
}

function rewardAutoEnabled(reward: RewardSnapshot): boolean {
  return Boolean(reward.enabled.checkin || reward.enabled.travel);
}

function nextCheckLabel(reward: RewardSnapshot, now: number): string {
  if (!rewardAutoEnabled(reward)) {
    return '自动检查已暂停';
  }
  return describeNextCheck(reward, now, false) || '下次检查时间待定';
}

export default function Panel() {
  const s = read(state);
  const isBusy = read(busy);
  const isRefreshing = read(refreshing);
  const refreshNote = read(refreshResult);
  const err = read(errorText);

  if (!s) {
    return (
      <Stack gap="md">
        <Heading level={2}>WorkBuddy 用量</Heading>
        <EmptyState title="正在加载用量数据" description="首次采集本机记录与积分余额中…" icon="bar-chart-3" />
      </Stack>
    );
  }

  const now = Date.now();
  const snap = s.snapshot;
  const credit = snap?.credits;
  const remainPct = credit && credit.total > 0
    ? Math.max(0, Math.min(100, (credit.remaining / credit.total) * 100))
    : 0;
  const hitRate = snap && snap.totals.inputTokens > 0
    ? (snap.totals.cachedTokens / snap.totals.inputTokens) * 100
    : 0;
  const failed = (snap?.health ?? []).filter((h) => !h.ok);
  const reward = s.rewards;
  const packages = credit?.packages ?? [];
  const nearestExpiry = packages
    .filter((p) => p.expireAt !== undefined && Number.isFinite(p.expireAt))
    .map((p) => p.expireAt as number)
    .sort((a, b) => a - b)[0];
  const checkinTone: Tone = markTone(reward ? checkinMark(reward.checkin.lastAction) : '');
  const travelTone: Tone = markTone(reward ? travelMark(reward.travel.lastAction) : '');
  const today = snap?.today;
  const totals = snap?.totals;
  const scanDays = s.scanDays || '全部';

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading level={2}>WorkBuddy 用量</Heading>
        <Badge tone={snap?.degraded ? 'warning' : 'accent'}>
          {isRefreshing ? '刷新中' : isBusy ? '处理中' : snap ? '已加载' : '无数据'}
        </Badge>
      </Row>

      <Row gap="xs" wrap align="center">
        <Button icon="refresh" onPress={refresh} disabled={isBusy || isRefreshing}>
          {isRefreshing ? '刷新中…' : '立即刷新'}
        </Button>
        {isRefreshing ? <Spinner label="正在刷新用量数据" labelHidden /> : null}
        {refreshNote?.ok ? <Badge tone="success">已刷新 {refreshNote.time}</Badge> : null}
        <Link href={s.officialUsageUrl}>打开官方用量页</Link>
      </Row>

      {refreshNote && !refreshNote.ok ? (
        <Callout tone="danger" title="刷新失败" icon="warning">
          <Text>{refreshNote.error}</Text>
        </Callout>
      ) : null}

      {err ? <Callout tone="danger" title="操作失败" icon="warning"><Text>{err}</Text></Callout> : null}

      {failed.length > 0 ? (
        <Callout tone="warning" title="部分数据源异常" icon="warning">
          <Text>{failed.map((h) => `${h.key}: ${h.message}`).join('；')}</Text>
          <Text muted size="xs">已保留上一次有效数据，不会把用量误显示为 0。</Text>
        </Callout>
      ) : null}

      <Card
        title="积分余额"
        description={credit ? `更新于 ${formatDateTime(credit.updatedAt, false)}` : undefined}
      >
        {credit ? (
          <Stack gap="sm">
            <Row justify="between" align="center" gap="sm" wrap>
              <Text weight="semibold">
                {formatCredit(credit.remaining)} / {formatCredit(credit.total)}
              </Text>
              <Badge tone={remainPct <= 20 ? 'warning' : 'accent'}>
                剩余可用 {formatPercent(remainPct)}
              </Badge>
            </Row>
            <Progress label="剩余可用" value={remainPct} />
            <Row justify="between" align="center" gap="sm" wrap>
              <Text muted size="xs">
                已用 {formatCredit(credit.used)}（{formatPercent(credit.percent)}）
              </Text>
              {nearestExpiry !== undefined ? (
                <Text muted size="xs">最近到期：{formatExpiry(nearestExpiry, now)}</Text>
              ) : null}
            </Row>
          </Stack>
        ) : (
          <Stack gap="xs">
            <Text muted>N/A</Text>
            <Text muted size="xs">未获取积分余额：检查凭据或切换到 local 模式</Text>
          </Stack>
        )}
      </Card>

      <Card
        title="额度构成（到期 / 下次刷新）"
        description={packages.length > 0 ? `${packages.length} 个额度包` : undefined}
      >
        {packages.length > 0 ? (
          <List label="额度构成">
            {packages.map((p, index) => (
              <ListItem
                key={`${p.name}-${p.code ?? ''}-${index}`}
                title={p.name}
                description={`${formatCredit(p.remaining)}/${formatCredit(p.total)} · ${p.expireAt ? formatExpiry(p.expireAt, now) : '无到期时间'}`}
              />
            ))}
          </List>
        ) : (
          <Text muted size="xs">暂无额度包数据</Text>
        )}
      </Card>

      <Card title="今日消耗" description="今日 ⊂ 下方统计周期">
        <Stack gap="xs">
          <Text weight="semibold">
            积分 {formatCredit(today?.credit ?? 0)}{creditCnySuffix(today?.credit ?? 0)} · Token {compact(today?.tokens ?? 0)}（{today?.calls ?? 0} 次请求）
          </Text>
          <Text muted size="xs">
            输入 {compact(today?.input ?? 0)} + 输出 {compact(today?.output ?? 0)} = 总量 {compact(today?.tokens ?? 0)}
          </Text>
        </Stack>
      </Card>

      <Card title={`统计 Token（近 ${scanDays} 天）`} description={`${totals?.calls ?? 0} 次请求`}>
        <Stack gap="xs">
          <Text weight="semibold">{compact(totals?.totalTokens ?? 0)}</Text>
          <Text muted size="xs">
            输入 {compact(totals?.inputTokens ?? 0)} + 输出 {compact(totals?.outputTokens ?? 0)} = 总量 {compact(totals?.totalTokens ?? 0)} · 缓存命中 {compact(totals?.cachedTokens ?? 0)}（{formatPercent(hitRate)}）
          </Text>
        </Stack>
      </Card>

      <Row justify="between" align="center" gap="sm" wrap>
        <Text muted size="xs">
          更新于 {snap ? formatDateTime(snap.generatedAt, true) : '-'}
        </Text>
        {snap?.degraded ? <Badge tone="warning">部分数据源异常</Badge> : null}
      </Row>

      <Card
        title="每日福利"
        description={reward
          ? (reward.pausedUntilTomorrow ? '今日已完成，自动巡检暂停至次日' : '自动签到与猫猫旅行（幂等）')
          : '尚未初始化'}
      >
        <Stack gap="sm">
          <Row gap="xs" wrap align="center">
            <Button variant="outline" icon="play" onPress={runRewards} disabled={isBusy}>立即执行</Button>
            {reward && Number.isFinite(reward.checkin.streakDays) && reward.checkin.streakDays > 0
              ? <Badge tone="success">连签 {reward.checkin.streakDays} 天</Badge>
              : null}
            {reward?.pausedUntilTomorrow ? <Badge>今日已完成</Badge> : null}
            {reward ? (
              <Badge tone={rewardAutoEnabled(reward) ? 'accent' : 'neutral'}>
                {rewardAutoEnabled(reward) ? '自动巡检开启' : '自动巡检已暂停'}
              </Badge>
            ) : null}
          </Row>

          {reward ? (
            <Stack gap="xs">
              <Row gap="xs" align="center" wrap>
                <Badge tone={checkinTone}>{checkinMark(reward.checkin.lastAction)}</Badge>
                <Text size="sm">
                  签到：{reward.checkin.message}{reward.checkin.lastCredit > 0 ? `（+${reward.checkin.lastCredit}）` : ''}
                </Text>
                {reward.checkin.lastDate ? <Text muted size="xs">{reward.checkin.lastDate}</Text> : null}
              </Row>
              <Row gap="xs" align="center" wrap>
                <Badge tone={travelTone}>{travelMark(reward.travel.lastAction)}</Badge>
                <Text size="sm">
                  旅行：{reward.travel.message}{reward.travel.lastCredit > 0 ? `（+${reward.travel.lastCredit}）` : ''}
                </Text>
                {reward.travel.lastClaimDate ? <Text muted size="xs">{reward.travel.lastClaimDate}</Text> : null}
              </Row>
              <Text muted size="xs">⏱ 下次自动检查：{nextCheckLabel(reward, now)}</Text>
            </Stack>
          ) : (
            <Text muted size="xs">尚未初始化每日福利状态</Text>
          )}
        </Stack>
      </Card>

      <Collapsible title="今日按模型消耗" description={`${todayModelRows(s).length} 个模型`}>
        {todayModelRows(s).length > 0
          ? <Table label="今日模型消耗" columns={MODEL_COLUMNS} rows={todayModelRows(s)} maxHeight="sm" emptyText="今日暂无请求" />
          : <Text muted size="xs">今日暂无请求记录</Text>}
      </Collapsible>

      <Collapsible title="近 14 天趋势" description="Token 与积分双维度（表格视图）">
        {dayRows(s).length > 0
          ? <Table label="近 14 天趋势" columns={DAY_COLUMNS} rows={dayRows(s)} maxHeight="sm" emptyText="暂无趋势数据" />
          : <Text muted size="xs">暂无趋势数据</Text>}
      </Collapsible>

      <Collapsible title="最近请求" description={`${recentRows(s).length} 条`}>
        {recentRows(s).length > 0
          ? <Table label="最近请求" columns={RECENT_COLUMNS} rows={recentRows(s)} maxHeight="md" emptyText="暂无请求" />
          : <Text muted size="xs">暂无请求记录</Text>}
      </Collapsible>

      <Separator />

      <Collapsible title="API 凭据" description={`来源：${s.credentialSource}${s.credentialStored ? ' · 已保存手动凭据' : ''}`}>
        <Stack gap="xs">
          <Text muted size="xs">
            默认只读本机 WorkBuddy 登录快照。切换到「Orca 加密存储」后可在此录入 uid 与令牌，凭据仅写入 Orca 加密存储，绝不写入设置或日志。
          </Text>
          <Input label="uid" value={read(uid)} onChange={(v) => set(uid, v)} placeholder="账号 uid" />
          <Input label="accessToken" type="password" value={read(accessToken)} onChange={(v) => set(accessToken, v)} placeholder="仅保存在 Orca 加密存储" />
          <Input label="refreshToken（可选）" type="password" value={read(refreshToken)} onChange={(v) => set(refreshToken, v)} placeholder="可留空" />
          <Row gap="xs" wrap>
            <Button onPress={saveCredentials} disabled={isBusy || !read(uid) || !read(accessToken)}>保存凭据</Button>
            <Button variant="outline" tone="danger" onPress={clearCredentials} disabled={isBusy || !s.credentialStored}>清除凭据</Button>
          </Row>
        </Stack>
      </Collapsible>

      <Collapsible title="缓存与诊断">
        <Stack gap="xs">
          <Button variant="outline" icon="delete" onPress={clearCache} disabled={isBusy}>清除本地缓存并全量重扫</Button>
          <Text muted size="xs">诊断信息已脱敏，可在反馈问题时附上；不会包含令牌或 Cookie。</Text>
          <CodeView code={s.diagnostics} language="json" label="脱敏诊断信息" maxHeight="sm" />
        </Stack>
      </Collapsible>
    </Stack>
  );
}
