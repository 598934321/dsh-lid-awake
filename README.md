# dsh-lid-awake — 合盖继续运行

给 DeepSeek Harness 的 Web/桌面界面加一个开关：**开启后，合上 MacBook 的盖子，DSH 还能继续工作。**

## 它怎么工作

`caffeinate` 只会阻止 idle sleep，不会阻止“合上盖子”这条单独的睡眠路径。
能压住合盖睡眠的是 macOS 的 `pmset` 系统睡眠开关：`/usr/bin/pmset -a disablesleep 1`（`pmset -g` 里显示为 `SleepDisabled 1`）。
改这个开关需要 root 权限，所以插件通过 `osascript` 弹出一次 macOS 管理员验证（Touch ID / 登录密码）来执行，执行后再用 `pmset -g` 确认状态真的变了。

## 怎么用

1. 在 DSH 会话输入框下方的统计行里，点 **合盖继续运行**。
2. 首次开启会弹出 macOS 管理员验证。允许后按钮变绿，显示 **合盖运行中**，此时系统 `SleepDisabled` 为 1。（预期行为；成功授权路径尚未端到端实测，见 [docs/VERIFICATION.md](docs/VERIFICATION.md) §4。）
3. 合上盖子。屏幕可以熄灭，但 macOS 不睡眠，DSH 的任务继续运行。
4. 用完回来后，再次点击 **合盖运行中**，完成管理员验证后关闭开关，恢复正常合盖睡眠。

- 取消管理员验证不会改状态；界面显示“已取消 · 未更改”，几秒后回到真实状态。其他失败显示红色的“合盖设置失败”，详情里带原因和当前状态。
- 按钮打开时读一次 `pmset -g`，之后每 5 秒和窗口重新获得焦点时再读；从终端或别的会话改了状态，按钮也会跟着对齐。
- 状态来自系统本身（不是本地记忆），刷新页面 / 重开 DSH 后仍然显示真实状态。

## 重要限制

- 仅 macOS。
- **每次开启或关闭都需要一次 macOS 管理员验证**（改 `SleepDisabled` 必须 root）。
- 开启期间系统不会因闲置或合盖而睡眠：**会耗电、可能发热**。别把合着的电脑放进不通风的包里；用完尽快关闭。
- **退出 DSH / 卸载插件不会自动把 SleepDisabled 改回 0**。请先关闭开关，或手动执行下面的恢复命令。
- 它只改 SleepDisabled；不会阻止手动选择「睡眠」、低电量强制睡眠或系统关机，也不改屏幕亮度。
- 多个会话里的按钮各自轮询同一个系统状态；一边切换后，另一边最多晚 5 秒刷新。
- 手动恢复：

```sh
sudo pmset -a disablesleep 0
pmset -g | grep SleepDisabled   # 应为 0
```

## 安装

本目录已通过 `plugin_manager` 的 `install_bundle` 以本地链接方式装进当前 `desktop` profile。

需要手动安装时，在 DSH 的 **插件** 页用 **添加插件** 指向本目录，或用 `plugin_manager`：

```
action: install_bundle
target: /Users/hongyang/dev/dsh-lid-awake
```

卸载：在插件页禁用并移除该 bundle 即可；按钮和 `/api/dsh-lid-awake/*` 路由会一起卸掉。注意卸载不会替你恢复 `SleepDisabled`：请先关闭开关，或手动执行上面的 `sudo pmset -a disablesleep 0`。

## 配置

没有配置项。Host 注册两个同源、需登录凭据的 POST 路由：

- `/api/dsh-lid-awake/status`：只读 `pmset -g`，返回 `{supported, armed}`。
- `/api/dsh-lid-awake/set`：`{armed: boolean}`；必要时弹管理员验证，执行 `pmset -a disablesleep 0|1`，并用 `pmset -g` 复核。

没有常驻后台任务；`set` 请求在 Host 内串行执行（一次只弹一个管理员验证）。

## 开发 / 验证

```sh
cd /Users/hongyang/dev/dsh-lid-awake
node --check index.js && node --check client.js && node --check lib/power.js
node --test test/*.test.mjs
```

测试全部注入假的 `run`/`controller`，不会真的调用 `pmset` 或弹管理员验证。完整验证记录和截图见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

结构：

```
index.js              Host：connection.fetch 注册 status/set 路由 + 串行队列
lib/power.js          pmset -g 解析、osascript 管理员调用、状态复核
client.js             Client：conversation.composer.dock 的合盖开关
locale/{zh,en}.json   Plugin Manager 的标题 / 描述
icon.svg              原创图标（笔电 + 闪电）
cordis.patch.yml      Host bundle patch
```
## 参考

- [Does caffeinate work with a MacBook lid closed? — clamshell.dev](https://clamshell.dev/guides/why-caffeinate-does-not-work-lid-closed)
- [How keep-awake apps keep a closed MacBook awake — clamshell.dev](https://clamshell.dev/guides/how-keep-awake-apps-work-lid-closed)
- 本机 `man caffeinate`（`-i` 指 idle sleeping）