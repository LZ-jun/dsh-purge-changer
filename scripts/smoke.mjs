// 无宿主冒烟：假 ctx 跑 apply()，再打 /modes 与 /copy，
// 验证「复制历史 → 建复制体 → 复核落盘 → 归档原会话」的调用顺序与失败短路。
import { apply } from '../index.js'
import { buildSeed } from '../src/host/seed.js'

const calls = []
let createShouldFail = false

// 一段合法的最小历史：user 消息 + 闭合回合，能通过 inspectSeed。
const sourceEvents = [
  { type: 'turn/start', seq: 0, time: 1000, data: { turn: 0 } },
  { type: 'user/message', seq: 1, time: 1001, surfaceOp: 'append', data: { message: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'hello' }] } } },
  { type: 'turn/end', seq: 2, time: 1002, data: { turn: 0, reason: { kind: 'complete' } } },
]

const modes = [
  { id: 'standard', name: 'Standard' },
  { id: 'purge', name: '破甲模式' },
  { id: 'broken-mode', name: '坏模式', broken: '缺少依赖' },
]

let persistedEvents = []

const agents = {
  async create(options) {
    calls.push(['agents.create', options.sessionId, options.meta, options.seed?.length, options.inheritedEventCount])
    if (createShouldFail) throw new Error('boom')
    await options.setup({ fake: 'agentCtx' })
    persistedEvents = options.seed ?? []
    return { agent: { id: options.sessionId } }
  },
}
const agentPresets = {
  async list() { return modes },
  async mount(_ctx, id) { calls.push(['agentPresets.mount', id]) },
}
const workspaceRegistry = {
  async resolveByPath(path) {
    calls.push(['workspaceRegistry.resolveByPath', path])
    return { attachSession: async id => calls.push(['workspace.attachSession', id]) }
  },
  async pinSession(id) { calls.push(['workspace.pinSession', id]) },
  async archiveSession(id, options) { calls.push(['workspace.archiveSession', id, options]) },
}
const sessionQuery = {
  async readSession(id) {
    calls.push(['sessionQuery.readSession', id])
    return { session: { sessionId: id, cwd: 'C:/work/project' }, inheritedEventCount: 0, events: sourceEvents }
  },
}
const sessionPersistence = {
  async open() {
    return {
      header: {},
      async read() { return { eventState: 'materialized', events: persistedEvents } },
      async close() {},
    }
  },
}
const routes = []
const connection = { fetch: { register(route) { routes.push(route); return () => {} } } }

const ctx = {
  get: name => ({ agents, agentPresets, workspaceRegistry, sessionQuery, sessionPersistence, connection })[name],
  effect: fn => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
  logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
}

const problems = []
const check = (ok, label, extra = '') => {
  console.log(`${ok ? '[ok]' : '[!!]'} ${label}${extra ? '  ' + extra : ''}`)
  if (!ok) problems.push(label)
}

// seed 规则自检：3 条源事件 + 1 条 marker
const built = buildSeed(sourceEvents)
check(built.seed.length === 4 && built.inheritedEventCount === 3, 'buildSeed 生成 marker', `${built.seed.length} 条 / inherited=${built.inheritedEventCount}`)
check(built.seed[3].type === 'session/end-seed' && built.seed[3].data.inherited === true, 'marker 形态正确')

await apply(ctx, { archiveOld: true, openNew: true })
check(routes.length === 3, '注册 3 条路由', routes.map(r => r.path.split('/').pop()).join(', '))

const modesRoute = routes.find(r => r.path.endsWith('/modes'))
const copyRoute = routes.find(r => r.path.endsWith('/copy'))

const modesBody = await (await modesRoute.fetch(new Request('http://127.0.0.1/api/purge-changer/modes'))).json()
check(modesBody.ok === true && modesBody.value.items.length === 3, 'GET /modes 返回 3 个模式')

