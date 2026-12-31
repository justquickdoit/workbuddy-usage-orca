# WorkBuddy Usage · Orca 插件版

由 VS Code 插件 `vscode-workbuddy-usage` 移植而来，在 Orca 中展示 WorkBuddy 的积分余额、额度构成、Token 消耗、近 14 天趋势与每日福利状态。核心原则不变：**本机数据优先、凭据安全、失败降级不误报**。

本仓库根目录即插件目录，清单为 `orca-plugin.json`（当前版本 `0.2.2`），无需构建步骤（Orca 直接转译 `.ts`/`.tsx`）。仓库地址：https://github.com/justquickdoit/workbuddy-usage-orca 。

## 截图

插件中心展示用的 4 张真实渲染截图位于 `assets/screenshots/`（`1600×999` PNG，由 `orca plugin shot <dir> --scenario <name>` 基于 `src/panel.check.ts` 的演示数据场景生成，不含真实账号、额度或本地路径）：

- `panel-loaded-dark.png`：已加载状态总览（深色）
- `panel-rich-dark.png`：多额度包/超长名称场景（深色）
- `panel-degraded-light.png`：部分数据源异常降级场景（浅色）
- `panel-empty-light.png`：无数据空状态（浅色）

## 组成

- `src/worker.ts`：`trusted-worker` 入口，负责本地文件扫描、官方接口、定时刷新、签到/旅行自动化、状态栏更新与命令。
- `src/panel.tsx`：`components` 右侧栏面板（sandboxed-ui，无外部资源与网络），通过 `plugin.request` 读取 worker 数据并监听 `usage.changed`。
- `src/core/`：从 VS Code 版移植的核心逻辑（解析、汇总、鉴权、脱敏日志、状态栏格式化、面板打开）。
- `src/core/panelOpener.ts`：解析本机 Orca CLI 并调用 `orca plugin open` 打开右侧栏面板，失败时返回可读降级消息。
- `src/protocol.ts`：面板与 worker 的类型化请求/事件契约。

## 图标设计

原 VS Code 插件使用彩色图标（`resources/icon.png` / `.preview/icon-on-dark.png` 为紫蓝猫脸 + 放大镜，`.preview/wb-official-logo.png` 为官方绿色圆角方块猫耳 logo）。Orca 插件面板图标由主题着色、只能绘制单个 `<path>`，因此简化为单色线条版：

- **右侧栏面板图标**（`contributes.panels[0].icon`，manifest format 2 内联 SVG 对象）：
  `{ "path": "M4 3.5 L8.6 6.4 ... Z M8.5 17.5 V14.5 M12 17.5 V11 M15.5 17.5 V13.5", "viewBox": "0 0 24 24", "mode": "stroke" }`。
  外轮廓保留 WorkBuddy 猫脸与双耳的辨识特征（参考原插件猫脸与官方绿色猫耳 logo），内部三条递增柱状条表达「用量 / 统计」；多段轮廓合并为单条 `d`，24×24 视图盒、2 单位圆角描边，颜色随 Orca 主题变化，与 OpenCode Go 插件的「切换/互换」图标及旧内置 `gauge` 明显区分。
- **状态栏图标**（`contributes.statusBarItems[0].icon` 仅支持内置图标名枚举，不能用自定义 SVG）：选用 `bar-chart-3`，与用量/统计语义一致且不同于 OpenCode Go 的切换类图标（如 `refresh`）。
- 面板加载占位 `EmptyState` 同步使用内置 `bar-chart-3`，与状态栏图标一致。
- **插件详情页图标与封面**：`icon: "assets/icon.png"`（`128×128` PNG，与 VS Code 版 `resources/icon.png` 同一张品牌图：紫色猫脸 + 放大镜）；`cover: { path: "assets/cover.png", alt: ... }`（`1600×1000` PNG，深色品牌背景 + 左上角同款品牌图标 + 标题/卖点 + `panel-loaded-dark.png` 真实面板预览，截图为演示数据）。

## 界面布局

### 右侧栏面板 `WorkBuddy 用量`

按 VS Code 状态栏悬浮面板截图的信息层级重排：

