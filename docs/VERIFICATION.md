# 验证记录 — dsh-lid-awake（单次自动恢复）

采集时间：2026-12-15 15:10 CST。
环境：macOS 27.2.1 (26B131)，MacBookPro18,2，DSH 0.3.0-rc.2，profile `desktop`。

## 0. 本次变更

从“按键持久开关”改成**单次**：点一次 → 合盖后继续运行 → 下次开盖自动恢复默认合盖睡眠。

- `lib/oneshot.js`：`idle → armed → closed → idle` 状态机；`armed/closed` 时每 750ms 用 `ioreg` 读 `AppleClamshellState`，看到 `closed → open` 就自动 `pmset -a disablesleep 0`，复核后回 `idle`。状态存在 `$DSH_HOME/lid-awake/state.json`。
- `lib/power.js`：新增 ioreg 盖子状态解析、首次授权的窄 sudoers 规则、`sudo -n pmset -a disablesleep 0|1`。
- `index.js`：`/status` 返回 phase 等快照；`/set` 的 `armed:true` = arm，`armed:false` = cancel。
- `client.js`：显示 已开启 · 请合盖 / 合盖运行中 / 已恢复合盖睡眠，并提示 6 秒。

## 1. 机制与权限

- `man caffeinate`：`-i` 只是 “prevent the system from idle sleeping”，不能挡合盖；改用 `pmset` 的 `SleepDisabled`。
- 非 root 尝试 `pmset -a disablesleep 1`：stderr `'pmset' must be run as root...`，**exit code 仍是 0**，`SleepDisabled` 仍是 0（[evidence/pmset-state.txt](evidence/pmset-state.txt)）。所以设置后每次都用 `pmset -g` 复核。
- 真实 `ioreg -r -k AppleClamshellState -d 1` 返回 `"AppleClamshellState" = No`（当前开盖），约 23ms；`parseClamshellClosed` 单测覆盖 Yes/No。还没有实际见过 `Yes`（见 §4）。
- 首次授权安装 `/etc/sudoers.d/dsh-lid-awake`，只允许当前用户执行两条精确命令：`/usr/bin/pmset -a disablesleep 0`、`/usr/bin/pmset -a disablesleep 1`。安装脚本先生成临时文件、`/usr/sbin/visudo -cf` 校验、再 `install -m 0440 -o root -g wheel`；生成的 AppleScript 已用 `osacompile` 编译通过。**没有**执行真实安装（见 §4）。

## 2. 测试

```sh
cd /Users/hongyang/dev/dsh-lid-awake
node --check index.js && node --check client.js && node --check lib/power.js && node --check lib/oneshot.js
node --test test/*.test.mjs
```

原始输出：[evidence/test-output.txt](evidence/test-output.txt)。`node --check` exit=0；`node --test`：**tests 32 / pass 32 / fail 0**，exit=0。

覆盖（全部注入假的 power/run，不会真的调用 pmset / ioreg，也不会弹窗）：

- status 对账：idle + SleepDisabled=1 → 自动转为 armed 并启动 watcher；armed/closed + SleepDisabled=0 → 回 idle（`lastResetReason=external`）。

- 单次状态机：首次 arm 走 sudo → 需要密码 → 安装管理员规则 → sudo set → `armed`；lid closed → `closed`；lid reopen → `setSleep(false)` → `idle`（`lastResetReason=lid-opened`）；cancel；恢复失败留 `closed` 并下一 tick 重试；已安装规则后不再弹管理员；`resume()` 在“保存 closed、现在 lid 开”时立即恢复，在 SleepDisabled 已为 false 时丢弃陈旧状态；dispose 清 watcher。
- 解析 `pmset -g` SleepDisabled 与 `AppleClamshellState`；窄 sudoers 规则文本与安全安装脚本；sudo -n/pmset 参数精确；静默不改状态 → `not-applied`；取消/安装失败错误分类。
- `/status` 快照、`/set` 的 arm/cancel 映射与 400/409；并发 set 串行；`registerRoutes` 两个同源 POST 路由与 disposer；`apply` 生命周期。
- Client dock 注册、双语键完整、初始渲染烟测。

## 3. 安装与 UI 实证

