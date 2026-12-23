/**
 * The pilot's three entry points, run against stand-ins for the packaged CLI
 * and the agent hosts. Nothing here reaches a real host or a real store.
 */
import { afterEach, expect, test } from 'bun:test'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Host, models } from '../scripts/handoff-pilot/hosts.ts'
import {
  arms,
  digest,
  promptFor,
  protocol,
  type Snapshot,
} from '../scripts/handoff-pilot/protocol.ts'
import { report } from '../scripts/handoff-pilot/report.ts'
import { corpus, namespace, scenarios } from '../scripts/handoff-pilot/scenarios.ts'

const temps: string[] = []
function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'handoff-test-'))
  temps.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
function script(name: string, args: string[], env: Record<string, string> = {}) {
  const path = fileURLToPath(new URL(`../scripts/handoff-pilot/${name}`, import.meta.url))
  return spawnSync(process.execPath, [path, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  })
}

/**
 * Stands in for dist/openrecall.js. `push` copies the notes into its home;
 * `mcp` answers every recall with what its process can see, then writes to its
 * store so that a store shared between builds would show up in the next one.
 */
const FAKE_CLI = `
import { cpSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
const home = process.env.OPENRECALL_HOME
const data = join(home, 'data')
if (process.argv[2] === 'push') {
  cpSync(process.argv[3], data, { recursive: true })
} else {
  const files = readdirSync(data, { recursive: true }).map(String).sort()
  const seen = { build: BUILD, home, userHome: process.env.HOME, secret: process.env.PILOT_TEST_SECRET ?? null, url: process.env.OPENRECALL_URL, files }
  writeFileSync(join(data, 'written-by-' + BUILD), '')
  createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line)
    if (id === undefined) return
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } }
      : { content: [{ type: 'text', text: JSON.stringify({ ...seen, args: params.arguments }) }] }
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
}
`
function archive(dir: string, build: string, name = '@twigpine/openrecall') {
  const root = join(dir, build)
  mkdirSync(join(root, 'package/dist'), { recursive: true })
  writeFileSync(join(root, 'package/package.json'), JSON.stringify({ name, type: 'module' }))
  writeFileSync(
    join(root, 'package/dist/openrecall.js'),
    `const BUILD = ${JSON.stringify(build)}\n${FAKE_CLI}`,
  )
  const path = join(dir, `${build}.tgz`)
  execFileSync('tar', ['-czf', path, '-C', root, 'package'])
  return path
}

test('capture gives each build its own copy of one store, away from the real home', () => {
  const dir = temp()
  const reference = archive(dir, 'reference')
  const candidate = archive(dir, 'candidate')
  const out = join(dir, 'snapshot.json')
  const env = { PILOT_TEST_SECRET: 'must not reach a build' }
  const done = script('capture.ts', [reference, candidate, out], env)
  expect(done.stderr).toBe('')
  expect(done.status).toBe(0)

  const snap: Snapshot = read(out)
  expect(snap.artifacts).toEqual({
    reference: digest(readFileSync(reference)),
    candidate: digest(readFileSync(candidate)),
  })
  const [a, b] = arms.map(arm => snap.responses[arm].map(row => JSON.parse(row.text)))
  for (const [i, s] of scenarios.entries()) {
    expect([a[i].build, b[i].build]).toEqual(['reference', 'candidate'])
    expect(a[i].args).toEqual({ query: s.question, namespaces: [namespace], limit: 5 })
    expect(b[i].args).toEqual(a[i].args)
  }
  expect(a[0].home).not.toBe(b[0].home)
  for (const seen of [a[0], b[0]]) {
    expect(seen.userHome).toBe(seen.home)
    expect(seen.home).not.toBe(homedir())
    expect(seen.url).toBe('local')
    expect(seen.secret).toBeNull()
    expect(existsSync(seen.home)).toBe(false)
  }
  // The reference build wrote to its store before the candidate started.
  expect(b[0].files).toEqual(a[0].files)
  expect(a[0].files).toEqual(expect.arrayContaining(Object.keys(corpus)))
  expect(a[0].files.some((f: string) => f.startsWith('written-by-'))).toBe(false)

  // A finished snapshot is never replaced.
  const before = readFileSync(out, 'utf8')
  expect(script('capture.ts', [reference, candidate, out], env).status).not.toBe(0)
  expect(readFileSync(out, 'utf8')).toBe(before)
}, 60_000)

test('capture refuses an archive of another package', () => {
  const dir = temp()
  const out = join(dir, 'snapshot.json')
  const done = script('capture.ts', [
    archive(dir, 'reference', 'something-else'),
    archive(dir, 'candidate'),
    out,
  ])
  expect(done.status).not.toBe(0)
  expect(done.stderr).toContain('Unexpected product archive')
  expect(existsSync(out)).toBe(false)
})

const empty = `(nothing in ${namespace} looks relevant to "query".)`
function snapshot(dir: string) {
  const rows = () => scenarios.map(s => ({ id: s.id, text: empty, ms: 1, error: false }))
  const snap: Snapshot = {
    protocol,
    artifacts: { reference: 'a'.repeat(64), candidate: 'b'.repeat(64) },
    responses: { reference: rows(), candidate: rows() },
  }
  const path = join(dir, 'snapshot.json')
  writeFileSync(path, JSON.stringify(snap))
  return { path, snap, hash: digest(readFileSync(path)) }
}

