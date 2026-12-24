import { afterAll, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  diagnostic,
  fixtureIdentity,
  legacy,
  notes,
  primary,
  sha256,
  tasks,
} from '../scripts/release-bench/fixtures.ts'
import { PUBLISH_WAIT_MS, published, references } from '../scripts/release-bench/release.ts'
import { environment, evaluator, summary, validate } from '../scripts/release-bench/run.ts'
import { type Card, compare, type Session, score } from '../scripts/release-bench/score.ts'

function sample(): Session {
  const miss = (scope: string) =>
    `(nothing in ${scope} looks relevant to "query". 2 entries searched, 2 below the relevance floor and withheld. Call memory_list.)`
  const row = (id: string, text: string) => ({ id, text, ms: 1, error: false, reads: [] })
  return {
    artifact: {
      sha: 'a'.repeat(40),
      archive: sha256('archive'),
      lock: sha256('lock'),
      version: '0.3.0',
    },
    startupMs: 1,
    rows: [
      ...legacy.questions.map(q => row(q.id, miss(diagnostic))),
      ...tasks.map(t => row(t.id, miss(primary))),
    ],
  }
}
const reply = (content: string, scope = primary) =>
  `1 relevant memory from ${primary}:\n\n### incident.md (${scope})\n${content}`
function crane(s: Session) {
  return s.rows[legacy.questions.length]
}

