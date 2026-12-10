/**
 * 宿主 HTTP 路由 —— 客户端右键菜单的数据通道。
 *
 * 走宿主 `connection.fetch.register()`，挂在与 Harness 同源的 /api/purge-changer 下：
 *   GET  /modes            可用模式清单
 *   POST /copy             { sessionId, mode } → 复制会话到目标模式 + 归档原会话
 *   POST /spawn            同上（旧客户端的兼容别名）
 *
 * 响应统一信封：{ ok: true, value } | { ok: false, error: { code, message } }。
 * 只接受同源请求（浏览器从 Harness 页面发起）。
 */
import { serviceOf } from './services.js'
import { listModes } from './modes.js'
import { copyWithMode } from './spawn.js'

export const ROUTE_PREFIX = '/api/purge-changer'

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: HEADERS })
}
const ok = value => json({ ok: true, value })
const fail = (code, message, status = 200) => json({ ok: false, error: { code, message } }, status)

/** 同源校验：无 origin（同源导航）或 origin.host === host 时放行。 */
function sameOrigin(request) {
  try {
    const origin = request.headers.get('origin')
    if (origin === null || origin.length === 0 || origin === 'null') return true
    const host = request.headers.get('host')
    if (host === null || host.length === 0) return true
    return new URL(origin).host === host
  } catch {
    return false
  }
}

async function readBody(request) {
  try {
    const text = await request.text()
    if (text.length === 0) return {}
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/**
 * 注册全部路由。返回 disposer（无法用 ctx.effect 时的兜底）。
 * @param {any} ctx
 * @param {{ config: { archiveOld: boolean, openNew: boolean }, logger: { info: Function, warn: Function } }} deps
 */
export function installRoutes(ctx, deps) {
  const diag = deps.diag ?? {}
  const connection = serviceOf(ctx, 'connection')
  diag.hasConnection = connection !== undefined
  diag.hasFetch = connection?.fetch !== undefined
  diag.hasRegister = typeof connection?.fetch?.register === 'function'
  if (connection === undefined || connection?.fetch?.register === undefined) {
    deps.logger.warn('运行时不提供 connection.fetch，右键菜单会拿不到模式清单（命令与预设不受影响）。')
    return () => {}
  }

  /**
   * 复制会话到目标模式。
   * @param {Request} request
   */
  async function copyHandler(request) {
    const body = await readBody(request)
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    const mode = typeof body.mode === 'string' ? body.mode : ''
    try {
      const result = await copyWithMode(ctx, { sessionId, mode, config: deps.config })
      if (result.ok !== true) return fail('copy-refused', result.reason)
      return ok(result)
    } catch (error) {
      return fail('copy-failed', error instanceof Error ? error.message : String(error))
    }
  }

  const routes = [
    {
      path: `${ROUTE_PREFIX}/modes`,
      methods: ['GET'],
      requestBody: 'buffered',
      fetch: async () => {
        try {
          return ok({ items: await listModes(ctx) })
        } catch (error) {
          return fail('modes-failed', error instanceof Error ? error.message : String(error))
        }
      },
    },
    {
      path: `${ROUTE_PREFIX}/copy`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: copyHandler,
    },
    {
      // 旧客户端（缓存里的 /spawn）继续可用；新客户端一律走 /copy。
      path: `${ROUTE_PREFIX}/spawn`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: copyHandler,
    },
  ]

  const disposers = []
  let registered = 0
  for (const route of routes) {
    const handler = async request => {
      if (!sameOrigin(request)) return fail('forbidden-origin', '拒绝跨源请求。', 403)
      try {
        return await route.fetch(request)
      } catch (error) {
        return fail('internal', error instanceof Error ? error.message : String(error))
      }
    }
    const register = () => connection.fetch.register({
      path: route.path,
      methods: route.methods,
      requestBody: route.requestBody,
      fetch: handler,
    })
    try {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => {
          const dispose = register()
          return () => { void dispose() }
        }, `dsh-purge-changer route ${route.path}`)
      } else {
        disposers.push(register())
      }
      registered += 1
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      ;(diag.errors ??= []).push(`${route.path}: ${message}`)
      deps.logger.warn(`注册路由 ${route.path} 失败：${message}`)
    }
  }

  diag.registered = registered
  diag.total = routes.length
  deps.logger.info(`已注册 ${registered}/${routes.length} 条路由（前缀 ${ROUTE_PREFIX}）`)
  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // 卸载失败不影响退出
      }
    }
  }
}
