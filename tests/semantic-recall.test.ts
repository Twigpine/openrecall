/**
 * Recall with a meaning model beside the keyword ranking. The model here is a
 * stub that places texts by topic, so each case states its own geometry.
 */

import { describe, expect, test } from 'bun:test'
import { resolveSettings } from '../src/cli/settings.ts'
import type { Embedder } from '../src/mcp/embed.ts'
import { RecallIndex } from '../src/mcp/relevance.ts'
import { type MemoryClient, makeTools } from '../src/mcp/tools.ts'

/** Axis 0 is "size of changes", axis 1 "databases", axis 2 everything else. */
const place = (t: string) =>
  new Float32Array(
    /pieces|150 lines/.test(t) ? [1, 0, 0] : /postgres|database/.test(t) ? [0, 1, 0] : [0, 0, 1],
  )
let embedded = 0
const model: Embedder = {
  note: t => {
    embedded++
    return [place(t)]
  },
  query: place,
}
const NOTES = {
  'pr-size.md': 'Keep a pull request under 150 lines.',
  'store.md': 'Kestrel keeps its state in postgres.',
  'coffee.md': 'Mara likes oat milk.',
  'MEMORY.md': '- [pieces](pr-size.md)',
}
const docs = (notes: Record<string, string>, tag = '') =>
  Object.entries(notes).map(([key, content]) => ({
    id: key,
    key,
    content,
    fingerprint: content + tag,
  }))
const index = () => {
  const x = new RecallIndex()
  x.sync(docs(NOTES))
  return x
}
const client = {
  async pull(namespace: string) {
    return { namespace, version: 1, entries: NOTES, updatedAt: {} }
  },
} as unknown as MemoryClient

describe('recall by meaning', () => {
  const asked = 'how should I split work into pieces'

  test('finds a note that shares no word with the question, marked as possible', () => {
    expect(RecallIndex.rank([index()], asked).results).toEqual([])
    const r = RecallIndex.rank([index()], asked, 5, model)
    expect(r.results[0]).toMatchObject({ key: 'pr-size.md', possible: true })
    expect(r.results.map(e => e.key)).not.toContain('MEMORY.md')
    expect(r.trimmedByLimit).toBe(0)
  })

  test('a strong keyword answer keeps its place and is not marked', () => {
    const r = RecallIndex.rank([index()], 'kestrel postgres state', 5, model)
    expect(r.results[0]?.key).toBe('store.md')
    expect(r.results[0]?.possible).toBeUndefined()
  })

  test('no model, or a query it cannot read, ranks exactly as before', () => {
    const mute: Embedder = { ...model, query: () => null }
    for (const q of [asked, 'kestrel state', 'oat', 'the of and']) {
      const before = JSON.stringify(RecallIndex.rank([index()], q))
      expect(JSON.stringify(RecallIndex.rank([index()], q, 5, null))).toBe(before)
      expect(JSON.stringify(RecallIndex.rank([index()], q, 5, mute))).toBe(before)
    }
  })

  test('a note is embedded once, and again only when it changes', () => {
    const x = index()
    embedded = 0
    RecallIndex.rank([x], asked, 5, model)
    RecallIndex.rank([x], asked, 5, model)
    expect(embedded).toBe(3)
    x.sync(docs({ ...NOTES, 'coffee.md': 'Now 150 lines too.' }))
    RecallIndex.rank([x], asked, 5, model)
    expect(embedded).toBe(4)
  })

  test('the tool never presents a nearest note as a relevant one', async () => {
    const tools = makeTools(client, 'user:me', model)
    const weak = (await tools.recall(asked)).text
    expect(weak).toStartWith('No strong match. 3 possible matches by meaning')
    expect(weak).toContain('### pr-size.md [possible match]')
    expect(weak).not.toContain('relevant memor')
    const strong = (await tools.recall('kestrel postgres state')).text
    expect(strong).toStartWith('1 relevant memory and 2 possible matches from user:me')
    expect(strong).toContain('### store.md\n')
    expect((await makeTools(client, 'user:me').recall(asked)).text).toContain('looks relevant')
  })

  test('is off unless the config or environment turns it on', () => {
    const home = { OPENRECALL_HOME: '/nonexistent-openrecall-home' }
    expect(resolveSettings(home).semantic).toBe(false)
    expect(resolveSettings({ ...home, OPENRECALL_SEMANTIC: 'on' }).semantic).toBe(true)
    expect(() => resolveSettings({ ...home, OPENRECALL_SEMANTIC: 'maybe' })).toThrow(
      'OPENRECALL_SEMANTIC',
    )
  })
})
