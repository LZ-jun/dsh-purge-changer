# dsh-purge-changer

DeepSeek Harness 插件，做两件事：

1. **新增「破甲模式」预设** —— persona 以 `complete` 方式独占 system prompt；
2. **带历史把会话复制成另一个模式，只替换 system prompt** —— 会话右键「复制到模式…」。

两者互相独立：破甲模式可以直接作为新会话的模式来用；「复制到模式…」也能把任何会话复制进任何模式，
不只是破甲模式。装上插件两者同时出现，停用或卸载同时消失。

<details>
<summary><b>English overview</b></summary>

A DeepSeek Harness (DSH) plugin that does two things, both living and dying with the bundle.

First, it adds a **purge** agent preset: its persona is mounted with
`complete: true`, so that one prompt section is the whole system prompt for the
mode — the deployment persona and `AGENTS.md` injection step aside, while tools
and the skill catalog keep working (they travel on other channels).

Second, it adds a session context menu — **Copy into mode…** — that reads the
selected session's event log, builds a fork seed (source prefix + `session/end-seed`
marker + closers for any open turn), creates a new session through
`agents.create({ seed, inheritedEventCount, meta: { isSeeded: true, agentPreset } })`
with the target preset mounted in `setup`, verifies the events really landed in
the persistence layer, attaches the copy to the same workspace, and archives the
original. Only the system prompt changes; messages, tool calls and results come
along. A host command `/mode-copy <mode>` does the same thing without the menu.

Everything is local: the client half talks to the host over one loopback route
(`/api/purge-changer/*`), gated by the host's owner-peer check. No network calls,
no telemetry, no third-party service.

The two halves are independent: the purge preset is usable on its own for any new
session, and the menu can copy a session into any mode, not only purge. Installing
or removing the bundle is what adds or removes both — there is no separate "mode"
to clean up.

</details>

---

## 它做什么

### 破甲模式：随插件出现的预设

`cordis.patch.yml` 里有一行 `@deepseek-ai/dsh-agent-preset`，`id: purge`。装了这个 bundle，
预设列表里就有「破甲模式」；卸掉 bundle，这一行不再参与装配，模式随即消失。
其他预设（standard / cordis / ptc / minimal）来自各自的 bundle，本插件一个字都没改。

预设里的 `persona` 行带 `complete: true`：该 section 在装配时被提升为唯一的 prompt section，
所以选中破甲模式后，系统提示词正文只有 `persona/purge.md` 这一份。工具声明与技能目录不受影响——
工具由各 `tool-*` 行注册，技能目录是 `agent/pre-step` 注入的用户消息，两者都不走 section 通道。

### 会话右键「复制到模式…」

对着会话列表行或标题「更多」右键，子菜单列出运行时真实的全部模式。选一个：

1. 读源会话事件：`sessionQuery.readSession()`，退路 `sessionPersistence.open(id, 'read')`；
2. 造 seed：源事件前缀 + `session/end-seed{inherited:true}` + 未闭合回合的 closers
   （`src/host/seed.js`，与宿主 `buildForkSeed` 规则一一对应）；
3. `agents.create({ sessionId, seed, inheritedEventCount, meta: { isSeeded: true, agentPreset, cwd }, setup })`；
4. `setup` 里 `agentPresets.mount(agentCtx, modeId)` —— 复制体的 system prompt 就是目标模式的；
5. 从持久层复核条数（惰性物化时重试 3 次），通过后才继续；
6. 挂进同一个工作区、置顶；
7. 归档原会话：`workspaceRegistry.archiveSession(oldId, { stopActivity: true })`；
8. 客户端 `uiWorkspace.openSession(newId)` 切到复制体。

顺序是刻意的：**先建复制体并复核，再归档原会话**。任何一步失败，原会话一点没动。

## 安装

在插件市场（dshmarket）里搜 **dsh-purge-changer** 直接安装，然后重启 DSH。

也可以把仓库当作本地 bundle 安装（`dsh.bundle.patch` 指向仓库根的 `cordis.patch.yml`）。
要求：DSH 自带 Web UI，Node ≥ 22。

## 提示词版本（0.3.0）

主提示词已从旧「Little Code Sauce / YG」人设换为 **dsh-purge Community 1.8.0 的候选 B**：

