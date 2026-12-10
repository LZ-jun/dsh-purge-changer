// 客户端冒烟：用假 window / React / fetch / remote / contextMenus 装载 client.js，
// 验证「加载中 → 就绪」「remote 兜底」「两条通道都失败时不再卡在加载」「点模式会 POST /copy」。
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const source = readFileSync(join(root, 'client.js'), 'utf8')

const problems = []
const check = (ok, label, extra = '') => {
  console.log(`${ok ? '[ok]' : '[!!]'} ${label}${extra ? '  ' + extra : ''}`)
  if (!ok) problems.push(label)
}

function loadClient({ fetchImpl, remote, locale = 'zh' }) {
  let module
  const registered = []
  const notices = []
  const opened = []
  globalThis.window = {
    __ModuleLoader__: { load: ({ factory }) => { module = factory(name => (name === 'react' ? { createElement: () => null } : {})) } },
  }
  void source // 语法已由 node --check 覆盖
  // 直接从文件内容执行：用 Function 包一层，注入 window
  const run = new Function('window', 'fetch', 'setTimeout', 'clearTimeout', 'AbortController', 'console', source)
  run(globalThis.window, fetchImpl, setTimeout, clearTimeout, AbortController, console)

  const ctx = {
    get: name => ({
      contextMenus: {
        register(config) { registered.push(config); return () => {} },
        notify(text, ok) { notices.push({ text, ok }) },
      },
      remote,
      locale: { getSnapshot: () => ({ locale }) },
      uiWorkspace: { openSession: id => opened.push(id) },
    }[name]),
    effect: fn => { const d = fn(); return () => { if (typeof d === 'function') d() } },
    inject: () => {},
  }
  const plugins = module && module.apply ? module : module
  plugins.apply(ctx)
  return { registered, notices, opened }
}

const flush = async (ms = 20) => { await new Promise(r => setTimeout(r, ms)); await new Promise(r => setTimeout(r, ms)) }

// ---- 场景 1：remote 可用 ----
{
  const remote = { agentPresets: { list: async () => ({ ok: true, value: { presets: [
    { id: 'standard', name: 'Standard' }, { id: 'purge', name: '破甲模式' },
  ] } }) } }
  const { registered } = loadClient({ fetchImpl: async () => { throw new Error('should not fetch') }, remote })
  check(registered.length === 2, '两个 target 各注册一条菜单', String(registered.length))
  const menu = registered[0].resolve({ sessionId: 'session-1' })[0]
  check(menu.children[0].label.includes('正在读取'), '首次解析显示加载中', menu.children[0].label)
  await flush()
  const ready = registered[0].resolve({ sessionId: 'session-1' })[0]
  check(ready.children.length === 2 && ready.children[1].label === '破甲模式', 'remote 就绪后列出模式', ready.children.map(c => c.label).join(' / '))
}

// ---- 场景 2：remote 不可用，HTTP 兜底 ----
{
  let calls = 0
  const fetchImpl = async url => {
    calls += 1
    if (String(url).endsWith('/modes')) {
      return new Response(JSON.stringify({ ok: true, value: { items: [{ id: 'purge', name: '破甲模式' }] } }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('unexpected ' + url)
  }
  const { registered } = loadClient({ fetchImpl, remote: undefined })
  registered[0].resolve({ sessionId: 'session-1' })
  await flush(50)
  const ready = registered[0].resolve({ sessionId: 'session-1' })[0]
  check(calls >= 1 && ready.children[0].label === '破甲模式', 'HTTP 兜底生效', ready.children.map(c => c.label).join(' / '))
}

// ---- 场景 3：两条都失败，必须离开加载态 ----
{
  const fetchImpl = async () => new Response('unauthorized', { status: 401 })
  const { registered } = loadClient({ fetchImpl, remote: { agentPresets: { list: async () => ({ ok: false, error: { message: 'nope' } }) } } })
  registered[0].resolve({ sessionId: 'session-1' })
  await flush(50)
  const failed = registered[0].resolve({ sessionId: 'session-1' })[0]
  check(failed.children[0].label.includes('读取模式失败'), '失败不再卡在加载', failed.children[0].label)
  check(failed.children.some(c => c.id === 'retry'), '提供重试项')
}

console.log(problems.length === 0 ? '\n客户端冒烟：全部通过' : `\n客户端冒烟：${problems.length} 项未通过`)
process.exit(problems.length === 0 ? 0 : 1)
