import type { CredentialEncryption } from '@siwc/local'
import type { SafeStorage } from 'electron'

type Storage = Pick<SafeStorage, 'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>

export function credentialEncryption(storage: Storage, platform = process.platform): CredentialEncryption {
  const linuxBackends = new Set(['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'])
  const isAvailable = () => storage.isEncryptionAvailable() &&
    (platform !== 'linux' || linuxBackends.has(storage.getSelectedStorageBackend()))
  function requireSecureStorage() {
    if (!isAvailable()) throw new Error('OS-backed credential encryption is unavailable.')
  }
  return {
    id: 'electron-safe-storage-v1',
    isAvailable,
    encrypt(value) {
      requireSecureStorage()
      return storage.encryptString(value)
    },
    decrypt(value) {
      requireSecureStorage()
      return storage.decryptString(Buffer.from(value))
    },
  }
}
