const { app, BrowserWindow, ipcMain, dialog, Tray, Menu, nativeImage, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { spawn, spawnSync } = require('child_process')

const APP_NAME = 'claude—vv'
const HOME = os.homedir()

// 固定数据目录：开发版与安装版共用 %APPDATA%\claude-vv，避免聊天记录/设置/背景丢失
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'claude-vv'))
} catch (e) { /* ignore */ }
function resolveClaudeBin(customPath) {
  const candidates = []
  if (customPath) candidates.push(customPath)
  if (process.env.CLAUDE_VV_BIN) candidates.push(process.env.CLAUDE_VV_BIN)
  candidates.push(path.join(HOME, '.local', 'bin', 'claude.exe'), path.join(HOME, '.local', 'bin', 'claude'))
  for (const c of candidates) {
    try { if (c && fs.existsSync(c)) return c } catch (e) { /* ignore */ }
  }
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude.bat', 'claude'] : ['claude']
  for (const d of pathDirs) {
    for (const n of names) {
      try {
        const p = path.join(d, n)
        if (fs.existsSync(p)) return p
      } catch (e) { /* ignore */ }
    }
  }
  return ''
}

function checkClaudeBin(customPath) {
  const bin = resolveClaudeBin(customPath)
  if (!bin) return { ok: false, path: '', version: '' }
  try {
    const r = spawnSync(bin, ['--version'], { timeout: 8000, windowsHide: true, encoding: 'utf-8' })
    if (r.status === 0) return { ok: true, path: bin, version: String(r.stdout || '').trim() }
    return { ok: false, path: bin, version: '', error: String(r.stderr || r.error && r.error.message || '不能执行').trim().slice(0, 200) }
  } catch (e) {
    return { ok: false, path: bin, version: '', error: e.message }
  }
}
const PRICING_FILES = [
  path.join(HOME, '.cc-switch', 'model-pricing.json'),
  path.join(HOME, '.claude', 'model-pricing.json')
]

let mainWindow = null
let tray = null
let isQuitting = false
let dataFile = null
const running = new Map() // sessionKey -> child process

/* ---------------- 数据存储 ---------------- */
function defaultStore() {
  return {
    sessions: [],
    activeId: '',
    settings: {
      bg: { type: 'none', path: '', opacity: 1, blur: 0, dim: 0, panelOpacity: 0.25 },
      rate: 7.2,
      workspace: HOME,
      claude: { binPath: '', baseUrl: '', apiKey: '', model: '' },
      creditTotal: 0
    },
    cost: { totalCNY: 0, totalUSD: 0 }
  }
}

function loadStore() {
  try {
    const d = JSON.parse(fs.readFileSync(dataFile, 'utf-8'))
    const base = defaultStore()
    const dSettings = d.settings || {}
    return Object.assign(base, d, {
      settings: Object.assign(base.settings, dSettings, {
        bg: Object.assign(base.settings.bg, dSettings.bg || {}),
        claude: Object.assign(base.settings.claude, dSettings.claude || {})
      }),
      cost: Object.assign({ totalCNY: 0, totalUSD: 0 }, d.cost || {})
    })
  } catch (e) {
    return defaultStore()
  }
}

function saveStore(data) {
  try {
    fs.mkdirSync(path.dirname(dataFile), { recursive: true })
    fs.writeFileSync(dataFile, JSON.stringify(data, null, 2), 'utf-8')
    return true
  } catch (e) {
    return false
  }
}

/* ---------------- 价格表（来自 CC Switch 的模型价格） ---------------- */
function loadPricing() {
  for (const f of PRICING_FILES) {
    try {
      const d = JSON.parse(fs.readFileSync(f, 'utf-8'))
      if (Array.isArray(d.models)) return d.models
    } catch (e) { /* ignore */ }
  }
  return []
}

function calcCost(modelUsage, totalCostUsd) {
  const pricing = loadPricing()
  let usd = 0
  let priced = false
  const detail = []
  for (const [rawName, u] of Object.entries(modelUsage || {})) {
    const canonical = (u.canonicalModel || rawName.replace(/\[.*\]$/, '')).toLowerCase()
    let p = pricing.find(m => (m.modelId || '').toLowerCase() === canonical)
    if (!p) p = pricing.find(m => canonical.indexOf((m.modelId || '').toLowerCase()) > -1)
    const input = Number(u.inputTokens || 0)
    const output = Number(u.outputTokens || 0)
    const cacheRead = Number(u.cacheReadInputTokens || 0)
    const cacheCreate = Number(u.cacheCreationInputTokens || 0)
    if (p) {
      priced = true
      const c = input / 1e6 * Number(p.inputCostPerMillion || 0)
        + output / 1e6 * Number(p.outputCostPerMillion || 0)
        + cacheRead / 1e6 * Number(p.cacheReadCostPerMillion || 0)
        + cacheCreate / 1e6 * Number(p.cacheCreationCostPerMillion || 0)
      usd += c
      detail.push({ model: canonical, displayName: p.displayName || canonical, input, output, cacheRead, cacheCreate, usd: c, priced: true })
    } else {
      detail.push({ model: canonical, displayName: canonical, input, output, cacheRead, cacheCreate, usd: Number(u.costUSD || 0), priced: false })
    }
  }
  if (!priced && Number(totalCostUsd) > 0) usd = Number(totalCostUsd)
  return { usd: Math.round(usd * 1e6) / 1e6, detail }
}

