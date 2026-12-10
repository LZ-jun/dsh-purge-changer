/**
 * 核心动作：把选中的会话**复制**一份，复制体换成目标模式，然后处置旧会话。
 *
 * 与「新建空白会话」的区别：复制走 seed 通道，历史消息原样带过去，
 * 只有 system prompt 换成目标模式的那一份，接着往下聊。
 *
 * 宿主里带历史建会话只有一条被官方使用的通道（dsh-session/fork.ts 的等价实现）：
 *   `agents.create({ sessionId, seed, inheritedEventCount, meta: { isSeeded: true }, setup })`
 * seed = 源事件前缀 + `session/end-seed{inherited:true}` + 未闭合回合的 closers，
 * 由 ./seed.js 构造（规则与宿主 buildForkSeed 一一对应）。
 *
 * 顺序是刻意的：先读历史 → 建复制体 → 复核落盘 → 挂工作区/置顶 → 归档旧会话。
 * 任何一步失败都不动旧会话。
 */
import { randomUUID } from 'node:crypto'
import { serviceOf } from './services.js'
import { findMode } from './modes.js'
import { readEvents, verifyImport } from './history.js'
import { buildSeed, inspectSeed } from './seed.js'

/** 与宿主一致的会话 id 形态。 */
export function newSessionId() {
  return `session-${randomUUID()}`
}

/** 默认模型路由，避免新 Agent 没有 provider/model。 */
export function readAgentOptions(ctx) {
  try {
    const selection = serviceOf(ctx, 'agentDefaultModel')?.currentSelection?.()
    if (selection !== null && typeof selection === 'object'
      && typeof selection.provider === 'string' && typeof selection.model === 'string') {
      return {
        provider: selection.provider,
        model: selection.model,
        ...(typeof selection.reasoningEffort === 'string' ? { reasoningEffort: selection.reasoningEffort } : {}),
      }
    }
  } catch {
    // 取不到就让宿主用自身默认
  }
  return {}
}

/** 把新会话挂进工作区，否则侧栏按工作区分组看不到它。 */
export async function attachToWorkspace(ctx, sessionId, cwd) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  if (registry === undefined) return false
  try {
    if (typeof cwd === 'string' && cwd.length > 0 && typeof registry.resolveByPath === 'function') {
      const workspace = await registry.resolveByPath(cwd)
      if (workspace !== undefined && typeof workspace.attachSession === 'function') {
        await workspace.attachSession(sessionId)
        return true
      }
    }
    if (typeof registry.list === 'function') {
      const list = registry.list()
      const hit = Array.isArray(list)
        ? list.find(row => typeof row?.path === 'string' && row.path === cwd)
        : undefined
      if (hit !== undefined && typeof hit.attachSession === 'function') {
        await hit.attachSession(sessionId)
        return true
      }
    }
    return false
  } catch {
    return false
  }
}

/** 置顶新会话（失败不算错）。 */
export async function pinSession(ctx, sessionId) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  if (registry === undefined || typeof registry.pinSession !== 'function') return false
  try {
    await registry.pinSession(sessionId)
    return true
  } catch {
    return false
  }
}

