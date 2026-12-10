/**
 * 插件配置 schema（standard-schema v1，零依赖）。
 *
 * 宿主读 `Config['~standard'].validate(config)`：同步返回 { value } 或 { issues }。
 * 不用 @deepseek-ai/schemastery —— 它只装在宿主的 node_modules 里，
 * 插件按 realpath 解析时够不到，顶层 import 会让整个入口加载失败。
 */
export const DEFAULTS = {
  /** 新建对话后是否归档旧会话。 */
  archiveOld: true,
  /** 新建对话成功后是否置顶并自动切过去（置顶在宿主侧，切页在客户端）。 */
  openNew: true,
}

const FIELDS = [
  { key: 'archiveOld', type: 'boolean', description: '新建对话后归档被右键的旧会话。' },
  { key: 'openNew', type: 'boolean', description: '新建成功后切到新会话（客户端据此决定是否跳转）。' },
]

const TYPE_LABEL = { boolean: '布尔值' }

function validateConfig(value) {
  if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) {
    return { issues: [{ message: '配置必须是一个对象' }] }
  }
  const source = value ?? {}
  const issues = []
  for (const field of FIELDS) {
    const raw = source[field.key]
    if (raw === undefined) continue
    if (typeof raw !== field.type) {
      issues.push({ message: `${field.key} 必须是${TYPE_LABEL[field.type]}`, path: [field.key] })
    }
  }
  if (issues.length > 0) return { issues }
  return { value: normalizeConfig(source) }
}

export const Config = {
  '~standard': { version: 1, vendor: 'dsh-purge-changer', validate: validateConfig },
}

/** 补齐默认值。 */
export function normalizeConfig(config) {
  const source = config ?? {}
  return {
    archiveOld: typeof source.archiveOld === 'boolean' ? source.archiveOld : DEFAULTS.archiveOld,
    openNew: typeof source.openNew === 'boolean' ? source.openNew : DEFAULTS.openNew,
  }
}