/* ---------------- 技能 / 提示词扫描 ---------------- */
function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text || '')
  const out = {}
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const idx = line.indexOf(':')
      if (idx > 0) out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, '')
    }
  }
  return out
}

function scanSkills() {
  const dirs = [
    path.join(HOME, '.claude', 'skills'),
    path.join(HOME, '.claude', 'plugins', 'cache')
  ]
  const found = []
  const seen = new Set()

  function walkSkills(dir, depth) {
    if (depth > 5 || !fs.existsSync(dir)) return
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (e) { return }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) {
        const skillFile = path.join(full, 'SKILL.md')
        if (fs.existsSync(skillFile)) {
          try {
            const text = fs.readFileSync(skillFile, 'utf-8')
            const fm = parseFrontmatter(text)
            const name = (ent.name || fm.name || '').trim()
            if (name && !seen.has(name)) {
              seen.add(name)
              found.push({ name, desc: fm.description || firstLine(text) || '', source: 'local' })
            }
          } catch (e) { /* ignore */ }
        } else {
          walkSkills(full, depth + 1)
        }
      }
    }
  }
  walkSkills(dirs[0], 0)

  // 插件市场里安装的 skills（目录名通常较深，只找一层缓存里的 skills 目录）
  const marketRoot = path.join(HOME, '.claude', 'plugins', 'marketplaces')
  if (fs.existsSync(marketRoot)) {
    try {
      for (const mp of fs.readdirSync(marketRoot)) {
        const mpDir = path.join(marketRoot, mp)
        try {
          for (const plugin of fs.readdirSync(mpDir)) {
            walkSkills(path.join(mpDir, plugin, 'skills'), 0)
          }
        } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
  }
  return found
}

function firstLine(text) {
  const lines = (text || '').split(/\r?\n/).filter(l => l.trim() && !l.startsWith('---'))
  return lines.slice(1).find(l => !l.startsWith('#')) || lines[0] || ''
}

function scanPrompts() {
  const dir = path.join(HOME, '.claude', 'commands')
  const out = []
  if (!fs.existsSync(dir)) return out
  function walk(d) {
    let entries = []
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch (e) { return }
    for (const ent of entries) {
      const full = path.join(d, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.name.endsWith('.md')) {
        try {
          const text = fs.readFileSync(full, 'utf-8')
          const fm = parseFrontmatter(text)
          const rel = path.relative(dir, full).replace(/\\/g, '/').replace(/\.md$/, '')
          out.push({ name: rel, desc: fm.description || firstLine(text).slice(0, 80) })
        } catch (e) { /* ignore */ }
      }
    }
  }
  walk(dir)
  return out
}

/* ---------------- 模型 / 供应商（读取 CC Switch 数据库） ---------------- */
function readSettingsEnv() {
  try {
    const d = JSON.parse(fs.readFileSync(path.join(HOME, '.claude', 'settings.json'), 'utf-8'))
    return d.env || {}
  } catch (e) { return {} }
}

function loadProviders() {
  const list = []
  const dbPath = path.join(HOME, '.cc-switch', 'cc-switch.db')
  try {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const rows = db.prepare("SELECT id, name, settings_config, is_current, sort_index FROM providers WHERE app_type = 'claude' ORDER BY is_current DESC, sort_index ASC").all()
    for (const row of rows) {
      let cfg = {}
      try { cfg = JSON.parse(row.settings_config || '{}') } catch (e) { /* ignore */ }
      const env = cfg.env || {}
      const models = []
      for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
        const v = env[k]
        if (v && models.indexOf(v) === -1) models.push(v)
      }
      list.push({ id: row.id, name: row.name, isCurrent: !!row.is_current, env, models })
    }
    db.close()
  } catch (e) {
    // 读不到 CC Switch 数据库时退回到 ~/.claude/settings.json
  }
  if (!list.length) {
    const env = readSettingsEnv()
    const models = []
    for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) {
      if (env[k] && models.indexOf(env[k]) === -1) models.push(env[k])
    }
    list.push({ id: 'settings', name: '当前配置（CC Switch）', isCurrent: true, env: Object.assign({}, env), models })
  }
  return list
}

