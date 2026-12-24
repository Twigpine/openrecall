/**
 * The optional meaning model: where it comes from and how it is loaded.
 *
 * `openrecall semantic on` downloads two files once, from one pinned revision,
 * and refuses them unless their SHA-256 matches. After that nothing here uses
 * the network. No memory content, query or setting is part of the request.
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { type Embedder, makeEmbedder } from '../mcp/embed.ts'

export const MODEL = 'potion-base-8M'
const REVISION = 'bf8b056651a2c21b8d2565580b8569da283cab23'
const SOURCE = `https://huggingface.co/minishlab/${MODEL}/resolve/${REVISION}`
const FILES = [
  {
    name: 'model.safetensors',
    sha256: 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2',
  },
  {
    name: 'tokenizer.json',
    sha256: 'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50',
  },
] as const

export const modelDir = (home: string) => join(home, 'models', MODEL)

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** Download what is missing or damaged. Returns whether anything was fetched. */
export async function installModel(
  home: string,
  get: Fetch = fetch,
  files: readonly { name: string; sha256: string }[] = FILES,
): Promise<boolean> {
  const dir = modelDir(home)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  let fetched = false
  for (const { name, sha256: expected } of files) {
    const path = join(dir, name)
    const have = await readFile(path).catch(() => null)
    if (have && sha256(have) === expected) continue
    const res = await get(`${SOURCE}/${name}`, { signal: AbortSignal.timeout(300_000) })
    if (!res.ok) throw new Error(`downloading ${name} failed with HTTP ${res.status}`)
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (sha256(bytes) !== expected)
      throw new Error(`${name} does not match its expected checksum; nothing was installed from it`)
    // Renamed into place, so an agent starting now never reads half a file.
    const partial = `${path}.${process.pid}.partial`
    try {
      await writeFile(partial, bytes, { mode: 0o600 })
      await rename(partial, path)
    } finally {
      await rm(partial, { force: true })
    }
    fetched = true
  }
  return fetched
}

export async function loadModel(home: string): Promise<Embedder> {
  const [model, tokenizer] = await Promise.all(
    FILES.map(f => readFile(join(modelDir(home), f.name))),
  )
  return makeEmbedder(model as Uint8Array, String(tokenizer))
}

/**
 * The model when semantic recall is on, else null. A missing or damaged model
 * is reported and recall goes on with keywords: losing a ranking aid must not
 * take memory away.
 */
export async function embedderFor(
  s: { semantic: boolean; home: string },
  report: (message: string) => void,
): Promise<Embedder | null> {
  if (!s.semantic) return null
  try {
    return await loadModel(s.home)
  } catch (err) {
    report(
      `semantic recall is on but its model could not be loaded (${(err as Error).message}). ` +
        'Using keywords only. Run `openrecall semantic on` to install it again.',
    )
    return null
  }
}
