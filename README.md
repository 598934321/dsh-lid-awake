# dsh-lid-awake — 合盖继续运行（单次）

给 DeepSeek Harness 的 Web/桌面界面加一个**单次**开关：点一下 → 合上 MacBook 盖子后 DSH 继续工作 → 下次打开盖子时，自动恢复默认的“合盖就睡眠”。

## 它怎么工作

- `caffeinate` 只阻止 idle sleep，不会阻止合盖这条睡眠路径。
- 能压住合盖睡眠的是 macOS 的 `pmset` 开关：`/usr/bin/pmset -a disablesleep 1`（`pmset -g` 里是 `SleepDisabled 1`）。改它需要 root。
- 插件在第一次使用时弹 **一次** macOS 管理员验证，安装一条范围极窄的本机 sudoers 规则：只允许当前用户执行这两个固定命令：

  `/usr/bin/pmset -a disablesleep 0` 和 `/usr/bin/pmset -a disablesleep 1`

  文件：`/etc/sudoers.d/dsh-lid-awake`。之后这次和下一次的启用 / 自动恢复都不再弹窗。
- Host 每 750ms 读一次 `ioreg` 的 `AppleClamshellState`：看到 `关闭 → 打开` 的翻转，就用已安装的规则自动执行 `/usr/bin/pmset -a disablesleep 0`，并用 `pmset -g` 复核状态。
- 只设 `SleepDisabled` 时，macOS 合盖后不会再自动熄屏；而用 `pmset displaysleepnow` 熄屏会让 macOS 锁屏（CUA 返回 `SESSION_LOCKED`，任务停）。所以 Host 通过 DisplayServices 只把**内置屏幕背光**设成 0（display 仍是 logically awake，不锁屏），并保存原亮度，开盖时恢复。

## 怎么用

1. 在 DSH 会话输入框下方的统计行里，点 **合盖继续运行**。
2. 首次使用会弹出 macOS 管理员验证并按上面的说明安装规则；之后按钮显示 **已开启 · 请合盖**（`SleepDisabled=1`），可以直接合上盖子。下次再用不需要管理员验证。
3. 合上盖子：Host 检测到后把内置屏幕背光设为 0 → 屏幕黑；系统不睡眠，**也不锁屏**，DSH/CUA 任务继续运行。
4. 下次打开盖子：Host 检测到 `AppleClamshellState` 从关闭回到打开，会**自动**把 `SleepDisabled` 还原为 0；界面短暂显示 **已恢复合盖睡眠**，然后回到 **合盖继续运行**。

- 窄屏：统计行空间不足时，标签会像“缓存命中”一样省略成 **合盖继续…**；再窄就只保留电脑图标（悬停 title 仍有完整说明，`aria-label` 仍是“合盖继续运行”）。把窗口拉宽，文字会自动回来。

其他状态 / 操作：

- 还没合盖就改主意：再点一下 **已开启 · 请合盖** → **正在取消…** → 短暂显示 **已取消 · 已恢复睡眠** → 回到 **合盖继续运行**（同时把 `SleepDisabled` 设回 0）。
- 取消管理员验证（弹窗阶段）：显示 **已取消 · 未更改**，不写规则、不改状态。
- 失败：显示红色 **合盖设置失败**，详情里有原因和当前状态；6 秒后回到实际状态。
- 熄屏/自动恢复/读取盖子失败：按钮变红显示 **合盖运行异常 · 点此关闭** 或 **读取盖子状态失败**，title 里有原因；点击可立即把 `SleepDisabled` 设回 0。
- 按钮打开时会读 `status`，之后每 5 秒 + 窗口重新获得焦点/可见性变化时再读；每次 `status` 都会用 `pmset -g` 对照真实 `SleepDisabled`：若状态文件是 idle 但系统已经 `SleepDisabled=1`，按 armed 接管并重新开始盯盖子；若 armed/closed 但系统已被外部设回 0，则回 idle（`lastResetReason: external`）。
- 一发状态保存在 `$DSH_HOME/lid-awake/state.json`（本机 `/Users/hongyang/.dsh/lid-awake/state.json`）。Host 重载后会继续盯状态；如果保存的是“盖子已合上”而现在已经开着，会立刻自动恢复。

## 状态机

```
idle --点按钮--> armed ---检测到合盖--> closed ---检测到开盖--> idle（自动 disablesleep 0）
                 |--点按钮取消--> idle（disablesleep 0）
```

## 重要限制

