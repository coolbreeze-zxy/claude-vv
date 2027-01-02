/* claude-vv 渲染进程 */
const $ = (sel) => document.querySelector(sel)
const $$ = (sel) => Array.from(document.querySelectorAll(sel))

const state = {
  store: null,
  skills: [],
  prompts: [],
  builtinSkills: [],
  builtinCommands: [],
  models: { providers: [], defaultChoice: null },
  draftBg: null,
  draftRate: 7.2,
  draftClaude: { binPath: '', baseUrl: '', apiKey: '', model: '' },
  cliStatus: { ok: false, path: '', version: '' },
  tutorialStep: 0,
  mergeMode: false,
  mergeSelected: [],
  pendingImages: [],
  realCost: null,
  autoBalance: null,
  balanceAtStart: null,
  contextMsgIdx: -1,
  replyTo: null,
  dragId: null,
  dropEl: null,
  updateInfo: null
}

/* ---------------- 工具函数 ---------------- */
function uid() {
  return 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

function renderMarkdown(src) {
  let t = escapeHtml(src || '')
  const blocks = []
  t = t.replace(/```(?:\w+)?\n?([\s\S]*?)```/g, (m, code) => {
    blocks.push('<pre><code>' + code.replace(/\n$/, '') + '</code></pre>')
    return '\u0000' + (blocks.length - 1) + '\u0000'
  })
  t = t.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  t = t.replace(/\n/g, '<br>')
  t = t.replace(/\u0000(\d+)\u0000/g, (m, i) => blocks[Number(i)])
  return t
}

function fileUrl(p) {
  const norm = String(p || '').replace(/\\/g, '/')
  return 'file:///' + norm.split('/').map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg)) ? seg : encodeURIComponent(seg)).join('/')
}

function baseName(p) {
  return String(p || '').split(/[\\/]/).pop() || ''
}

function fmtCNY(n, digits) {
  return '¥' + Number(n || 0).toFixed(digits === undefined ? 2 : digits)
}

function save() {
  window.vv.saveStore(state.store)
}

function toast(msg) {
  const el = $('#toast')
  el.textContent = msg
  el.classList.remove('hidden')
  clearTimeout(toast._t)
  toast._t = setTimeout(() => el.classList.add('hidden'), 2200)
}

/* ---------------- 会话 ---------------- */
function activeSession() {
  return state.store.sessions.find(s => s.id === state.store.activeId) || null
}

function newChat() {
  const cur = activeSession()
  if (cur && cur.messages.length === 0) {
    $('#input').focus()
    return
  }
  const s = { id: uid(), title: '新对话', claudeSessionId: '', messages: [], cost: 0, kind: nextSessionKind(), createdAt: Date.now(), updatedAt: Date.now() }
  state.store.sessions.unshift(s)
  state.store.activeId = s.id
  state.pendingImages = []
  save()
  renderSessions()
  renderMessages()
  renderImageStrip()
  updateCostUI()
  updateComposerState()
  $('#input').focus()
}

function selectSession(id) {
  state.store.activeId = id
  state.pendingImages = []
  save()
  renderSessions()
  renderMessages()
  renderImageStrip()
  updateCostUI()
  updateComposerState()
}

function deleteSession(id, ev) {
  if (ev) ev.stopPropagation()
  const s = state.store.sessions.find(x => x.id === id)
  if (!s) return
  if (s.imported && s.claudeSessionId) {
    const ig = state.store.settings.ignoredSessions || []
    if (!ig.includes(s.claudeSessionId)) ig.push(s.claudeSessionId)
    state.store.settings.ignoredSessions = ig
  }
  if (s.messages.some(m => m.streaming)) {
    window.vv.abort(id)
  }
  state.store.sessions = state.store.sessions.filter(x => x.id !== id)
  if (state.store.activeId === id) {
    state.store.activeId = state.store.sessions.length ? state.store.sessions[0].id : ''
  }
  ensureKind()
  save()
  renderSessions()
  renderMessages()
  updateCostUI()
  updateComposerState()
}

function ensureKind() {
  const list = state.store.sessions
  if (!list.length) return
  let sawMissing = false
  for (const s of list) {
    if (s.kind !== 'main' && s.kind !== 'secondary') { s.kind = 'secondary'; sawMissing = true }
  }
  // 旧数据/首次导入：从没标记过主对话时，自动把最新一条设为主对话（之后可自由降级到 0 个主对话）
  if (sawMissing && !list.some(s => s.kind === 'main')) {
    const newest = list.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
    if (newest) newest.kind = 'main'
  }
}

function nextSessionKind() {
  return state.store.sessions.some(s => s.kind === 'main') ? 'secondary' : 'main'
}

function setMainSession(id, ev) {
  if (ev) ev.stopPropagation()
  const s = state.store.sessions.find(x => x.id === id)
  if (s) s.kind = 'main'
  save()
  renderSessions()
  toast('已设为主对话')
}

function demoteSession(id, ev) {
  if (ev) ev.stopPropagation()
  const s = state.store.sessions.find(x => x.id === id)
  if (s && s.kind === 'main') {
    s.kind = 'secondary'
    save()
    renderSessions()
    toast('已降为次对话')
  }
}

function newMainChat() {
  const s = { id: uid(), title: '新对话', claudeSessionId: '', messages: [], cost: 0, kind: 'main', createdAt: Date.now(), updatedAt: Date.now() }
  state.store.sessions.unshift(s)
  state.store.activeId = s.id
  state.pendingImages = []
  save()
  renderSessions()
  renderMessages()
  renderImageStrip()
  updateCostUI()
  updateComposerState()
  $('#input').focus()
}

function renderSessions() {
  const list = $('#session-list')
  list.innerHTML = ''
  ensureKind()
  const sessions = state.store.sessions
  $('#chat-empty').style.display = sessions.length ? 'none' : 'block'
  $('#merge-btn').classList.toggle('active', state.mergeMode)
  $('#merge-bar').classList.toggle('hidden', !state.mergeMode)
  const mains = sessions.filter(s => s.kind === 'main')
  const others = sessions.filter(s => s.kind !== 'main')
  const ordered = mains.concat(others)
  let lastGroup = ''
  let secNo = 0
  for (const s of ordered) {
    const group = s.kind === 'main' ? 'main' : 'secondary'
    if (group !== lastGroup) {
      secNo = 0
      const head = document.createElement('div')
      head.className = 'session-group-title' + (group === 'main' ? ' main' : '')
      head.textContent = group === 'main' ? '★ 主对话' : '次对话'
      if (!state.mergeMode) attachGroupDrop(head, group)
      list.appendChild(head)
      lastGroup = group
    }
    const num = group === 'secondary' ? (++secNo) : 0
    const div = document.createElement('div')
    const selected = state.mergeMode && state.mergeSelected.includes(s.id)
    div.className = 'session-item' + (s.id === state.store.activeId ? ' on' : '') + (state.mergeMode ? ' merge-mode' : '') + (selected ? ' selected' : '') + (s.kind === 'main' ? ' is-main' : '')
    const streaming = s.messages.some(m => m.streaming)
    const mainBtn = (!state.mergeMode && s.kind !== 'main') ? '<button class="session-main-btn" title="设为主对话">☆</button>' : ''
    const demoteBtn = (!state.mergeMode && s.kind === 'main') ? '<button class="session-main-btn demote" title="降为次对话">↓</button>' : ''
    const noHtml = num ? '<span class="session-no">' + num + '</span>' : ''
    const mainHtml =
      '<div class="session-main">' +
      '<div class="session-title">' + (streaming ? '● ' : '') + noHtml + escapeHtml(s.title || '新对话') + '</div>' +
      '<div class="session-meta"><span>' + escapeHtml(fmtCNY(sessionCostCNY(s), 4)) + '</span>' +
      '<span>' + new Date(s.createdAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }) +
      mainBtn + demoteBtn +
      (state.mergeMode ? '' : '<button class="session-del" title="删除会话">✕</button>') + '</span></div></div>'
    div.innerHTML = (state.mergeMode ? '<span class="session-check' + (selected ? ' on' : '') + '">' + (selected ? '✓' : '') + '</span>' : '') + mainHtml
    div.onclick = () => {
      if (state.mergeMode) toggleMergeSelect(s.id)
      else selectSession(s.id)
    }
    const del = div.querySelector('.session-del')
    if (del) del.onclick = (ev) => deleteSession(s.id, ev)
    const mb = div.querySelector('.session-main-btn:not(.demote)')
    if (mb) mb.onclick = (ev) => setMainSession(s.id, ev)
    const db = div.querySelector('.session-main-btn.demote')
    if (db) db.onclick = (ev) => demoteSession(s.id, ev)
    if (!state.mergeMode) attachItemDrop(div, s)
    list.appendChild(div)
  }
  if (state.mergeMode) updateMergeBar()
}

