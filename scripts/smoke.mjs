// 无宿主冒烟：假 ctx 跑 apply()，再打 /modes 与 /copy。
// 覆盖两条复制路径：
//   · 0.4+：observeSession → data.fork → agents.createFromData
//   · 旧版兼容：readSession → buildSeed → agents.create({ seed, inheritedEventCount })
// 以及失败短路、跨源拒绝。
import { apply } from '../index.js'
import { buildSeed } from '../src/host/seed.js'

const problems = []
const check = (ok, label, extra = '') => {
  console.log(`${ok ? '[ok]' : '[!!]'} ${label}${extra ? '  ' + extra : ''}`)
  if (!ok) problems.push(label)
}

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

const routes = []
const connection = { fetch: { register(route) { routes.push(route); return () => {} } } }
const workspaceRegistry = {
  async resolveByPath(path) {
    calls.push(['workspaceRegistry.resolveByPath', path])
    return { attachSession: async id => calls.push(['workspace.attachSession', id]) }
  },
  async pinSession(id) { calls.push(['workspace.pinSession', id]) },
  async archiveSession(id, options) { calls.push(['workspace.archiveSession', id, options]) },
}
const agentPresets = {
  async list() { return modes },
  async mount(_ctx, id) { calls.push(['agentPresets.mount', id]) },
}
const calls = []
const logger = () => ({ info: () => {}, warn: () => {}, error: () => {} })

