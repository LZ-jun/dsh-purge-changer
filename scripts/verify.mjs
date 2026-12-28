// 结构校验：bundle 清单、补丁语义、persona 一致性、客户端模块格式、语言资源。
// 退出码 0 = 全部通过。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from '../vendor/yaml/dist/index.js'
import { composePersona } from './persona.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const problems = []
const note = (ok, label, extra = '') => {
  console.log(`${ok ? '[ok]' : '[!!]'} ${label}${extra ? '  ' + extra : ''}`)
  if (!ok) problems.push(label)
}

// 1. 包清单
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const dsh = pkg.dsh ?? {}
note(pkg.name === 'dsh-purge-changer', 'package.name', pkg.name)
note(dsh.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch', String(dsh.bundle?.patch))
note(dsh.client?.platform === 'web', 'dsh.client.platform', String(dsh.client?.platform))
note(Array.isArray(dsh.client?.inject) && dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-conversation'), 'dsh.client.inject')
note(typeof pkg.exports?.['.'] === 'string' && typeof pkg.exports?.['./client'] === 'string', 'exports . / ./client')
note(Array.isArray(pkg.files) && pkg.files.includes('cordis.patch.yml') && pkg.files.includes('client.js'), 'files 覆盖运行时资源')

// 2. 补丁结构
const doc = YAML.parseAllDocuments(readFileSync(join(root, 'cordis.patch.yml'), 'utf8'))
const errors = doc.flatMap(d => d.errors)
note(errors.length === 0, 'YAML 解析', errors.length ? errors[0].message : '')
const rows = doc[0].toJS()[0].insert
note(Array.isArray(rows) && rows.length === 2, 'insert 行数', String(rows?.length))

const preset = rows.find(r => r.id === 'preset-purge')
note(preset !== undefined, '预设行 preset-purge')
note(preset?.name === '@deepseek-ai/dsh-agent-preset', '预设行 name', String(preset?.name))
const cfg = preset?.config ?? {}
note(cfg.id === 'purge' && cfg.name === '破甲模式', '预设 id/name', `${cfg.id}/${cfg.name}`)
note(Array.isArray(cfg.plugins) && cfg.plugins.length === 27, '子插件数（对齐 0.4 standard）', String(cfg.plugins?.length))

const personaRow = cfg.plugins?.find(p => p.id === 'persona')
const personaCfg = personaRow?.config ?? {}
note(personaCfg.complete === true, 'persona.complete', String(personaCfg.complete))
note(personaCfg.includeRuntimeContext === true, 'persona.includeRuntimeContext', String(personaCfg.includeRuntimeContext))

const body = composePersona(root)
note(personaCfg.prefix?.trim() === body.trim(), 'persona 正文逐字节一致', `${personaCfg.prefix?.trim().length} / ${body.length}`)
note(!/\{\{/.test(personaCfg.prefix ?? ''), '正文无未转义的 {{ 插值')

// 0.3/0.4 已移除的模块不能再出现在预设里
const patchText = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
const patchCode = patchText.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
for (const gone of ['dsh-workflow-ptc', 'dsh-tool-workflow', 'dsh-agent-tool-presentation', 'dsh-tool-ralph']) {
  note(!patchCode.includes(gone), `不含已移除模块 ${gone}`)
}
const engines = pkg.engines ?? {}
note(typeof engines.dsh === 'string' && engines.dsh.startsWith('^0.4.0'), 'engines.dsh 声明', String(engines.dsh))

const hostRow = rows.find(r => r.id === 'purge-changer')
note(hostRow?.name === 'dsh-purge-changer', '宿主插件行 name', String(hostRow?.name))
note(typeof hostRow?.config?.archiveOld === 'boolean', 'config.archiveOld', String(hostRow?.config?.archiveOld))

// 3. 客户端模块
const client = readFileSync(join(root, 'client.js'), 'utf8')
note(client.includes("id: 'dsh-purge-changer'"), 'client 模块 id')
note(client.includes('factory(') && client.includes('contextMenus'), 'client 注册 contextMenus')
note(!client.includes('{{'), 'client 无未替换占位符')

// 4. 语言资源
for (const locale of ['zh', 'en']) {
  const data = JSON.parse(readFileSync(join(root, 'locale', `${locale}.json`), 'utf8'))
  note(typeof data.meta?.title === 'string' && data.meta.title.length > 0, `locale/${locale}.json meta.title`)
  note(typeof data.meta?.description === 'string', `locale/${locale}.json meta.description`)
  const detail = data.meta?.detail
  if (typeof detail === 'string' && detail.length > 0) {
    try { readFileSync(join(root, detail), 'utf8'); note(true, `locale/${locale}.json detail 可读`) }
    catch { note(false, `locale/${locale}.json detail 缺失`, detail) }
  }
}

// 5. 图标
const icon = readFileSync(join(root, 'assets', 'icon.svg'), 'utf8')
note(icon.startsWith('<svg') && icon.includes('</svg>'), 'assets/icon.svg')

const png = readFileSync(join(root, 'assets', 'icon-512.png'))
const pngOk = png.length > 8 && png[0] === 0x89 && png.toString('latin1', 1, 4) === 'PNG'
note(pngOk, 'assets/icon-512.png 是合法 PNG', `${png.length} 字节`)

// 6. 仓库元数据与市场条目
note(pkg.license === 'MIT', 'license 字段', String(pkg.license))
note(typeof pkg.repository?.url === 'string' && pkg.repository.url.includes('LZ-jun/dsh-purge-changer'), 'repository 字段')
note(typeof pkg.author === 'string' && !pkg.author.includes('@'), 'author 不含邮箱', String(pkg.author))
const license = readFileSync(join(root, 'LICENSE'), 'utf8')
note(license.includes('MIT License') && !/\S+@\S+\.\S+/.test(license), 'LICENSE 存在且不含邮箱')

const entryDoc = YAML.parseAllDocuments(readFileSync(join(root, 'awesome-dsh-plugin-entry.yml'), 'utf8'))
const entryErrors = entryDoc.flatMap(d => d.errors)
note(entryErrors.length === 0, '市场条目 YAML 解析', entryErrors.length ? entryErrors[0].message : '')
const entry = entryDoc[0].toJS()
note(entry.url === 'https://github.com/LZ-jun/dsh-purge-changer', 'entry.url', String(entry.url))
note(entry.name === 'LZ-jun/dsh-purge-changer', 'entry.name', String(entry.name))
const CATEGORIES = ['agi','ui','usage','theme','model','identity','session','memory','tools','wsl','browser','vision','voice','docs','skill','workflow','git','notify','dev','security','remote','market','fun']
note(CATEGORIES.includes(entry.category), 'entry.category 合法', String(entry.category))
const en = typeof entry.description?.en === 'string' ? entry.description.en : ''
note(en.length > 0 && !en.includes('\n') && en.trimEnd().endsWith('.'), 'entry.description.en 单行且以句号结尾')
note(typeof entry.description?.zh === 'string' && entry.description.zh.length > 0, 'entry.description.zh 存在')
note(typeof entry.icon === 'string' && entry.icon.startsWith('https://raw.githubusercontent.com/LZ-jun/'), 'entry.icon 指向本仓库', String(entry.icon))
note(existsSync(join(root, entry.icon.split('/main/')[1] ?? '')), 'entry.icon 对应的本地文件存在')

console.log(problems.length === 0 ? '\n结论：全部通过' : `\n结论：${problems.length} 项未通过`)
process.exit(problems.length === 0 ? 0 : 1)