function attachGroupDrop(head, group) {
  head.addEventListener('dragover', (e) => {
    if (!state.dragId) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    clearDropHints()
    head.classList.add('drop-target')
    state.dropEl = head
  })
  head.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!state.dragId) return
    applyDrop(state.dragId, null, false, group)
    state.dragId = null
    clearDropHints()
  })
}

function attachItemDrop(div, s) {
  div.draggable = true
  div.addEventListener('dragstart', (e) => {
    state.dragId = s.id
    div.classList.add('dragging')
    e.dataTransfer.effectAllowed = 'move'
    try { e.dataTransfer.setData('text/plain', s.id) } catch (err) { /* ignore */ }
  })
  div.addEventListener('dragend', () => {
    state.dragId = null
    div.classList.remove('dragging')
    clearDropHints()
  })
  div.addEventListener('dragover', (e) => {
    if (!state.dragId || state.dragId === s.id) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    hintDrop(div, e)
  })
  div.addEventListener('drop', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!state.dragId || state.dragId === s.id) { clearDropHints(); return }
    const before = beforeByCursor(div, e)
    applyDrop(state.dragId, s.id, before, null)
    state.dragId = null
    clearDropHints()
  })
}

function beforeByCursor(el, e) {
  const r = el.getBoundingClientRect()
  return (e.clientY - r.top) < (r.height / 2)
}

function hintDrop(el, e) {
  clearDropHints()
  const before = beforeByCursor(el, e)
  el.classList.add('drop-target', before ? 'drop-before' : 'drop-after')
  state.dropEl = el
}

function clearDropHints() {
  $$('#session-list .drop-target, #session-list .drop-before, #session-list .drop-after').forEach(el => {
    el.classList.remove('drop-target', 'drop-before', 'drop-after')
  })
  state.dropEl = null
}

function applyDrop(dragId, targetId, before, group) {
  const s = state.store.sessions.find(x => x.id === dragId)
  if (!s) return
  const t = targetId ? state.store.sessions.find(x => x.id === targetId) : null
  const targetKind = group || (t && t.kind === 'main' ? 'main' : 'secondary')
  // 以「主对话在前、次对话在后」的显示顺序重建数组，作为唯一的顺序来源
  let list = state.store.sessions.slice()
  const mains = list.filter(x => x.kind === 'main')
  const secs = list.filter(x => x.kind !== 'main')
  list = mains.concat(secs)
  const fromIdx = list.findIndex(x => x.id === dragId)
  if (fromIdx === -1) return
  list.splice(fromIdx, 1)
  s.kind = targetKind
  let toIdx
  if (targetId) {
    toIdx = list.findIndex(x => x.id === targetId)
    if (toIdx === -1) toIdx = list.length
    else if (!before) toIdx += 1
  } else {
    toIdx = targetKind === 'main' ? list.filter(x => x.kind === 'main').length : list.length
  }
  list.splice(Math.max(0, toIdx), 0, s)
  state.store.sessions = list
  save()
  renderSessions()
}

function toggleMergeMode() {
  state.mergeMode = !state.mergeMode
  state.mergeSelected = []
  renderSessions()
}

function toggleMergeSelect(id) {
  const idx = state.mergeSelected.indexOf(id)
  if (idx > -1) state.mergeSelected.splice(idx, 1)
  else state.mergeSelected.push(id)
  renderSessions()
}

function updateMergeBar() {
  const n = state.mergeSelected.length
  $('#merge-count').textContent = '已选 ' + n + ' 个'
  $('#merge-do').disabled = n < 2
}

function mergeSessions() {
  const ids = state.mergeSelected.slice()
  if (ids.length < 2) return toast('至少选择 2 个对话')
  const picked = ids.map(id => state.store.sessions.find(x => x.id === id)).filter(Boolean)
  if (picked.some(s => s.messages.some(m => m.streaming))) return toast('有对话正在回复中，请先停止再合并')
  picked.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  const latest = picked.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
  const mainPicked = picked.find(s => s.kind === 'main')
  const base = mainPicked || picked[0]
  const hadMain = !!mainPicked || state.store.sessions.filter(s => s.kind === 'main' && !ids.includes(s.id)).length > 0
  const merged = Object.assign({}, base)
  merged.id = base.id
  merged.title = (base.title && base.title !== '新对话') ? base.title : ((picked.find(s => s.title && s.title !== '新对话') || base).title || '合并对话')
  merged.messages = []
  for (const s of picked) merged.messages.push(...s.messages)
  merged.cost = Math.round(picked.reduce((sum, s) => sum + Number(s.cost || 0), 0) * 1e4) / 1e4
  merged.imported = picked.every(s => s.imported)
  merged.kind = mainPicked ? 'main' : (hadMain ? 'secondary' : 'main')
  merged.cwd = latest.cwd || base.cwd || ''
  merged.claudeSessionId = latest.claudeSessionId || base.claudeSessionId || ''
  // 记录所有合并来源的 session，花费统计时累加
  merged.sourceSessionIds = picked.filter(s => s.claudeSessionId && s.claudeSessionId !== merged.claudeSessionId).map(s => s.claudeSessionId)
  merged.model = latest.model || base.model || ''
  merged.createdAt = Math.min.apply(null, picked.map(s => s.createdAt || Date.now()))
  merged.updatedAt = Math.max.apply(null, picked.map(s => s.updatedAt || 0))
  const removeIds = new Set(ids.filter(id => id !== merged.id))
  const wasActive = ids.includes(state.store.activeId)
  state.store.sessions = state.store.sessions.filter(x => !removeIds.has(x.id)).map(x => x.id === merged.id ? merged : x)
  if (wasActive || !state.store.activeId) state.store.activeId = merged.id
  state.mergeMode = false
  state.mergeSelected = []
  save()
  renderSessions()
  renderMessages()
  updateCostUI()
  updateComposerState()
  toast('已把 ' + picked.length + ' 个对话合并为 1 个')
}

function currentStreamingMsg(s) {
  for (let i = s.messages.length - 1; i >= 0; i--) {
    if (s.messages[i].streaming) return s.messages[i]
  }
  return null
}

const PLAYFUL_BASE = [
  '正在挠头思考…',
  '正在偷偷翻你的小本本…',
  '正在跟脑细胞开小会…',
  '正在憋一个大招…',
  '正在把想法拼成句子…',
  '正在认真地发呆（不是）…',
  '正在偷偷转笔…',
  '正在努力不把天聊死…'
]
const PLAYFUL_TOOL = {
  Bash: ['正在咔哒咔哒敲命令…', '正在终端里搞点小动作…'],
  Read: ['正在翻箱倒柜找文件…', '正在偷看文件（合法的那种）…'],
  Write: ['正在奋笔疾书…', '正在小心翼翼写文件…'],
  Edit: ['正在小心翼翼地改东西…', '正在给代码做微创手术…'],
  Glob: ['正在拿着放大镜找文件…'],
  Grep: ['正在一行一行翻找线索…'],
  WebSearch: ['正在网上冲浪查资料…'],
  WebFetch: ['正在偷偷打开网页看…'],
  Task: ['正在召唤小弟帮忙…'],
  Skill: ['正在搓一个技能…'],
  TodoWrite: ['正在列小本本…']
}

function playfulPhrase(msg, advance) {
  const name = msg && (msg.toolRunning || msg.lastTool)
  const list = (name && PLAYFUL_TOOL[name]) ? PLAYFUL_TOOL[name].concat(PLAYFUL_BASE) : PLAYFUL_BASE
  if (advance) msg._tick = ((msg._tick || 0) + 1) % list.length
  const idx = ((msg && msg._tick) || 0) % list.length
  return 'claude ' + list[idx]
}

function toolName(t) { return typeof t === 'string' ? t : (t && t.name) || 'tool' }
function toolDetail(t) { return typeof t === 'string' ? '' : ((t && t.detail) || '') }

