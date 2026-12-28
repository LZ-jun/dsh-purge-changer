/**
 * 核心动作：把选中的会话**复制**一份，复制体换成目标模式，然后处置旧会话。
 *
 * 与「新建空白会话」的区别：复制带走历史消息，只有 system prompt 换成目标模式的那一份，
 * 接着往下聊。
 *
 * 适配 DSH 0.4：
 *   · 0.4 的 `agents.create()` 只接受空会话；带 seed / inheritedEventCount / isSeeded 会抛
 *     AGENT_INVALID_OPTIONS。历史导入改走 `ctx.sessionData.create(id, meta, { seed })`
 *     → `ctx.agents.createFromData(data, { agentOptions, setup })`；
 *   · 这里直接用官方 fork：`sessionQuery.observeSession(id)` → `observation.data.fork(childId, { at, meta })`
 *     → `agents.createFromData(child, { setup })`，与 dsh-api-session-controller 的 forkSession 同款；
 *   · 0.4 之前的版本保留旧的 seed + `agents.create` 路径（copyViaSeed）作兼容。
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

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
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
    return { ok: false, reason: messageOf(error) }
  }
}

/** 复制完成后的统一收尾：复核落盘 → 挂工作区 → 置顶 → 归档。 */
async function finalizeCopy(ctx, { sessionId, sourceSessionId, mode, cwd, copiedEventCount, closeCount, expectedEventCount, config }) {
  const imported = await verifyImport(ctx, { sessionId, expectedEventCount })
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

  let archived = false
  let archiveReason
  let archiveSkipped = false
  if (config.archiveOld !== true) {
    archiveSkipped = true
  } else {
    const result = await archiveSession(ctx, sourceSessionId)
    archived = result.ok
    if (!result.ok) archiveReason = result.reason
  }

  return {
    ok: true,
    sessionId,
    mode: mode.id,
    modeName: mode.name,
    cwd: cwd ?? null,
    copiedEventCount,
    importedEventCount: imported.eventCount,
    closeCount,
    attached,
    pinned,
    archived,
    ...(archiveReason === undefined ? {} : { archiveReason }),
    ...(archiveSkipped ? { archiveSkipped } : {}),
    openNew: config.openNew === true,
  }
}

/**
 * DSH 0.4+：official fork path。
 * observeSession → data.fork(childId, { at, meta }) → agents.createFromData(child, { agentOptions, setup }).
 */
async function copyViaFork(ctx, input, mode, agents, presets) {
  const query = serviceOf(ctx, 'sessionQuery')
  if (query === undefined || typeof query.observeSession !== 'function') {
    return { ok: false, reason: '运行时不提供 sessionQuery.observeSession，无法读取会话历史。' }
  }

  let observation
  try {
    observation = await query.observeSession(input.sessionId)
  } catch (error) {
    return { ok: false, reason: `读取会话历史失败：${messageOf(error)}` }
  }

  try {
    const data = observation?.data
    if (data === undefined || typeof data.fork !== 'function') {
      return { ok: false, reason: '运行时没有提供可 fork 的会话数据。' }
    }
    const stored = typeof observation.persistedEventCount === 'number'
      ? observation.persistedEventCount
      : (typeof data.persistedEventCount === 'number' ? data.persistedEventCount : data.seq)
    if (!(typeof stored === 'number' && stored > 0)) {
      return { ok: false, reason: '这条会话还没有落盘的事件，没有历史可复制。' }
    }

    const header = observation.header ?? data.header
    const cwd = typeof header?.cwd === 'string' && header.cwd.length > 0 ? header.cwd : undefined
    const sessionId = newSessionId()

    let child
    try {
      child = await data.fork(sessionId, {
        at: stored - 1,
        meta: {
          ...(cwd === undefined ? {} : { cwd }),
          agentPreset: mode.id,
        },
      })
    } catch (error) {
      return { ok: false, reason: `复制历史失败：${messageOf(error)}` }
    }

    try {
      await agents.createFromData(child, {
        // 0.3.x 的 createFromData 要求显式 mode（'create' | 'restore'）；0.4 仍接受旧的 'create' 并忽略。
        mode: 'create',
        agentOptions: readAgentOptions(ctx),
        setup: async agentCtx => {
          await presets.mount(agentCtx, mode.id)
        },
      })
    } catch (error) {
      try { await child.close() } catch { /* 已被宿主关闭 */ }
      return { ok: false, reason: `创建复制体会话失败：${messageOf(error)}` }
    }

    // fork 的日志 = 前缀 + session/end-seed 标记（+ 可能存在的 closers），至少 stored + 1 条。
    return finalizeCopy(ctx, {
      sessionId,
      mode,
      cwd,
      sourceSessionId: input.sessionId,
      copiedEventCount: stored,
      closeCount: 0,
      expectedEventCount: stored + 1,
      config: input.config,
    })
  } finally {
    try {
      if (typeof observation?.[Symbol.dispose] === 'function') observation[Symbol.dispose]()
      else if (typeof observation?.dispose === 'function') await observation.dispose()
    } catch {
      // 释放观察租约失败不影响已完成的复制
    }
  }
}

/** DSH 0.4 之前：读事件 → 手造 seed → agents.create({ seed, inheritedEventCount })。 */
async function copyViaSeed(ctx, input, mode, agents, presets) {
  let source
  try {
    source = await readEvents(ctx, input.sessionId)
  } catch (error) {
    return { ok: false, reason: `读取会话历史失败：${messageOf(error)}` }
  }
  if (!Array.isArray(source.events) || source.events.length === 0) {
    return { ok: false, reason: '这条会话还没有任何事件，没有历史可复制。' }
  }

  let built
  try {
    built = buildSeed(source.events)
  } catch (error) {
    return { ok: false, reason: `构造历史 seed 失败：${messageOf(error)}` }
  }
  const problems = inspectSeed(built.seed, built.inheritedEventCount)
  if (problems.length > 0) {
    return { ok: false, reason: `历史 seed 自检未通过：${problems[0]}` }
  }

  const cwd = typeof source.header?.cwd === 'string' && source.header.cwd.length > 0
    ? source.header.cwd
    : undefined
  const sessionId = newSessionId()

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
    return { ok: false, reason: `创建复制体会话失败：${messageOf(error)}` }
  }

  return finalizeCopy(ctx, {
    sessionId,
    mode,
    cwd,
    sourceSessionId: input.sessionId,
    copiedEventCount: source.events.length,
    closeCount: built.closeCount,
    expectedEventCount: built.seed.length,
    config: input.config,
  })
}

/**
 * 复制选中会话到目标模式。
 *
 * @param {any} ctx
 * @param {{ sessionId: string, mode: string, config: { archiveOld: boolean, openNew: boolean } }} input
 */
export async function copyWithMode(ctx, input) {
  const agents = serviceOf(ctx, 'agents')
  const presets = serviceOf(ctx, 'agentPresets')
  const modern = typeof agents?.createFromData === 'function'
    && typeof serviceOf(ctx, 'sessionQuery')?.observeSession === 'function'
  if ((agents === undefined || (typeof agents.create !== 'function' && !modern))) {
    return { ok: false, reason: '运行时不提供 agents.create / agents.createFromData，无法复制会话。' }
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

  const config = { archiveOld: input.config?.archiveOld === true, openNew: input.config?.openNew === true }
  const normalized = { ...input, config }
  return modern
    ? copyViaFork(ctx, normalized, mode, agents, presets)
    : copyViaSeed(ctx, normalized, mode, agents, presets)
}
