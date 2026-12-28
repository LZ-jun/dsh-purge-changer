/**
 * 读源会话事件、复核新会话落盘。
 *
 * 读：优先 `sessionQuery.readSession()`（经校验、中断回合已平衡的连续事件），
 *     退路 `sessionPersistence.open(id,'read')`。
 * 验：新会话是惰性物化的，`open().read()` 可能先给 0 条（detached），
 *     所以重试几次再下结论，避免慢盘上把成功判成失败。
 */
import { serviceOf } from './services.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/**
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<{ header: any, inheritedEventCount: number, events: any[], source: string }>}
 */
export async function readEvents(ctx, sessionId) {
  const query = serviceOf(ctx, 'sessionQuery')
  if (typeof query?.readSession === 'function') {
    const result = await query.readSession(sessionId)
    if (result !== null && typeof result === 'object' && Array.isArray(result.events)) {
      return {
        header: result.session,
        inheritedEventCount: typeof result.inheritedEventCount === 'number' ? result.inheritedEventCount : 0,
        events: result.events,
        source: 'sessionQuery',
      }
    }
  }

  const persistence = serviceOf(ctx, 'sessionPersistence')
  if (typeof persistence?.open !== 'function') {
    throw new Error('运行时既没有 sessionQuery.readSession，也没有 sessionPersistence.open，无法读取会话历史。')
  }
  const handle = await persistence.open(sessionId, 'read')
  try {
    const chunk = await handle.read()
    const events = Array.isArray(chunk) ? chunk : (Array.isArray(chunk?.events) ? chunk.events : [])
    return {
      header: handle.header,
      inheritedEventCount: typeof handle.inheritedEventCount === 'number' ? handle.inheritedEventCount : 0,
      events,
      source: 'sessionPersistence',
    }
  } finally {
    try {
      await handle.close()
    } catch {
      // 关闭失败不影响已读到的数据
    }
  }
}

/**
 * 从持久层读一次新会话的事件条数。
 * @param {any} persistence
 * @param {string} sessionId
 */
async function countPersisted(persistence, sessionId) {
  const handle = await persistence.open(sessionId, 'read')
  try {
    const chunk = await handle.read()
    const events = Array.isArray(chunk) ? chunk : (Array.isArray(chunk?.events) ? chunk.events : [])
    return { eventCount: events.length, detached: chunk?.eventState === 'detached' }
  } finally {
    try {
      await handle.close()
    } catch {
      // 忽略
    }
  }
}

/**
 * 复核新会话是否真的把 seed 落盘。
 * @param {any} ctx
 * @param {{ sessionId: string, expectedEventCount: number }} input
 * @returns {Promise<{ ok: boolean, eventCount: number, reason?: string }>}
 */
export async function verifyImport(ctx, input) {
  // 0.4 起：直接通过 sessionQuery 读回复制体的事件（live 或 persisted 都行）。
  const query = serviceOf(ctx, 'sessionQuery')
  if (query !== undefined && typeof query.readSession === 'function') {
    let count = 0
    let reason = '尚未读到新会话事件。'
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (attempt > 0) await sleep(150)
      try {
        const result = await query.readSession(input.sessionId)
        count = Array.isArray(result?.events) ? result.events.length : 0
        if (count >= input.expectedEventCount) return { ok: true, eventCount: count }
        reason = `读回 ${count} 条，期望至少 ${input.expectedEventCount} 条。`
      } catch (error) {
        count = 0
        reason = error instanceof Error ? error.message : String(error)
      }
    }
    return { ok: false, eventCount: count, reason }
  }

  const persistence = serviceOf(ctx, 'sessionPersistence')
  if (persistence === undefined || typeof persistence.open !== 'function') {
    return {
      ok: false,
      eventCount: 0,
      reason: '运行时没有 sessionPersistence.open，无法确认新会话是否落盘，按未通过处理。',
    }
  }
  let eventCount = 0
  let reason = '尚未读到新会话事件。'
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) await sleep(150)
    try {
      const seen = await countPersisted(persistence, input.sessionId)
      eventCount = seen.eventCount
      if (seen.eventCount >= input.expectedEventCount) return { ok: true, eventCount: seen.eventCount }
      reason = seen.detached
        ? `新会话尚未物化，当前 ${seen.eventCount} 条，期望 ${input.expectedEventCount} 条。`
        : `落盘 ${seen.eventCount} 条，少于 seed 的 ${input.expectedEventCount} 条。`
    } catch (error) {
      eventCount = 0
      reason = error instanceof Error ? error.message : String(error)
    }
  }
  return { ok: false, eventCount, reason }
}