1. 标题 `WorkBuddy 用量` + 状态 Badge（已加载 / 刷新中 / 无数据）+ 操作行（立即刷新、打开官方用量页）。点击「立即刷新」后按钮立即禁用并切换为「刷新中…」+ 转圈，响应期间忽略重复点击；刷新成功后按钮旁显示 `已刷新 HH:mm` 徽标，失败则在按钮下方显示「刷新失败」提示框与具体原因，随后恢复按钮可用状态。
2. 其他操作失败或部分数据源异常时显示 `Callout` 警告；缺少余额时显示 `N/A`，不会误报为 0。
3. **积分余额**：`剩余 / 总额`、`剩余可用 XX.X%` 徽标、原生 `Progress` 进度条、`已用 金额（百分比）`、最近到期时间与更新时间。
4. **额度构成（到期 / 下次刷新）**：逐包列出名称、`剩余/总额 · YYYY-MM-DD（N天后 / N小时后 / 已到期）`。
5. **今日消耗**：`积分 金额(¥折算) · Token 用量（N 次请求）`，并补充输入/输出拆分；标题说明「今日 ⊂ 下方统计周期」。
6. **统计 Token（近 N 天）**：总量、`输入 + 输出 = 总量 · 缓存命中 缓存量（命中率）`、请求数。
7. **更新于**：完整时间，降级时附带异常徽标。
8. **每日福利**：`立即执行` 按钮、连签/今日已完成/自动巡检徽标、`✓/○/…/⚠` 签到与旅行状态、`⏱ 下次自动检查` 文案（含暂停、次日恢复、即将检查）。
9. 下方折叠区：今日按模型消耗、近 14 天趋势、最近请求、API 凭据、缓存与诊断（均保留原能力）。

### 状态栏与 tooltip 能力边界

已从 Orca 1.4.326 安装资源确认：

- 状态栏文本硬上限 **64 字符**，tooltip 硬上限 **256 字符**（`plugin-status-bar-item-contribution.js`）。
- tooltip 由 Radix Tooltip 以**纯文本子节点**渲染，不支持 Markdown、富文本或 `whitespace-pre-line`；`\n` 会被 HTML 折叠为空格，无法做多行排版。
- 因此 tooltip 精简为单行短文案，只保留关键/紧急信息：`标题 → 余额/剩余百分比 → 异常提醒（积分偏低、额度已用达阈值、部分数据源异常、每日福利异常）→ 自动刷新状态 → 点击打开面板看详情`；正常状态长度通常不足 100 字符，异常提醒仅在触发时追加。
- 自动刷新状态来自 `UsageService` 的真实调度器：开启时显示 `下次刷新 HH:mm`（按实际 `setTimeout` 下一次执行时间计算，连续失败指数退避时附带 `（退避）` 并显示退避后的真实时间）；正在刷新时显示 `刷新中…`；自动刷新关闭时显示 `自动刷新已关闭`；调度尚未建立时显示 `下次刷新时间待定`。
- 刷新生命周期保证 tooltip 不会卡在 `刷新中…`：`UsageService` 在成功、失败或超时（单次刷新默认硬超时 60 秒~5 分钟）结束后，先清除进行中状态、按失败计数重排下一次自动刷新定时器，再广播结果并触发 `onDidFinishRefresh` 让 worker 重绘状态栏；失败/超时不会写入旧快照，超时后才返回的采集结果会被丢弃，并发刷新复用同一次执行，worker 重启或面板关闭后重新激活也会立即按真实状态刷新 tooltip。
- 额度构成、今日消耗、Token 统计、缓存命中、更新时间、福利签到/旅行明细等全部移到右侧栏面板展示；tooltip 仍保留 256 字符硬裁剪兜底，但正常与异常数据均不会接近上限。
- 操作提示为 `点击打开面板看详情`；点击状态栏项执行 `workbuddyUsage.statusClicked`，打开/聚焦右侧栏的 WorkBuddy 完整面板。

### 状态栏点击打开右侧栏面板

状态栏点击不再触发刷新与冷却，而是精确打开 `local.workbuddy-usage` 的 `workbuddy-usage` 面板：