function detailsHtml(msg) {
  const tools = msg.tools || []
  let h = ''
  h += '<div class="detail-line"><span>模型</span><span>' + escapeHtml(msg.model || '—') + '</span></div>'
  h += '<div class="detail-line"><span>耗时</span><span>' + (msg.durationMs ? (msg.durationMs / 1000).toFixed(1) + 's' : '—') + '</span></div>'
  h += '<div class="detail-line"><span>工具调用</span><span>' + tools.length + ' 次</span></div>'
  if (tools.length) {
    h += '<div class="detail-tools">' + tools.map(t => {
      const obj = (typeof t === 'object' && t) ? t : { name: toolName(t), detail: '' }
      let body = ''
      if (obj.output !== undefined && obj.output !== null) {
        body = '<pre class="detail-output' + (obj.isError ? ' is-error' : '') + '">' + escapeHtml(String(obj.output || '（无输出）')) + '</pre>' +
          (obj.truncated ? '<div class="detail-truncated">输出太长，已截断显示</div>' : '')
      } else {
        body = '<div class="detail-output-pending">（这一轮结束时还没拿到输出）</div>'
      }
      return '<details class="detail-tool-block"><summary><span class="tool-chip">🔧 ' + escapeHtml(toolName(t)) + '</span>' +
        (toolDetail(t) ? '<span class="detail-preview">' + escapeHtml(toolDetail(t)) + '</span>' : '') + '</summary>' + body + '</details>'
    }).join('') + '</div>'
  } else {
    h += '<div class="detail-empty">这一轮没调用工具，纯靠嘴皮子~</div>'
  }
  return h
}

function createMessageEl(msg, idx) {
  const wrap = document.createElement('div')
  wrap.className = 'msg ' + msg.role
  wrap.dataset.idx = String(idx)
  let html = ''
  if (msg.role === 'assistant') {
    html += '<div class="msg-avatar"><img src="assets/icon.png" alt="claude—vv" /></div>'
  }
  html += '<div class="msg-body">'
  if (msg.role === 'assistant') {
    html += '<div class="msg-status"' + (msg.streaming ? '' : ' style="display:none"') + '><span class="spark">✦</span><span class="msg-status-text">' + escapeHtml(playfulPhrase(msg, false)) + '</span><span class="status-dots"><i></i><i></i><i></i></span></div>'
  }
  html += '<div class="msg-bubble"><div class="msg-text"></div></div>'
  if (msg.role === 'assistant') {
    let meta = ''
    if (msg.streaming) {
      meta = '<span>正在忙活…</span>'
    } else if (msg.costCNY !== undefined) {
      meta = (msg.durationMs ? '<span>' + (msg.durationMs / 1000).toFixed(1) + 's</span>' : '') +
        (msg.model ? '<span>' + escapeHtml(msg.model) + '</span>' : '')
    }
    meta += '<button class="detail-toggle" data-idx="' + idx + '">' + (msg.detailsOpen ? '收起详情 ▾' : '查看详情 ▸') + '</button>'
    html += '<div class="msg-meta">' + meta + '</div>'
    html += '<div class="msg-details' + (msg.detailsOpen ? '' : ' hidden') + '">' + detailsHtml(msg) + '</div>'
    if (msg.error) html += '<div class="msg-error">' + escapeHtml(msg.error) + '</div>'
  }
  html += '</div>'
  wrap.innerHTML = html
  const textEl = wrap.querySelector('.msg-text')
  if (msg.role === 'user') {
    let imgsHtml = ''
    if (msg.images && msg.images.length) {
      imgsHtml = '<div class="msg-imgs">' + msg.images.map(s => '<img src="' + s + '" alt="" />').join('') + '</div>'
    }
    const replyHtml = msg.replyTo ? '<span class="msg-reply-ref">↩ ' + escapeHtml(msg.replyTo) + '</span>' : ''
    textEl.innerHTML = replyHtml + imgsHtml + (msg.text ? escapeHtml(msg.text).replace(/\n/g, '<br>') : '')
  } else if (msg.text) {
    textEl.innerHTML = renderMarkdown(msg.text)
  }
  return wrap
}

function renderMessages() {
  const box = $('#messages')
  const s = activeSession()
  box.innerHTML = ''
  if (!s || !s.messages.length) {
    $('#empty-state').style.display = 'block'
    return
  }
  $('#empty-state').style.display = 'none'
  s.messages.forEach((m, i) => box.appendChild(createMessageEl(m, i)))
  requestAnimationFrame(() => scrollBottom())
}

function liveUpdate(s, msg) {
  if (!s || s.id !== state.store.activeId) return
  const idx = s.messages.indexOf(msg)
  const old = $('#messages .msg[data-idx="' + idx + '"]')
  if (!old) { renderMessages(); return }
  const statusEl = old.querySelector('.msg-status')
  if (statusEl) {
    statusEl.style.display = msg.streaming ? '' : 'none'
    const st = old.querySelector('.msg-status-text')
    if (st) st.textContent = playfulPhrase(msg, false)
  }
  const textEl = old.querySelector('.msg-text')
  if (textEl) {
    textEl.innerHTML = renderMarkdown(msg.text || '')
  }
  const det = old.querySelector('.msg-details')
  if (det) {
    det.innerHTML = detailsHtml(msg)
    det.classList.toggle('hidden', !msg.detailsOpen)
  }
  const tog = old.querySelector('.detail-toggle')
  if (tog) tog.textContent = msg.detailsOpen ? '收起详情 ▾' : '查看详情 ▸'
  scrollBottom()
}

function scrollBottom() {
  const area = $('#chat-area')
  area.scrollTop = area.scrollHeight
}

/* ---------------- 发送 & 事件 ---------------- */
function ensureActiveSession() {
  let s = activeSession()
  if (!s) {
    s = { id: uid(), title: '新对话', claudeSessionId: '', messages: [], cost: 0, kind: nextSessionKind(), createdAt: Date.now(), updatedAt: Date.now() }
    state.store.sessions.unshift(s)
    state.store.activeId = s.id
  }
  return s
}

function sendPrompt(text) {
  text = String(text || '').trim()
  const images = state.pendingImages || []
  if (!text && !images.length) return
  const s = ensureActiveSession()
  if (currentStreamingMsg(s)) {
    toast('还在回复中，请稍等或点停止')
    return
  }
  // 引用回复：把被引用内容附到 prompt 前面
  let prompt = text
  const reply = state.replyTo
  if (reply && reply.text) {
    prompt = '（引用消息）「' + reply.text.slice(0, 200) + '」\n\n' + text
    state.replyTo = null
    renderReplyBar()
  }
  const displayText = reply ? text : text
  s.messages.push({ role: 'user', text: displayText, replyTo: reply ? reply.text.slice(0, 80) : '', images: images.map(im => im.thumb), time: Date.now() })
  s.messages.push({ role: 'assistant', text: '', tools: [], streaming: true, startedAt: Date.now() })
  if ((!s.title || s.title === '新对话') && text) s.title = text.replace(/\s+/g, ' ').slice(0, 22)
  s.updatedAt = Date.now()
  state.pendingImages = []
  save()
  renderSessions()
  renderMessages()
  renderImageStrip()
  updateComposerState()
  $('#status-hint').textContent = '正在请求模型…'
  scrollBottom()
  const choice = state.store.settings.modelChoice || null
  window.vv.send({
    sessionKey: s.id,
    prompt: prompt,
    claudeSessionId: s.claudeSessionId || '',
    settings: state.store.settings,
    cwd: s.cwd || '',
    modelChoice: choice,
    images: images.map(im => ({ data: im.data, mediaType: im.mediaType }))
  }).then(res => {
    if (res && res.ok === false) {
      failStreaming(s, res.error || '发送失败')
    }
  }).catch(err => {
    failStreaming(s, '发送失败：' + err.message)
  })
}

/* ---------------- 消息右键（回复 / 复制 / 删除） ---------------- */
function showMsgMenu(idx, x, y) {
  state.contextMsgIdx = idx
  const menu = $('#msg-menu')
  menu.classList.remove('hidden')
  const mw = menu.offsetWidth || 140
  const mh = menu.offsetHeight || 120
  if (x + mw > window.innerWidth) x = window.innerWidth - mw - 8
  if (y + mh > window.innerHeight) y = window.innerHeight - mh - 8
  menu.style.left = x + 'px'
  menu.style.top = y + 'px'
}

function hideMsgMenu() {
  $('#msg-menu').classList.add('hidden')
  state.contextMsgIdx = -1
}

function replyToMessage(idx) {
  const s = activeSession()
  if (!s) return
  const msg = s.messages[idx]
  if (!msg) return
  state.replyTo = { idx, text: (msg.text || '').trim() }
  renderReplyBar()
  $('#input').focus()
}