- 仅 macOS。
- **首次使用要完成一次管理员验证**；它会在 `/etc/sudoers.d/dsh-lid-awake` 安装上面那一条只允许两条 pmset 命令的 NOPASSWD 规则。要移除：`sudo rm -f /etc/sudoers.d/dsh-lid-awake`。
- **合盖期间 DSH 必须继续运行**（Host 的 watcher 在跑）。如果 DSH 在 armed/closed 时退出，`SleepDisabled` 可能仍然是 1；下次启动插件会继续恢复 / 盯着，急用时手动执行 `sudo pmset -a disablesleep 0`。
- **退出 DSH / 卸载插件不会自动复位 SleepDisabled**。卸载前请确认按钮已回到 **合盖继续运行**，或手动执行上面的恢复命令。
- 开启期间系统不会因闲置或合盖而睡眠：**会耗电、可能发热**。别把合着的电脑放进不通风的包里。
- 它只改 SleepDisabled + 内置屏背光；不阻止手动「睡眠」、低电量强制睡眠或系统关机。外接显示器背光不处理。
- 多个会话里的按钮各自轮询；Host 只有一份状态机。
- 手动恢复 / 查询：

```sh
sudo pmset -a disablesleep 0
pmset -g | grep SleepDisabled   # 应为 0
```

## 安装

DSH Desktop → **Plugins → Add plugin**，粘贴：

```text
@hystudio/dsh-lid-awake@0.1.1
```

安装后启用。首次点按钮会弹一次 macOS 管理员验证（见上面的说明）。

**更新**：插件页打开本 bundle → **Versions** → **Update**。只有 registry 安装支持一键更新；
GitHub tag / 本地路径安装需要卸载后重装。

卸载：在插件页移除 bundle。按钮和 `/api/dsh-lid-awake/*` 路由会一起卸掉；上面说过，请先把状态回到 idle（或手动 `sudo pmset -a disablesleep 0`）。

## 配置 / 接口

没有配置项。Host 注册两个同源、需要登录凭据的 POST 路由：

- `/api/dsh-lid-awake/status` → `{ok:true,value:{supported,phase,armedAt,lastResetAt,lastResetReason,lastError,sleepDisabled}}`。`phase` 是 `idle | armed | closed`；`sleepDisabled` 是刚读到的 `pmset -g` 真实值。
- `/api/dsh-lid-awake/set`，body `{armed:boolean}`：`true` = 开始一次（必要时弹首次管理员验证）；`false` = 取消本次。

watcher 只在 `armed` / `closed` 时运行，回到 `idle` 或被卸载时清理停止；`set` 请求串行执行。

## 发布

推 `v*.*.*` tag 后，GitHub Actions 会跑测试、通过 npm trusted publishing（OIDC）发布，并创建带 tarball 的 GitHub Release。
npm 首版（包还不存在时）必须人工 `npm publish` 一次，之后在 npm 包设置里挂 trusted publisher（workflow `release.yml`，允许 direct publish）。

## 开发 / 验证

```sh
cd /Users/hongyang/dev/dsh-lid-awake
node --check index.js && node --check client.js && node --check lib/power.js && node --check lib/oneshot.js
node --test test/*.test.mjs
```

测试全部注入假的 `run` / `power` / `service`，不会真的调用 `pmset`、`ioreg` 或弹管理员验证。完整验证记录和截图见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

结构：

```
index.js              Host：connection.fetch 注册 status/set 路由 + 串行队列
lib/power.js          pmset -g / ioreg 解析、窄 sudoers 规则、管理员验证、sudo 设值、亮度读写
lib/oneshot.js        idle→armed→closed→idle 状态机、750ms 盖子 watcher、持久化(savedBrightness)
lib/brightness.py     DisplayServices 读写内置屏背光（熄屏但不锁屏）
client.js             Client：conversation.composer.dock 的单次开关
locale/{zh,en}.json   Plugin Manager 的标题 / 描述
icon.svg              原创图标（笔电 + 闪电）
cordis.patch.yml      Host bundle patch
```

## 参考

- [Does caffeinate work with a MacBook lid closed? — clamshell.dev](https://clamshell.dev/guides/why-caffeinate-does-not-work-lid-closed)
- [How keep-awake apps keep a closed MacBook awake — clamshell.dev](https://clamshell.dev/guides/how-keep-awake-apps-work-lid-closed)
- 本机 `man caffeinate`（`-i` 指 idle sleeping）