- Orca worker 没有可调用 `plugins.open` 的 host API；`orca.host.call('commands.run', { action: 'sidebar.right.toggle' })` 既需要新增 `workspace:write` 权限，也只能切换侧栏显隐、不能选中 WorkBuddy 面板。
- 因此 worker 通过 `child_process.execFile` 以**参数数组、无 shell** 方式执行
  `orca plugin open local.workbuddy-usage --panel workbuddy-usage --json`（5 秒超时，`windowsHide`）。
  该 CLI 命令走 Orca 桌面端运行时 RPC `plugins.open`，会选中 WorkBuddy 面板并打开右侧栏；只把面板切到前台，不会抢占窗口焦点。
- 可执行文件解析顺序：`ORCA_CLI_COMMAND`（若为存在的文件）→ Electron `resourcesPath` / `process.execPath` 旁安装目录的 `resources/bin/orca[.exe]` → PATH 中直接存在的 `orca.exe` / `orca`。
- **不新增任何 host 权限**，只使用 trusted-worker 自身已授予的本机执行能力；无凭据写入或外传。
- 失败降级：CLI 不存在、超时、`no_workspace`（当前显示设置页/全屏视图或未打开工作区）、`panel_unavailable` 或非零退出均被捕获，不抛出、不影响 worker；返回命令提示、写入插件日志并通过 `notifications:show` 发一条含手动入口的桌面通知。
- 点击只展示快照、不触发刷新：`workbuddyUsage.statusClicked` 仅调用 `orca plugin open` 打开面板；面板 `setup()` 只发 `usage.get` 读取现有快照并监听 `usage.changed`，不会调用 `usage.refresh`，日志不会出现 `刷新完成（manual）`。
- worker 激活不再无条件手动刷新：`service.start()` 先读取 storage 中的 `workbuddyUsage.lastSnapshot.v1` 缓存快照并广播到面板/状态栏；仅当**没有任何缓存快照**（首次加载）或**开启自动刷新且缓存已超过自动刷新间隔**时，才在后台执行一次 `refresh('auto')`（并发去重，避免与自动刷新定时器或 `orca plugin open` 重复工作）。有未过期缓存时直接展示缓存并等待自动刷新定时器。
- 刷新触发路径收敛为显式操作：面板「立即刷新」按钮（`usage.refresh`）、命令 `workbuddyUsage.refresh`、自动刷新定时器、凭据变更/清缓存（`usage.setCredentials` / `usage.clearCredentials` / `usage.clearCache` 及对应命令）与设置变更后的重载。
- 原 `refreshCooldownSeconds` 冷却设置与 `cooldownLeft` 状态已随状态栏点击刷新逻辑一并移除，避免死代码。

### 左侧栏入口可行性结论

**Orca 1.4.326 无法为插件提供左侧栏入口**：

- manifest `contributes.panels` 仅支持右侧栏 activity bar，schema 无 `placement` 字段（未知键会被校验拒绝）。
- `contributes` 中没有左栏贡献点；`sidebarCards` 等能力保留且不可用。
- host API 没有打开或聚焦指定插件面板的方法；内置动作列表仅提供 `sidebar.right.toggle` / `sidebar.left.toggle` 等侧栏整体开关。
- Orca 安装资源中的 `RightSidebar` / `PluginPanel` 也证实插件面板只挂在右侧栏。

最接近的替代方案：面板保留在右侧栏；点击状态栏项或执行命令 `workbuddyUsage.statusClicked` 会通过 `orca plugin open` 选中并打开「WorkBuddy 用量」面板；另提供内建别名命令 `workbuddyUsage.toggleRightSidebar`（`action: "sidebar.right.toggle"`）并绑定快捷键 `Mod+Alt+U`，用于快速显示/隐藏右侧栏。也可直接运行 `orca plugin open local.workbuddy-usage --panel workbuddy-usage` 或手动点击右侧栏 activity bar 的 WorkBuddy 专属图标（猫耳 + 柱状用量）。

## 启用与验证

1. 校验与自检（无需授权）：
   ```sh
   orca plugin validate . --json
   orca plugin test . --json
   orca plugin check . --json
   orca plugin inspect . --json
   ```
   当前 `orca plugin test` 共 29 个测试（`panel.test.tsx` 5、`statusBar.test.ts` 6、`usageService.test.ts` 3、`worker.test.ts` 15，含刷新中状态/防重复点击/成功与失败反馈、tooltip 精简与异常提醒、下次自动刷新时间/退避/刷新中/关闭状态、刷新成功/失败/超时后清除刷新中并恢复下次时间、超时后丢弃迟到结果、并发刷新复用同一执行、状态栏点击打开面板成功/失败降级、点击不触发刷新、有缓存激活仅广播不刷新、过期缓存仅后台 auto 刷新一次、无缓存正常首次加载、CLI 路径解析、精确参数与超时/未找到降级），`orca plugin check` 共 5 个场景（`offline` / `empty` / `loaded` / `degraded` / `rich`，`empty` 场景同时校验内联 SVG 面板图标与状态栏 `bar-chart-3` 图标）全部通过。
