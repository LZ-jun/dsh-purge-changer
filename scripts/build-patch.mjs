// 由 persona/purge.md + templates/preset.patch.yml.tpl 生成 cordis.patch.yml。
// 产物是 bundle 的唯一入口，安装时被宿主读取，因此必须保持确定性：同一输入 → 同一字节。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const PERSONA = join(root, 'persona', 'purge.md')
const TEMPLATE = join(root, 'templates', 'preset.patch.yml.tpl')
const OUTPUT = join(root, 'cordis.patch.yml')

const COMPLETE = !process.argv.includes('--no-complete')
const RUNTIME_CONTEXT = !process.argv.includes('--no-runtime-context')

function personaBody() {
  const raw = readFileSync(PERSONA, 'utf8').replace(/\r\n/g, '\n')
  const parts = raw.split('\n---\n')
  const body = (parts.length === 2 ? parts[1] : raw).trim()
  if (!body) throw new Error(`${PERSONA} 正文为空`)
  // YAML 块标量会吃掉纯空白行的空格：先把空白行归一成空行，
  // 产物解析回来才能和源文件逐字节一致。
  return body.split('\n').map(line => (line.trim() === '' ? '' : line)).join('\n')
}

function personaBlock(text) {
  const head = ' '.repeat(14) + 'prefix: |'
  const lines = text.split('\n').map(line => (line.trim() === '' ? '' : ' '.repeat(16) + line))
  return [head, ...lines].join('\n')
}

const body = personaBody()
let out = readFileSync(TEMPLATE, 'utf8')
  .replace('{{PERSONA_BLOCK}}', personaBlock(body))
  .replace('{{COMPLETE}}', COMPLETE ? 'true' : 'false')
  .replace('{{RUNTIME_CONTEXT}}', RUNTIME_CONTEXT ? 'true' : 'false')

if (out.includes('{{')) throw new Error('模板里还有未替换的占位符')
writeFileSync(OUTPUT, out, 'utf8')
console.log(`已生成 ${OUTPUT}`)
console.log(`  persona: ${body.length} 字符 / ${body.split('\n').length} 行`)
console.log(`  complete: ${COMPLETE}  includeRuntimeContext: ${RUNTIME_CONTEXT}`)