function renderReplyBar() {
  const el = $('#reply-bar')
  if (!el) return
  if (!state.replyTo) { el.classList.add('hidden'); return }
  const t = state.replyTo.text
  el.querySelector('.reply-text').textContent = t.length > 40 ? t.slice(0, 40) + '…' : t
  el.classList.remove('hidden')
}

function cancelReply() {
  state.replyTo = null
  renderReplyBar()
}

function copyMessage(idx) {
  const s = activeSession()
  const msg = s && s.messages[idx]
  if (!msg || !msg.text) return toast('没有可复制的内容')
  navigator.clipboard.writeText(msg.text).then(() => toast('已复制')).catch(() => toast('复制失败'))
}

function deleteMessage(idx) {
  const s = activeSession()
  if (!s) return
  const msg = s.messages[idx]
  if (!msg) return
  if (msg.streaming) return toast('回复中，先停止再删除')
  s.messages.splice(idx, 1)
  if (state.replyTo && state.replyTo.idx === idx) cancelReply()
  s.updatedAt = Date.now()
  save()
  renderMessages()
  renderSessions()
  toast('已删除')
}

/* ---------------- 重启后自动继续上次未完成的任务 ---------------- */
function autoResumeIfNeeded() {
  const s = activeSession()
  if (!s || s.messages.length < 2) return
  const last = s.messages[s.messages.length - 1]
  const prev = s.messages[s.messages.length - 2]
  // 上次 Claude 回复到一半被打断（最后一条是带"中断"标记的 assistant，前面是 user）
  if (last.role === 'assistant' && last.error && last.error.indexOf('中断') > -1 && prev.role === 'user') {
    const text = prev.text
    const images = prev.images || []
    // 移除被打断的 assistant 和它的 user，重新发送
    s.messages.pop()
    s.messages.pop()
    save()
    renderMessages()
    renderSessions()
    if (text || images.length) {
      $('#status-hint').textContent = '自动继续上次未完成的任务…'
      setTimeout(() => {
        // 恢复图片（thumb 是 dataURL，转回 base64 data）
        if (images.length) {
          state.pendingImages = images.map(th => {
            const comma = String(th).indexOf(',')
            const semi = String(th).indexOf(';')
            return { thumb: th, mediaType: String(th).slice(5, semi), data: String(th).slice(comma + 1), name: '', size: 0 }
          })
          renderImageStrip()
        }
        sendPrompt(text || '')
      }, 800)
    }
  }
}

/* ---------------- 图片上传 / 粘贴 ---------------- */
function renderImageStrip() {
  const strip = $('#img-strip')
  if (!strip) return
  const imgs = state.pendingImages || []
  strip.style.display = imgs.length ? 'flex' : 'none'
  strip.innerHTML = imgs.map((im, i) =>
    '<div class="img-item"><img src="' + im.thumb + '" alt="" /><button class="img-del" data-i="' + i + '" title="移除">✕</button></div>'
  ).join('')
}

function addImageFiles(files) {
  const MAX = 5 * 1024 * 1024
  const MAXN = 4
  for (const file of files) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0) continue
    if (file.size > MAX) { toast('图片太大（>5MB），已跳过：' + (file.name || '未命名')); continue }
    if ((state.pendingImages || []).length >= MAXN) { toast('最多一次发 4 张图片'); break }
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = reader.result
      const semi = dataUrl.indexOf(';')
      const comma = dataUrl.indexOf(',')
      const mediaType = dataUrl.slice(5, semi)
      const data = dataUrl.slice(comma + 1)
      state.pendingImages.push({ data, mediaType, thumb: dataUrl, name: file.name, size: file.size })
      renderImageStrip()
    }
    reader.readAsDataURL(file)
  }
}

function removeImage(i) {
  state.pendingImages.splice(i, 1)
  renderImageStrip()
}

function failStreaming(s, message) {
  const msg = currentStreamingMsg(s)
  if (msg) {
    msg.streaming = false
    msg.error = message
  }
  if (s.id === state.store.activeId) {
    renderMessages()
    updateComposerState()
  }
  $('#status-hint').textContent = '出错'
}

function handleEvent(sessionKey, event) {
  const s = state.store.sessions.find(x => x.id === sessionKey)
  if (!s) return
  const msg = currentStreamingMsg(s)

  if (event.type === 'init') {
    s.claudeSessionId = event.sessionId || s.claudeSessionId
    s.model = event.model || ''
    if (event.skills && event.skills.length) {
      state.builtinSkills = event.skills
      renderSkills()
    }
    if (event.slashCommands && event.slashCommands.length) {
      state.builtinCommands = event.slashCommands
      renderPrompts()
    }
    save()
    return
  }

  if (!msg) return

  if (event.type === 'delta') {
    msg.text += event.text
    liveUpdate(s, msg)
    return
  }
  if (event.type === 'fulltext') {
    if (!msg.text) {
      msg.text = event.text
      liveUpdate(s, msg)
    }
    return
  }
  if (event.type === 'tool_start') {
    msg.toolRunning = event.name
    msg.lastTool = event.name
    msg._tick = 0
    liveUpdate(s, msg)
    return
  }
  if (event.type === 'tool') {
    if (!msg.tools) msg.tools = []
    msg.tools.push({ id: event.id || '', name: event.name, detail: event.detail || '' })
    msg.toolRunning = ''
    msg.lastTool = event.name
    msg._tick = 0
    liveUpdate(s, msg)
    return
  }
  if (event.type === 'tool_result') {
    if (!msg.tools) msg.tools = []
    let target = null
    if (event.toolUseId) target = msg.tools.find(t => typeof t === 'object' && t.id && t.id === event.toolUseId)
    if (!target) {
      for (let i = msg.tools.length - 1; i >= 0; i--) {
        if (typeof msg.tools[i] === 'object' && msg.tools[i].output === undefined) { target = msg.tools[i]; break }
      }
    }
    if (target) {
      target.output = event.output || ''
      target.truncated = !!event.truncated
      target.isError = !!event.isError
    }
    liveUpdate(s, msg)
    return
  }
  if (event.type === 'done') {
    msg.streaming = false
    msg.toolRunning = ''
    if (!msg.text && event.result) msg.text = event.result
    msg.costCNY = Number(event.costCNY || 0)
    msg.costUSD = Number(event.costUSD || 0)
    msg.durationMs = event.durationMs || 0
    msg.model = event.model || s.model || ''
    msg.detail = event.detail || []
    if (event.sessionId) s.claudeSessionId = event.sessionId
    // 花费改用真实账单（CC Switch / 充值-余额），不再累加估算值，避免脏数据
    s.updatedAt = Date.now()
    save()
    renderSessions()
    if (s.id === state.store.activeId) {
      renderMessages()
      updateComposerState()
      updateCostUI()
      refreshRealCost()
      $('#status-hint').textContent = event.isError ? '模型返回错误' : '就绪'
    }
    return
  }
  if (event.type === 'error' || event.type === 'aborted') {
    msg.streaming = false
    msg.error = event.message || (event.type === 'aborted' ? '已停止生成' : '发生错误')
    save()
    renderSessions()
    if (s.id === state.store.activeId) {
      renderMessages()
      updateComposerState()
      $('#status-hint').textContent = event.type === 'aborted' ? '已停止' : '出错'
    }
  }
}

function updateComposerState() {
  const s = activeSession()
  const busy = !!(s && currentStreamingMsg(s))
  $('#send-btn').classList.toggle('hidden', busy)
  $('#stop-btn').classList.toggle('hidden', !busy)
  $('#input').disabled = false
}

/* ---------------- 花费显示 ---------------- */
function realRate() { return Number(state.store.settings.rate || 7.2) }

// 一个会话的真实花费（累加 claudeSessionId 及合并进来的 sourceSessionIds），查不到返回 null
function sessionRealCNY(s) {
  if (!s) return null
  const rc = state.realCost
  if (!rc || !rc.ok) return null
  const ids = [s.claudeSessionId].concat(s.sourceSessionIds || []).filter(Boolean)
  let usd = 0
  let hit = false
  for (const id of ids) {
    if (rc.bySession[id] !== undefined) { usd += rc.bySession[id]; hit = true }
  }
  return hit ? usd * realRate() : null
}

function sessionCostCNY(s) {
  const real = sessionRealCNY(s)
  if (real !== null) return real
  return 0
}