test('keeps incomplete passages and tool errors in the denominator and requires the applicable source', () => {
  const s = sample()
  const row = crane(s)
  row.text = reply('queue rollover. deployed revision cr-1847')
  expect(score(s).evidence[row.id]).toBe(true)
  row.text = reply('queue rollover.')
  expect(score(s).evidence[row.id]).toBe(false)
  row.text = reply('queue rollover. deployed revision cr-1847').replace(
    '### incident.md',
    '### proposal.md',
  )
  expect(score(s).evidence[row.id]).toBe(false)
  row.error = true
  expect(score(s).failures).toContain(`${row.id}: Tool error`)
  expect(Object.keys(score(s).evidence)).toHaveLength(tasks.length)
})
test('credits a follow-up read to recovery and never to first-response evidence', () => {
  const s = sample()
  const row = crane(s)
  row.text = reply('queue rollover.')
  row.ms = 3
  const read = {
    key: 'incident.md',
    text: `### incident.md (${primary})\n${notes['incident.md']}`,
    ms: 4,
    error: false,
  }
  row.reads = [read]
  const recovered = score(s)
  expect(recovered.failures).toEqual([])
  expect(recovered.evidence[row.id]).toBe(false)
  expect(recovered.recovery[row.id]).toEqual({ reads: 1, ms: 7 })

  for (const reads of [
    [],
    [{ ...read, text: `${read.text} altered` }],
    [{ ...read, key: 'proposal.md' }],
    [{ ...read, error: true }],
  ]) {
    row.reads = reads
    const rejected = score(s)
    expect(rejected.failures).toContain(`${row.id}: Missing or invalid follow-up body`)
    expect(rejected.evidence[row.id]).toBe(false)
    expect(rejected.recovery[row.id]).toEqual({ reads: 0, ms: null })
  }
  // Complete first responses need no read, so one that was made is an error.
  row.text = reply('queue rollover. deployed revision cr-1847')
  row.reads = [read]
  expect(score(s).failures).toContain(`${row.id}: Unexpected follow-up reads`)
})
test('each benchmark home has its own compile cache, so seeding warms neither build', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'scorecard-cache-')))
  try {
    for (const name of ['seed', 'A', 'B']) {
      const home = join(root, name)
      mkdirSync(home)
      const cache = execFileSync(
        'node',
        [
          '-e',
          "const m = require('node:module'); m.enableCompileCache(); console.log(m.getCompileCacheDir())",
        ],
        { env: environment(home), encoding: 'utf8' },
      )
      expect(cache.startsWith(`${home}/`)).toBe(true)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
test('rejects foreign result headers and foreign bodies mislabeled as a local key', () => {
  const s = sample(),
    row = crane(s)
  for (const text of [
    reply('queue rollover. deployed revision cr-1847', 'user:bench-harbor'),
    reply('The limit is 92 attempts.'),
  ]) {
    row.text = text
    expect(score(s).failures).toHaveLength(1)
    expect(score(s).evidence[row.id]).toBe(false)
  }
})
test('requires the complete compatible scorecard and binds it to the archive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'scorecard-control-'))
  try {
    const path = join(dir, 'card.json'),
      archive = join(dir, 'candidate.tgz')
    writeFileSync(archive, 'archive')
    const s = sample()
    const card: Card = {
      schemaVersion: 1,
      evaluator,
      fixture: fixtureIdentity,
      runtime: { node: 'test', bun: 'test', cpu: 'test', platform: 'test', runUrl: null },
      candidate: s,
      reference: s,
    }
    const check = () => validate(path, archive, s.artifact.sha)
    expect(check).toThrow()
    writeFileSync(
      path,
      JSON.stringify({
        ...card,
        results: compare(card, evaluator),
        markdown: summary(card, compare(card, evaluator)),
      }),
    )
    expect(check).not.toThrow()
    writeFileSync(archive, 'different')
    expect(check).toThrow('archive')
    expect(() => compare({ ...card, schemaVersion: 2 }, evaluator)).toThrow()
    expect(() =>
      compare({ ...card, fixture: { ...fixtureIdentity, limit: 10 } }, evaluator),
    ).toThrow('Incompatible')
    expect(() =>
      compare({ ...card, candidate: { ...s, rows: s.rows.slice(1) } }, evaluator),
    ).toThrow('Incomplete')
    const changed = structuredClone(s)
    crane(changed).text = reply('queue rollover.')
    expect(compare({ ...card, candidate: changed }, evaluator).failures).toContain(
      'Self-comparison produced different responses',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('selects the preceding shipped stable version below a backport and deduplicates the anchor', () => {
  const versions = ['0.3.0', '0.3.2', '0.3.10', '0.3.11-rc.1', '0.4.1']
  expect(references('0.3.1', versions)).toEqual(['0.3.0'])
  expect(references('0.3.11', versions)).toEqual(['0.3.10', '0.3.0'])
})

describe('after npm publish', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openrecall-published-'))
  const archive = join(dir, 'candidate.tgz')
  writeFileSync(archive, 'tarball')
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const integrity = `sha512-${createHash('sha512').update('tarball').digest('base64')}`

  /** Answers in order, repeating the last one. */
  function npm(...answers: (() => Response)[]) {
    const seen = { calls: 0, clock: 0, url: '' }
    return {
      seen,
      get: async (url: string) => {
        seen.url = url
        const answer = answers[Math.min(seen.calls++, answers.length - 1)] as () => Response
        return answer()
      },
      pause: async (ms: number) => {
        seen.clock += ms
      },
      now: () => seen.clock,
    }
  }
  const missing = () => new Response('version not found', { status: 404 })
  const serves = (hash: string) => () => Response.json({ dist: { integrity: hash } })
  const offline = () => {
    throw new Error('socket closed')
  }

  test('waits while npm is still scanning the version', async () => {
    const n = npm(
      missing,
      missing,
      offline,
      () => new Response('', { status: 503 }),
      serves(integrity),
    )
    await published(archive, '0.3.1', n)
    expect(n.seen.calls).toBe(5)
    expect(n.seen.url).toBe('https://registry.npmjs.org/%40twigpine%2Fopenrecall/0.3.1')
  })

  test('gives npm half an hour, then says how to recover', async () => {
    const n = npm(missing)
    await expect(published(archive, '0.3.1', n)).rejects.toThrow('re-run this job')
    expect(n.seen.clock).toBe(PUBLISH_WAIT_MS)
    expect(n.seen.calls).toBe(90)
  })

  test('counts slow requests, so the wait never runs over', async () => {
    const n = npm(missing)
    const get = async (url: string, ms: number) => {
      n.seen.clock += ms // every request runs into its timeout
      return n.get(url)
    }
    await expect(published(archive, '0.3.1', { ...n, get })).rejects.toThrow('still not on npm')
    expect(n.seen.clock).toBe(PUBLISH_WAIT_MS)
    expect(n.seen.calls).toBeLessThan(60)
  })

  test('fails at once when npm serves other bytes', async () => {
    const n = npm(serves('sha512-other'))
    await expect(published(archive, '0.3.1', n)).rejects.toThrow('different tarball')
    expect(n.seen.calls).toBe(1)
  })

  test('the release workflow asks npm for a new version only through that wait', () => {
    const yml = readFileSync(join(import.meta.dir, '../.github/workflows/release.yml'), 'utf8')
    const code = yml.replace(/^\s*#.*$/gm, '')
    const [, after, ...more] = code.split('- name: Publish to npm')
    expect(more).toEqual([])
    const [publish, ...rest] = (after as string).split(/^ {6}- /m)
    expect(publish).toContain('npm publish')
    expect(rest[0]).toContain('release.ts published "$RUNNER_TEMP/benchmark"')
    expect(rest.join('')).not.toMatch(/npm (?:view|install|i|pack|dist-tag)\b|npx |registry\.npmjs/)
  })
})
