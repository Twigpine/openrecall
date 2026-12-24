/**
 * The meaning vectors: tokenization against ids produced by the reference
 * implementation, the arithmetic, and the model's install and load paths.
 *
 * The real model is a 30 MB download, so these use a tiny table built here.
 * The expected ids came from Hugging Face `tokenizers` with the same
 * vocabulary and the settings in the model's own tokenizer.json.
 */

import { afterAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { embedderFor, installModel, modelDir } from '../src/cli/semantic.ts'
import { closeness, makeEmbedder, pieces } from '../src/mcp/embed.ts'

const VOCAB = [
  '[PAD]',
  '[UNK]',
  'small',
  '##er',
  '##s',
  'pull',
  'request',
  'cafe',
  'naive',
  '$',
  '5',
  '+',
  '-',
  '##5',
  'abc',
  'ab',
  'c',
  ';',
  'a',
  'b',
  '(',
  '\u30c7',
  '\u78ba',
  '\u8a8d',
  'ship',
  'it',
  '!',
  '\u2019',
  'don',
  't',
  'i',
  '##stan',
  '##bul',
  'ecole',
  '##\u30a7',
  'e',
  '\u1112',
  '##\u1161',
]
const vocab = new Map(VOCAB.map((v, i) => [v, i]))

const REFERENCE: [string, number[]][] = [
  ['Smaller pulls', [2, 3, 5, 4]],
  ['Caf\u00e9 NA\u00cfVE', [7, 8]],
  ['$5+55-5', [9, 10, 11, 10, 13, 12, 10]],
  ['a\u200bb\ufeffc', [14]],
  ['a;b\u037ec', [18, 17, 19, 17, 16]],
  ['\u78ba\u8a8dship it!', [22, 23, 24, 25, 26]],
  ['don\u2019t', [28, 27, 29]],
  ['\u0130stanbul', [30, 31, 32]],
  ['e\u0301cole', [33]],
  ['smallest unknown small', [2]],
  ['\tship\n\u3000it\u0000', [24, 25]],
  ['', []],
  [`${'a'.repeat(101)} small`, [2]],
  ['\ud558', [36, 37]],
  ['\ud83d\ude80 ship', [24]],
  ['it\ud7ffs', []],
]

/** A safetensors file holding one F32 table called `embeddings`. */
function tableFile(rows: number[][]): Uint8Array {
  const data = new Uint8Array(new Float32Array(rows.flat()).buffer)
  const header = new TextEncoder().encode(
    JSON.stringify({
      embeddings: {
        dtype: 'F32',
        shape: [rows.length, rows[0]?.length],
        data_offsets: [0, data.length],
      },
    }),
  )
  const out = new Uint8Array(8 + header.length + data.length)
  new DataView(out.buffer).setBigUint64(0, BigInt(header.length), true)
  out.set(header, 8)
  out.set(data, 8 + header.length)
  return out
}
const tokenizer = (words: string[]) =>
  JSON.stringify({ model: { vocab: Object.fromEntries(words.map((w, i) => [w, i])) } })

describe('embedding', () => {
  test('splits text into the same pieces as the reference tokenizer', () => {
    for (const [text, ids] of REFERENCE)
      expect(`${JSON.stringify(text)} ${pieces(text, vocab)}`).toBe(
        `${JSON.stringify(text)} ${ids}`,
      )
  })

  // Rows of length 3 on purpose: the header length is not a multiple of 4.
  const model = makeEmbedder(
    tableFile([
      [3, 0, 0],
      [0, 4, 0],
      [0, 0, 5],
    ]),
    tokenizer(['x', 'y', 'z']),
  )

  test('is the normalized average of the rows, and null for unknown words', () => {
    const v = model.query('x x y') as Float32Array
    expect([...v].map(n => n.toFixed(4))).toEqual(['0.8321', '0.5547', '0.0000'])
    expect(model.query('unknown')).toBeNull()
    expect(model.note('unknown')).toEqual([])
  })

  test('a long note is as close as its closest passage', () => {
    const long = `${'x '.repeat(3000)}${'z '.repeat(400)}`
    const q = model.query('z') as Float32Array
    expect(closeness(q, model.note(long))).toBeCloseTo(1)
    expect(closeness(q, model.note('x '.repeat(3000)))).toBeCloseTo(0)
  })

  test('declines a query in a script the model does not know', () => {
    expect(model.query('x デプロイ')).toBeNull()
    expect(model.query('é x 5')).not.toBeNull()
    // A letter, but one that belongs to no script in particular.
    expect(model.query('x in µs')).not.toBeNull()
  })

  test('refuses a table that is truncated or belongs to another tokenizer', () => {
    const file = tableFile([
      [1, 0],
      [0, 1],
    ])
    expect(() => makeEmbedder(file.slice(0, -4), tokenizer(['x', 'y']))).toThrow('truncated')
    expect(() => makeEmbedder(file, tokenizer(['x']))).toThrow('do not match')
  })
})

describe('installing and loading the model', () => {
  const homes: string[] = []
  const home = () => {
    const h = mkdtempSync(join(tmpdir(), 'openrecall-model-'))
    homes.push(h)
    return h
  }
  afterAll(() => {
    for (const h of homes) rmSync(h, { recursive: true, force: true })
  })
  const bytes = {
    'model.safetensors': tableFile([
      [1, 0],
      [0, 1],
    ]),
    'tokenizer.json': new TextEncoder().encode(tokenizer(['x', 'y'])),
  }
  const files = Object.entries(bytes).map(([name, b]) => ({
    name,
    sha256: createHash('sha256').update(b).digest('hex'),
  }))
  const serve = (seen: string[]) => async (url: string) => {
    seen.push(url)
    return new Response(new Uint8Array(bytes[url.split('/').pop() as keyof typeof bytes]))
  }

  test('fetches a pinned revision once, repairs a damaged file, and then loads', async () => {
    const h = home()
    const seen: string[] = []
    expect(await installModel(h, serve(seen), files)).toBe(true)
    expect(seen).toHaveLength(2)
    for (const url of seen)
      expect(url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/[0-9a-f]{40}\//)
    expect(await installModel(h, serve(seen), files)).toBe(false)
    writeFileSync(join(modelDir(h), 'tokenizer.json'), '{}')
    expect(await installModel(h, serve(seen), files)).toBe(true)
    expect(seen).toHaveLength(3)
    const e = await embedderFor({ semantic: true, home: h }, m => expect(m).toBe(''))
    // Exact values: a Buffer from disk once shifted every row by the header.
    const v = e?.query('y')
    expect(v).toBeInstanceOf(Float32Array)
    expect(Array.from(v ?? [])).toEqual([0, 1])
  })

  test('installs nothing from a wrong or failed download', async () => {
    const h = home()
    await expect(installModel(h, async () => new Response('tampered'), files)).rejects.toThrow(
      'checksum',
    )
    await expect(
      installModel(h, async () => new Response('', { status: 503 }), files),
    ).rejects.toThrow('503')
    expect(readdirSync(modelDir(h))).toEqual([])
  })

  test('off means no model is touched; on without one falls back and says so', async () => {
    const h = home()
    const said: string[] = []
    expect(await embedderFor({ semantic: false, home: h }, m => said.push(m))).toBeNull()
    expect(said).toEqual([])
    expect(await embedderFor({ semantic: true, home: h }, m => said.push(m))).toBeNull()
    expect(said.join()).toContain('Using keywords only')
    expect(existsSync(modelDir(h))).toBe(false)
  })
})