function makeLegacyHarness() {
  let persistedEvents = []
  let fail = false
  const agents = {
    async create(options) {
      calls.push(['agents.create', options.sessionId, options.meta, options.seed?.length, options.inheritedEventCount])
      if (fail) throw new Error('boom')
      await options.setup({ fake: 'agentCtx' })
      persistedEvents = options.seed ?? []
      return { agent: { id: options.sessionId } }
    },
  }
  const sessionQuery = {
    async readSession(id) {
      calls.push(['sessionQuery.readSession', id])
      if (id === 'session-old') return { session: { sessionId: id, cwd: 'C:/work/project' }, inheritedEventCount: 0, events: sourceEvents }
      return { session: { sessionId: id, cwd: 'C:/work/project' }, inheritedEventCount: 0, events: persistedEvents }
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
  const ctx = {
    get: name => ({ agents, agentPresets, workspaceRegistry, sessionQuery, sessionPersistence, connection })[name],
    effect: fn => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
    logger,
  }
  return { ctx, setFail: v => { fail = v } }
}

function makeModernHarness({ stored = 3, failCreate = false, empty = false } = {}) {
  const state = { stored: empty ? 0 : stored, failCreate, disposed: 0, childEvents: [] }
  const agents = {
    async create() { throw new Error('0.4 should use createFromData') },
    async createFromData(child, options) {
      calls.push(['agents.createFromData', child.id, child.meta, options.mode])
      if (state.failCreate) throw new Error('boom')
      await options.setup({ fake: 'agentCtx' })
      state.childEvents = new Array(state.stored + 1).fill({}).map((_, i) => ({ seq: i }))
      return { agent: { id: child.id } }
    },
  }
  const sessionQuery = {
    async readSession(id) {
      const n = id === 'session-old' ? state.stored : state.childEvents.length
      return { session: { sessionId: id, cwd: 'C:/work/project' }, events: id === 'session-old' ? sourceEvents.slice(0, state.stored) : state.childEvents }
    },
    async observeSession(id) {
      calls.push(['sessionQuery.observeSession', id])
      return {
        header: { id, cwd: 'C:/work/project' },
        persistedEventCount: state.stored,
        data: {
          persistedEventCount: state.stored,
          async fork(childId, options) {
            calls.push(['data.fork', childId, options.at, options.meta])
            return {
              id: childId,
              meta: options.meta,
              async close() { calls.push(['child.close', childId]) },
            }
          },
        },
        [Symbol.dispose]() { state.disposed += 1; calls.push(['observation.dispose']) },
      }
    },
  }
  const ctx = {
    get: name => ({ agents, agentPresets, workspaceRegistry, sessionQuery, connection })[name],
    effect: fn => { const dispose = fn(); return () => { if (typeof dispose === 'function') dispose() } },
    logger,
  }
  return { ctx, state }
}

async function copyRequest(body) {
  const route = routes.find(r => r.path.endsWith('/copy'))
  return route.fetch(new Request('http://127.0.0.1/api/purge-changer/copy', {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1', host: '127.0.0.1', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })).then(r => r.json())
}

// ---------- seed 规则自检（旧版兼容路径仍保留） ----------
const built = buildSeed(sourceEvents)
check(built.seed.length === 4 && built.inheritedEventCount === 3, 'buildSeed 生成 marker', `${built.seed.length} 条 / inherited=${built.inheritedEventCount}`)
check(built.seed[3].type === 'session/end-seed' && built.seed[3].data.inherited === true, 'marker 形态正确')

// ================= 0.4+ 现代路径 =================
console.log('\n--- DSH 0.4+ 路径（observeSession → data.fork → createFromData）---')
{
  routes.length = 0
  calls.length = 0
  const modern = makeModernHarness()
  await apply(modern.ctx, { archiveOld: true, openNew: true })
  check(routes.length === 3, '注册 3 条路由', routes.map(r => r.path.split('/').pop()).join(', '))

  const modesBody = await (await routes.find(r => r.path.endsWith('/modes')).fetch(new Request('http://127.0.0.1/api/purge-changer/modes'))).json()
  check(modesBody.ok === true && modesBody.value.items.length === 3, 'GET /modes 返回 3 个模式')

  calls.length = 0
  const okBody = await copyRequest({ sessionId: 'session-old', mode: 'purge' })
  check(okBody.ok === true, 'POST /copy 成功（现代路径）', okBody.ok ? okBody.value.sessionId : okBody.error.message)
  check(calls.some(c => c[0] === 'sessionQuery.observeSession' && c[1] === 'session-old'), '先 observeSession 读源会话')
  const forked = calls.find(c => c[0] === 'data.fork')
  check(forked !== undefined && forked[2] === 2, 'data.fork 边界 = 最后一条已落盘事件', String(forked?.[2]))
  check(forked !== undefined && forked[3]?.agentPreset === 'purge' && forked[3]?.cwd === 'C:/work/project', 'fork meta = agentPreset + cwd')
  const created = calls.find(c => c[0] === 'agents.createFromData')
  check(created !== undefined, '用 agents.createFromData 起复制体')
  check(!calls.some(c => c[0] === 'agents.create'), '现代路径不再调用带 seed 的 agents.create')
  check(created?.[3] === 'create', 'createFromData 带 mode: create（0.3 必需、0.4 兼容）', String(created?.[3]))
  check(calls.some(c => c[0] === 'agentPresets.mount' && c[1] === 'purge'), 'setup 里 mount 目标模式')
  check(calls.some(c => c[0] === 'observation.dispose'), '释放 observation 租约')
  const iCreate = calls.findIndex(c => c[0] === 'agents.createFromData')
  const iArchive = calls.findIndex(c => c[0] === 'workspace.archiveSession' && c[1] === 'session-old')
  check(iCreate >= 0 && iArchive > iCreate, '先建复制体后归档', `create@${iCreate} archive@${iArchive}`)
  check(okBody.value.importedEventCount === 4, '复核落盘条数', String(okBody.value?.importedEventCount))
  check(modern.state.disposed === 1, 'observation 只释放一次')

  calls.length = 0
  const unknown = await copyRequest({ sessionId: 'session-old', mode: 'nope' })
  check(unknown.ok === false && !calls.some(c => c[0] === 'agents.createFromData'), '未知模式被拒', unknown.error?.message)

  // 空历史
  routes.length = 0
  const empty = makeModernHarness({ empty: true })
  await apply(empty.ctx, { archiveOld: true, openNew: true })
  calls.length = 0
  const emptyBody = await copyRequest({ sessionId: 'session-old', mode: 'purge' })
  check(emptyBody.ok === false && !calls.some(c => c[0] === 'data.fork'), '空历史不 fork 不建会话', emptyBody.error?.message)

  // 建失败：child 要关闭，且不归档
  routes.length = 0
  const failing = makeModernHarness({ failCreate: true })
  await apply(failing.ctx, { archiveOld: true, openNew: true })
  calls.length = 0
  const failedBody = await copyRequest({ sessionId: 'session-old', mode: 'purge' })
  check(failedBody.ok === false, 'createFromData 失败被报出', failedBody.error?.message)
  check(calls.some(c => c[0] === 'child.close'), '失败时关闭 child data')
  check(!calls.some(c => c[0] === 'workspace.archiveSession'), '建失败不归档原会话')

  // 跨源
  const crossOrigin = await routes.find(r => r.path.endsWith('/copy')).fetch(new Request('http://127.0.0.1/api/purge-changer/copy', {
    method: 'POST', headers: { origin: 'http://evil.example', host: '127.0.0.1' }, body: '{}',
  }))
  check(crossOrigin.status === 403, '跨源请求被拒', String(crossOrigin.status))
}

// ================= 旧版兼容路径 =================
console.log('\n--- 0.4 之前兼容路径（seed + agents.create）---')
{
  routes.length = 0
  calls.length = 0
  const legacy = makeLegacyHarness()
  await apply(legacy.ctx, { archiveOld: true, openNew: true })
  check(routes.length === 3, '注册 3 条路由')

  calls.length = 0
  const okBody = await copyRequest({ sessionId: 'session-old', mode: 'purge' })
  check(okBody.ok === true, 'POST /copy 成功（兼容路径）', okBody.ok ? okBody.value.sessionId : okBody.error.message)
  const created = calls.find(c => c[0] === 'agents.create')
  check(created !== undefined && created[2].agentPreset === 'purge' && created[2].isSeeded === true, '复制体 meta = isSeeded + agentPreset')
  check(created !== undefined && created[3] === 4 && created[4] === 3, 'agents.create 收到 seed 与 inheritedEventCount', `${created?.[3]} 条 / ${created?.[4]}`)
  const iCreate = calls.findIndex(c => c[0] === 'agents.create')
  const iArchive = calls.findIndex(c => c[0] === 'workspace.archiveSession' && c[1] === 'session-old')
  check(iCreate >= 0 && iArchive > iCreate, '先建复制体后归档', `create@${iCreate} archive@${iArchive}`)

  calls.length = 0
  legacy.setFail(true)
  const failed = await copyRequest({ sessionId: 'session-old', mode: 'purge' })
  check(failed.ok === false && !calls.some(c => c[0] === 'workspace.archiveSession'), '建失败不归档原会话', failed.error?.message)
}

console.log(problems.length === 0 ? '\n冒烟结论：全部通过' : `\n冒烟结论：${problems.length} 项未通过`)
process.exit(problems.length === 0 ? 0 : 1)