2. 由主人确认权限后加载开发版（指纹以本机实际输出为准）：
   ```sh
   orca plugin dev load . --json --approve <fingerprint>
   orca plugin open local.workbuddy-usage --panel workbuddy-usage
   ```
   本次不带 `--approve` 取得的指纹与权限见下方「授权清单」。
3. 查看日志：`orca plugin logs local.workbuddy-usage --json`。
4. 停止开发加载：`orca plugin dev unload . --json`。

## 授权清单

`execution: trusted-worker`，权限（capabilities）：

- `storage:own` — 插件私有存储（缓存快照、增量水位、福利状态）
- `settings:own` — 读取/修改本插件设置
- `secrets:own` — Orca 加密存储，保存手动录入的 uid / token
- `notifications:show` — 福利状态、错误与面板打开失败提醒

不带 `--approve` 的 `orca plugin dev load` 在本机返回：

```text
Fingerprint: ap1-7bf2ecaa95bc259908615ed46ae002cb
Approve: orca plugin dev load . --json --approve ap1-7bf2ecaa95bc259908615ed46ae002cb
```

> 指纹绑定当前文件与权限清单；任何代码修改、命令或权限变化都会产生新指纹。未获主人明确许可不要执行带 `--approve` 的命令。

## 与 VS Code 版的功能对应与差异

| VS Code 版能力 | Orca 版实现 | 差异说明 |
| --- | --- | --- |
| 侧栏 Webview 总览（KPI、进度、模型、趋势、包、明细、健康） | `components` 右侧栏面板 `workbuddy-usage` | 重排为截图信息层级（余额、额度构成、今日消耗、Token 统计、每日福利）；手绘 SVG 双趋势图改为近 14 天表格；其余指标、明细与健康提示均保留；面板为 sandboxed-ui，无外部脚本/网络 |
| 视图/侧栏图标（彩色猫脸 + 放大镜） | 面板内联 SVG（猫耳轮廓 + 三条用量柱状条，主题色描边）+ 状态栏内置 `bar-chart-3` | 单色单 path 适配 Orca 主题着色与状态栏内置图标枚举；与 OpenCode Go 的切换类图标、旧 `gauge` 区分 |
| 状态栏项 + Markdown 悬浮窗 | `contributes.statusBarItems` + `statusBar.update` | Orca 状态栏文本上限 64 字符、tooltip 上限 256 字符且为纯文本单行，不能复刻多行富文本悬浮窗；tooltip 只显示余额与异常提醒等关键/紧急信息，详细用量在右侧栏面板展示 |
| 状态栏点击刷新 + 冷却倒计时 | `workbuddyUsage.statusClicked` 通过 Orca CLI 打开/聚焦右侧栏面板 | Orca 状态栏无法自定义富文本弹出层，点击改为打开完整面板；刷新由面板按钮、`workbuddyUsage.refresh` 与自动刷新承担；不再需要冷却设置 |
| 命令面板 9 条命令 | 7 条 worker 命令 + 1 条内建别名命令 + 面板按钮 | 别名命令 `workbuddyUsage.toggleRightSidebar` 绑定 `Mod+Alt+U`；`workbuddyUsage.statusClicked` 标题为「打开用量面板」；见下方「无法 1:1 映射」 |
| `SecretStorage` + 本机登录快照 | Orca `secrets` + 只读快照扫描 | 默认仍只读本机登录快照；手动录入改在面板「API 凭据」折叠区，令牌只进 Orca 加密存储、不持久化到面板原子 |
| 设置页 33 项 | `contributes.settings` 30 项 | 移除 `pauseWhenWindowUnfocused`（Orca 无窗口焦点事件）与 `refreshCooldownSeconds`（状态栏点击改为打开面板后无冷却），其余设置项与默认值保持一致 |
| 自动刷新 / 指数退避 / 缓存水位 | worker 内 `UsageService` | 保留；不因窗口失焦暂停 |
| 每日签到与猫猫旅行自动化 | worker 内 `RewardsService` | 完全保留，幂等状态机、失败退避、当日收工逻辑一致；领奖通知受 `notifications:show` 权限控制 |
| 复制脱敏诊断信息 | `workbuddyUsage.showDiagnostics` + 面板诊断区 | Orca worker/面板无剪贴板 API；改为写入 `orca plugin logs` 并在面板展示脱敏 JSON |
| 打开官方用量页 | 面板 `Link` | 需用户点击面板链接（Orca 对外部域名有确认流程），worker 不能主动打开浏览器 |