/* 读取 CC Switch 记录的真实扣费（正确识别缓存 token，按实际 API 计价） */
function loadRealCost() {
  const dbPath = path.join(HOME, '.cc-switch', 'cc-switch.db')
  const result = { ok: false, totalUSD: 0, byModel: {}, bySession: {}, count: 0, error: '' }
  try {
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    const rows = db.prepare('SELECT session_id, model, total_cost_usd FROM proxy_request_logs').all()
    db.close()
    const byModel = {}
    const bySession = {}
    let totalUSD = 0
    for (const r of rows) {
      const c = Number(r.total_cost_usd) || 0
      totalUSD += c
      const m = r.model || 'unknown'
      byModel[m] = (byModel[m] || 0) + c
      const sid = r.session_id || ''
      if (sid) bySession[sid] = (bySession[sid] || 0) + c
    }
    result.ok = true
    result.totalUSD = Math.round(totalUSD * 1e6) / 1e6
    result.byModel = byModel
    result.bySession = bySession
    result.count = rows.length
  } catch (e) {
    result.error = e.message
  }
  return result
}

/* 自己读 Claude 日志算花费（不依赖 CC Switch）：session jsonl 的 usage 含正确 cache_read */
function loadSelfCost() {
  const pricing = loadPricing()
  const root = path.join(HOME, '.claude', 'projects')
  const result = { ok: true, totalUSD: 0, byModel: {}, bySession: {}, count: 0, source: 'self' }
  if (!fs.existsSync(root)) return result
  const seen = new Set() // 同一轮回复的 thinking/text/tool_use 共用同一个 message.id，去重
  let dirs = []
  try { dirs = fs.readdirSync(root, { withFileTypes: true }) } catch (e) { dirs = [] }
  for (const ent of dirs) {
    if (!ent.isDirectory()) continue
    const dir = path.join(root, ent.name)
    let files = []
    try { files = fs.readdirSync(dir) } catch (e) { continue }
    for (const fn of files) {
      if (!fn.endsWith('.jsonl')) continue
      const uuid = fn.replace(/\.jsonl$/, '')
      const full = path.join(dir, fn)
      let sessionUSD = 0
      try {
        const text = fs.readFileSync(full, 'utf-8')
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue
          let d
          try { d = JSON.parse(line) } catch (e) { continue }
          if (d.type !== 'assistant') continue
          const u = (d.message && d.message.usage) || d.usage
          if (!u) continue
          const mid = (d.message && d.message.id) || d.uuid || ''
          if (mid) {
            if (seen.has(mid)) continue
            seen.add(mid)
          }
          const model = String((d.message && d.message.model) || d.model || '').replace(/\[.*\]$/, '').toLowerCase()
          let p = pricing.find(m => (m.modelId || '').toLowerCase() === model)
          if (!p) p = pricing.find(m => model.indexOf((m.modelId || '').toLowerCase()) > -1)
          if (!p) continue
          const input = Number(u.input_tokens || 0)
          const cacheRead = Number(u.cache_read_input_tokens || 0)
          const cacheCreate = Number(u.cache_creation_input_tokens || 0)
          const output = Number(u.output_tokens || 0)
          const cost = input / 1e6 * Number(p.inputCostPerMillion || 0)
            + cacheRead / 1e6 * Number(p.cacheReadCostPerMillion || 0)
            + cacheCreate / 1e6 * Number(p.cacheCreationCostPerMillion || 0)
            + output / 1e6 * Number(p.outputCostPerMillion || 0)
          sessionUSD += cost
          result.byModel[model] = (result.byModel[model] || 0) + cost
          result.count++
        }
      } catch (e) { /* ignore */ }
      if (sessionUSD > 0) {
        result.bySession[uuid] = Math.round(sessionUSD * 1e6) / 1e6
        result.totalUSD += sessionUSD
      }
    }
  }
  result.totalUSD = Math.round(result.totalUSD * 1e6) / 1e6
  return result
}

function getModelsInfo() {
  const providers = loadProviders()
  const settingsEnv = readSettingsEnv()
  const curEnvModel = settingsEnv.ANTHROPIC_MODEL || ''
  const curBase = settingsEnv.ANTHROPIC_BASE_URL || ''
  const safe = providers.map(p => ({
    id: p.id, name: p.name, isCurrent: p.isCurrent || (p.env.ANTHROPIC_BASE_URL && p.env.ANTHROPIC_BASE_URL === curBase) || false, models: p.models
  }))
  let defaultProvider = safe.find(p => p.isCurrent) || safe[0] || { id: '', models: [] }
  const defaultModel = (defaultProvider.models.indexOf(curEnvModel) > -1 ? curEnvModel : '') || defaultProvider.models[0] || curEnvModel || ''
  return { providers: safe, defaultChoice: { providerId: defaultProvider.id || '', model: defaultModel } }
}

