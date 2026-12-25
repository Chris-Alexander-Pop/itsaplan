import { execFile } from 'node:child_process'
import { access, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const SKIP = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  'coverage',
  'vendor',
  'third_party',
  '.venv',
  'venv',
  '__pycache__',
  '.cache',
  '.turbo',
  'wine-quarantine',
])

export interface Checkout {
  path: string
  name: string
  remotes: string[]
}

export interface ConnectedRepo {
  fullName: string
  webUrl: string
}

export interface ProjectRef {
  key: string
  name: string
}

export type Match =
  | { ok: true; path: string }
  | { ok: false; error: string }

// git@host:owner/repo and https://host/owner/repo become host/owner/repo.
// The port is dropped so a Tailscale HTTPS remote matches an SSH remote on the same host.
export function canonicalRemote(input: string): string | null {
  let url = input.trim()
  if (!url) return null
  url = url.replace(/\.git$/i, '').replace(/\/+$/, '')
  if (!url.includes('://')) {
    const scp = url.match(/^[^@\s]+@([^:\s]+):(.+)$/)
    if (scp?.[1] && scp[2]) return `${scp[1].toLowerCase()}/${scp[2].toLowerCase()}`
  }
  const web = url.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/\s]+@)?([^/:\s]+)(?::\d+)?\/(.+)$/i)
  if (web?.[1] && web[2]) return `${web[1].toLowerCase()}/${web[2].toLowerCase()}`
  return null
}

export function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function compact(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '')
}

// The run's system prompt names the project. A chat across several projects names each one.
export function parseProjects(systemPrompt: string): ProjectRef[] {
  const one = systemPrompt.match(/You work in the project "([^"]+)", key ([^.]+)\./)
  if (one?.[1] && one[2]) return [{ name: one[1], key: one[2].trim() }]
  const found: ProjectRef[] = []
  for (const match of systemPrompt.matchAll(/- "([^"]+)", key (\S+)/g)) {
    if (match[1] && match[2]) found.push({ name: match[1], key: match[2].trim() })
  }
  return found
}

// MKT-12 and SOME-KEY-3 both end in the issue number. The rest is the project key.
export function projectKeyFromIssue(identifier: string | null | undefined): string | null {
  if (!identifier) return null
  const match = identifier.match(/^(.*)-\d+$/)
  const key = match?.[1]?.trim()
  return key || null
}

export function expandHome(path: string, home: string): string {
  if (path === '~') return home
  if (path.startsWith('~/')) return join(home, path.slice(2))
  return path
}

function repoLeaf(fullName: string): string {
  const slash = fullName.lastIndexOf('/')
  return (slash === -1 ? fullName : fullName.slice(slash + 1)).toLowerCase()
}

function nameKeys(key: string, name?: string): Set<string> {
  const keys = new Set<string>()
  const add = (value: string | undefined) => {
    if (!value) return
    keys.add(value.toLowerCase())
    const asSlug = slug(value)
    const asCompact = compact(value)
    if (asSlug) keys.add(asSlug)
    if (asCompact) keys.add(asCompact)
  }
  add(key)
  add(name)
  return keys
}

function namedLike(checkout: Checkout, names: Set<string>): boolean {
  const base = checkout.name.toLowerCase()
  return names.has(base) || names.has(slug(base)) || names.has(compact(base))
}

function listPaths(checkouts: Checkout[]): string {
  return checkouts
    .slice(0, 8)
    .map((checkout) => `- ${checkout.path}`)
    .join('\n')
}

