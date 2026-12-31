import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing';
import * as panel from './panel';
import { sampleState } from './fixture';
import type { PanelState } from './protocol';

let view: TestPanel | undefined;
afterEach(() => view?.unmount());

test('renders usage overview and handles refresh plus worker posts', async () => {
  let refreshed = 0;
  const current: PanelState = sampleState();
  const host = mockHost({
    requests: {
      'usage.get': () => current,
      'usage.refresh': () => {
        refreshed += 1;
        return current;
      }
    }
  });
  view = await mount(panel, { host });
  assert.ok(view.find({ text: /312\.50/ }));
  assert.ok(view.find({ text: /每日福利/ }));
  assert.equal(view.find({ text: '状态栏刷新' }), null);

  await view.press({ text: '立即刷新' });
  assert.equal(refreshed, 1);
  assert.ok(view.find({ text: /已加载/ }));
  assert.ok(view.find({ text: /已刷新 \d{2}:\d{2}/ }), '刷新成功后应显示已刷新时间');

  await view.post('usage.changed', sampleState());
  assert.ok(view.find({ text: /已加载/ }));
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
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

test('clicking refresh shows immediate in-progress state and blocks duplicate clicks', async () => {
  let resolveRefresh!: (value: PanelState) => void;
  const pendingRefresh = new Promise<PanelState>((resolve) => {
    resolveRefresh = resolve;
  });
  let refreshCalls = 0;
  const host = mockHost({
    requests: {
      'usage.get': () => sampleState(),
      'usage.refresh': () => {
        refreshCalls += 1;
        return pendingRefresh;
      }
    }
  });
  view = await mount(panel, { host });

  const pressing = view.press({ text: '立即刷新' });
  await waitFor(() => refreshCalls === 1);

  const busyButton = view.find({ text: /刷新中…/ });
  assert.ok(busyButton, '按钮应显示刷新中…');
  assert.equal(busyButton.disabled, true, '刷新期间按钮应禁用');
  assert.ok(view.find({ type: 'Spinner' }), '刷新期间应显示转圈指示');
  assert.ok(view.find({ text: '刷新中' }), '状态徽标应显示刷新中');

  const duplicate = view.press({ text: /刷新中…/ }).catch(() => undefined);
  resolveRefresh(sampleState());
  await pressing;
  await duplicate;

  assert.equal(refreshCalls, 1, '刷新中重复点击不应再次请求');
  assert.ok(view.find({ text: /已刷新 \d{2}:\d{2}/ }), '刷新成功后应显示已刷新时间');
  assert.equal(view.find({ text: '立即刷新' })?.disabled, false);
  assert.equal(view.find({ type: 'Spinner' }), null);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
});

test('refresh failure shows the reason near the button and restores it', async () => {
  const host = mockHost({
    requests: {
      'usage.get': () => sampleState(),
      'usage.refresh': () => {
        throw new Error('模拟网络异常');
      }
    }
  });
  view = await mount(panel, { host });
  await view.press({ text: '立即刷新' });

  assert.ok(view.find({ type: 'Callout' }), '刷新失败应显示提示框');
  assert.match(JSON.stringify(view.tree()), /刷新失败/);
  assert.ok(view.find({ text: /模拟网络异常/ }));
  assert.equal(view.find({ text: '立即刷新' })?.disabled, false);
  assert.equal(view.find({ type: 'Spinner' }), null);
  assert.equal(view.find({ text: /已刷新 \d{2}:\d{2}/ }), null);
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
});

function flattenedText(node: unknown): string {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      out.push(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    if (value && typeof value === 'object') {
      const obj = value as { props?: Record<string, unknown>; children?: unknown };
      for (const [key, prop] of Object.entries(obj.props ?? {})) {
        if ((key === 'title' || key === 'description' || key === 'label') && typeof prop === 'string') {
          out.push(prop);
        }
      }
      walk(obj.children);
    }
  };
  walk(node);
  return out.join('');
}

test('renders reorganized overview sections in screenshot order with expiry and reward details', async () => {
  const host = mockHost({ requests: { 'usage.get': () => sampleState() } });
  view = await mount(panel, { host });
  const tree = flattenedText(view.tree());

  for (const label of [
    '积分余额',
    '额度构成（到期 / 下次刷新）',
    '今日消耗',
    '统计 Token（近 30 天）',
    '每日福利',
    '今日按模型消耗',
    '近 14 天趋势',
    '最近请求',
    'API 凭据',
    '缓存与诊断'
  ]) {
    assert.ok(tree.includes(label), `缺少分区：${label}`);
  }

  assert.match(tree, /312\.50 \/ 500\.00/);
  assert.match(tree, /剩余可用 62\.5%/);
  assert.match(tree, /已用 187\.50（37\.5%）/);
  assert.match(tree, /基础额度包/);
  assert.match(tree, /250\.00\/400\.00 · \d{4}-\d{2}-\d{2}（1[45]天后）/);
  assert.match(tree, /赠送积分/);
  assert.match(tree, /积分 4\.27\(¥0\.05978\) · Token 152\.3K（12 次请求）/);
  assert.match(tree, /输入 1\.4M \+ 输出 123\.0K = 总量 1\.5M · 缓存命中 980\.0K（70\.0%）/);
  assert.match(tree, /签到：今日已签到（\+100）/);
  assert.match(tree, /旅行：已领取旅行积分（\+8）/);
  assert.match(tree, /下次自动检查：/);
  assert.match(tree, /立即执行/);

  const order = [
    '积分余额',
    '额度构成（到期 / 下次刷新）',
    '今日消耗',
    '统计 Token（近 30 天）',
    '每日福利',
    '今日按模型消耗',
    '近 14 天趋势',
    '最近请求',
    'API 凭据',
    '缓存与诊断'
  ];
  let last = -1;
  for (const label of order) {
    const at = tree.indexOf(label);
    assert.ok(at > last, `分区顺序错误：${label}`);
    last = at;
  }
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
});

test('shows degraded health callout and does not display missing credits as zero', async () => {
  const { credits: _unused, ...base } = sampleState().snapshot!;
  const degraded = sampleState({
    snapshot: {
      ...base,
      degraded: true,
      health: [{ key: 'api', ok: false, code: 'AUTH_REQUIRED', message: '未找到可用凭据', checkedAt: Date.now() }]
    }
  });
  const host = mockHost({ requests: { 'usage.get': () => degraded } });
  view = await mount(panel, { host });
  assert.ok(view.find({ type: 'Callout' }));
  assert.match(JSON.stringify(view.tree()), /部分数据源异常/);
  assert.ok(view.find({ text: /N\/A/ }));
  assert.deepEqual(view.errors, []);
  assert.deepEqual(view.refusals, []);
});