function resolveChoice(choice) {
  if (!choice || !choice.providerId) return { providerId: '', model: '', env: {} }
  const p = loadProviders().find(x => x.id === choice.providerId)
  if (!p) return { providerId: '', model: choice.model || '', env: {} }
  let model = choice.model || ''
  if (model === '__default__') model = p.models[0] || ''
  return { providerId: p.id, model, env: p.env || {} }
}

/* 拿到当前生效的 API 环境（优先手动配置，其次 CC Switch 当前供应商，最后 settings.json） */
function getActiveEnv() {
  const store = loadStore()
  const manual = (store.settings && store.settings.claude) || {}
  if (manual.baseUrl && manual.apiKey) {
    return { ANTHROPIC_BASE_URL: String(manual.baseUrl).trim(), ANTHROPIC_AUTH_TOKEN: String(manual.apiKey).trim(), source: 'manual' }
  }
  const providers = loadProviders()
  const cur = providers.find(p => p.isCurrent) || providers[0]
  if (cur && cur.env && cur.env.ANTHROPIC_AUTH_TOKEN) {
    return { ANTHROPIC_BASE_URL: cur.env.ANTHROPIC_BASE_URL || '', ANTHROPIC_AUTH_TOKEN: cur.env.ANTHROPIC_AUTH_TOKEN, source: 'cc-switch', name: cur.name }
  }
  const env = readSettingsEnv()
  return { ANTHROPIC_BASE_URL: env.ANTHROPIC_BASE_URL || '', ANTHROPIC_AUTH_TOKEN: env.ANTHROPIC_AUTH_TOKEN || '', source: 'settings' }
}

