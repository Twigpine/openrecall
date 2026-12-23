import { sha256Hex } from '../hash.ts'
import { validateNamespace } from '../namespace.ts'

export function projectId(value: string): string {
  const id = value
    .trim()
    .toLowerCase()
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  if (
    !/^[a-z0-9][a-z0-9._/-]{0,127}$/.test(id) ||
    id.includes('..') ||
    id.includes('//') ||
    id.endsWith('/')
  )
    throw new Error(
      'use a stable project ID such as github.com/owner/repo; ' +
        'IDs are case-insensitive and must not contain credentials or local paths',
    )
  return id
}

export function projectNamespace(sharedNamespace: string, id: string): string {
  return validateNamespace(
    `${validateNamespace(sharedNamespace)}/projects/${sha256Hex(projectId(id))}`,
  )
}

export function projectCatalog(shared: string): string {
  return validateNamespace(`${validateNamespace(shared)}/projects`)
}

export function projectKey(id: string): string {
  return `${sha256Hex(id)}.json`
}

/** Verify the encrypted record belongs to this directory and entry key before using it. */
export function readProjectRecord(shared: string, key: string, content: string) {
  try {
    const record: unknown = JSON.parse(content)
    if (!record || typeof record !== 'object') throw new Error()
    const { version, id, namespace } = record as Record<string, unknown>
    if (
      version === 1 &&
      typeof id === 'string' &&
      id === projectId(id) &&
      key === projectKey(id) &&
      typeof namespace === 'string' &&
      namespace === projectNamespace(shared, id)
    )
      return { id, namespace }
  } catch {
    // Malformed JSON and invalid IDs both make this record unusable.
  }
  throw new Error('invalid project directory entry')
}
