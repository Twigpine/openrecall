/** Compare the already-built package with the preceding shipped version and v0.3.0. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { validate } from './run.ts'

const pkg = '@twigpine/openrecall'
const anchor = '0.3.0'
const isStable = (v: string) => /^\d+\.\d+\.\d+$/.test(v)
function order(a: string, b: string) {
  const left = a.split('.').map(Number),
    right = b.split('.').map(Number)
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2]
}
export function references(version: string, shipped: string[]) {
  if (!isStable(version) || order(version, anchor) < 0)
    throw Error('Expected a stable release at or after v0.3.0')
  if (version === anchor && shipped.includes(anchor)) return [anchor]
  const previous = shipped
    .filter(v => isStable(v) && order(v, version) < 0)
    .sort(order)
    .at(-1)
  if (!previous || !shipped.includes(anchor)) throw Error('Missing shipped reference')
  return [...new Set([previous, anchor])]
}
function npm(args: string[]) {
  return JSON.parse(
    execFileSync('npm', [...args, '--registry=https://registry.npmjs.org', '--json'], {
      encoding: 'utf8',
    }),
  )
}

async function run(dir: string, commit: string) {
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const shipped: string[] = npm(['view', pkg, 'versions'])
  const previous = references(version, shipped)
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  if (sha !== commit) throw Error('Checkout differs from the requested candidate SHA')
  const scratch = mkdtempSync(join(tmpdir(), 'openrecall-artifacts-'))
  try {
    mkdirSync(dir)
    const [pack] = npm(['pack', '--ignore-scripts', '--pack-destination', scratch])
    const candidate = join(dir, 'candidate.tgz')
    copyFileSync(join(scratch, pack.filename), candidate)
    const reportDir = join(dir, 'reports')
    mkdirSync(reportDir)
    for (const ref of previous) {
      const name = `${pkg}@${ref}`
      const [baseline] = npm(['pack', name, '--ignore-scripts', '--pack-destination', scratch])
      const archive = join(scratch, baseline.filename)
      const integrity = `sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`
      if (integrity !== npm(['view', name, 'dist.integrity']))
        throw Error('Reference integrity mismatch')
      const refSha = execFileSync('git', ['rev-parse', '--verify', `refs/tags/v${ref}^{commit}`], {
        encoding: 'utf8',
      }).trim()
      const result = join(scratch, `vs-${ref}`)
      execFileSync(
        'bun',
        ['scripts/release-bench/run.ts', archive, refSha, candidate, sha, result],
        { stdio: 'inherit' },
      )
      const stem = `openrecall-v${version}-vs-v${ref}-scorecard-v1`
      for (const ext of ['json', 'md'])
        copyFileSync(join(result, `scorecard-v1.${ext}`), join(reportDir, `${stem}.${ext}`))
      if (process.env.GITHUB_STEP_SUMMARY)
        writeFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          readFileSync(join(result, 'scorecard-v1.md')),
          { flag: 'a' },
        )
    }
    writeFileSync(join(dir, 'comparisons.json'), JSON.stringify({ shipped }))
    check(dir, sha, version)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

export function check(dir: string, sha: string, version: string) {
  const { shipped } = JSON.parse(readFileSync(join(dir, 'comparisons.json'), 'utf8'))
  if (!Array.isArray(shipped) || !shipped.every(v => typeof v === 'string'))
    throw Error('Missing shipped release snapshot')
  const expected = references(version, shipped)
  for (const ref of expected) {
    if (typeof ref !== 'string' || !isStable(ref)) throw Error('Invalid reference version')
    const stem = join(dir, 'reports', `openrecall-v${version}-vs-v${ref}-scorecard-v1`)
    const report = JSON.parse(readFileSync(`${stem}.json`, 'utf8'))
    if (report.candidate.artifact.version !== version || report.reference.artifact.version !== ref)
      throw Error('Wrong versions for scorecard')
    const markdown = validate(`${stem}.json`, join(dir, 'candidate.tgz'), sha)
    if (readFileSync(`${stem}.md`, 'utf8') !== markdown)
      throw Error('Incompatible Markdown summary')
  }
}

/** The longest `published` runs, slow requests included. npm's scan has taken 5 to 15 minutes. */
export const PUBLISH_WAIT_MS = 30 * 60_000

/**
 * Wait until npm serves `version`, then require it to be the benchmarked
 * tarball. npm scans a new version for malware before serving it, so for
 * minutes after a successful publish the version is a 404. Only a visible
 * version with other bytes fails at once; everything else is worth another try.
 */
export async function published(
  archive: string,
  version: string,
  {
    get = (url: string, ms: number): Promise<Response> =>
      fetch(url, { signal: AbortSignal.timeout(ms) }),
    pause = (ms: number): Promise<unknown> => Bun.sleep(ms),
    now = () => performance.now(),
  } = {},
) {
  const expected = `sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`
  const url = `https://registry.npmjs.org/${pkg.replace('/', '%2f')}/${version}`
  const deadline = now() + PUBLISH_WAIT_MS
  let last = ''
  for (let left = PUBLISH_WAIT_MS; left > 0; left = deadline - now()) {
    const first = last === ''
    try {
      const res = await get(url, Math.min(15_000, left))
      if (res.ok) {
        const { dist } = (await res.json()) as { dist: { integrity: string } }
        if (dist.integrity === expected) return
        last = 'mismatch'
      } else last = `HTTP ${res.status}`
    } catch (err) {
      last = (err as Error).message
    }
    if (last === 'mismatch')
      throw Error(`npm serves a different tarball for ${version} than the one benchmarked`)
    if (first) console.log(`${version} is not on npm yet (${last}); waiting for npm's scan`)
    await pause(Math.max(0, Math.min(20_000, deadline - now())))
  }
  throw Error(
    `${version} is still not on npm (${last}). Once it is, re-run this job: a version already on npm is not published again.`,
  )
}

if (import.meta.main) {
  const [mode, dir, sha] = process.argv.slice(2)
  if (!dir || !['compare', 'check', 'published'].includes(mode) || (mode !== 'published' && !sha))
    throw Error('Usage: release.ts compare|check DIRECTORY CANDIDATE_SHA, or published DIRECTORY')
  const version = () => JSON.parse(readFileSync('package.json', 'utf8')).version
  if (mode === 'compare') await run(resolve(dir), sha)
  else if (mode === 'check') check(resolve(dir), sha, version())
  else await published(join(resolve(dir), 'candidate.tgz'), version())
}
