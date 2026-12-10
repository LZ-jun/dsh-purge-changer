/** 宿主服务取用与日志的小工具。零依赖：插件包不额外声明依赖。 */

/**
 * 取一个宿主服务。
 * Cordis 的 ctx 是 Proxy：访问未 inject 的服务属性会抛错，所以两条路径都要 try。
 * @param {any} ctx
 * @param {string} name
 * @returns {any | undefined}
 */
export function serviceOf(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name, false)
      if (value !== undefined && value !== null) return value
    }
  } catch (error) {
    void error
  }
  try {
    const value = ctx[name]
    if (value !== undefined && value !== null) return value
  } catch (error) {
    void error
  }
  return undefined
}

function emit(ctx, level, message) {
  try {
    const logger = typeof ctx?.logger === 'function' ? ctx.logger('dsh-purge-changer') : ctx?.logger
    if (logger && typeof logger[level] === 'function') {
      logger[level](message)
      return
    }
  } catch (error) {
    void error
  }
  try {
    const line = `[dsh-purge-changer] ${message}`
    if (level === 'warn' || level === 'error') console.error(line)
    else console.log(line)
  } catch (error) {
    void error
  }
}

/** 固定前缀的日志器。 */
export function createLogger(ctx) {
  return {
    info: message => emit(ctx, 'info', message),
    warn: message => emit(ctx, 'warn', message),
    error: message => emit(ctx, 'error', message),
  }
}
