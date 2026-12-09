import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const env = { ...process.env }
// Arch's versioned Electron can run the app when npm's binary is absent.
if (process.platform === 'linux' && !env.ELECTRON_EXEC_PATH &&
    !existsSync(new URL('../node_modules/electron/dist/electron', import.meta.url)) &&
    existsSync('/usr/bin/electron42')) {
  env.ELECTRON_EXEC_PATH = '/usr/bin/electron42'
}
const child = spawn(process.execPath, [
  fileURLToPath(new URL('../node_modules/electron-vite/bin/electron-vite.js', import.meta.url)), 'dev',
  ...process.argv.slice(2),
], { env, stdio: 'inherit' })
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('exit', (code) => { process.exitCode = code ?? 1 })