function currentSessionCNY() {
  // 本次打开的花费 = 启动时余额 − 当前余额（最准、不漏单）
  const ab = state.autoBalance
  if (state.balanceAtStart !== null && state.balanceAtStart !== '' && ab && ab.totalBalance !== undefined && ab.totalBalance !== '') {
    const spent = Number(state.balanceAtStart) - Number(ab.totalBalance)
    if (spent >= 0) return spent
  }
  return sessionCostCNY(activeSession())
}

function totalCNY() {
  // 优先：累计充值总额 − DeepSeek 真实余额（最准、不漏单）
  const credit = Number(state.store.settings.creditTotal || 0)
  const ab = state.autoBalance
  if (credit > 0 && ab && ab.totalBalance !== undefined && ab.totalBalance !== '') {
    const spent = credit - Number(ab.totalBalance)
    if (spent >= 0) return spent
  }
  // 兜底：CC Switch 记录的真实账单（有几分钟延迟、可能漏单）
  const rc = state.realCost
  if (rc && rc.ok) return rc.totalUSD * realRate()
  return 0
}

function refreshRealCost() {
  // 优先自己读 Claude 日志算（含缓存 token，不依赖 CC Switch）；失败/无数据再退回 CC Switch
  return window.vv.selfCost().then(r => {
    if (r && r.ok && r.count > 0) {
      state.realCost = r
    } else {
      return window.vv.costSummary().then(rc => {
        if (rc && rc.ok) state.realCost = rc
        return rc
      })
    }
  }).then(() => {
    updateCostUI()
    updateCostCard()
    renderSessions()
  }).catch(() => {})
}

function updateCostUI() {
  $('#cost-session').textContent = fmtCNY(currentSessionCNY(), 4)
  $('#cost-total').textContent = fmtCNY(totalCNY(), 2)
}

function updateCostCard() {
  const rc = state.realCost
  const credit = Number(state.store.settings.creditTotal || 0)
  const t = totalCNY()
  const el = (id, v) => { const n = $('#' + id); if (n) n.textContent = v }
  el('cost-card-total', fmtCNY(t, 2))
  el('cost-card-session', fmtCNY(currentSessionCNY(), 4))
  if (rc && rc.ok && rc.byModel) {
    const parts = Object.entries(rc.byModel).map(([m, usd]) => m + ' ¥' + (usd * realRate()).toFixed(2))
    el('cost-card-models', parts.join('  ·  '))
  } else {
    el('cost-card-models', '—')
  }
  // 余额：优先自动查询的真实值，兜底手动填充值金额
  const ab = state.autoBalance
  let balanceText = '未查询'
  if (ab && ab.totalBalance !== undefined && ab.totalBalance !== '') {
    balanceText = ab.totalBalance + ' ' + (ab.currency || 'CNY')
  } else if (credit > 0) {
    balanceText = fmtCNY(Math.max(0, credit - t), 2)
  }
  el('cost-card-balance', balanceText)
  // 已花费 = 充值总额 - 余额
  if (credit > 0 && ab && ab.totalBalance !== undefined && ab.totalBalance !== '') {
    el('cost-card-spent', fmtCNY(Math.max(0, credit - Number(ab.totalBalance)), 2))
  } else {
    el('cost-card-spent', '—')
  }
}

async function queryBalance(silent) {
  const statusEl = $('#balance-status')
  const balEl = $('#cost-card-balance')
  if (statusEl) statusEl.textContent = '查询中…'
  try {
    const r = await window.vv.queryBalance()
    if (r && r.ok) {
      state.autoBalance = r
      if (statusEl) statusEl.textContent = '已同步真实余额（' + (r.provider || '') + '）'
      updateCostUI()
      updateCostCard()
    } else {
      state.autoBalance = null
      if (statusEl) statusEl.textContent = (r && r.error) || '查询失败'
      updateCostCard()
      if (!silent && statusEl) { /* 保持错误提示可见 */ }
    }
  } catch (e) {
    state.autoBalance = null
    if (statusEl) statusEl.textContent = '查询失败：' + e.message
    updateCostCard()
  }
}

function openCostModal() {
  const s = activeSession()
  const rate = realRate()
  const rc = state.realCost
  const body = $('#cost-detail-body')
  let html = ''
  html += '<div class="cost-line"><span>当前会话</span><b>' + escapeHtml(fmtCNY(currentSessionCNY(), 4)) + '</b></div>'
  html += '<div class="cost-line"><span>累计花费（真实账单）</span><b>' + escapeHtml(fmtCNY(totalCNY(), 2)) + '</b></div>'
  if (rc && rc.ok && rc.byModel) {
    html += '<div class="asset-section-title" style="padding-left:0">按模型</div>'
    for (const [m, usd] of Object.entries(rc.byModel)) {
      html += '<div class="cost-line"><span>' + escapeHtml(m) + '</span><span>' + escapeHtml(fmtCNY(usd * rate, 2)) + '</span></div>'
    }
  }
  const credit = Number(state.store.settings.creditTotal || 0)
  if (credit > 0) {
    html += '<div class="divider" style="margin:12px 0"></div>'
    html += '<div class="cost-line"><span>累计充值</span><b>' + escapeHtml(fmtCNY(credit, 2)) + '</b></div>'
    html += '<div class="cost-line"><span>剩余余额</span><b style="color:#4ade80">' + escapeHtml(fmtCNY(Math.max(0, credit - totalCNY()), 2)) + '</b></div>'
  }
  html += '<div class="cost-line"><span>汇率</span><span class="dim">1 USD = ' + rate + ' CNY</span></div>'
  html += '<div class="setting-tip" style="margin-top:10px">花费来自 CC Switch 记录的真实账单（正确区分缓存 token，按你实际用的 API 计价），有几分钟同步延迟。左下角也已是真实值。</div>'
  body.innerHTML = html
  $('#cost-modal').classList.remove('hidden')
}

/* ---------------- 技能 / 提示词 ---------------- */
function renderSkills() {
  const box = $('#skill-list')
  const all = []
  const seen = new Set()
  const add = (name, desc, source) => {
    if (!name || seen.has(name)) return
    seen.add(name)
    all.push({ name, desc: desc || '', source })
  }
  state.skills.forEach(s => add(s.name, s.desc, '本地'))
  state.builtinSkills.forEach(s => add(s, '', '内置'))
  box.innerHTML = ''
  $('#skill-empty').style.display = all.length ? 'none' : 'block'
  all.forEach(sk => {
    const div = document.createElement('div')
    div.className = 'asset-item'
    div.title = '点击插入到输入框'
    div.innerHTML = '<div class="asset-name">/' + escapeHtml(sk.name) + '</div>' +
      (sk.desc ? '<div class="asset-desc">' + escapeHtml(sk.desc) + '</div>' : '')
    div.onclick = () => insertToInput('/' + sk.name + ' ')
    box.appendChild(div)
  })
}

function renderPrompts() {
  const custom = $('#custom-prompt-list')
  custom.innerHTML = ''
  $('#custom-prompt-empty').style.display = state.prompts.length ? 'none' : 'block'
  state.prompts.forEach(p => {
    const div = document.createElement('div')
    div.className = 'asset-item'
    div.innerHTML = '<div class="asset-name">/' + escapeHtml(p.name) + '</div>' +
      (p.desc ? '<div class="asset-desc">' + escapeHtml(p.desc) + '</div>' : '')
    div.onclick = () => insertToInput('/' + p.name + ' ')
    custom.appendChild(div)
  })
  const builtin = $('#builtin-prompt-list')
  builtin.innerHTML = ''
  const cmds = state.builtinCommands.filter(c => c && !c.startsWith('_'))
  cmds.forEach(c => {
    const div = document.createElement('div')
    div.className = 'asset-item'
    div.innerHTML = '<div class="asset-name">/' + escapeHtml(c) + '</div>'
    div.onclick = () => insertToInput('/' + c + ' ')
    builtin.appendChild(div)
  })
}

function insertToInput(text) {
  const input = $('#input')
  const start = input.selectionStart == null ? input.value.length : input.selectionStart
  const end = input.selectionEnd == null ? input.value.length : input.selectionEnd
  input.value = input.value.slice(0, start) + text + input.value.slice(end)
  input.focus()
  const pos = start + text.length
  try { input.setSelectionRange(pos, pos) } catch (e) { /* ignore */ }
  autoResize()
}

function autoResize() {
  const input = $('#input')
  input.style.height = 'auto'
  input.style.height = Math.min(input.scrollHeight, 160) + 'px'
}

