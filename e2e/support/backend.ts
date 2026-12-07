/**
 * The real backend (backend/src/server.js) as a child process, serving the BUILT frontend: the same shape
 * as the Docker image. It gets a minimal environment, so the real backend/.env and a real token can never
 * reach it. It can be killed and brought back on the same port, to play out an outage.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

export const FAKE_TOKEN = 'ghp_FAKE_TOKEN_FOR_E2E_0123456789'

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })

export interface Backend {
  url: string
  /** Everything the server has printed */
  output: () => string
  /** Kill it hard, like a crash (no goodbye) */
  kill: () => Promise<void>
  /** Start it again on the same port */
  restart: () => Promise<void>
  stop: () => Promise<void>
}

export async function startBackend(githubUrl: string, env: Record<string, string> = {}): Promise<Backend> {
  const port = await freePort()
  let child: ChildProcess | null = null
  let output = ''

  const start = async (): Promise<void> => {
    child = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(ROOT, 'backend'),
      env: {
        PATH: process.env.PATH ?? '',
        HOST: '127.0.0.1',
        PORT: String(port),
        STATIC_DIR: path.join(ROOT, 'frontend', 'dist'),
        SERVICES_FILE: path.join(ROOT, 'e2e', 'services.json'),
        GITHUB_API_URL: githubUrl,
        GITHUB_TOKEN: FAKE_TOKEN,
        REFRESH_INTERVAL: '1000',
        ...env
      }
    })
    const current = child
    current.stdout?.on('data', (d) => (output += d))
    current.stderr?.on('data', (d) => (output += d))
    const deadline = Date.now() + 10_000
    while (!/DevOps Galaxy API on/.test(output.slice(output.lastIndexOf('[server] GitHub token')))) {
      if (Date.now() > deadline) throw new Error(`the backend did not start:\n${output}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }

  const end = async (signal: NodeJS.Signals): Promise<void> => {
    const current = child
    if (!current || current.exitCode !== null || current.signalCode !== null) return
    const exited = new Promise<void>((resolve) => current.once('exit', () => resolve()))
    current.kill(signal)
    await exited
  }

  await start()
  return {
    url: `http://127.0.0.1:${port}`,
    output: () => output,
    kill: () => end('SIGKILL'),
    restart: start,
    stop: () => end('SIGTERM')
  }
}
