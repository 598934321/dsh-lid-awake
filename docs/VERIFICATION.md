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

## 4. 真实使用反馈（2026-12-15 15:20）与剩余项

用户已经实际完成一次完整的单次流程：
- `~/.dsh/lid-awake/state.json`：`armedAt=1797319206708`（15:20:06）、`lastResetAt=1797319215871`（15:20:15）、`lastResetReason="lid-opened"`、`lastError=null`，现在 `phase:"idle"`。证据 [evidence/user-lid-cycle-2026-12-15.txt](evidence/user-lid-cycle-2026-12-15.txt)。
- `/etc/sudoers.d/dsh-lid-awake` 已存在（root:wheel, 15:20:06），`pmset -g` 的 `SleepDisabled` 回到 0。说明成功授权 → armed → 合盖后保持运行 → 开盖自动还原这一整条单次链路已经实际发生。
- 用户反馈：**"合盖之后屏幕没有暗掉"**。这确认了 `SleepDisabled=1` 时 macOS 不再因为合盖自动熄屏（第三方 guides 也说明了这一点）——是本轮要修的缺口。

本轮修复（见 §6）后仍未验证：
- 用户还没在加入 `pmset displaysleepnow` 的版本后重新合盖确认屏幕确实会熄灭；单元测试只验证了 closed 转换会调用一次该命令。
- 没有直接记录到 armed/closed 时的 UI 截图；状态文件可证状态流；没有 DSH 重启后 resume 的真实测试。
- 已观察到取消管理员验证时的错误 UI；管理员取消 code 的 UI 只是单测覆盖。

## 5. 复评后修正（2026-12-15 15:12 CST）

- 轮询 / 自动恢复失败：状态机的 `lastError` 现在会被 client 读取；在 armed/closed 时显示红色 **自动恢复失败 · 点此关闭** / **读取盖子状态失败**，点击会执行取消（sleepDisabled 0）。
- `status()` 现在每次都用 `pmset -g` 对账（不只看 state.json）：idle 但系统 SleepDisabled=1 会按 armed 接管并启动 watcher；armed/closed 但系统已是 0 会回 idle（lastResetReason=external）。`resume()` 先经过同一 status()。
- 成功取消已开启的 shot 的文案改为 **已取消 · 已恢复睡眠**（“已取消 · 未更改”现在只用于管理员弹窗被取消）。
- 测试数从 29 → 31（新增 status 对账两项）。
## 6. 合盖熄屏修复（2026-12-15 15:24 CST）

- 根因：`pmset -a disablesleep 1` 只阻止系统睡眠，macOS 在合盖时不再自动把显示器关掉。
- 修复：`lib/power.js` 增 `sleepDisplay()`（`/usr/bin/pmset displaysleepnow`，无需 root）；`lib/oneshot.js` 在 armed→closed（以及 closed 且仍合盖时重试）调用一次，并记录 `displayOffRequested`，开盖后复位；每次新 shot 也复位。
- 测试：新增 1 项 `sleepDisplay invokes pmset displaysleepnow without sudo`，并在主流程测试断言闭盖刚触发时只调用一次、closed 期间不重复；**32 pass / 0 fail**（[evidence/test-output.txt](evidence/test-output.txt) 已更新）。
- 另做了 `displaysleepnow` 冒烟测试（15:24）：`sysadminctl -screenLock status` 为 screenLock is off；运行 `pmset displaysleepnow` exit=0，屏幕熄掉后 `caffeinate -u -t 1` 唤醒成功，DSH 窗口/按钮仍可读；见 [evidence/display-sleep-smoke.txt](evidence/display-sleep-smoke.txt)。这只证明命令无需 root 且可唤醒；**修复后的合盖熄屏还需用户再次合盖确认**。