### 无法 1:1 映射的部分

1. `workbuddyUsage.openDashboard`（聚焦/打开左侧栏视图）：Orca 1.4.326 不支持插件左侧栏入口，host API 也没有「打开指定插件面板」的方法；替代方案是点击状态栏项/执行 `workbuddyUsage.statusClicked`，由 worker 调用 `orca plugin open local.workbuddy-usage --panel workbuddy-usage --json` 打开右侧栏的「WorkBuddy 用量」面板（或使用 `Mod+Alt+U` 切换右侧栏显隐）。
2. `workbuddyUsage.setCredentials` 三步输入框：Orca 无命令面板输入框；凭据录入迁入右侧栏面板表单。
3. `workbuddyUsage.copyDiagnostics` 写剪贴板：改为输出脱敏诊断到插件日志与面板。
4. `workbuddyUsage.openUsagePage` 命令：改为面板中的官方用量页链接（需要用户点击手势）。
5. 状态栏 Markdown 悬浮窗与富文本打赏/命令链接：Orca 状态栏只支持短文本、纯文本单行 tooltip 与点击命令，且上限 64 / 256 字符。
6. 面板自定义样式与 SVG 图表：`components` 面板由 Orca 原生控件绘制，不加载外部 HTML/CSS/JS；趋势以表格呈现。
7. `pauseWhenWindowUnfocused` 设置与窗口焦点补刷：Orca 不提供窗口焦点事件。
8. VS Code 输出面板：改为 `orca plugin logs local.workbuddy-usage`。

## 隐私与安全

- 不写入任何凭据、密钥或 Cookie 到源码、日志、存储或面板持久原子；日志与诊断均经 `SafeLogger.sanitize()` 脱敏。
- 只读扫描本机用量记录，不修改 WorkBuddy / Orca 的任何数据。
- 面板为 sandboxed-ui，不加载外部资源；worker 的官方接口请求由 Orca 的 trusted-worker 进程按本机权限执行，无需网络沙箱放行。
- 账单只保留白名单字段，提问正文不进入缓存与诊断。

## 已知限制

- 积分与 Token 是两套独立口径，不做人工换算；官方账单存在异步结算与分期入账。
- 官方接口非公开承诺接口，字段漂移时可通过 `apiRemainingPath` / `apiTotalPath` / `apiUsedPath` 覆盖。
- 进行中会话尚未落盘及部分辅助调用不产出本机 usage 日志，少数请求 Token 为 0。
- 状态栏更新是桌面应用能力，状态持续到 Orca 重启；插件禁用时隐藏。
- 状态栏 tooltip 只能单行纯文本且上限 256 字符；为保持简短，仅展示余额/剩余百分比、异常提醒与下次自动刷新状态（关闭/刷新中/真实下次时间），额度包、今日消耗、Token 统计与福利明细请在右侧栏面板查看。
- 插件面板只能位于 Orca 右侧栏，无法注册到左侧栏；`Mod+Alt+U` 只能切换右侧栏整体显隐。
- 状态栏点击打开面板依赖本机 Orca CLI 与运行时 RPC；若 CLI 不可用、当前显示设置页/无工作区或插件尚未被 Orca 列出，会降级为通知与命令提示，可手动点击右侧栏 WorkBuddy 图标。该操作只切换 Orca 显示的面板，不会把 Orca 窗口置前或抢占焦点。
- `tsconfig.json` 默认使用 Orca 生成的 `./.orca/types` 与本地 `./node_modules/@types`；如需严格类型检查（运行不需要），请在本仓库自行安装 `@types/node`。

## License

MIT
