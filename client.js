/**
 * 客户端模块：会话右键菜单「复制到模式…」。
 *
 * 宿主契约（@deepseek-ai/dsh-client-ui-context-menu）：
 *   · resolve() 必须同步且快，只能读内存缓存；
 *   · 带 children 的项不会触发 run，动作只能挂叶子；
 *   · 同一个 target + id 只能注册一次。
 *
 * 模式清单两条通道，先 HTTP（与 dsh-mode-exchange 同款做法），失败再退官方 remote：
 *   GET /api/purge-changer/modes  →  宿主插件注册的 exact fetch 路由
 *   ctx.remote.agentPresets.list() →  官方 remote（与模式选择器同一条）
 * 两条都必须带超时：否则请求悬住时菜单会永远停在「正在读取模式…」。
 */
window.__ModuleLoader__.load({
  id: 'dsh-purge-changer',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ROUTE = '/api/purge-changer'
    const MENU_ID = 'purge-changer.spawn'
    const MENU_ORDER = 356
    const ICON_KEY = 'purge-changer.spawn'
    const TARGETS = ['session', 'sessionHeader']
    const MODES_FRESH_MS = 15000
    const MODES_HTTP_TIMEOUT_MS = 2500
    const MODES_REMOTE_TIMEOUT_MS = 1500
    const COPY_TIMEOUT_MS = 60000
    const MOUNTED = new WeakSet()
    const BUILD = 'v0.2.2'

    const TEXT = {
      zh: {
        menu: '复制到模式…',
        loading: '正在读取模式…',
        empty: '当前没有可用模式',
        failed: '读取模式失败：{reason}',
        retry: '重试',
        broken: '不可用',
        working: '正在把本会话复制到「{mode}」…',
        created: '已复制到「{mode}」',
        copied: '带过 {count} 条历史',
        archived: '原会话已归档',
        createFailed: '复制失败：{reason}',
        openFailed: '复制体已建好，但自动跳转失败：{id}',
      },
      en: {
        menu: 'Copy into mode…',
        loading: 'Loading modes…',
        empty: 'No modes available',
        failed: 'Could not load modes: {reason}',
        retry: 'Retry',
        broken: 'unavailable',
        working: 'Copying this chat into “{mode}”…',
        created: 'Copied into “{mode}”',
        copied: '{count} events carried over',
        archived: 'Original session archived',
        createFailed: 'Copy failed: {reason}',
        openFailed: 'Copy created, but the view did not switch to {id}',
      },
    }

    let lang = 'zh'
    function t(key, vars) {
      const table = TEXT[lang] || TEXT.zh
      let text = table[key] || TEXT.zh[key] || key
      for (const [name, value] of Object.entries(vars || {})) {
        text = text.split('{' + name + '}').join(String(value))
      }
      return text
    }

    function serviceOf(ctx, name) {
      if (!ctx) return undefined
      try {
        if (typeof ctx.get === 'function') {
          const value = ctx.get(name, false)
          if (value !== undefined && value !== null) return value
        }
      } catch (error) { void error }
      try {
        const value = ctx[name]
        if (value !== undefined && value !== null) return value
      } catch (error) { void error }
      return undefined
    }

    function sessionIdOf(value) {
      if (!value || typeof value !== 'object') return ''
      const id = value.sessionId
      return typeof id === 'string' && id.length > 0 ? id : ''
    }

    function clip(text, limit) {
      const value = String(text === undefined || text === null ? '' : text)
      return value.length <= limit ? value : value.slice(0, limit) + '…'
    }

    /** 带超时的 fetch：AbortController + 兜底计时器，任何情况下都会 settle。 */
    function fetchWithTimeout(path, init, timeoutMs) {
      const controller = typeof AbortController === 'function' ? new AbortController() : undefined
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { controller?.abort() } catch (error) { void error }
          reject(new Error('请求超时 ' + timeoutMs + 'ms'))
        }, timeoutMs)
      })
      const request = fetch(ROUTE + path, { ...init, ...(controller === undefined ? {} : { signal: controller.signal }) })
        .then(async response => {
          let body
          try { body = await response.json() } catch { body = undefined }
          if (!response.ok) {
            const detail = body && body.error && body.error.message ? ' ' + String(body.error.message) : ''
            throw new Error('HTTP ' + response.status + detail)
          }
          if (!body || body.ok !== true) {
            const detail = body && body.error && body.error.message ? String(body.error.message) : '响应格式不符'
            throw new Error(detail)
          }
          return body.value
        })
      return Promise.race([request, timeout]).finally(() => clearTimeout(timer))
    }

    /** 官方 remote：与宿主自带的模式选择器同一条通道。 */
    function fetchRemoteModes(ctx, timeoutMs) {
      try {
        const remote = serviceOf(ctx, 'remote')
        const ns = remote && remote.agentPresets
        if (!ns || typeof ns.list !== 'function') return Promise.resolve(null)
        return remoteList(ns, timeoutMs)
      } catch (error) {
        // Cordis 的 ctx / remote 是 Proxy：未挂载的命名空间访问可能直接抛。
        return Promise.resolve(null)
      }
    }

    function remoteList(ns, timeoutMs) {
      let timer
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('remote 超时')), timeoutMs) })
      const call = Promise.resolve()
        .then(() => ns.list())
        .then(result => {
          if (!result || result.ok !== true) return null
          const rows = result.value && Array.isArray(result.value.presets) ? result.value.presets : []
          return rows
            .filter(row => row && typeof row.id === 'string' && row.id.length > 0)
            .map(row => ({
              id: row.id,
              name: typeof row.name === 'string' && row.name.length > 0 ? row.name : row.id,
              description: typeof row.description === 'string' ? row.description : '',
              ...(typeof row.broken === 'string' ? { broken: row.broken } : {}),
            }))
        })
      return Promise.race([call, timeout]).finally(() => clearTimeout(timer))
    }

    function createSnapshot(initial) {
      let value = initial
      const listeners = new Set()
      return {
        getSnapshot: () => value,
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        set(next) {
          value = next
          for (const listener of Array.from(listeners)) {
            try { listener(value) } catch (error) { void error }
          }
        },
      }
    }

    function makeIcon() {
      return function PurgeChangerIcon() {
        return h('svg', {
          viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', pointerEvents: 'none' },
        },
        h('path', { d: 'M2.5 4.2h5' }),
        h('path', { d: 'M10.8 4.2h2.7' }),
        h('path', { d: 'M2.5 11.8h2.7' }),
        h('path', { d: 'M8.5 11.8h5' }),
        h('circle', { cx: 8.4, cy: 4.2, r: 1.4 }),
        h('circle', { cx: 6.7, cy: 11.8, r: 1.4 }))
      }
    }

    function mountMenu(ctx) {
      const menus = serviceOf(ctx, 'contextMenus')
      if (menus === undefined || typeof menus.register !== 'function') return false
      if (MOUNTED.has(ctx)) return true
      MOUNTED.add(ctx)

      // status: idle | loading | ready | error —— 只要不是 loading 就必须离开「正在读取」。
      const state = createSnapshot({ status: 'idle', modes: [], error: null, at: 0 })
      let inFlight = false
      let busy = ''

      let notifiedFailure = false
      let watchdog

      function fail(error) {
        const reason = error && error.message ? error.message : String(error)
        state.set({ status: 'error', modes: [], error: reason, at: Date.now() })
        if (!notifiedFailure) {
          notifiedFailure = true
          notify(t('failed', { reason: clip(reason, 120) }), false)
        }
      }

      function refresh(force) {
        try { refreshInner(force) } catch (error) { fail(error) }
      }

      function refreshInner(force) {
        const current = state.getSnapshot()
        if (inFlight) return
        // 失败后不再随每次开菜单重试：否则每次 resolve 都回到「正在读取」，
        // 用户看到的永远是加载中。重试只能由「重试」项显式触发。
        if (current.status === 'error' && force !== true) return
        if (current.status === 'ready' && Date.now() - current.at < MODES_FRESH_MS) return
        inFlight = true
        state.set({ ...current, status: 'loading' })

        // 先走官方 remote（与宿主自带模式选择器同一条已鉴权通道），失败再退 HTTP。
        fetchRemoteModes(ctx, MODES_REMOTE_TIMEOUT_MS)
          .then(remoteModes => {
            if (remoteModes !== null && remoteModes.length > 0) return { modes: remoteModes, via: 'remote' }
            return fetchWithTimeout('/modes', { method: 'GET', credentials: 'same-origin', headers: { 'content-type': 'application/json; charset=utf-8' }, cache: 'no-store' }, MODES_HTTP_TIMEOUT_MS)
              .then(value => ({ modes: value && Array.isArray(value.items) ? value.items : [], via: 'http' }))
          })
          .then(result => {
            clearTimeout(watchdog)
            state.set({ status: 'ready', modes: result.modes, error: null, at: Date.now(), via: result.via })
          })
          .catch(error => {
            clearTimeout(watchdog)
            fail(error)
          })
          .finally(() => { inFlight = false })

        // 看门狗：6 秒还没结束就强制离开加载态，绝不无限转圈。
        watchdog = setTimeout(() => {
          if (state.getSnapshot().status === 'loading') fail(new Error('读取超时（6s）'))
        }, 6000)
      }

      function notify(text, success) {
        try { if (typeof menus.notify === 'function') menus.notify(text, success === true) } catch (error) { void error }
      }

      function openSession(target) {
        const uiWorkspace = serviceOf(ctx, 'uiWorkspace')
        if (uiWorkspace && typeof uiWorkspace.openSession === 'function') {
          try { void uiWorkspace.openSession(target); return true } catch (error) { void error }
        }
        return false
      }

      function spawn(sessionId, mode) {
        const label = mode && mode.name ? String(mode.name) : String(mode && mode.id ? mode.id : '')
        if (busy.length > 0) return Promise.resolve()
        busy = sessionId
        state.set({ ...state.getSnapshot() })
        notify(t('working', { mode: label }), true)
        return fetchWithTimeout('/copy', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json; charset=utf-8' },
          cache: 'no-store',
          body: JSON.stringify({ sessionId, mode: String(mode.id) }),
        }, COPY_TIMEOUT_MS)
          .then(result => {
            const extra = []
            if (result && typeof result.importedEventCount === 'number') extra.push(t('copied', { count: result.importedEventCount }))
            if (result && result.archived) extra.push(t('archived'))
            notify(t('created', { mode: label }) + (extra.length ? ' · ' + extra.join(' · ') : ''), true)
            if (result && result.openNew !== false && result.sessionId) {
              if (!openSession(result.sessionId)) notify(t('openFailed', { id: String(result.sessionId) }), false)
            }
          })
          .catch(error => {
            notify(t('createFailed', { reason: error && error.message ? error.message : String(error) }), false)
          })
          .finally(() => { busy = ''; state.set({ ...state.getSnapshot() }) })
      }

      function render(sessionId) {
        if (sessionId.length === 0) return []
        refresh()
        const current = state.getSnapshot()
        const modes = Array.isArray(current.modes) ? current.modes : []
        const children = []
        if (modes.length === 0) {
          let label = t('empty')
          if (current.status === 'loading' || current.status === 'idle') label = t('loading')
          else if (current.status === 'error') label = t('failed', { reason: clip(current.error, 90) }) + ' [' + BUILD + ']'
          children.push({ id: 'empty', label, disabled: true })
          if (current.status === 'error') {
            children.push({ id: 'retry', label: t('retry'), run: () => { state.set({ status: 'idle', modes: [], error: null, at: 0 }); refresh(true) } })
          }
        } else {
          for (const mode of modes) {
            const id = String(mode && mode.id ? mode.id : '')
            if (id.length === 0) continue
            const name = mode && mode.name ? String(mode.name) : id
            const broken = typeof mode.broken === 'string' && mode.broken.length > 0
            children.push({
              id: 'mode:' + id,
              label: broken ? name + ' · ' + t('broken') : name,
              disabled: broken || busy === sessionId,
              run: () => spawn(sessionId, mode),
            })
          }
        }
        return [{ id: MENU_ID, label: t('menu'), icon: { key: ICON_KEY }, children }]
      }

      const disposers = []
      for (const target of TARGETS) {
        const register = () => {
          const dispose = menus.register({
            id: MENU_ID + '.' + target,
            target,
            order: MENU_ORDER,
            observe: () => [state],
            resolve: value => {
              // resolve 绝不能抛：抛出去菜单会停在上一帧（表现为永远「正在读取」）。
              let items
              try {
                items = render(sessionIdOf(value))
              } catch (error) {
                items = [{
                  id: 'fatal',
                  label: BUILD + ' 插件异常：' + clip(error && error.message ? error.message : String(error), 100),
                  disabled: true,
                }]
              }
              return target === 'sessionHeader'
                ? items.map(item => ({ ...item, separatorBefore: true }))
                : items
            },
          })
          return typeof dispose === 'function' ? dispose : () => {}
        }
        try {
          if (typeof ctx.effect === 'function') {
            ctx.effect(() => {
              const dispose = register()
              return () => { void dispose() }
            }, 'dsh-purge-changer menu ' + target)
          } else {
            disposers.push(register())
          }
        } catch (error) {
          void error
        }
      }

      const slots = serviceOf(ctx, 'slots')
      if (slots && typeof slots.inject === 'function' && typeof slots.register === 'function') {
        try {
          slots.inject('contextMenu.icon', function* icons() {
            yield slots.register({ name: 'contextMenu.icon', key: ICON_KEY }, makeIcon())
          })
        } catch (error) { void error }
      }

      return () => { for (const dispose of disposers) { try { dispose() } catch (error) { void error } } }
    }

    return {
      inject: ['slots', 'remote'],
      apply(ctx) {
        try {
          const locale = serviceOf(ctx, 'locale')
          const snapshot = locale && typeof locale.getSnapshot === 'function' ? locale.getSnapshot() : null
          const value = snapshot && typeof snapshot.locale === 'string' ? snapshot.locale : ''
          if (value.toLowerCase().startsWith('en')) lang = 'en'
        } catch (error) { void error }

        try {
          if (mountMenu(ctx) === false) {
            ctx.inject(['contextMenus'], scope => { mountMenu(scope) })
          }
        } catch (error) {
          try { console.error('[dsh-purge-changer] 菜单挂载失败：', error) } catch (ignored) { void ignored }
        }
      },
    }
  },
})