/* 自动查询供应商余额（先支持 DeepSeek） */
async function queryBalance() {
  const env = getActiveEnv()
  const baseUrl = env.ANTHROPIC_BASE_URL || ''
  const key = env.ANTHROPIC_AUTH_TOKEN || ''
  const provider = baseUrl.indexOf('deepseek') > -1 ? 'deepseek' : (baseUrl.indexOf('anthropic.com') > -1 ? 'anthropic' : 'other')
  if (!key) return { ok: false, error: '未找到 API Key（可在「Claude Code 连接」里填，或用 CC Switch 配置）', provider }
  if (provider === 'deepseek') {
    try {
      const res = await fetch('https://api.deepseek.com/user/balance', {
        headers: { 'Authorization': 'Bearer ' + key, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(15000)
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data && data.is_available !== false && Array.isArray(data.balance_infos)) {
        const info = data.balance_infos[0] || {}
        return {
          ok: true, provider: 'deepseek', currency: info.currency || 'CNY',
          totalBalance: info.total_balance !== undefined ? String(info.total_balance) : '',
          granted: info.granted_balance !== undefined ? String(info.granted_balance) : '',
          toppedUp: info.topped_up_balance !== undefined ? String(info.topped_up_balance) : ''
        }
      }
      return { ok: false, provider: 'deepseek', error: (data && data.error && data.error.message) || ('HTTP ' + res.status) }
    } catch (e) {
      return { ok: false, provider: 'deepseek', error: e.message }
    }
  }
  if (provider === 'anthropic') {
    return { ok: false, provider: 'anthropic', error: 'Claude 官方是订阅/后付费，没有「充值余额」概念，可在 console.anthropic.com 查用量' }
  }
  return { ok: false, provider: 'other', error: '当前供应商暂不支持自动查余额' }
}

/* ---------------- 更新检测（GitHub Releases） ---------------- */
const UPDATE_REPO = 'coolbreeze-zxy/claude-vv'
const UPDATE_LATEST_URL = 'https://github.com/' + UPDATE_REPO + '/releases/latest'

function cmpVersion(a, b) {
  const na = String(a || '').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0)
  const nb = String(b || '').replace(/^v/i, '').split('.').map(x => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const x = na[i] || 0
    const y = nb[i] || 0
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

async function checkUpdate() {
  const current = app.getVersion()
  try {
    const res = await fetch('https://api.github.com/repos/' + UPDATE_REPO + '/releases/latest', {
      headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'claude-vv' },
      signal: AbortSignal.timeout(10000)
    })
    if (!res.ok) return { ok: false, current, error: 'HTTP ' + res.status }
    const data = await res.json().catch(() => ({}))
    const latest = String(data.tag_name || '').replace(/^v/i, '')
    if (!latest) return { ok: false, current, error: '未解析到版本号' }
    return {
      ok: true,
      current,
      latest,
      hasUpdate: cmpVersion(latest, current) > 0,
      name: data.name || '',
      url: data.html_url || UPDATE_LATEST_URL,
      body: String(data.body || '').slice(0, 500)
    }
  } catch (e) {
    return { ok: false, current, error: e.message }
  }
}

/* ---------------- Claude Code 历史会话同步 ---------------- */
function parseSessionFile(file, uuid) {
  const stat = fs.statSync(file)
  let text
  try { text = fs.readFileSync(file, 'utf-8') } catch (e) { return null }
  const messages = []
  let aiTitle = ''
  let cwd = ''
  let createdAt = 0
  let lastModel = ''
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    let d
    try { d = JSON.parse(line) } catch (e) { continue }
    const type = d.type
    if (type === 'ai-title' && d.aiTitle) { aiTitle = d.aiTitle; continue }
    if (d.cwd && !cwd) cwd = d.cwd
    if (d.isSidechain) continue
    if (type === 'user') {
      if (d.toolUseResult) continue
      const c = d.message && d.message.content
      let txt = ''
      if (typeof c === 'string') txt = c
      else if (Array.isArray(c)) {
        txt = c.filter(x => x && x.type === 'text' && x.text).map(x => x.text).join('\n')
      }
      txt = (txt || '').trim()
      if (!txt) continue
      if (txt.length > 6000) txt = txt.slice(0, 6000) + '…'
      if (!createdAt && d.timestamp) createdAt = Date.parse(d.timestamp) || 0
      messages.push({ role: 'user', text: txt, time: d.timestamp ? Date.parse(d.timestamp) || 0 : 0 })
    } else if (type === 'assistant') {
      const c = d.message && d.message.content
      if (!Array.isArray(c)) continue
      const txt = c.filter(x => x && x.type === 'text' && x.text).map(x => x.text).join('\n').trim()
      if (d.message && d.message.model) lastModel = d.message.model
      if (!txt) continue
      const capped = txt.length > 8000 ? txt.slice(0, 8000) + '…' : txt
      messages.push({ role: 'assistant', text: capped, model: d.message.model || '', time: d.timestamp ? Date.parse(d.timestamp) || 0 : 0 })
    }
  }
  if (!messages.some(m => m.role === 'user')) return null
  let trimmed = messages
  if (trimmed.length > 300) trimmed = trimmed.slice(trimmed.length - 300)
  const firstUser = messages.find(m => m.role === 'user')
  const title = aiTitle || (firstUser ? firstUser.text.replace(/\s+/g, ' ').slice(0, 22) : '历史对话')
  return {
    id: 'cc_' + uuid,
    claudeSessionId: uuid,
    title,
    messages: trimmed,
    cost: 0,
    cwd: cwd || HOME,
    model: lastModel,
    imported: true,
    createdAt: createdAt || stat.mtimeMs,
    updatedAt: stat.mtimeMs
  }
}

function syncClaudeSessions(existingIds) {
  const existing = new Set((existingIds || []).filter(Boolean))
  const root = path.join(HOME, '.claude', 'projects')
  const files = []
  if (fs.existsSync(root)) {
    let dirs = []
    try { dirs = fs.readdirSync(root, { withFileTypes: true }) } catch (e) { dirs = [] }
    for (const ent of dirs) {
      if (!ent.isDirectory()) continue
      const dir = path.join(root, ent.name)
      let fsList = []
      try { fsList = fs.readdirSync(dir) } catch (e) { fsList = [] }
      for (const fn of fsList) {
        if (!fn.endsWith('.jsonl')) continue
        const uuid = fn.replace(/\.jsonl$/, '')
        if (existing.has(uuid)) continue
        const full = path.join(dir, fn)
        try { files.push({ full, uuid, mtime: fs.statSync(full).mtimeMs }) } catch (e) { /* ignore */ }
      }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime)
  const out = []
  for (const f of files.slice(0, 60)) {
    try {
      const s = parseSessionFile(f.full, f.uuid)
      if (s) out.push(s)
    } catch (e) { /* ignore */ }
    if (out.length >= 40) break
  }
  return out
}

function summarizeToolInput(name, raw) {
  try {
    const obj = JSON.parse(raw || '{}')
    const pick = obj.command || obj.file_path || obj.path || obj.pattern || obj.query || obj.url || obj.description || obj.prompt || obj.skill || ''
    if (pick) return String(pick).replace(/\s+/g, ' ').slice(0, 120)
    const keys = Object.keys(obj)
    if (keys.length) return keys.map(k => k + ': ' + String(obj[k]).replace(/\s+/g, ' ').slice(0, 40)).join(' · ').slice(0, 160)
  } catch (e) { /* ignore */ }
  return String(raw || '').replace(/\s+/g, ' ').slice(0, 120)
}

/* ---------------- Claude CLI 调用 ---------------- */
function startClaude(sessionKey, prompt, claudeSessionId, settings, extra) {
  extra = extra || {}
  if (running.has(sessionKey)) {
    sendToRenderer('chat:event', { sessionKey, event: { type: 'error', message: '还在回复中，请先停止或等待结束' } })
    return
  }
  const bin = resolveClaudeBin(settings && settings.claude && settings.claude.binPath)
  if (!bin) {
    sendToRenderer('chat:event', { sessionKey, event: { type: 'error', message: '找不到 claude 命令：请先安装 Claude Code CLI，或在「背景 / 设置 → Claude Code 连接」里检查/配置' } })
    return
  }
  const choice = resolveChoice(extra.modelChoice)
  const images = (extra.images || []).filter(im => im && im.data && im.mediaType)
  const hasImages = images.length > 0
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode', 'bypassPermissions'
  ]
  if (hasImages) {
    args.push('--input-format', 'stream-json')
  } else {
    args.push(prompt)
  }
  if (choice.model) args.push('--model', choice.model)
  if (claudeSessionId) args.push('--resume', claudeSessionId)

  // 把所选供应商的 env 注入子进程（不落盘、不改 ~/.claude/settings.json）
  const childEnv = Object.assign({}, process.env)
  const manual = (settings && settings.claude) || {}
  if (manual.baseUrl) {
    for (const k of Object.keys(childEnv)) {
      if (k.indexOf('ANTHROPIC_') === 0) delete childEnv[k]
    }
    childEnv.ANTHROPIC_BASE_URL = String(manual.baseUrl).trim()
    if (manual.apiKey) childEnv.ANTHROPIC_AUTH_TOKEN = String(manual.apiKey).trim()
    if (manual.model) childEnv.ANTHROPIC_MODEL = String(manual.model).trim()
  }
  if (choice.providerId) {
    for (const k of Object.keys(childEnv)) {
      if (k.indexOf('ANTHROPIC_') === 0) delete childEnv[k]
    }
    for (const [k, v] of Object.entries(choice.env || {})) childEnv[k] = String(v)
    if (choice.model) childEnv.ANTHROPIC_MODEL = choice.model
  }

  let child
  try {
    child = spawn(bin, args, {
      cwd: extra.cwd || (settings && settings.workspace) || HOME,
      env: childEnv,
      windowsHide: true
    })
  } catch (e) {
    sendToRenderer('chat:event', { sessionKey, event: { type: 'error', message: '启动 claude 失败：' + e.message } })
    return
  }
  running.set(sessionKey, child)

  // 带图片时，用 stdin stream-json 传入 content blocks（文本 + 图片 base64）
  if (hasImages) {
    const content = [{ type: 'text', text: prompt }]
    for (const im of images) {
      content.push({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } })
    }
    const msg = { type: 'user', message: { role: 'user', content } }
    child.stdin.write(JSON.stringify(msg) + '\n')
    child.stdin.end()
  }

  let buf = ''
  let stderr = ''
  let gotResult = false
  let finalSessionId = claudeSessionId || ''
  let streamedTools = false
  const toolBlocks = {}

  const handleLine = (line) => {
    line = line.trim()
    if (!line) return
    let msg
    try { msg = JSON.parse(line) } catch (e) { return }
    const type = msg.type

    if (type === 'system' && msg.subtype === 'init') {
      finalSessionId = msg.session_id || finalSessionId
      sendToRenderer('chat:event', {
        sessionKey,
        event: {
          type: 'init', sessionId: finalSessionId, model: msg.model || '',
          skills: msg.skills || [], slashCommands: msg.slash_commands || []
        }
      })
      return
    }

    if (type === 'stream_event') {
      const ev = msg.event || {}
      if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'tool_use') {
        streamedTools = true
        toolBlocks[ev.index] = { name: ev.content_block.name || 'tool', partial: '', id: ev.content_block.id || '' }
        sendToRenderer('chat:event', { sessionKey, event: { type: 'tool_start', name: ev.content_block.name || 'tool' } })
      }
      if (ev.type === 'content_block_delta' && ev.delta) {
        if (ev.delta.type === 'text_delta' && ev.delta.text) {
          sendToRenderer('chat:event', { sessionKey, event: { type: 'delta', text: ev.delta.text } })
        } else if (ev.delta.type === 'input_json_delta' && ev.delta.partial_json) {
          const tb = toolBlocks[ev.index]
          if (tb) tb.partial += ev.delta.partial_json
        }
      }
      if (ev.type === 'content_block_stop') {
        const tb = toolBlocks[ev.index]
        if (tb) {
          sendToRenderer('chat:event', { sessionKey, event: { type: 'tool', id: tb.id || '', name: tb.name, detail: summarizeToolInput(tb.name, tb.partial) } })
          delete toolBlocks[ev.index]
        }
      }
      return
    }

    // 没有开启 partial 时的完整 assistant 消息兜底
    if (type === 'assistant') {
      const content = (msg.message && msg.message.content) || []
      for (const block of content) {
        if (block.type === 'tool_use' && !streamedTools) {
          sendToRenderer('chat:event', { sessionKey, event: { type: 'tool_start', name: block.name || 'tool' } })
          sendToRenderer('chat:event', { sessionKey, event: { type: 'tool', id: block.id || '', name: block.name || 'tool', detail: summarizeToolInput(block.name, JSON.stringify(block.input || {})) } })
        }
        if (block.type === 'text' && block.text && !msg._partialSeen) {
          // 如果没收到过 delta，也把文本发过去；renderer 会去重（仅在无流式内容时采用）
          sendToRenderer('chat:event', { sessionKey, event: { type: 'fulltext', text: block.text } })
        }
      }
      return
    }

    // 工具执行结果（tool_result 在 user 事件里返回）
    if (type === 'user') {
      const content = (msg.message && msg.message.content) || []
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block && block.type === 'tool_result') {
            let out = ''
            if (typeof block.content === 'string') out = block.content
            else if (Array.isArray(block.content)) {
              out = block.content.filter(x => x && x.type === 'text' && x.text).map(x => x.text).join('\n')
            } else if (block.content && typeof block.content === 'object') {
              out = block.content.text || JSON.stringify(block.content)
            }
            const MAXLEN = 8000
            const truncated = out.length > MAXLEN
            sendToRenderer('chat:event', {
              sessionKey,
              event: {
                type: 'tool_result',
                toolUseId: block.tool_use_id || '',
                output: truncated ? out.slice(0, MAXLEN) : out,
                truncated,
                isError: !!block.is_error
              }
            })
          }
        }
      }
      return
    }

    if (type === 'result') {
      gotResult = true
      finalSessionId = msg.session_id || finalSessionId
      const { usd, detail } = calcCost(msg.modelUsage || {}, msg.total_cost_usd)
      const rate = Number((settings && settings.rate) || 7.2)
      const cny = Math.round(usd * rate * 1e4) / 1e4
      sendToRenderer('chat:event', {
        sessionKey,
        event: {
          type: 'done',
          sessionId: finalSessionId,
          result: msg.result || '',
          isError: !!msg.is_error,
          subtype: msg.subtype || '',
          durationMs: msg.duration_ms || 0,
          costUSD: usd,
          costCNY: cny,
          detail,
          usage: msg.usage || {},
          modelUsage: msg.modelUsage || {}
        }
      })
      // 窗口不在前台时，弹系统通知提醒用户回复已完成
      if (mainWindow && !mainWindow.isFocused()) {
        try {
          const { Notification } = require('electron')
          if (Notification.isSupported()) {
            const notif = new Notification({
              title: 'claude—vv',
              body: (msg.result || '').toString().slice(0, 60) || '回复完成了'
            })
            notif.on('click', () => { showMainWindow() })
            notif.show()
          }
        } catch (e) { /* ignore */ }
      }
      return
    }
  }

  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf-8')
    let idx
    while ((idx = buf.indexOf('\n')) > -1) {
      const line = buf.slice(0, idx)
      buf = buf.slice(idx + 1)
      handleLine(line)
    }
  })
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf-8') })

  child.on('error', (err) => {
    running.delete(sessionKey)
    sendToRenderer('chat:event', { sessionKey, event: { type: 'error', message: '无法启动 claude：' + err.message } })
  })

  child.on('close', (code, signal) => {
    running.delete(sessionKey)
    if (buf.trim()) handleLine(buf)
    if (!gotResult) {
      const killed = child._vvAborted || signal === 'SIGTERM'
      sendToRenderer('chat:event', {
        sessionKey,
        event: {
          type: killed ? 'aborted' : 'error',
          message: killed ? '已停止生成' : ('claude 异常退出（code ' + code + '）' + (stderr ? '：' + stderr.slice(-400) : ''))
        }
      })
    }
  })
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload)
  }
}

