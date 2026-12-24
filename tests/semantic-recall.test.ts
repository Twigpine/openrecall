/**
 * Recall with a meaning model beside the keyword ranking. The model here is a
 * stub that places texts by topic, so each case states its own geometry.
 */

import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveSettings, writeConfigFile } from '../src/cli/settings.ts'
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

  test('a clear keyword winner is never pushed out by notes that only seem close', () => {
    const x = new RecallIndex()
    const near = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [
        `near${i}.md`,
        `Release ${i}: changes under 150 lines.`,
      ]),
    )
    // One rare word out of several: below the usual floor, let through by its lead.
    const long = `${'Notes about many other things here. '.repeat(40)}zephyr`
    x.sync(docs({ ...near, 'winner.md': long }))
    const q = 'zephyr pieces alpha'
    const alone = RecallIndex.rank([x], q)
    expect(alone.results.map(e => e.key)).toEqual(['winner.md'])
    expect(alone.results[0]?.norm).toBeLessThan(0.1)
    const r = RecallIndex.rank([x], q, 5, model)
    expect(r.results.map(e => e.key)).toContain('winner.md')
    expect(r.results.find(e => e.key === 'winner.md')?.possible).toBeUndefined()
  })

  test('the best keyword answer survives any limit, and the lead says so', async () => {
    const x = new RecallIndex()
    const near = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [
        `near${i}.md`,
        `Changes ${i}: under 150 lines. zephyr`,
      ]),
    )
    const entries = { ...near, 'answer.md': 'zephyr kestrel quartz' }
    x.sync(docs(entries))
    const q = 'zephyr kestrel quartz pieces'
    expect(RecallIndex.rank([x], q).results[0]?.key).toBe('answer.md')
    for (const limit of [1, 2, 5, 20]) {
      const r = RecallIndex.rank([x], q, limit, model)
      expect(r.results.length).toBeLessThanOrEqual(limit)
      const at = r.results.findIndex(e => e.key === 'answer.md')
      expect(at).toBeGreaterThanOrEqual(0)
      expect(r.results[at]?.possible).toBeUndefined()
    }
    const c = {
      async pull(namespace: string) {
        return { namespace, version: 1, entries, updatedAt: {} }
      },
    } as unknown as MemoryClient
    const { text } = await makeTools(c, 'user:me', model).recall(q, undefined, 1)
    expect(text).toStartWith('1 relevant memory')
    expect(text).toContain('### answer.md')
  })

  test('long names and bodies above the best keyword answer leave room for it', async () => {
    const name = (s: string) => `${s}-${'n'.repeat(240 - s.length)}.md`
    const pad = 'Changes are kept under 150 lines so reviews stay short. '.repeat(20)
    const entries = {
      ...Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [name(`near${i}`), `${pad}zephyr ${i}`]),
      ),
      [name('answer')]: `zephyr kestrel quartz: THE-ANSWER. ${'Mara likes oat milk. '.repeat(40)}`,
    }
    const c = {
      async pull(namespace: string) {
        return { namespace, version: 1, entries, updatedAt: {} }
      },
    } as unknown as MemoryClient
    for (const limit of [1, 5, 8, 20]) {
      const { text } = await makeTools(c, 'user:me', model).recall(
        'zephyr kestrel quartz pieces',
        undefined,
        limit,
      )
      expect(text).toContain('THE-ANSWER')
      expect(text.length).toBeLessThanOrEqual(4000)
    }
  })

  test('the current note leads its outdated copy, by words and by meaning, at any limit', async () => {
    const entries = {
      'feedback/pr-size.md': 'Keep changes under 150 lines.',
      'feedback/pr-size-2026-08.md':
        'Keep changes under 300 lines. The old limit split work badly.',
    }
    const updatedAt = {
      'feedback/pr-size.md': '2026-02-01T00:00:00Z',
      'feedback/pr-size-2026-08.md': '2026-08-09T00:00:00Z',
    }
    const c = {
      async pull(namespace: string) {
        return { namespace, version: 1, entries, updatedAt }
      },
    } as unknown as MemoryClient
    for (const [q, m] of [
      ['changes under lines', null],
      ['changes under lines', model],
      [asked, model],
    ] as const) {
      const all = (await makeTools(c, 'user:me', m).recall(q)).text
      expect(all.indexOf('under 300')).toBeGreaterThan(0)
      expect(all.indexOf('under 150')).toBeGreaterThan(all.indexOf('under 300'))
      const one = (await makeTools(c, 'user:me', m).recall(q, undefined, 1)).text
      expect(one).toContain('under 300')
    }
  })

  test('shows the paragraph that is close, and the close part of a long one', async () => {
    const recall = async (body: string) => {
      const one = {
        async pull(namespace: string) {
          return { namespace, version: 1, entries: { 'n.md': body }, updatedAt: {} }
        },
      } as unknown as MemoryClient
      return (await makeTools(one, 'user:me', model).recall(asked)).text
    }
    const short = await recall('Mara likes oat milk.\n\nKeep reviews under 150 lines.')
    expect(short).toContain('Keep reviews under 150 lines.')
    expect(short).not.toContain('oat milk')
    const long = await recall(`${'Mara likes oat milk. '.repeat(60)}Keep reviews under 150 lines.`)
    expect(long).toContain('Keep reviews under 150 lines.')
    expect(long).toContain('region only')
  })

  test('a possible match left out for space is not reported as relevant', async () => {
    const pad = 'Mara likes oat milk and long walks. '.repeat(30)
    const many = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i}.md`, `${pad}${i}`]))
    const recall = async (entries: Record<string, string>, q: string) => {
      const c = {
        async pull(namespace: string) {
          return { namespace, version: 1, entries, updatedAt: {} }
        },
      } as unknown as MemoryClient
      return (await makeTools(c, 'user:me', model).recall(q, undefined, 20)).text
    }
    const only = await recall(many(15), asked)
    expect(only).toMatch(/\(\d+ possible matches not shown: the recall size cap was reached\./)
    expect(only).not.toContain('relevant entr')
    const mixed = await recall(
      { ...many(15), 'store.md': NOTES['store.md'] },
      'kestrel postgres state',
    )
    expect(mixed).toStartWith('1 relevant memory and ')
    expect(mixed).toMatch(/\(\d+ possible matches not shown/)
    expect(mixed).not.toContain('relevant entr')
    for (const text of [only, mixed]) expect(text.length).toBeLessThanOrEqual(4000)
  })

  test('is off unless the config or environment turns it on', () => {
    const home = { OPENRECALL_HOME: '/nonexistent-openrecall-home' }
    expect(resolveSettings(home).semantic).toBe(false)
    expect(resolveSettings({ ...home, OPENRECALL_SEMANTIC: 'on' }).semantic).toBe(true)
    const saved = mkdtempSync(join(tmpdir(), 'openrecall-semantic-'))
    try {
      writeConfigFile(saved, { semantic: true })
      expect(resolveSettings({ OPENRECALL_HOME: saved }).semantic).toBe(true)
      expect(resolveSettings({ OPENRECALL_HOME: saved, OPENRECALL_SEMANTIC: 'off' }).semantic).toBe(
        false,
      )
    } finally {
      rmSync(saved, { recursive: true, force: true })
    }
    expect(() => resolveSettings({ ...home, OPENRECALL_SEMANTIC: 'maybe' })).toThrow(
      'OPENRECALL_SEMANTIC',
    )
  })
})
