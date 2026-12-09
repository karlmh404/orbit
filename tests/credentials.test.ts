import { expect, it, vi } from 'vitest'
import { credentialEncryption } from '../src/main/credentials'

it.each(['basic_text', 'unknown', ''])('rejects Linux backend %j even if Electron reports encryption', (backend) => {
  const storage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: vi.fn().mockReturnValue(backend),
    encryptString: vi.fn(),
    decryptString: vi.fn(),
  }
  const adapter = credentialEncryption(storage, 'linux')
  expect(adapter.isAvailable()).toBe(false)
  expect(() => adapter.encrypt('secret')).toThrow()
  expect(() => adapter.decrypt(Buffer.from('ciphertext'))).toThrow()
  expect(storage.encryptString).not.toHaveBeenCalled()
  expect(storage.decryptString).not.toHaveBeenCalled()
})

it('delegates both operations to the OS backend and rechecks it for each operation', () => {
  const ciphertext = Buffer.from('ciphertext')
  const storage = {
    isEncryptionAvailable: vi.fn().mockReturnValue(true),
    getSelectedStorageBackend: vi.fn().mockReturnValue('gnome_libsecret'),
    encryptString: vi.fn().mockReturnValue(ciphertext),
    decryptString: vi.fn().mockReturnValue('secret'),
  }
  const adapter = credentialEncryption(storage, 'linux')
  expect(adapter.encrypt('secret')).toEqual(ciphertext)
  expect(adapter.decrypt(Uint8Array.from(ciphertext))).toBe('secret')
  storage.isEncryptionAvailable.mockReturnValue(false)
  expect(() => adapter.decrypt(ciphertext)).toThrow()
})