/* ---------------- 窗口与 IPC ---------------- */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 860,
    minHeight: 560,
    frame: false,
    backgroundColor: '#0f1218',
    title: APP_NAME,
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'))
  mainWindow.on('closed', () => { mainWindow = null })
  // 点 X 的行为：每次询问 / 直接关闭 / 最小化到托盘（可在设置里改）
  mainWindow.on('close', (e) => {
    if (isQuitting) return
    const action = (loadStore().settings || {}).closeAction || 'ask'
    if (action === 'close') { isQuitting = true; return }
    e.preventDefault()
    if (action === 'tray') { hideToTray(); return }
    sendToRenderer('app:close-request', {})
  })
}

function hideToTray() {
  if (!mainWindow) return
  mainWindow.hide()
  if (tray && typeof tray.displayBalloon === 'function') {
    try { tray.displayBalloon({ iconType: 'info', title: 'claude—vv', content: '已最小化到右下角托盘，点图标可以再打开' }) } catch (e) { /* ignore */ }
  }
}

function showMainWindow() {
  if (!mainWindow) { createWindow(); return }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function createTray() {
  if (tray) return
  try {
    let iconPath = path.join(__dirname, 'build', 'tray.ico')
    if (!fs.existsSync(iconPath)) iconPath = path.join(__dirname, 'build', 'tray.png')
    if (!fs.existsSync(iconPath)) iconPath = path.join(__dirname, 'build', 'icon.ico')
    let img = nativeImage.createFromPath(iconPath)
    if (img.isEmpty()) img = nativeImage.createEmpty()
    tray = new Tray(img)
    tray.setToolTip('claude—vv')
    const menu = Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { type: 'separator' },
      { label: '退出 claude—vv', click: () => { isQuitting = true; app.quit() } }
    ])
    tray.setContextMenu(menu)
    tray.on('click', () => { showMainWindow() })
    tray.on('double-click', () => { showMainWindow() })
  } catch (e) {
    console.error('createTray failed', e)
  }
}