- 安装：`plugin_manager install_bundle` 返回 `application: applied`；[evidence/installed-bundle.json](evidence/installed-bundle.json)（enabled, link）、[evidence/installed-plugin.json](evidence/installed-plugin.json)（`include:lid-awake`, `fiberPhase: active`）。改成单次版本后 `set_plugin` 也返回 `application: applied`；切会话重挂载后，按钮 help 变为单次文案：“点一下开启一次…下次打开盖子会自动恢复正常合盖睡眠”。
- idle 下：截图 [evidence/off-dock.webp](evidence/off-dock.webp)（1880×389 裁切）、完整 [evidence/off-full.webp](evidence/off-full.webp)。AXCheckBox 的 help 是单次 hint，value `"0"`。
- 点击时（200ms 后）AX 树：`AXCheckBox disabled … help="请完成 macOS 的管理员验证，或等待设置完成。"`；`ps` 捕获到 `/usr/bin/osascript -e do shell script "set -e; TEMP=$(…mktemp …) … visudo … install … sudoers.d/dsh-lid-awake" with prompt "DSH 需要一次管理员授权…"` 与 `SecurityAgent`。此时 `SleepDisabled: 0`、`/etc/sudoers.d` 为空（尚未批准）。原始捕获：[evidence/admin-install-prompt-attempt.txt](evidence/admin-install-prompt-attempt.txt)。
- 没有填管理员密码；对 osascript 发 TERM 取消该验证。客户端收到错误后显示红色 **合盖设置失败**（含“无法安装管理员规则…当前仍是关闭状态”），截图 [evidence/install-error-dock.webp](evidence/install-error-dock.webp)；约 6 秒后自动回到 **合盖继续运行**。期间 `SleepDisabled` 始终为 0，`/etc/sudoers.d` 仍为空；`~/.dsh/lid-awake/state.json` 为 `phase:"idle"`、`lastError: 无法安装管理员规则…`。

## 4. 真实使用反馈与完整闭环（2026-12-15 15:20 / 15:43）

- 15:20 用户第一次成功完成完整单次流程：state.json `armedAt=1797319206708` → `lastResetAt=1797319215871`，`lastResetReason="lid-opened"`，sudoers 已安装；见 [evidence/user-lid-cycle-2026-12-15.txt](evidence/user-lid-cycle-2026-12-15.txt)。
- 15:43 再次使用：`armedAt=1797320614036`（15:43:34）→ `lastResetAt=1797322043161`（16:07:23），`lastResetReason="lid-opened"`，手动 `pmset -g` 的 SleepDisabled 回到 0。
- `pmset -g log`：15:43:36 `Display is turned off`，16:07:22 `Display is turned on`。**没有 Sleep/Wake 事件**；`Total Sleep/Wakes since boot` 仍为 30，`sysctl kern.waketime` 仍停在 12-14 17:13:43。
- 但是 DSH session log 在 15:44:06 记录到 CUA `SESSION_LOCKED: macOS is locked`；15:44:21 的 assistant 消息说“继续排查时 macOS 锁屏了，CUA 停了”。之后直到 16:07 用户开盖前没有 UI 工具调用。
- 结论：**系统没有休眠**；是 `pmset displaysleepnow` 的 display sleep 使 macOS 锁屏（`CGSSessionScreenIsLocked=true`），CUA 因此停止 UI 操作。诊断原文件：[evidence/2026-12-15-session-lock-diagnosis.txt](evidence/2026-12-15-session-lock-diagnosis.txt)。

## 5. 复评后修正（2026-12-15 15:12 CST）

- 轮询 / 自动恢复失败：状态机的 `lastError` 现在会被 client 读取；在 armed/closed 时显示红色 **合盖运行异常 · 点此关闭** / **读取盖子状态失败**，点击会执行取消（sleepDisabled 0）。
- `status()` 每次都用 `pmset -g` 对账：idle 但 SleepDisabled=1 按 armed 接管；armed/closed 但实际 0 回 idle（`lastResetReason=external`）。
- 成功取消 shot 的文案改为 **已取消 · 已恢复睡眠**（“已取消 · 未更改”只用于管理员弹窗被取消）。

## 6. 第一次熄屏尝试（15:24，已被 §7 取代）

- 曾把 `pmset displaysleepnow` 加到 closed 转换；它确实让屏幕在 15:43:36 熄灭（`Display is turned off`），但 macOS 随后锁屏，造成 §4 的 `SESSION_LOCKED`。因此不再使用 `displaysleepnow`。
- 当时的 `displaysleepnow` 冒烟测试见 [evidence/display-sleep-smoke.txt](evidence/display-sleep-smoke.txt)（能无 root 熄屏和唤醒，但没检查锁屏状态；现已由 §7 的方案替代）。

## 7. 熄屏但不锁屏修复（16:20 CST）

