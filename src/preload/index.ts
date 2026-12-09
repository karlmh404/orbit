import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import type { AccountState, OrbitAPI } from '../shared/orbit'

function subscribe<T>(channel: string, listener: (value: T) => void) {
  const receive = (_event: IpcRendererEvent, value: T) => listener(value)
  ipcRenderer.on(channel, receive)
  return () => { ipcRenderer.removeListener(channel, receive) }
}

const api: OrbitAPI = {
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
