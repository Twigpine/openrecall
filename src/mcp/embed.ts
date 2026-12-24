/**
 * Meaning vectors for recall, with no runtime dependency.
 *
 * The model is a static embedding table (potion-base-8M, MIT): one 256-number
 * row per word piece. A text's vector is the average of its rows, normalized.
 * There is no network to run, so this file is all the inference there is.
 *
 * Vectors are derived from plaintext, so they live in this process's memory
 * beside the recall index and are never written to disk or sent anywhere.
 *
 * The tokenizer is BERT's uncased WordPiece, as the model's tokenizer.json
 * describes it. tests/embed.test.ts holds token ids produced by the reference
 * implementation; a vector built from other pieces would still look plausible.
 */

/**
 * Characters per passage, and passages read per note. A note is as close to a
 * query as its closest passage. One average over a long note says little about
 * any part of it: on LongMemEval-S that made recall worse than keywords alone,
 * and passages made it better.
 */
const PASSAGE = 800
const MAX_PASSAGES = 64
const MAX_WORD = 100

export type Embedder = {
  /** Unit vectors of a note's passages; empty when the model has nothing to say about it. */
  note(text: string): Float32Array[]
  /** The unit vector of a query, or null when the model does not know its words or script. */
  query(text: string): Float32Array | null
}

// Not `\s`: that includes U+FEFF, which BERT deletes instead of splitting on.
const CONTROL = /(?![\t\n\r])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\uFFFD]/gu
// BERT counts every non-alphanumeric ASCII symbol as punctuation, `$` and `+`
// included, and gives each Han character a word of its own.
const WORDS =
  /[!-/:-@[-`{-~\p{P}]|[\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}\u{2A700}-\u{2CEAF}\uF900-\uFAFF\u{2F800}-\u{2FA1F}]|[^\p{White_Space}!-/:-@[-`{-~\p{P}\u4E00-\u9FFF\u3400-\u4DBF\u{20000}-\u{2A6DF}\u{2A700}-\u{2CEAF}\uF900-\uFAFF\u{2F800}-\u{2FA1F}]+/gu

/** Lowercased, accent-free words and single punctuation marks, in order. */
function words(text: string): string[] {
  const plain = text
    .replace(CONTROL, '')
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
  return plain.match(WORDS) ?? []
}

/** Vocabulary ids of the pieces of `text`, without the pieces the model does not know. */
export function pieces(text: string, vocab: ReadonlyMap<string, number>): number[] {
  const out: number[] = []
  for (const word of words(text)) {
    if ([...word].length > MAX_WORD) continue
    const found: number[] = []
    let start = 0
    while (start < word.length) {
      let end = word.length
      let id: number | undefined
      for (; end > start; end--) {
        id = vocab.get(start === 0 ? word.slice(0, end) : `##${word.slice(start, end)}`)
        if (id !== undefined) break
      }
      // One unknown piece makes the whole word unknown.
      if (id === undefined) break
      found.push(id)
      start = end
    }
    if (start === word.length) out.push(...found)
  }
  return out
}

/** The `embeddings` table of a safetensors file. */
function readTable(file: Uint8Array): { rows: number; width: number; table: Float32Array } {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const headerLength = Number(view.getBigUint64(0, true))
  const header = JSON.parse(new TextDecoder().decode(file.subarray(8, 8 + headerLength)))
  const { dtype, shape, data_offsets: at } = header.embeddings
  if (dtype !== 'F32' || shape.length !== 2) throw new Error('unexpected embedding table format')
  const [rows, width] = shape as [number, number]
  const start = 8 + headerLength + at[0]
  // Copied, so the floats are aligned. `file.slice` would not do: on the Buffer
  // that readFile returns it is a view of the same memory.
  const bytes = Uint8Array.from(file.subarray(start, 8 + headerLength + at[1]))
  if (bytes.byteLength !== rows * width * 4) throw new Error('embedding table is truncated')
  return { rows, width, table: new Float32Array(bytes.buffer) }
}

export function makeEmbedder(model: Uint8Array, tokenizerJson: string): Embedder {
  const { rows, width, table } = readTable(model)
  const vocab = new Map(
    Object.entries(JSON.parse(tokenizerJson).model.vocab as Record<string, number>),
  )
  if (vocab.size !== rows) throw new Error('tokenizer and embedding table do not match')

  function embed(text: string): Float32Array | null {
    const ids = pieces(text, vocab)
    if (ids.length === 0) return null
    const sum = new Float32Array(width)
    for (const id of ids) {
      const row = id * width
      for (let i = 0; i < width; i++) sum[i] += table[row + i] as number
    }
    let norm = 0
    for (let i = 0; i < width; i++) norm += (sum[i] as number) ** 2
    if (norm === 0) return null
    const scale = 1 / Math.sqrt(norm)
    for (let i = 0; i < width; i++) sum[i] *= scale
    return sum
  }
  return {
    note(text) {
      const out: Float32Array[] = []
      for (let at = 0; at < text.length && at < PASSAGE * MAX_PASSAGES; at += PASSAGE) {
        const v = embed(text.slice(at, at + PASSAGE))
        if (v) out.push(v)
      }
      return out
    },
    // The table is English. A few Han, Cyrillic or Arabic letters are in its
    // vocabulary, which is worse than none: they score, and mean nothing.
    query: text =>
      /(?![\p{Script=Latin}\p{Script=Common}])\p{L}/u.test(text) ? null : embed(text),
  }
}

/** Cosine similarity of a query to the closest passage of a note. */
export function closeness(query: Float32Array, passages: Float32Array[]): number {
  let best = -1
  for (const p of passages) {
    let dot = 0
    for (let i = 0; i < query.length; i++) dot += (query[i] as number) * (p[i] as number)
    if (dot > best) best = dot
  }
  return best
}
