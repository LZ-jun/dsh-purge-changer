/**
 * dsh-purge-changer —— 宿主入口。
 *
 * 这个 bundle 干两件事：
 *   1. cordis.patch.yml 声明预设 purge（破甲模式）—— 装了这个包才有这个模式，
 *      卸载或停用 bundle，预设行随之消失；
 *   2. 本文件挂一层宿主插件，注册 /api/purge-changer/* 路由，
 *      供会话右键菜单「用模式新建对话」调用：建新会话（换 system prompt）+ 归档旧会话。
 *
 * 装配顺序：解析服务 → 注册路由。缺服务就不激活，避免半残运行。
 */
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Config, normalizeConfig } from './src/host/config.js'
import { createLogger, serviceOf } from './src/host/services.js'
import { installRoutes } from './src/host/routes.js'
import { listModes } from './src/host/modes.js'
import { copyWithMode } from './src/host/spawn.js'

/** 诊断文件：宿主没有日志通道时，用它确认 apply 到底走到哪一步。 */
export const DIAG_PATH = join(tmpdir(), 'dsh-purge-changer-diag.json')

async function writeDiag(ctx, diag) {
  try {
    const modes = await listModes(ctx)
    diag.modeCount = modes.length
    diag.modeIds = modes.map(mode => mode.id)
    diag.modeRows = modes.map(mode => ({ id: mode.id, ...(typeof mode.broken === 'string' ? { broken: mode.broken } : {}) }))
    diag.agentPresets = serviceOf(ctx, 'agentPresets') !== undefined
  } catch (error) {
    diag.modeError = error instanceof Error ? error.message : String(error)
  }
  try {
    writeFileSync(DIAG_PATH, JSON.stringify({ at: new Date().toISOString(), ...diag }, null, 2), 'utf8')
  } catch {
    // 诊断写不出来不影响插件
  }
}

/** 必需服务：缺任一个就不激活。 */
export const inject = ['agents', 'agentPresets']

export { Config }

/**
 * 命令兜底：菜单子系统出问题时，仍能在会话里用 `/mode-copy <模式>` 完成复制。
 * @param {any} ctx
 * @param {{ archiveOld: boolean, openNew: boolean }} config
 * @param {{ info: Function, warn: Function }} logger
 */
function registerCommand(ctx, config, logger) {
  const commands = serviceOf(ctx, 'commands')
  if (commands === undefined || typeof commands.register !== 'function') {
    logger.warn('运行时不提供 commands，/mode-copy 不可用（右键菜单不受影响）。')
    return false
  }
  const register = () => commands.register({
    name: 'mode-copy',
    description: '把当前会话复制一份并换成目标模式（带历史，只替换 system prompt），随后归档原会话。',
    input: { hint: '<模式 id，例如 purge> [--keep-old]' },
    handler: async invocation => {
      const { agent, rawInput, signal } = invocation
      const sessionId = typeof agent?.id === 'string' ? agent.id : ''
      if (sessionId.length === 0) return { kind: 'error', text: '当前没有会话上下文，无法复制。' }
      if (signal?.aborted === true) return { kind: 'error', text: '已取消。' }
      const input = String(rawInput ?? '').trim()
      const keepOld = /--keep-old\b/.test(input)
      const mode = input.replace(/--keep-old\b/g, '').trim()
      if (mode.length === 0) {
        const modes = await listModes(ctx)
        const ids = modes.map(item => item.id + '(' + item.name + ')').join('、')
        return { kind: 'error', text: '缺少目标模式。可用：' + ids }
      }
      const result = await copyWithMode(ctx, {
        sessionId,
        mode,
        config: { archiveOld: keepOld ? false : config.archiveOld, openNew: config.openNew },
      })
      if (result.ok !== true) return { kind: 'error', text: '复制失败：' + result.reason }
      const parts = [
        '已复制到「' + result.modeName + '」（' + result.sessionId + '）',
        '带过 ' + result.importedEventCount + ' 条历史事件',
      ]
      if (result.archived) parts.push('原会话已归档')
      else if (result.archiveSkipped) parts.push('原会话保留')
      if (result.archiveReason) parts.push('归档未完成：' + result.archiveReason)
      return { kind: 'success', text: parts.join('；') }
    },
  })
  try {
    if (typeof ctx.effect === 'function') ctx.effect(() => register(), 'dsh-purge-changer command mode-copy')
    else register()
    return true
  } catch (error) {
    logger.warn('注册 /mode-copy 失败：' + (error instanceof Error ? error.message : String(error)))
    return false
  }
}

/**
 * @param {any} ctx
 * @param {Partial<{ archiveOld: boolean, openNew: boolean }>} rawConfig
 */
export async function apply(ctx, rawConfig) {
  const logger = createLogger(ctx)
  const config = normalizeConfig(rawConfig ?? {})

  const missing = ['agents', 'agentPresets'].filter(name => serviceOf(ctx, name) === undefined)
  if (missing.length > 0) {
    logger.warn(`缺少必需服务 ${missing.join(', ')}，dsh-purge-changer 未激活。`)
    return
  }

  const diag = { applied: true, pid: process.pid }
  const mount = scope => installRoutes(scope, { config, logger, diag })

  // connection 在启动早期可能还没就绪。直接取到 undefined 就永远不注册，
  // 浏览器请求 '/api/purge-changer/*' 会落进 SPA fallback。用 Cordis 的 inject
  // 等它就绪，只注册一次（重复注册会被宿主拒绝）。
  let dispose
  const ready = serviceOf(ctx, 'connection') !== undefined
  if (ready) {
    dispose = mount(ctx)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], scope => { dispose = mount(scope) })
  } else {
    dispose = mount(ctx)
  }

  diag.hasCommands = serviceOf(ctx, 'commands') !== undefined
  diag.commandRegistered = registerCommand(ctx, config, logger) === true

  await writeDiag(ctx, diag)
  logger.info('dsh-purge-changer 已激活：会话右键「复制到模式…」与命令 /mode-copy 可用。')
  return dispose
}