- 改为 **只调背光**：`lib/brightness.py` 用 ctypes 加载 CoreGraphics + private DisplayServices，`CGMainDisplayID()` + `DisplayServicesGetBrightness`/`SetBrightness`；不进入 display sleep，所以是黑屏但 session 仍 unlocked。
- `lib/power.js` 的 `sleepDisplay()` 换成 `readBrightness()` / `setBrightness(value)`（`/usr/bin/python3 lib/brightness.py get|set`）。
- `lib/oneshot.js`：armed→closed 时读并持久化 `savedBrightness`（state.json）、再把亮度设为 0；开盖自动恢复 `SleepDisabled=0` 后把亮度设回原值；cancel 也恢复。
- 真实测试（[evidence/brightness-lock-test.txt](evidence/brightness-lock-test.txt)）：亮度 0.483815→0.0（回读 0.0）→0.483815；保持 0 的 500ms 后 `cua.getCapabilities().sessionLocked === false`，`dshWin.getAccessibilityTree()` 仍成功。
- 单测：`readBrightness/setBrightness use the DisplayServices helper instead of display sleep`；单次状态机测试断言关闭时 `setBrightness(0)` 只一次、保存原亮度、开盖恢复。**tests 32 / pass 32 / fail 0**，见 [evidence/test-output.txt](evidence/test-output.txt)。
- 仍需用户再次合盖确认：真实合盖的“亮度 0 且不锁屏、CUA 继续工作”路径还没有在闭盖状态跑过；单测和亮度 API 测试只覆盖了机制。

## 8. 窄对话框 dock 防重叠（2026-12-17 00:13 CST）

- 复现：窗口 1728×1084 拖窄到 1040×1084（右侧栏开着），AX 树里按钮 bounds `[473,1091,108,22]`、上下文 `[527,1091,62,22]` → 按钮文字与上下文重叠 54pt。截图 [evidence/dock-layout-2026-12-17/before-overlap.webp](evidence/dock-layout-2026-12-17/before-overlap.webp)（裁切 1324×260）。
- 原因：外层 span 有 min-width:0 可收缩，但内层 button 是 auto 最小宽度 + nowrap 文字，不会缩；外层被 flex 压到 ~42pt 后 button 仍然 108pt 溢出，盖住后面的上下文百分比。
- 修复（`client.js`）：
  1. 可收缩文字：外层 `flex: 0 1 auto`；button `minWidth:0 / maxWidth:100% / overflow:hidden`；label span `minWidth:0 / overflow:hidden / textOverflow:ellipsis / whiteSpace:nowrap`。中等宽度时与内置“缓存命中”一致，显示 **合盖继续...**。
  2. 更窄：测量 `[data-composer-dock]` 的父列（composer 列，非 shrink-to-fit 的 dock 本身）内容宽度，减去其它项宽度与 gap；`available < 96` 进入 compact 模式——只显示 14px 电脑图标、`padding: 1px 4px`、无内部 gap、`flex: 0 0 auto` 防止图标再被压扁；`aria-label` 仍固定为“合盖继续运行”，title/help 仍是完整说明。用 ResizeObserver 观察 composer 列和 dock 各项，窗口变宽/变窄、侧栏开合或旁边统计位数变化都会重新计算。
- 实测（AX bounds；完整值见 [evidence/dock-layout-2026-12-17/metrics.txt](evidence/dock-layout-2026-12-17/metrics.txt)）：
  - 1066×1084：按钮 22×16（图标），context 在 527 开始，与按钮末尾 515 有 12pt gap，无重叠；[after-1066-icon-only.webp](evidence/dock-layout-2026-12-17/after-1066-icon-only.webp)。
  - 1513×1084：按钮 104×22，文字显示“合盖继续...”，context 811 开始，gap 12pt；[after-1513-ellipsis.webp](evidence/dock-layout-2026-12-17/after-1513-ellipsis.webp)。
  - 拉回 1728×1084（原尺寸）：按钮恢复 108×22 完整“合盖继续运行”，context 929 开始，gap 12pt；[after-1728-full.webp](evidence/dock-layout-2026-12-17/after-1728-full.webp)。
  - 最初 1040 时的 before-overlap 与 after 使用同一窗口宽度系列证据；真实窗口最后已用 AXZoomWindow 恢复 1728×1084。
- 测试：`node --test test/*.test.mjs` → **tests 33 / pass 33 / fail 0**（新增一条 client layout regression 静态断言）；`node --check client.js` exit=0；[evidence/test-output.txt](evidence/test-output.txt) 已重写。
- 未验证：目前只测了浅色主题；深色主题下按钮/上下文布局几何相同但未重新截图；键盘焦点/真实 hover tooltip 未做点按验证（title attribute 与 aria-label 已从 AX 树确认存在）。