function registerIpc() {
  ipcMain.handle('app:init', () => {
    const store = loadStore()
    const bin = resolveClaudeBin(store.settings.claude && store.settings.claude.binPath)
    return {
      store,
      claudeOk: !!bin,
      claudeBin: bin,
      version: app.getVersion(),
      home: HOME
    }
  })

  ipcMain.handle('claude:check', (e, payload) => checkClaudeBin(payload && payload.binPath))

  ipcMain.handle('store:save', (e, data) => saveStore(data))

  ipcMain.handle('models:list', () => getModelsInfo())

  ipcMain.handle('cost:summary', () => loadRealCost())

  ipcMain.handle('cost:self', () => loadSelfCost())

  ipcMain.handle('balance:query', () => queryBalance())

  ipcMain.handle('update:check', () => checkUpdate())

  ipcMain.handle('update:open', () => {
    shell.openExternal(UPDATE_LATEST_URL)
    return { ok: true }
  })

  ipcMain.handle('sessions:sync', (e, existingIds) => syncClaudeSessions(existingIds || []))

  ipcMain.handle('chat:send', (e, payload) => {
    const { sessionKey, prompt, claudeSessionId, settings, cwd, modelChoice, images } = payload || {}
    const hasImages = (images || []).length > 0
    if ((!prompt || !String(prompt).trim()) && !hasImages) return { ok: false, error: '内容为空' }
    startClaude(sessionKey, String(prompt || ''), claudeSessionId || '', settings || {}, { cwd: cwd || '', modelChoice: modelChoice || null, images: images || [] })
    return { ok: true }
  })

  ipcMain.handle('chat:abort', (e, sessionKey) => {
    const child = running.get(sessionKey)
    if (child) {
      child._vvAborted = true
      try { child.kill() } catch (err) { /* ignore */ }
      return { ok: true }
    }
    // 没有在跑的子进程（上次异常退出留下的残留）：主动通知渲染进程收尾
    sendToRenderer('chat:event', { sessionKey, event: { type: 'aborted', message: '已停止生成' } })
    return { ok: false }
  })

  ipcMain.handle('bg:pick', async (e, kind) => {
    const isVideo = kind === 'video'
    const res = await dialog.showOpenDialog(mainWindow, {
      title: isVideo ? '选择视频壁纸' : '选择背景图片',
      properties: ['openFile'],
      filters: isVideo
        ? [{ name: '视频', extensions: ['mp4', 'webm', 'mov', 'm4v', 'mkv'] }]
        : [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }]
    })
    if (res.canceled || !res.filePaths.length) return null
    return res.filePaths[0]
  })

  ipcMain.handle('assets:list', () => ({
    skills: scanSkills(),
    prompts: scanPrompts()
  }))

  ipcMain.handle('win:min', () => mainWindow && mainWindow.minimize())
  ipcMain.handle('win:close-confirm', (e, payload) => {
    const action = payload && payload.action === 'close' ? 'close' : 'tray'
    if (action === 'close') {
      isQuitting = true
      if (mainWindow) mainWindow.close()
    } else {
      hideToTray()
    }
    return { ok: true }
  })

  ipcMain.handle('win:max', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.handle('win:close', () => mainWindow && mainWindow.close())
  ipcMain.handle('win:isMax', () => !!(mainWindow && mainWindow.isMaximized()))
}

// 单实例：只能开一个；重复启动时聚焦已有窗口
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.quit()
} else {
  app.on('second-instance', () => { showMainWindow() })

  app.whenReady().then(() => {
    dataFile = path.join(app.getPath('userData'), 'store.json')
    registerIpc()
    createWindow()
    createTray()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', () => { isQuitting = true })

  app.on('window-all-closed', () => {
    for (const child of running.values()) {
      try { child.kill() } catch (e) { /* ignore */ }
    }
    if (process.platform !== 'darwin') app.quit()
  })
}
