/**
 * 模式枚举 —— 全插件唯一数据源，来自运行时 `agentPresets.list()`。
 * 不在任何地方硬编码 'standard' / 'purge' 之类的常量：装了什么就列什么。
 */
import { serviceOf } from './services.js'

/**
 * @param {any} ctx
 * @returns {Promise<Array<{ id: string, name: string, description: string, broken?: string }>>}
 */
export async function listModes(ctx) {
  const presets = serviceOf(ctx, 'agentPresets')
  if (presets === undefined || typeof presets.list !== 'function') return []
  let rows
  try {
    rows = await presets.list()
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  return rows
    .filter(row => row !== null && typeof row === 'object' && typeof row.id === 'string' && row.id.length > 0)
    .map(row => ({
      id: row.id,
      name: typeof row.name === 'string' && row.name.length > 0 ? row.name : row.id,
      description: typeof row.description === 'string' ? row.description : '',
      ...(typeof row.broken === 'string' ? { broken: row.broken } : {}),
    }))
}

/**
 * 按 id 取模式，未知返回 undefined。
 * @param {any} ctx
 * @param {string} modeId
 */
export async function findMode(ctx, modeId) {
  if (typeof modeId !== 'string' || modeId.length === 0) return undefined
  const modes = await listModes(ctx)
  return modes.find(mode => mode.id === modeId)
}
