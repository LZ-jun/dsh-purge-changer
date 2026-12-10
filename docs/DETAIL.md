# 破甲模式与模式换乘

这个 bundle 干两件事，都随安装/卸载一起出现和消失。

## 1. 预设「破甲模式」

`cordis.patch.yml` 里有一行 `@deepseek-ai/dsh-agent-preset`，`id: purge`、`name: 破甲模式`。
bundle 装上，预设列表里就多一个「破甲模式」；停用或卸载 bundle，这一行不再参与装配，预设随之消失。
其他预设（standard / cordis / ptc / minimal）用的是各自 bundle 的声明，本包一个字都没改。

预设内的 `persona` 行带 `complete: true`：该 section 在装配时被提升为唯一的 prompt section，
所以选中破甲模式后，系统提示词正文只有 `persona/purge.md` 这一份；
部署级人设和 `AGENTS.md` 注入让位。工具 schema 与技能目录走别的通道，不受影响：

- 工具：`assemble()` 的返回值里 `tools` 与 `sections` 分开，工具由各 `tool-*` 行注册；
- 技能目录：`dsh-tool-skill` 在 `agent/pre-step` 注入一条带 `<available_skills>` 的用户消息，不是 section。

## 2. 会话右键「复制到模式…」

在会话列表行（`session`）与会话标题「更多」（`sessionHeader`）上挂一个子菜单，
叶子是运行时 `agentPresets.list()` 里的全部模式。选一个，就把**这条会话复制一份**，
复制体换成该模式的 system prompt，历史照旧在，接着往下聊：

1. 读源会话事件：`sessionQuery.readSession()`，退路 `sessionPersistence.open(id,'read')`；
2. 造 seed：源事件前缀 + `session/end-seed{inherited:true}` + 未闭合回合的 closers
   （`src/host/seed.js`，与宿主 `buildForkSeed` 规则一一对应）；
3. `agents.create({ sessionId, seed, inheritedEventCount, meta: { isSeeded: true, agentPreset, cwd }, setup })`；
4. `setup` 里 `agentPresets.mount(agentCtx, modeId)` —— 复制体的系统提示词就是目标模式的；
5. 复核落盘：从持久层读回条数，惰性物化（detached）时重试 3 次再下结论；
6. 挂进同一个工作区、置顶；
7. 归档原会话：`workspaceRegistry.archiveSession(oldId, { stopActivity: true })`；
8. 客户端 `uiWorkspace.openSession(newId)` 切到复制体。

顺序是刻意的：**先建复制体并复核，再归档原会话**。任何一步失败，原会话一点没动。

复制体里的历史是原会话的原生事件序列（消息、工具调用与结果都在），
唯一被换掉的是 system prompt —— 它来自目标预设的 `persona` 行。

## 配置

`cordis.patch.yml` 里 `purge-changer` 行的 config：

| 字段 | 默认 | 作用 |
| --- | --- | --- |
| `archiveOld` | `true` | 新建成功后归档被右键的旧会话 |
| `openNew` | `true` | 新建成功后客户端切到新会话 |

## 边界

- 新会话是**空白**的：不带旧会话的历史消息。这个插件只换模式，不做消息迁移。
- 只列运行时真实注册的模式；装配失败（`broken`）的模式在菜单里置灰，点了不会建会话。
- 宿主缺 `agents.create` / `agentPresets.mount` / `workspaceRegistry` 时逐项降级并说明，
  不假装成功：建不了就返回错误，归档失败只报告失败原因。