/* ---------------- 背景 ---------------- */
function applyBackground(bg) {
  const layer = $('#bg-layer')
  const img = $('#bg-image')
  const video = $('#bg-video')
  const dim = $('#bg-dim')
  if (!bg || bg.type === 'none' || !bg.path) {
    layer.classList.remove('show')
    layer.style.opacity = '0'
    layer.style.filter = 'none'
    layer.style.transform = 'none'
    const pa0 = bg && bg.panelOpacity !== undefined ? Number(bg.panelOpacity) : 0.25
    document.documentElement.style.setProperty('--panel-alpha', String(pa0))
    img.classList.remove('on')
    video.classList.remove('on')
    try { video.pause(); video.removeAttribute('src'); video.load() } catch (e) { /* ignore */ }
    dim.style.opacity = '0'
    return
  }
  const url = fileUrl(bg.path)
  if (bg.type === 'image') {
    img.src = url
    img.classList.add('on')
    video.classList.remove('on')
    try { video.pause() } catch (e) { /* ignore */ }
  } else {
    if (video.getAttribute('src') !== url) {
      video.src = url
      video.load()
    }
    video.classList.add('on')
    img.classList.remove('on')
    const p = video.play()
    if (p && p.catch) p.catch(() => {})
  }
  layer.classList.add('show')
  layer.style.opacity = String(bg.opacity)
  const panelAlpha = bg.panelOpacity === undefined ? 0.25 : Number(bg.panelOpacity)
  document.documentElement.style.setProperty('--panel-alpha', String(panelAlpha))
  const blur = Number(bg.blur) || 0
  if (blur > 0) {
    layer.style.filter = 'blur(' + blur + 'px)'
    layer.style.transform = 'scale(' + (1 + blur / 120) + ')'
  } else {
    layer.style.filter = 'none'
    layer.style.transform = 'none'
  }
  dim.style.opacity = String(Number(bg.dim) || 0)
}

/* ---------------- 设置弹窗 ---------------- */
function syncSettingsControls() {
  const bg = state.draftBg
  if (bg.opacity === undefined) bg.opacity = 1
  if (bg.blur === undefined) bg.blur = 0
  if (bg.dim === undefined) bg.dim = 0
  $$('#bg-type button').forEach(b => b.classList.toggle('on', b.dataset.type === bg.type))
  $('#bg-file-name').textContent = bg.path ? baseName(bg.path) : '未选择'
  $('#rng-opacity').value = Math.round(bg.opacity * 100)
  $('#val-opacity').textContent = Math.round(bg.opacity * 100) + '%'
  $('#rng-blur').value = bg.blur
  $('#val-blur').textContent = bg.blur + 'px'
  $('#rng-dim').value = Math.round(bg.dim * 100)
  $('#val-dim').textContent = Math.round(bg.dim * 100) + '%'
  const panelOpacity = bg.panelOpacity === undefined ? 0.25 : Number(bg.panelOpacity)
  $('#rng-panel').value = Math.round(panelOpacity * 100)
  $('#val-panel').textContent = Math.round(panelOpacity * 100) + '%'
  $('#rng-rate').value = state.draftRate
  $('#val-rate').textContent = String(state.draftRate)
  const cl = state.draftClaude || {}
  $('#inp-baseurl').value = cl.baseUrl || ''
  $('#inp-apikey').value = cl.apiKey || ''
  $('#inp-model').value = cl.model || ''
  $('#inp-credit').value = state.store.settings.creditTotal || ''
  const none = bg.type === 'none'
  $('#bg-file-row').style.display = none ? 'none' : ''
  $('#bg-opacity-row').style.display = none ? 'none' : ''
  $('#bg-blur-row').style.display = none ? 'none' : ''
  $('#bg-dim-row').style.display = none ? 'none' : ''
}

function openSettings() {
  state.draftBg = Object.assign({ type: 'none', path: '', opacity: 1, blur: 0, dim: 0, panelOpacity: 0.25 }, state.store.settings.bg)
  state.draftRate = Number(state.store.settings.rate || 7.2)
  state.draftClaude = Object.assign({ binPath: '', baseUrl: '', apiKey: '', model: '' }, state.store.settings.claude)
  syncSettingsControls()
  checkCli(state.draftClaude.binPath)
  refreshRealCost()
  queryBalance(true)
  $('#settings').classList.remove('hidden')
}

async function checkCli(binPath) {
  const statusEl = $('#cli-status')
  if (statusEl) { statusEl.textContent = '检测中…'; statusEl.style.color = '' }
  try {
    const res = await window.vv.checkClaude({ binPath: binPath || '' })
    state.cliStatus = res || { ok: false }
    if (statusEl) {
      statusEl.textContent = res && res.ok ? ('✅ 已找到 ' + (res.version || 'claude')) : '❌ 未找到（请先安装）'
      statusEl.style.color = res && res.ok ? '#4ade80' : '#ff7b72'
    }
    const pathEl = $('#cli-path')
    if (pathEl) pathEl.textContent = res && res.path ? res.path : '自动检测：未找到 claude'
    return res
  } catch (e) {
    if (statusEl) { statusEl.textContent = '❌ 检测失败'; statusEl.style.color = '#ff7b72' }
    return { ok: false }
  }
}

function closeSettings(revert) {
  $('#settings').classList.add('hidden')
  if (revert) applyBackground(state.store.settings.bg)
}

function pickBgFile(type) {
  window.vv.pickBackground(type).then(p => {
    if (!p) return
    state.draftBg.path = p
    state.draftBg.type = type
    syncSettingsControls()
    applyBackground(state.draftBg)
  })
}

/* ---------------- 模型选择（CC Switch 供应商/模型） ---------------- */
function choiceToValue(c) {
  if (!c) return ''
  return (c.providerId || '') + '||' + (c.model || '')
}

function valueToChoice(v) {
  const idx = String(v || '').indexOf('||')
  if (idx === -1) return null
  const providerId = v.slice(0, idx)
  let model = v.slice(idx + 2)
  if (model === '__default__') model = ''
  return { providerId, model }
}

function renderModelSelect() {
  const sel = $('#model-select')
  const providers = state.models.providers || []
  sel.innerHTML = ''
  for (const p of providers) {
    const group = document.createElement('optgroup')
    group.label = p.name + (p.isCurrent ? '（当前）' : '')
    const models = p.models && p.models.length ? p.models : ['__default__']
    for (const m of models) {
      const opt = document.createElement('option')
      opt.value = p.id + '||' + m
      opt.textContent = m === '__default__' ? '默认模型' : m
      group.appendChild(opt)
    }
    sel.appendChild(group)
  }
  const chosen = state.store.settings.modelChoice
  if (chosen) sel.value = choiceToValue(chosen)
  if (!sel.value && providers.length) {
    const d = state.models.defaultChoice || { providerId: providers[0].id, model: providers[0].models[0] || '__default__' }
    const val = (d.providerId || providers[0].id) + '||' + (d.model || '__default__')
    sel.value = val
    state.store.settings.modelChoice = valueToChoice(val)
    save()
  }
}

async function loadModels() {
  try {
    state.models = await window.vv.modelsList()
    renderModelSelect()
  } catch (e) {
    console.error('loadModels failed', e)
  }
}

/* ---------------- 同步 Claude Code 历史对话 ---------------- */
async function syncHistory(silent) {
  try {
    const ignored = state.store.settings.ignoredSessions || []
    const existingIds = state.store.sessions.map(s => s.claudeSessionId).filter(Boolean).concat(ignored)
    let imported = await window.vv.syncSessions(existingIds)
    imported = (imported || []).filter(s => !existingIds.includes(s.claudeSessionId))
    if (imported.length) {
      state.store.sessions.push(...imported)
      if (!activeSession() && state.store.sessions.length) {
        state.store.activeId = state.store.sessions[0].id
        renderMessages()
        updateCostUI()
        updateComposerState()
      }
      save()
      renderSessions()
      if (!silent) toast('已同步 ' + imported.length + ' 条 Claude Code 历史对话')
    } else if (!silent) {
      toast('没有新的历史对话需要同步')
    }
  } catch (e) {
    if (!silent) toast('同步失败：' + e.message)
  }
}

/* ---------------- 关闭窗口（托盘） ---------------- */
function syncCloseActionUI() {
  const cur = state.store.settings.closeAction || 'ask'
  $$('#close-action button').forEach(b => b.classList.toggle('on', b.dataset.action === cur))
}

function respondClose(action) {
  const remember = $('#close-remember') && $('#close-remember').checked
  if (remember) {
    state.store.settings.closeAction = action === 'close' ? 'close' : 'tray'
    save()
    syncCloseActionUI()
  }
  $('#close-dialog').classList.add('hidden')
  window.vv.closeConfirm({ action, remember: !!remember })
}

