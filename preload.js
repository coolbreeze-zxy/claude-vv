const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('vv', {
  init: () => ipcRenderer.invoke('app:init'),
  saveStore: (data) => ipcRenderer.invoke('store:save', data),
  send: (payload) => ipcRenderer.invoke('chat:send', payload),
  abort: (sessionKey) => ipcRenderer.invoke('chat:abort', sessionKey),
  pickBackground: (kind) => ipcRenderer.invoke('bg:pick', kind),
  listAssets: () => ipcRenderer.invoke('assets:list'),
  modelsList: () => ipcRenderer.invoke('models:list'),
  costSummary: () => ipcRenderer.invoke('cost:summary'),
  selfCost: () => ipcRenderer.invoke('cost:self'),
  queryBalance: () => ipcRenderer.invoke('balance:query'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  openUpdate: () => ipcRenderer.invoke('update:open'),
  checkClaude: (payload) => ipcRenderer.invoke('claude:check', payload),
  syncSessions: (existingIds) => ipcRenderer.invoke('sessions:sync', existingIds),
  onChatEvent: (cb) => {
    const listener = (e, payload) => cb(payload)
    ipcRenderer.on('chat:event', listener)
    return () => ipcRenderer.removeListener('chat:event', listener)
  },
  winMin: () => ipcRenderer.invoke('win:min'),
  winMax: () => ipcRenderer.invoke('win:max'),
  winClose: () => ipcRenderer.invoke('win:close'),
  winIsMax: () => ipcRenderer.invoke('win:isMax'),
  closeConfirm: (payload) => ipcRenderer.invoke('win:close-confirm', payload),
  onCloseRequest: (cb) => {
    const listener = () => cb()
    ipcRenderer.on('app:close-request', listener)
    return () => ipcRenderer.removeListener('app:close-request', listener)
  }
})