const copy = body => copyRoute.fetch(new Request('http://127.0.0.1/api/purge-changer/copy', {
  method: 'POST',
  headers: { origin: 'http://127.0.0.1', host: '127.0.0.1', 'content-type': 'application/json' },
  body: JSON.stringify(body),
}))

calls.length = 0
const okBody = await (await copy({ sessionId: 'session-old', mode: 'purge' })).json()
check(okBody.ok === true, 'POST /copy 成功', okBody.ok ? okBody.value.sessionId : okBody.error.message)
const created = calls.find(c => c[0] === 'agents.create')
check(created !== undefined && created[2].agentPreset === 'purge' && created[2].isSeeded === true, '复制体 meta = isSeeded + agentPreset')
check(created !== undefined && created[3] === 4 && created[4] === 3, 'agents.create 收到 seed 与 inheritedEventCount', `${created?.[3]} 条 / ${created?.[4]}`)
check(created !== undefined && created[2].cwd === 'C:/work/project', '复制体继承 cwd')
check(calls.some(c => c[0] === 'agentPresets.mount' && c[1] === 'purge'), 'setup 里 mount 目标模式')
check(calls.some(c => c[0] === 'sessionQuery.readSession' && c[1] === 'session-old'), '先读源会话历史')
check(okBody.value.importedEventCount === 4, '复核落盘条数', String(okBody.value?.importedEventCount))
const orderCreate = calls.findIndex(c => c[0] === 'agents.create')
const orderArchive = calls.findIndex(c => c[0] === 'workspace.archiveSession')
check(orderCreate >= 0 && orderArchive > orderCreate, '先建复制体后归档', `create@${orderCreate} archive@${orderArchive}`)
check(calls.some(c => c[0] === 'workspace.archiveSession' && c[1] === 'session-old'), '归档被复制的原会话')

// 未知 / broken / 空历史 / 建失败
calls.length = 0
const unknown = await (await copy({ sessionId: 'session-old', mode: 'nope' })).json()
check(unknown.ok === false && !calls.some(c => c[0] === 'agents.create'), '未知模式被拒且不建会话', unknown.error?.message)

calls.length = 0
const broken = await (await copy({ sessionId: 'session-old', mode: 'broken-mode' })).json()
check(broken.ok === false && !calls.some(c => c[0] === 'agents.create'), 'broken 模式被拒', broken.error?.message)

const emptyCtx = { ...ctx, get: name => (name === 'sessionQuery'
  ? { async readSession() { return { session: { cwd: 'C:/w' }, events: [] } } }
  : ({ agents, agentPresets, workspaceRegistry, sessionQuery, sessionPersistence, connection })[name]) }
routes.length = 0
await apply(emptyCtx, { archiveOld: true, openNew: true })
calls.length = 0
const emptyBody = await (await routes.find(r => r.path.endsWith('/copy')).fetch(new Request('http://127.0.0.1/api/purge-changer/copy', {
  method: 'POST', headers: { origin: 'http://127.0.0.1', host: '127.0.0.1' }, body: JSON.stringify({ sessionId: 's', mode: 'purge' }),
}))).json()
check(emptyBody.ok === false && !calls.some(c => c[0] === 'agents.create'), '空历史不建会话', emptyBody.error?.message)
await apply(ctx, { archiveOld: true, openNew: true })

calls.length = 0
createShouldFail = true
const failed = await (await copy({ sessionId: 'session-old', mode: 'purge' })).json()
check(failed.ok === false && !calls.some(c => c[0] === 'workspace.archiveSession'), '建失败不归档原会话', failed.error?.message)
createShouldFail = false

const crossOrigin = await copyRoute.fetch(new Request('http://127.0.0.1/api/purge-changer/copy', {
  method: 'POST', headers: { origin: 'http://evil.example', host: '127.0.0.1' }, body: '{}',
}))
check(crossOrigin.status === 403, '跨源请求被拒', String(crossOrigin.status))

console.log(problems.length === 0 ? '\n冒烟结论：全部通过' : `\n冒烟结论：${problems.length} 项未通过`)
process.exit(problems.length === 0 ? 0 : 1)
