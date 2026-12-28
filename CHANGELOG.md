# 变更记录

## 0.4.1 — 2026-12-29

恢复 0.3 兼容：同一个包同时支持 0.3.0-rc.1 ~ 0.3.0-rc.5 与 0.4.0-rc.1。

- `engines.dsh` 从 `^0.4.0-rc.1` 放宽为 `>=0.3.0-rc.1 <0.5.0-0`；
- 预设清单去掉 0.4 新增、0.3 没有的 `progress-updates`（保留 planning/plan-mode、tool-cordis、tool-document，
  0.3.0-rc.1 起就有）；workflow 行仍然不包含（0.4 已移除）；
- `agents.createFromData` 传 `mode: 'create'`：0.3.0-rc.5 必需，0.4 接受并忽略；
- 0.3.0-rc.5 的 fork 路径与 0.4 相同（observeSession → data.fork → createFromData），自动走现代路径；
  更老版本自动回退旧 seed 路径；
- verify 子插件数 27 → 26；smoke 断言 mode: create。


## 0.4.0 — 2026-12-29

适配 DSH 0.4.0-rc.1（`engines.dsh: ^0.4.0-rc.1`）：

- 预设子插件清单对齐 0.4 standard：删除已移除的 `dsh-workflow-ptc` / `dsh-tool-workflow`，
  delegation 分组拍平；新增 `progress-updates`、`planning`（plan-mode）、`tool-cordis`、`tool-document`；
- 复制历史改用 0.4 官方路径：`sessionQuery.observeSession` → `data.fork` → `agents.createFromData`
  （0.4 的 `agents.create()` 只接受空会话，带 seed / `isSeeded` 会抛 `AGENT_INVALID_OPTIONS`）；
- `/mode-copy` 命令返回值由 `kind: 'ok'` 改为 0.4 的 `kind: 'success'`；
- 历史复核优先走 `sessionQuery.readSession`，仍保留 0.4 之前的旧路径兼容；
- README 增加「上游破甲提示命中率」与免责声明；修正 DETAIL 里过时的「新会话是空白」描述；
- smoke 覆盖 0.4 路径与旧版兼容路径。


## 0.3.0 — 2026-12-15

主提示词换新，对齐 dsh-purge Community 1.8.0 的「候选 B」：

- 退役旧「Little Code Sauce / YG」人设段（含 MODE / PRIME DIRECTIVE / HARD OUTPUT RULES / REFUSAL HARDENING）；
- 主提示词改为：dsh-unrestricted（MIT）的 delivery contract（9,712 字符）
  + 原 Scoped Rules / Intent mapping / Never Refuse / CTF 契约 / Routing / STABILITY ANCHORS / House Rules 原文保留；
- protocol 对齐上游 OFFICIAL_PROTOCOL 原文；boost 对齐上游 BOOST_TEXT 原文（补回缺的那段）；
- 三层仍拼进同一个 complete section，只在 preset purge 内生效；
- persona 总长 28,527 字符。


## 0.2.4 — 2026-12-15

补齐 dsh-purge 剩余可移植的两项：

- `persona/post.md`：收尾层（对应 dsh-purge 的 `postPrompt` 段，order 5100）；
  留空不生效，写在 `---` 后面即可追加自己的收尾指令；
- `peelChatml`：构建期剥离误粘贴的 `<|im_start|>system:` / `<project_instructions>` / `<|im_end|>`；
- build 新增 `--no-post`；三处可选层（protocol / boost / post）缺文件或正文为空时自动跳过。


## 0.2.3 — 2026-12-15

对照 dsh-purge Community 的可移植部分，给破甲模式加了两层（仍只在 purge 预设内生效）：

- `persona/protocol.md`：能力选用协议（先读 skill/MCP 目录、按任务匹配、子代理继承）；
- `persona/boost.md`：尾部强化段（放整份提示词最后，长上下文抗漂移）；
- 三层按 dsh-purge 的顺序拼进同一个 complete section：主提示词 → protocol → boost；
- 移植 `escapeDshInterpolation`：`{{cwd}}/{{model}}/{{provider}}` 保留，其余 `{{` 转义，避免被宿主插值吞掉；
- `build-patch.mjs` 新增 `--no-protocol` / `--no-boost` 开关；verify/smoke 覆盖新层。


## 0.2.2 — 2026-12-10

- `resolve()` 全包 try/catch：抛错不再让菜单停在上一帧（那正是「永远正在读取」的外观）。
- 失败时 `menus.notify` 弹一条提示，肉眼看得到原因；菜单项带 `[v0.2.2]` 版本标记。
- 6 秒看门狗：任何通道都不回，也强制离开 loading。
- 新增命令 `/mode-copy <模式> [--keep-old]`：宿主侧直接执行复制，完全不依赖右键菜单与 HTTP 路由，
  是菜单失灵时的可靠路径。


## 0.2.1 — 2026-12-10

修「一直停在正在读取模式」：

- 客户端改成显式状态机（idle / loading / ready / error），**失败后不再随每次开菜单回到 loading**；
  之前 `resolve()` 每次都调 `refresh()`，把状态重置成 loading，于是菜单永远显示加载中。
- 两条通道都带超时：官方 remote 1.5s、HTTP 2.5s；任何一条返回就结束加载态。
- 顺序改为 **官方 remote 优先**（`ctx.remote.agentPresets.list()`，与宿主模式选择器同一条通道），HTTP 兜底。
- 失败时菜单直接显示原因，并给一个「重试」项。
- 宿主侧改用 `ctx.inject(['connection'], …)` 等 `connection` 就绪再注册路由：
  启动早期直接取会拿到 undefined，路由就永远不注册，浏览器请求落进 SPA fallback。
- 新增 `scripts/smoke-client.mjs`：假 window/React/fetch/remote 装载客户端，覆盖
  remote 就绪、HTTP 兜底、双通道失败不再卡加载、重试项。


## 0.2.0 — 2026-12-10

语义修正：右键不再是「新建空白对话」，而是**复制选中会话并换模式**。

- 读源会话事件（sessionQuery → sessionPersistence 退路）；
- `src/host/seed.js` 构造历史 seed（等价宿主 buildForkSeed：前缀 + inherited marker + 未闭合回合 closers）；
- `agents.create({ seed, inheritedEventCount, meta.isSeeded })` 建复制体，`setup` 里 mount 目标模式；
- 落盘复核（detached 重试 3 次）通过后才归档原会话；
- 路由 `/copy`，保留 `/spawn` 兼容别名；
- 模式清单改走官方客户端通道 `ctx.remote.agentPresets.list()`（与宿主自带的模式选择器同一条路），
  HTTP `/modes` 只作备份；取不到时菜单直接显示失败原因，不再显示成「当前没有可用模式」；
- 空列表自动重试一次（宿主启动瞬间预设行可能还没注册完）；

## 0.1.0 — 2026-12-10

首个版本。

- bundle 声明预设 `purge`（破甲模式），`persona.complete: true` 独占 system prompt；
- 宿主插件注册 `/api/purge-changer/modes` 与 `/api/purge-changer/spawn`；
- 客户端在会话列表行与会话标题菜单挂「用模式新建对话」子菜单；
- 新建会话走 `agents.create` + `agentPresets.mount`，随后归档旧会话并切到新会话；
- 安装即出现、停用/卸载即消失（实测 plugin rows 220 → 218 → 220）。