// Prefer an explicit path, then a connected repo's remote, then a folder named like the
// project. A connected repo that is not cloned here is not replaced with a similar folder.
export function matchCheckout(opts: {
  key: string
  name?: string
  repos: ConnectedRepo[]
  checkouts: Checkout[]
  overrides: Record<string, string>
  home: string
  roots: string[]
}): Match {
  const overrideKey = Object.keys(opts.overrides).find(
    (key) => key.toLowerCase() === opts.key.toLowerCase(),
  )
  if (overrideKey) {
    const path = expandHome(opts.overrides[overrideKey] ?? '', opts.home)
    return { ok: true, path }
  }

  const scored = opts.checkouts
    .map((checkout) => ({ checkout, score: remoteScore(checkout, opts.repos) }))
    .filter((row) => row.score >= 5)
    .sort((a, b) => b.score - a.score || a.checkout.path.length - b.checkout.path.length)

  if (opts.repos.length > 0) {
    if (scored.length === 0) {
      const names = opts.repos.map((repo) => repo.fullName).join(', ')
      return {
        ok: false,
        error:
          `Project ${opts.key} is connected to ${names}, and none of those remotes is a checkout under ${opts.roots.join(', ')}.\n` +
          `Clone it there, or set "projects": { "${opts.key}": "/path/to/checkout" } in ~/.config/flightdeck/dispatch.json`,
      }
    }
    const best = scored[0]?.score ?? 0
    let winners = scored.filter((row) => row.score === best).map((row) => row.checkout)
    const leaves = new Set(opts.repos.map((repo) => repoLeaf(repo.fullName)))
    const byLeaf = winners.filter((checkout) => leaves.has(checkout.name.toLowerCase()))
    if (byLeaf.length === 1) winners = byLeaf
    if (winners.length === 1) return { ok: true, path: winners[0]!.path }
    return {
      ok: false,
      error:
        `Project ${opts.key} matches more than one checkout:\n${listPaths(winners)}\n` +
        `Set "projects": { "${opts.key}": "/the/checkout/to/use" } in ~/.config/flightdeck/dispatch.json`,
    }
  }

  const names = nameKeys(opts.key, opts.name)
  const named = opts.checkouts.filter((checkout) => namedLike(checkout, names))
  if (named.length === 1) return { ok: true, path: named[0]!.path }
  if (named.length > 1) {
    return {
      ok: false,
      error:
        `Project ${opts.key} matches more than one folder:\n${listPaths(named)}\n` +
        `Set "projects": { "${opts.key}": "/the/checkout/to/use" } in ~/.config/flightdeck/dispatch.json`,
    }
  }
  return {
    ok: false,
    error:
      `No checkout on this machine for project ${opts.key}${opts.name ? ` (${opts.name})` : ''}.\n` +
      `Looked through ${opts.roots.join(', ')}.\n` +
      `Connect the repository in the project's git settings, or set "projects": { "${opts.key}": "/path/to/checkout" } in ~/.config/flightdeck/dispatch.json`,
  }
}

function remoteScore(checkout: Checkout, repos: ConnectedRepo[]): number {
  let best = 0
  for (const repo of repos) {
    const web = canonicalRemote(repo.webUrl)
    const fullName = repo.fullName.trim().toLowerCase()
    for (const remote of checkout.remotes) {
      if (web && remote === web) best = Math.max(best, 10)
      else if (fullName && (remote === fullName || remote.endsWith(`/${fullName}`)))
        best = Math.max(best, 5)
    }
  }
  return best
}

export async function indexCheckouts(roots: string[], maxDepth = 5): Promise<Checkout[]> {
  const found: Checkout[] = []
  for (const root of roots) {
    try {
      await access(root)
    } catch {
      continue
    }
    await walk(root, 0, maxDepth, found)
  }
  return found
}

async function walk(dir: string, depth: number, maxDepth: number, out: Checkout[]): Promise<void> {
  if (dir.includes('wine-quarantine')) return
  let git = false
  try {
    await access(join(dir, '.git'))
    git = true
  } catch {
    git = false
  }
  if (git) out.push({ path: dir, name: basename(dir), remotes: await remotesOf(dir) })
  if (depth >= maxDepth) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue
    await walk(join(dir, entry.name), depth + 1, maxDepth, out)
  }
}

async function remotesOf(dir: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', dir, 'remote', '-v'], {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      encoding: 'utf8',
    })
    const found = new Set<string>()
    for (const line of stdout.split('\n')) {
      const url = line.trim().split(/\s+/)[1]
      if (!url) continue
      const canon = canonicalRemote(url)
      if (canon) found.add(canon)
    }
    return [...found]
  } catch {
    return []
  }
}