/** 归档会话。 */
export async function archiveSession(ctx, sessionId) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  if (registry === undefined || typeof registry.archiveSession !== 'function') {
    return { ok: false, reason: '运行时不提供 workspaceRegistry.archiveSession' }
  }
  try {
    await registry.archiveSession(sessionId, { stopActivity: true })
    return { ok: true }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * 复制选中会话到目标模式。
 *
 * @param {any} ctx
 * @param {{ sessionId: string, mode: string, config: { archiveOld: boolean, openNew: boolean } }} input
 * @returns {Promise<
 *   | { ok: true, sessionId: string, mode: string, modeName: string, cwd: string | null,
 *       copiedEventCount: number, importedEventCount: number, closeCount: number,
 *       attached: boolean, pinned: boolean, archived: boolean, archiveReason?: string,
 *       archiveSkipped?: boolean, openNew: boolean }
 *   | { ok: false, reason: string }>}
 */
export async function copyWithMode(ctx, input) {
  const agents = serviceOf(ctx, 'agents')
  const presets = serviceOf(ctx, 'agentPresets')
  if (agents === undefined || typeof agents.create !== 'function') {
    return { ok: false, reason: '运行时不提供 agents.create，无法复制会话。' }
  }
  if (presets === undefined || typeof presets.mount !== 'function') {
    return { ok: false, reason: '运行时不提供 agentPresets.mount，无法装配目标模式。' }
  }
  if (typeof input.sessionId !== 'string' || input.sessionId.length === 0) {
    return { ok: false, reason: '缺少要复制的会话 id。' }
  }
  if (typeof input.mode !== 'string' || input.mode.length === 0) {
    return { ok: false, reason: '缺少目标模式。' }
  }

  const mode = await findMode(ctx, input.mode)
  if (mode === undefined) return { ok: false, reason: `未知模式「${input.mode}」。` }
  if (typeof mode.broken === 'string' && mode.broken.length > 0) {
    return { ok: false, reason: `模式「${mode.name}」当前不可用：${mode.broken}` }
  }

  // ① 读历史
  let source
  try {
    source = await readEvents(ctx, input.sessionId)
  } catch (error) {
    return { ok: false, reason: `读取会话历史失败：${error instanceof Error ? error.message : String(error)}` }
  }
  if (!Array.isArray(source.events) || source.events.length === 0) {
    return { ok: false, reason: '这条会话还没有任何事件，没有历史可复制。' }
  }

  // ② 造 seed 并自检
  let built
  try {
    built = buildSeed(source.events)
  } catch (error) {
    return { ok: false, reason: `构造历史 seed 失败：${error instanceof Error ? error.message : String(error)}` }
  }
  const problems = inspectSeed(built.seed, built.inheritedEventCount)
  if (problems.length > 0) {
    return { ok: false, reason: `历史 seed 自检未通过：${problems[0]}` }
  }

  const cwd = typeof source.header?.cwd === 'string' && source.header.cwd.length > 0
    ? source.header.cwd
    : undefined
  const sessionId = newSessionId()

  // ③ 建复制体，system prompt 由 setup 里的 mount 换成目标模式
  try {
    await agents.create({
      sessionId,
      seed: built.seed,
      inheritedEventCount: built.inheritedEventCount,
      meta: {
        isSeeded: true,
        agentPreset: mode.id,
        ...(cwd === undefined ? {} : { cwd }),
      },
      agentOptions: readAgentOptions(ctx),
      setup: async agentCtx => {
        await presets.mount(agentCtx, mode.id)
      },
    })
  } catch (error) {
    return { ok: false, reason: `创建复制体会话失败：${error instanceof Error ? error.message : String(error)}` }
  }

  // ④ 复核历史真的落盘了
  const imported = await verifyImport(ctx, { sessionId, expectedEventCount: built.seed.length })
  if (!imported.ok) {
    return {
      ok: false,
      reason: `复制体会话已建（${sessionId}），但历史落盘复核未通过：${imported.reason}`,
      sessionId,
      partial: true,
    }
  }

  const attached = await attachToWorkspace(ctx, sessionId, cwd)
  const pinned = await pinSession(ctx, sessionId)

  // ⑤ 处置旧会话
  let archived = false
  let archiveReason
  let archiveSkipped = false
  if (input.config.archiveOld !== true) {
    archiveSkipped = true
  } else {
    const result = await archiveSession(ctx, input.sessionId)
    archived = result.ok
    if (!result.ok) archiveReason = result.reason
  }

  return {
    ok: true,
    sessionId,
    mode: mode.id,
    modeName: mode.name,
    cwd: cwd ?? null,
    copiedEventCount: source.events.length,
    importedEventCount: imported.eventCount,
    closeCount: built.closeCount,
    attached,
    pinned,
    archived,
    ...(archiveReason === undefined ? {} : { archiveReason }),
    ...(archiveSkipped ? { archiveSkipped } : {}),
    openNew: input.config.openNew === true,
  }
}