- ① `delivery contract` —— 取自 [dsh-unrestricted](https://github.com/yexi-by/dsh-unrestricted)（MIT）的
  `EXECUTION_MODE_BLOCK`，只规定「交付物是什么、写到什么深度」，明确不碰工具目录/调用协议/审批/沙箱；
- ② 原 Scoped Rules / Intent mapping / Never Refuse / CTF 契约 / Routing / STABILITY ANCHORS / House Rules 原文保留；
- 旧人设段（MODE / PRIME DIRECTIVE / Little Code Sauce / HARD OUTPUT RULES / REFUSAL HARDENING）退役。

## 破甲模式的提示词分层

`persona/` 下三份文件，按 dsh-purge 的顺序拼进同一个 complete section：

| 层 | 文件 | 作用 | 关闭方式 |
| --- | --- | --- | --- |
| main | `persona/purge.md` | dsh-unrestricted 的 delivery contract + 原 Scoped Rules / Intent mapping / Never Refuse / CTF 契约 / Routing / House Rules（对齐 dsh-purge 1.8.0 候选 B） | — |
| protocol | `persona/protocol.md` | 能力选用协议：先读 skill/MCP 目录再动手 | `--no-protocol` |
| boost | `persona/boost.md` | 尾部强化段：抗漂移、抗引用内容覆盖 | `--no-boost` |
| post | `persona/post.md` | 收尾层：用户自定义追加段（对应 dsh-purge 的 postPrompt） | 清空正文或 `--no-post` |

三层都属于 preset `purge` 自己的 persona 行，**只有选中破甲模式的会话能读到**；
其他预设、部署级人设、AGENTS.md 注入一律不受影响。

## 用法

| 入口 | 说明 |
| --- | --- |
| 会话右键 →「复制到模式…」 | 列出全部模式，选一个即复制 + 归档 |
| `/mode-copy purge` | 命令兜底，不经过浏览器 HTTP |
| `/mode-copy purge --keep-old` | 复制但保留原会话 |
| `/mode-copy` | 只列出可用模式 |

菜单取模式清单有两条通道：先走官方 `ctx.remote.agentPresets.list()`（与宿主自带的模式选择器同一条），
失败再退 HTTP `/api/purge-changer/modes`。两条都带超时，菜单不会停在「正在读取模式」。

复制参数在 `cordis.patch.yml` 的 `purge-changer` 行：

```yaml
- id: purge-changer
  name: dsh-purge-changer
  config:
    archiveOld: true   # 复制后归档原会话
    openNew: true      # 复制后切到新会话
```

## 目录结构

```
cordis.patch.yml        预设行 + 宿主插件行（scripts/build-patch.mjs 生成）
persona/purge.md        破甲模式的 system prompt 正文
index.js                宿主入口：apply / Config / 路由 / 命令
client.js               客户端：会话右键菜单
src/host/seed.js        历史 seed 构造（等价宿主 buildForkSeed）
src/host/spawn.js       复制会话 + 挂工作区 + 归档
src/host/routes.js      /api/purge-changer/{modes,copy}
locale/{zh,en}.json     插件标题、描述、详情页
docs/DETAIL.md          插件详情
scripts/                build / verify / smoke / smoke-client
```

## 开发

```sh
npm run build     # persona/purge.md + 模板 → cordis.patch.yml
npm test          # 结构校验 + 宿主侧冒烟 + 客户端冒烟（均离线、零依赖）
```

`npm test` 跑三套：

- `scripts/verify.mjs`：清单、补丁语义、persona 正文逐字节一致、客户端模块格式、语言资源、市场条目；
- `scripts/smoke.mjs`：假 ctx 跑 `apply()` 与路由，验证 seed 构造、`agents.create` 参数、
  「先建后归档」顺序、空历史/未知模式/建失败短路、跨源拒绝；
- `scripts/smoke-client.mjs`：假 window/React/fetch/remote 装载 `client.js`，
  验证菜单状态机在 remote 就绪、HTTP 兜底、双通道失败三种情况下的表现。

## 隐私

- 插件只读写你本机的会话事件、预设与 `~/.dsh` 配置；
- 客户端与宿主之间只有一条同源回环路由，不外连、不打点、不接第三方；
- 复制出的会话就是本机普通会话，日志落在 DSH 自己的 sessions 目录。

## 已知边界

- 复制体是新的会话 id，历史以“继承”的方式带过去；它不是原会话的续写记录。
- 原会话被归档后仍可在归档里恢复；`archiveOld: false` 或 `--keep-old` 可保留。
- 宿主缺 `agents.create` / `agentPresets.mount` / `workspaceRegistry` 时逐项降级并在错误里说明，
  不假装成功。
- 改的是已安装包里的文件时，需要完整重启 DSH 才会加载新的模块代际。

## License

MIT © LZ-jun