/* ---------------- 新手指南向导 ---------------- */
const TUT_TOTAL = 4

function openTutorial(step) {
  state.tutorialStep = Math.max(0, Math.min(TUT_TOTAL - 1, step || 0))
  renderTutorial()
  $('#tutorial').classList.remove('hidden')
}

function renderTutorial() {
  const step = state.tutorialStep
  $$('.tut-page').forEach(p => { p.style.display = Number(p.dataset.page) === step ? '' : 'none' })
  $('#tut-progress').textContent = '第 ' + (step + 1) + ' 步 / 共 ' + TUT_TOTAL + ' 步'
  const dots = $('#tut-dots')
  dots.innerHTML = ''
  for (let i = 0; i < TUT_TOTAL; i++) {
    const d = document.createElement('span')
    d.className = 'tut-dot' + (i === step ? ' on' : '')
    dots.appendChild(d)
  }
  $('#btn-tut-prev').style.visibility = step === 0 ? 'hidden' : 'visible'
  $('#btn-tut-next').textContent = step === TUT_TOTAL - 1 ? '完成，开始聊天' : '下一步'
}

function finishTutorial() {
  state.store.settings.tutorialDone = true
  save()
  $('#tutorial').classList.add('hidden')
  toast('设置好了，在输入框发第一句话吧')
}

/* ---------------- 更新检测 ---------------- */
async function checkUpdate() {
  try {
    const r = await window.vv.checkUpdate()
    if (r && r.ok && r.hasUpdate) {
      state.updateInfo = r
      const bar = $('#update-bar')
      const txt = $('#update-text')
      if (bar && txt) {
        txt.textContent = '发现新版本 v' + r.latest + '（当前 v' + r.current + '）'
        bar.classList.remove('hidden')
      }
    }
  } catch (e) { /* 检查失败静默处理，不影响正常使用 */ }
}

