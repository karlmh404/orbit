import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import type { AgentRun } from '../shared/agent'
import type { BrowserShortcut, BrowserState } from '../shared/browser'
import type { AccountState, OrbitAPI } from '../shared/orbit'

function subscribe<T>(channel: string, listener: (value: T) => void) {
  const receive = (_event: IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, receive)
  return () => { ipcRenderer.removeListener(channel, receive) }
}

const api: OrbitAPI = {
  gemini: {
    state: () => ipcRenderer.invoke('gemini:state'),
    connect: key => ipcRenderer.invoke('gemini:connect', key),
    refresh: () => ipcRenderer.invoke('gemini:refresh'),
    disconnect: () => ipcRenderer.invoke('gemini:disconnect'),
  },
  openrouter: {
    state: () => ipcRenderer.invoke('openrouter:state'),
    connect: key => ipcRenderer.invoke('openrouter:connect', key),
    refresh: () => ipcRenderer.invoke('openrouter:refresh'),
    disconnect: () => ipcRenderer.invoke('openrouter:disconnect'),
  },
  groq: {
    state: () => ipcRenderer.invoke('groq:state'),
    connect: key => ipcRenderer.invoke('groq:connect', key),
    refresh: () => ipcRenderer.invoke('groq:refresh'),
    disconnect: () => ipcRenderer.invoke('groq:disconnect'),
  },
  scheduler: {
    runNow: id =>
      ipcRenderer.invoke('scheduler:run-now', id),

    stop: id =>
      ipcRenderer.invoke('scheduler:stop', id),

    leads: () =>
      ipcRenderer.invoke('scheduler:leads'),

    reviewLead: input =>
      ipcRenderer.invoke('scheduler:review-lead', input),

    state: () =>
      ipcRenderer.invoke('scheduler:state'),

    save: input =>
      ipcRenderer.invoke('scheduler:save', input),

    setEnabled: input =>
      ipcRenderer.invoke('scheduler:set-enabled', input),

    remove: id =>
      ipcRenderer.invoke('scheduler:remove', id),

    history: id =>
      ipcRenderer.invoke('scheduler:history', id),
  },

  applications: {
    confirmSubmission: input =>
      ipcRenderer.invoke(
        'applications:confirm-submission', input
      ),
    getDraft: id =>
      ipcRenderer.invoke('applications:draft:get', id),
    saveDraft: input =>
      ipcRenderer.invoke('applications:draft:save', input),
    prepare: input =>
      ipcRenderer.invoke('applications:prepare', input),
    list: () => ipcRenderer.invoke('applications:list'),
    save: input => ipcRenderer.invoke('applications:save', input),
    remove: id => ipcRenderer.invoke('applications:remove', id),
  },
  memory: {
    documents: {
      exportPDF: id =>
        ipcRenderer.invoke('documents:export-pdf', id),
      list: () => ipcRenderer.invoke('documents:list'),
      importFile: () => ipcRenderer.invoke('documents:import'),
      read: (id) => ipcRenderer.invoke('documents:read', id),
      remove: (id) => ipcRenderer.invoke('documents:remove', id),
    },
    list: () => ipcRenderer.invoke('memory:list'),
    save: (input) => ipcRenderer.invoke('memory:save', input),
    remove: (id) => ipcRenderer.invoke('memory:remove', id),
  },
  agent: {
    state: () => ipcRenderer.invoke('agent:state'),
    history: () => ipcRenderer.invoke('agent:history'),
    start: (input) => ipcRenderer.invoke('agent:start', input),
    command: (input) => ipcRenderer.invoke('agent:command', input),
    onState: (listener) => subscribe<AgentRun>('agent:update', listener),
  },
  browser: {
    state: () => ipcRenderer.invoke('browser:state'),
    execute: (call) => ipcRenderer.invoke('browser:execute', call),
    control: (command) => ipcRenderer.invoke('browser:control', command),
    bounds: (bounds) => ipcRenderer.invoke('browser:bounds', bounds),
    onState: (listener) => subscribe<BrowserState>('browser:update', listener),
    onShortcut: (listener) => subscribe<BrowserShortcut>('browser:shortcut', listener),
  },
  state: () => ipcRenderer.invoke('orbit:state'),
  signIn: () => ipcRenderer.invoke('orbit:sign-in'),
  cancelSignIn: () => ipcRenderer.invoke('orbit:cancel-sign-in'),
  disconnect: () => ipcRenderer.invoke('orbit:disconnect'),
  refreshModels: () => ipcRenderer.invoke('orbit:models'),
  manageUsage: () => ipcRenderer.invoke('orbit:usage'),
  chat: (request) => ipcRenderer.invoke('orbit:chat', request),
  stop: (id) => ipcRenderer.invoke('orbit:stop', id),
  onState: (listener) => subscribe<AccountState>('orbit:account', listener),
  onDelta: (listener) => subscribe<{ id: string; text: string }>('orbit:delta', listener),
}
contextBridge.exposeInMainWorld('orbit', api)