/** A `claude` on PATH that logs each paid call, and in `die` mode kills its caller. */
function fakeHost(dir: string) {
  const bin = join(dir, 'bin')
  const calls = join(dir, 'calls.log')
  mkdirSync(bin)
  writeFileSync(calls, '')
  writeFileSync(
    join(bin, 'claude'),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "fake 1.0"; exit 0; fi
cat > /dev/null
echo call >> "$FAKE_CALLS"
if [ "$FAKE_MODE" = "die" ]; then kill -9 $PPID; exit 1; fi
printf '%s' '{"is_error":false,"subtype":"success","result":"{\\"facts\\":[]}","usage":{},"modelUsage":{"fake":{}}}'
`,
    { mode: 0o755 },
  )
  return {
    count: () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).length,
    run: (snap: string, out: string, limit: number, mode = 'answer') =>
      script('hosts.ts', [snap, out, 'claude', String(limit)], {
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        FAKE_CALLS: calls,
        FAKE_MODE: mode,
      }),
  }
}

test('a completed host call is kept across restarts and only new pairs are invoked', () => {
  const dir = temp()
  const { path } = snapshot(dir)
  const out = join(dir, 'sessions')
  const host = fakeHost(dir)
  expect(host.run(path, out, 1).status).toBe(0)
  expect(host.count()).toBe(1)
  const first = readdirSync(join(out, 'claude')).filter(f => f !== 'manifest.json')
  expect(first).toHaveLength(1)
  const kept = readFileSync(join(out, 'claude', first[0]), 'utf8')
  expect(JSON.parse(kept)).toMatchObject({ failure: null, reply: { answer: '{"facts":[]}' } })

  expect(host.run(path, out, 1).status).toBe(0)
  expect(host.count()).toBe(1)
  expect(host.run(path, out, 2).status).toBe(0)
  expect(host.count()).toBe(2)
  expect(readFileSync(join(out, 'claude', first[0]), 'utf8')).toBe(kept)

  // Results from another snapshot cannot join this directory.
  writeFileSync(path, `${readFileSync(path, 'utf8')}\n`)
  const mixed = host.run(path, out, 3)
  expect(mixed.status).not.toBe(0)
  expect(mixed.stderr).toContain('Cannot mix runs')
  expect(host.count()).toBe(2)
})

test('an interrupted host call is never repeated by a restart', () => {
  const dir = temp()
  const { path } = snapshot(dir)
  const out = join(dir, 'sessions')
  const host = fakeHost(dir)
  expect(host.run(path, out, 1, 'die').signal).toBe('SIGKILL')
  expect(host.count()).toBe(1)
  const files = () => readdirSync(join(out, 'claude')).sort()
  const left = files()
  expect(left.filter(f => f.endsWith('.started'))).toHaveLength(1)

  const again = host.run(path, out, 1)
  expect(again.status).not.toBe(0)
  expect(again.stderr).toContain('EEXIST')
  expect(host.count()).toBe(1)
  expect(files()).toEqual(left)
})

function sessions(dir: string, snap: Snapshot, hash: string) {
  const root = join(dir, 'sessions')
  for (const host of ['codex', 'claude'] as Host[]) {
    mkdirSync(join(root, host), { recursive: true })
    const base = { protocol, snapshot: hash, host, model: models[host] }
    writeFileSync(
      join(root, host, 'manifest.json'),
      JSON.stringify({ ...base, version: 'fake 1.0' }),
    )
    for (const arm of arms)
      for (const [i, s] of scenarios.entries())
        writeFileSync(
          join(root, host, `${s.id}-${arm}.json`),
          JSON.stringify({
            ...base,
            id: s.id,
            arm,
            promptHash: digest(promptFor(s, snap.responses[arm][i])),
            failure: null,
            reply: { answer: '{"facts":[]}' },
          }),
        )
  }
  return root
}

test('the report covers a complete run and rejects missing or mismatched inputs', () => {
  const dir = temp()
  const { path, snap, hash } = snapshot(dir)
  const root = sessions(dir, snap, hash)
  const written = () => ['results.json', 'results.md'].filter(f => existsSync(join(dir, f)))
  const observation = join(root, 'claude', `${scenarios[3].id}-candidate.json`)
  const manifest = join(root, 'codex', 'manifest.json')

  /** Break one input, expect the refusal, and put the input back. */
  const rejects = (file: string, change: Record<string, unknown> | null, message: string) => {
    const original = readFileSync(file, 'utf8')
    if (change) writeFileSync(file, JSON.stringify({ ...JSON.parse(original), ...change }))
    else rmSync(file)
    expect(() => report(path, root, dir)).toThrow(message)
    expect(written()).toEqual([])
    writeFileSync(file, original)
  }
  rejects(observation, null, 'Missing host observation')
  rejects(observation, { promptHash: digest('another prompt') }, 'Host observation mismatch')
  rejects(observation, { arm: 'reference' }, 'Host observation mismatch')
  rejects(observation, { snapshot: digest('another snapshot') }, 'Host observation mismatch')
  rejects(manifest, { snapshot: digest('another snapshot') }, 'Incompatible host manifest')
  rejects(manifest, { model: 'another-model' }, 'Incompatible host manifest')
  rejects(path, { protocol: digest('another protocol') }, 'Incompatible protocol')
  rejects(
    path,
    { responses: { ...snap.responses, candidate: snap.responses.candidate.slice(1) } },
    'Incomplete capture',
  )

  report(path, root, dir)
  expect(written()).toEqual(['results.json', 'results.md'])
  const unanswerable = scenarios.filter(s => !s.facts.length).length
  for (const host of ['codex', 'claude'])
    expect(read(join(dir, 'results.json')).hosts[host]).toMatchObject({
      reference: { success: unanswerable, errors: 0 },
      candidate: { success: unanswerable, errors: 0 },
      paired: { wins: 0, losses: 0, ties: scenarios.length },
    })
})
