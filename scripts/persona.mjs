// 破甲模式 system prompt 的组合器。build 与 verify 共用，保证「产物 == 源文件组合」。
//
// 三层，顺序与 dsh-purge 一致：主提示词 → 能力协议（协议层）→ 尾部强化（boost 层）。
// 放进同一个 complete section，所以顺序只在文本内有意义，宿主装配时仍只有这一段。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 宿主允许保留插值的变量名（其余 {{...}} 必须转义，否则会被宿主误当变量）。 */
const ALLOWED = new Set(['cwd', 'model', 'provider'])

/**
 * 与 dsh-purge 的 escapeDshInterpolation 同规则：
 * 允许 {{cwd}}/{{model}}/{{provider}} 原样，其余 `{{` 拆成 `{ {`，避免被宿主插值吞掉。
 */
export function escapeInterpolation(text) {
  const src = String(text || '')
  if (!src.includes('{{')) return src
  return src.replace(/\{\{([^{}]*)\}\}|(\{\{)/g, (all, name, open) => {
    if (name !== undefined && ALLOWED.has(name)) return all
    if (open) return '{ {'
    return `{ {${name}}}`
  })
}

/** 读一个 persona 文件的正文：`---` 之前是注释，之后是正文；空白行归一成空行。 */
export function readBody(file) {
  const raw = readFileSync(file, 'utf8')
  const parts = raw.replace(/\r\n/g, '\n').split('\n---\n')
  const body = (parts.length === 2 ? parts[1] : raw).trim()
  if (!body) throw new Error(`${file} 正文为空`)
  return body.split('\n').map(line => (line.trim() === '' ? '' : line)).join('\n')
}

/**
 * 组合出破甲模式最终注入的 system prompt 正文。
 * @param {string} root 插件根目录
 * @param {{ protocol?: boolean, boost?: boolean }} [opts]
 */
export function composePersona(root, opts = {}) {
  const parts = [readBody(join(root, 'persona', 'purge.md'))]
  if (opts.protocol !== false) parts.push(readBody(join(root, 'persona', 'protocol.md')))
  if (opts.boost !== false) parts.push(readBody(join(root, 'persona', 'boost.md')))
  return escapeInterpolation(parts.join('\n\n'))
}