/* ---------------- 启动 ---------------- */
async function boot() {
  const res = await window.vv.init()
  state.store = res.store
  if (!state.store.settings.bg) state.store.settings.bg = { type: 'none', path: '', opacity: 1, blur: 0, dim: 0, panelOpacity: 0.25 }
  if (state.store.settings.bg.panelOpacity === undefined) state.store.settings.bg.panelOpacity = 0.25
  if (!state.store.settings.claude) state.store.settings.claude = { binPath: '', baseUrl: '', apiKey: '', model: '' }
  if (!state.store.settings.closeAction) state.store.settings.closeAction = 'ask'
  state.draftClaude = Object.assign({}, state.store.settings.claude)
  $('#app-ver').textContent = 'v' + (res.version || '0.1')
  if ((!state.store.activeId || !state.store.sessions.some(x => x.id === state.store.activeId)) && state.store.sessions.length) {
    state.store.activeId = state.store.sessions[0].id
  }
  // 上次被强制关闭 / 重启时，正在回复的消息会残留 streaming:true，启动时统一清理，避免一直卡在"还在回复中"
  let fixedStale = false
  for (const s of state.store.sessions) {
    for (const m of (s.messages || [])) {
      if (m && m.streaming) {
        m.streaming = false
        m.toolRunning = ''
        if (!m.text) m.error = m.error || '上次回复被中断（应用被关闭或重启）'
        fixedStale = true
      }
    }
  }
  if (fixedStale) save()
  // 第一次打开（或还没装好 Claude CLI）自动弹新手指南
  if (!state.store.settings.tutorialDone || !res.claudeOk) openTutorial(0)

  const assets = await window.vv.listAssets()
  state.skills = assets.skills || []
  state.prompts = assets.prompts || []

  ensureKind()
  applyBackground(state.store.settings.bg)
  renderSessions()
  renderMessages()
  renderSkills()
  renderPrompts()
  updateCostUI()
  updateComposerState()
  refreshRealCost()
  await loadModels()

  // 启动时查一次余额，作为「本次打开」的起点余额
  queryBalance(true).then(() => {
    const ab = state.autoBalance
    if (ab && ab.totalBalance !== undefined && ab.totalBalance !== '' && state.balanceAtStart === null) {
      state.balanceAtStart = ab.totalBalance
      updateCostUI()
      updateCostCard()
    }
  })

  // 定时刷新花费 + 余额（CC Switch 有同步延迟，余额随花费变化）
  setInterval(() => {
    refreshRealCost()
    queryBalance(true)
  }, 30000)

  // 启动后提示恢复情况
  const activeS = activeSession()
  if (activeS && activeS.messages.length) {
    const lastMsg = activeS.messages[activeS.messages.length - 1]
    if (lastMsg && lastMsg.error && lastMsg.error.indexOf('中断') > -1) {
      $('#status-hint').textContent = '已恢复上次对话（上次回复被中断，可接着说）'
    } else {
      $('#status-hint').textContent = '已恢复上次对话：' + (activeS.title || '继续') + '（接着聊即可）'
    }
  }

  $('#model-select').onchange = (e) => {
    const choice = valueToChoice(e.target.value)
    if (!choice) return
    state.store.settings.modelChoice = choice
    save()
    $('#status-hint').textContent = '已切换模型：' + (choice.model || '默认')
  }
  $('#sync-btn').onclick = () => syncHistory(false)
  // 关闭窗口行为设置
  syncCloseActionUI()
  $$('#close-action button').forEach(btn => {
    btn.onclick = () => {
      state.store.settings.closeAction = btn.dataset.action
      save()
      syncCloseActionUI()
      const label = btn.dataset.action === 'ask' ? '每次询问' : (btn.dataset.action === 'tray' ? '最小化到托盘' : '直接关闭')
      toast('点 ✕ 时：' + label)
    }
  })
  // 点 ✕ 后主进程发来的询问
  window.vv.onCloseRequest(() => {
    const cb = $('#close-remember')
    if (cb) cb.checked = false
    $('#close-dialog').classList.remove('hidden')
  })
  $('#close-tray').onclick = () => respondClose('tray')
  $('#close-quit').onclick = () => respondClose('close')
  $('#merge-btn').onclick = toggleMergeMode
  $('#merge-cancel').onclick = toggleMergeMode
  $('#merge-do').onclick = mergeSessions
  syncHistory(true)

  // 侧边栏标签
  $$('.side-tab').forEach(btn => {
    btn.onclick = () => {
      $$('.side-tab').forEach(b => b.classList.toggle('on', b === btn))
      $$('.tab-pane').forEach(p => p.classList.toggle('on', p.id === 'tab-' + btn.dataset.tab))
    }
  })

  $('#new-chat').onclick = newChat
  $('#new-main-btn').onclick = newMainChat
  $('#win-min').onclick = () => window.vv.winMin()
  $('#win-max').onclick = () => window.vv.winMax()
  $('#win-close').onclick = () => window.vv.winClose()

  const input = $('#input')
  input.addEventListener('input', autoResize)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      const text = input.value
      const s = activeSession()
      if (s && currentStreamingMsg(s)) return toast('还在回复中，请稍等或点停止')
      input.value = ''
      autoResize()
      sendPrompt(text)
    }
  })
  $('#send-btn').onclick = () => {
    const text = input.value
    const s = activeSession()
    if (s && currentStreamingMsg(s)) return toast('还在回复中，请稍等或点停止')
    input.value = ''
    autoResize()
    sendPrompt(text)
  }
  $('#stop-btn').onclick = () => {
    const s = activeSession()
    if (!s) return
    window.vv.abort(s.id).then(res => {
      if (res && res.ok) return // 主进程会发 aborted 事件收尾
      // 找不到对应的子进程（已退出/残留状态）：直接本地结束，避免卡在"还在回复中"
      const msg = currentStreamingMsg(s)
      if (!msg) return
      msg.streaming = false
      msg.toolRunning = ''
      msg.error = msg.error || '已停止生成'
      save()
      renderSessions()
      renderMessages()
      updateComposerState()
      $('#status-hint').textContent = '已停止'
    })
  }

  // 图片：上传按钮 + 文件选择 + 粘贴 + 删除
  $('#img-btn').onclick = () => $('#img-file').click()
  $('#img-file').onchange = (e) => { addImageFiles(e.target.files); e.target.value = '' }
  $('#img-strip').addEventListener('click', (e) => {
    const del = e.target.closest('.img-del')
    if (del) removeImage(Number(del.dataset.i))
  })
  document.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items
    if (!items) return
    const files = []
    for (const it of items) {
      if (it.type && it.type.indexOf('image/') === 0) {
        const f = it.getAsFile()
        if (f) files.push(f)
      }
    }
    if (files.length) {
      e.preventDefault()
      addImageFiles(files)
      $('#input').focus()
    }
  })

  // 弹窗
  $('#open-settings').onclick = openSettings
  $('#cost-box').onclick = openCostModal
  $('#update-go').onclick = () => window.vv.openUpdate()
  $('#update-close').onclick = () => $('#update-bar').classList.add('hidden')
  $$('[data-close]').forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.close
      if (id === 'settings') closeSettings(true)
      else if (id === 'tutorial') {
        state.store.settings.tutorialDone = true
        save()
        $('#tutorial').classList.add('hidden')
      } else $('#' + id).classList.add('hidden')
    }
  })
  $$('.modal').forEach(m => {
    m.addEventListener('mousedown', (e) => {
      if (e.target !== m) return
      if (m.id === 'settings') closeSettings(true)
      else if (m.id === 'tutorial') {
        state.store.settings.tutorialDone = true
        save()
        $('#tutorial').classList.add('hidden')
      } else m.classList.add('hidden')
    })
  })

  $$('#bg-type button').forEach(btn => {
    btn.onclick = () => {
      const type = btn.dataset.type
      state.draftBg.type = type
      syncSettingsControls()
      if ((type === 'image' || type === 'video') && !state.draftBg.path) {
        pickBgFile(type)
      } else {
        applyBackground(state.draftBg)
      }
    }
  })
  $('#btn-pick-bg').onclick = () => pickBgFile(state.draftBg.type === 'video' ? 'video' : 'image')
  $('#rng-opacity').oninput = (e) => {
    state.draftBg.opacity = Number(e.target.value) / 100
    $('#val-opacity').textContent = e.target.value + '%'
    applyBackground(state.draftBg)
  }
  $('#rng-blur').oninput = (e) => {
    state.draftBg.blur = Number(e.target.value)
    $('#val-blur').textContent = e.target.value + 'px'
    applyBackground(state.draftBg)
  }
  $('#rng-dim').oninput = (e) => {
    state.draftBg.dim = Number(e.target.value) / 100
    $('#val-dim').textContent = e.target.value + '%'
    applyBackground(state.draftBg)
  }
  $('#rng-panel').oninput = (e) => {
    state.draftBg.panelOpacity = Number(e.target.value) / 100
    $('#val-panel').textContent = e.target.value + '%'
    applyBackground(state.draftBg)
  }
  $('#rng-rate').oninput = (e) => {
    state.draftRate = Number(e.target.value)
    $('#val-rate').textContent = String(state.draftRate)
  }
  $('#btn-reset-bg').onclick = () => {
    state.draftBg = { type: 'none', path: '', opacity: 1, blur: 0, dim: 0, panelOpacity: 0.25 }
    state.draftRate = 7.2
    syncSettingsControls()
    applyBackground(state.draftBg)
  }
  $('#btn-check-cli').onclick = () => {
    checkCli(state.draftClaude.binPath).then(r => {
      if (r && r.ok) toast('已检测到 Claude CLI')
    })
  }
  ;['baseurl', 'apikey', 'model'].forEach(id => {
    const el = $('#inp-' + id)
    el.oninput = () => {
      const key = id === 'baseurl' ? 'baseUrl' : (id === 'apikey' ? 'apiKey' : 'model')
      state.draftClaude[key] = el.value
    }
  })
  // 新手指南向导
  $('#open-tutorial').onclick = () => openTutorial(0)
  $('#empty-tutorial').onclick = () => openTutorial(0)
  $('#btn-open-tutorial').onclick = () => { closeSettings(false); openTutorial(0) }
  $('#btn-tut-prev').onclick = () => { state.tutorialStep = Math.max(0, state.tutorialStep - 1); renderTutorial() }
  $('#btn-tut-next').onclick = () => {
    if (state.tutorialStep >= TUT_TOTAL - 1) return finishTutorial()
    state.tutorialStep++
    renderTutorial()
  }
  $('#btn-copy-cmd').onclick = () => {
    const txt = $('#install-cmd').textContent
    navigator.clipboard.writeText(txt).then(() => toast('已复制安装命令')).catch(() => toast('复制失败，请手动选择复制'))
  }
  $('#btn-tut-check-cli').onclick = () => {
    const el = $('#tut-cli-result')
    el.textContent = '检测中…'
    window.vv.checkClaude({ binPath: '' }).then(r => {
      if (r && r.ok) {
        el.textContent = '✅ 已找到 ' + (r.version || 'claude')
        el.style.color = '#4ade80'
      } else {
        el.textContent = '❌ 还没找到 claude，请确认命令执行成功并重开终端'
        el.style.color = '#ff7b72'
      }
    }).catch(() => { el.textContent = '检测失败'; el.style.color = '#ff7b72' })
  }
  $('#btn-tut-open-settings').onclick = () => {
    $('#tutorial').classList.add('hidden')
    openSettings()
  }
  $('#btn-tut-final-check').onclick = () => {
    const el = $('#tut-final-result')
    el.textContent = '检测中…'
    window.vv.checkClaude({ binPath: '' }).then(r => {
      if (r && r.ok) {
        el.textContent = '✅ 连接就绪，可以开始聊天了'
        el.style.color = '#4ade80'
      } else {
        el.textContent = '❌ 没检测到 Claude CLI，先完成第 1 步安装'
        el.style.color = '#ff7b72'
      }
    }).catch(() => { el.textContent = '检测失败'; el.style.color = '#ff7b72' })
  }

  $('#btn-save-settings').onclick = () => {
    state.store.settings.bg = Object.assign({}, state.draftBg)
    state.store.settings.rate = state.draftRate
    state.store.settings.claude = Object.assign({}, state.draftClaude)
    const credit = $('#inp-credit').value
    state.store.settings.creditTotal = credit === '' ? 0 : Number(credit)
    save()
    applyBackground(state.store.settings.bg)
    updateCostUI()
    updateCostCard()
    closeSettings(false)
    checkCli(state.store.settings.claude.binPath)
    toast('已保存')
  }

  $('#inp-credit').oninput = () => {
    updateCostCard()
  }
  $('#btn-query-balance').onclick = () => queryBalance(false)

  $('#messages').addEventListener('click', (e) => {
    const btn = e.target.closest('.detail-toggle')
    if (!btn) return
    const idx = Number(btn.dataset.idx)
    const s = activeSession()
    if (!s) return
    const m = s.messages[idx]
    if (!m) return
    m.detailsOpen = !m.detailsOpen
    if (m.streaming) liveUpdate(s, m)
    else renderMessages()
  })

  // 消息右键菜单
  $('#messages').addEventListener('contextmenu', (e) => {
    const msgEl = e.target.closest('.msg')
    if (!msgEl) return
    e.preventDefault()
    const idx = Number(msgEl.dataset.idx)
    showMsgMenu(idx, e.clientX, e.clientY)
  })
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#msg-menu')) hideMsgMenu()
  })
  document.addEventListener('contextmenu', (e) => {
    if (!e.target.closest('#messages')) hideMsgMenu()
  })
  $('#mm-reply').onclick = () => { replyToMessage(state.contextMsgIdx); hideMsgMenu() }
  $('#mm-copy').onclick = () => { copyMessage(state.contextMsgIdx); hideMsgMenu() }
  $('#mm-delete').onclick = () => { deleteMessage(state.contextMsgIdx); hideMsgMenu() }
  $('#reply-cancel').onclick = cancelReply

  // 俏皮状态轮播：生成中每 2.4 秒换一句
  setInterval(() => {
    const s = activeSession()
    if (!s) return
    const msg = currentStreamingMsg(s)
    if (!msg) return
    const idx = s.messages.indexOf(msg)
    const el = $('#messages .msg[data-idx="' + idx + '"] .msg-status-text')
    if (el) el.textContent = playfulPhrase(msg, true)
  }, 2400)

  window.vv.onChatEvent(({ sessionKey, event }) => handleEvent(sessionKey, event))
  input.focus()

  // 自动继续上次被打断的任务
  autoResumeIfNeeded()

  // 每次打开自动检测一次 GitHub 更新
  checkUpdate()
}

boot().catch(err => {
  console.error(err)
  const el = document.createElement('div')
  el.className = 'toast'
  el.textContent = '启动失败：' + err.message
  document.body.appendChild(el)
})
