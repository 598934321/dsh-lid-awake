# 验证记录 — dsh-lid-awake

采集时间：2026-12-15 14:53 CST。
环境：macOS 27.2.1 (26B131)，MacBookPro18,2，DSH 0.3.0-rc.2，profile `desktop`。

## 0. 先纠正上一版

`@local/dsh-close-lid`（合盖睡眠按钮）已用 `plugin_manager remove_bundle` 卸载（回执 `changed:true, application:applied`），工作区目录也已删除。重拉 `list_bundles` 后已不含它。

新插件 `@local/dsh-lid-awake` 0.1.0，`link:/Users/hongyang/dev/dsh-lid-awake`。

## 1. 机制与权限

- `man caffeinate` 对 `-i` 的定义是“prevent the system from idle sleeping”；它不处理合盖这条睡眠路径。
- 尝试非 root 执行 `pmset -a disablesleep 1`：stderr 为 `'pmset' must be run as root...`，**exit code 仍是 0**，`pmset -g` 的 `SleepDisabled` 仍为 0。输出见 [evidence/pmset-state.txt](evidence/pmset-state.txt)。所以实现不信任 pmset 的退出码，而是每次改完都重新读 `pmset -g` 确认。
- 插件通过 `osascript -e 'do shell script "/usr/bin/pmset -a disablesleep 1" with prompt "..." with administrator privileges'` 取得管理员授权，再复核 `SleepDisabled`。关闭同理（值 0）。

## 2. 语法与单测

```sh
cd /Users/hongyang/dev/dsh-lid-awake
node --check index.js && node --check client.js && node --check lib/power.js
node --test test/*.test.mjs
```

原始输出：[evidence/test-output.txt](evidence/test-output.txt)。`node --check` exit=0；`node --test`：**tests 18 / pass 18 / fail 0**，exit=0。

覆盖：SleepDisabled 解析；AppleScript 引号与命令拼装；`pmset -g` 读取；已是目标状态时不弹窗；成功路径只有 `pmset -g` → osascript → `pmset -g` 并复核；管理员取消 → code `cancelled`；osascript 假成功但状态没变 → code `not-applied`；非 macOS / 非法参数；status/set 两个路由与错误映射；并发 set 串行（一次只弹一个管理员验证）；`registerRoutes` 清理与 `apply` 注入；Client 注册 dock 开关与双语字典。全部注入假 run/controller，**没有真的改系统设置**。

## 3. 安装与 UI 实证

- `plugin_manager install_bundle` 回执：`application: applied`、`enabled: true`、`changed: true`、`warnings: []`。安装后状态：[evidence/installed-bundle.json](evidence/installed-bundle.json)、[evidence/installed-plugin.json](evidence/installed-plugin.json)（entry `include:lid-awake`, `fiberPhase: active`）。
- 首屏加载后按钮从“读取状态…”变成 **合盖继续运行**（AXCheckBox/AXToggleButton，value `"0"`）→ 说明 Host 的 `/api/dsh-lid-awake/status` 同源路由经 `pmset -g` 读取成功。截图（1880×389 dock 裁切）：[evidence/off-dock.webp](evidence/off-dock.webp)；完整窗口 [evidence/off-full.webp](evidence/off-full.webp)。
- 用 AXPress 触发该开关：界面进入 **正在开启…**（[evidence/busy-dock.webp](evidence/busy-dock.webp)）；同时 `ps` 捕获到 `osascript -e do shell script "/usr/bin/pmset -a disablesleep 1" with prompt ... with administrator privileges` 与 `SecurityAgent` 进程，`SleepDisabled` 仍为 0。见 [evidence/admin-prompt-attempt.txt](evidence/admin-prompt-attempt.txt)。
- 没有输入管理员密码（不代填密码），向该 osascript 发 TERM 关闭验证弹窗。客户端收到失败后显示红色的 **合盖设置失败**（[evidence/cancel-dock.webp](evidence/cancel-dock.webp)），之后按 6 秒定时恢复为 **合盖继续运行**；期间重新读取 `SleepDisabled` 一直是 `0`。
- 深色主题下同一按钮（仍是 off 状态）可读：[evidence/dark-dock.webp](evidence/dark-dock.webp)。验证后外观已恢复为原来的 **跟随系统**（深色=0，跟随系统=1）。

## 4. 没有验证到的部分

- **没有完成一次成功的管理员授权**（需要你本人输入登录密码 / Touch ID，不能代填）。因此也没直接观察到 `SleepDisabled=1` 后的状态标签，或真正合上盖子后 DSH 继续跑。成功路径由单测覆盖；首次真实使用请点开关，在系统弹窗中允许。
- 没有测重启后 SleepDisabled 是否保留；每次加载/轮询都以 `pmset -g` 的真实值为准。
- 没有实际关闭盖子（会让当前会话挂起）；此功能依赖 macOS 官方 `pmset` 开关语义（合盖不再睡眠），而非插件自身的循环。
- 没有测试英文界面的实际渲染（英文词典已由 client-wiring 测试检查）。
## 5. 独立 UX 评审后修正（2026-12-15 14:52 CST）

- 取消不再报“失败”：`code === cancelled` → 中性 `已取消 · 未更改`；其他错误才红色 `合盖设置失败`，错误详情追加“当前仍处于…状态 / 当前仍是关闭状态”。
- `aria-label` 固定为“合盖继续运行”（状态由 `aria-pressed` 表示），不再随 loading/busy/error 改名。
- 轮询失败不再保留旧的绿色状态：`loadFailed` 时显示“状态未知”并禁用开关，等下一次成功读取或得到新结果。
- 提示补充能耗与退出风险（`hintOn`/`hintOff` 写明耗电、发热、退出 DSH 不会自动关闭）。
- README 把“管理员允许后变绿”的表述标为**预期行为、尚未端到端实测**，与 §4 对齐。
- 应用修正后 `set_plugin` 重新加载返回 `application: applied`；off 态重新读到 `description="合盖继续运行"`、value 0，help 中已含“耗电并可能发热”。
