import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  prepareIssueBeads,
  pushIssueBeads,
  setBeadsCommandRunner,
  type CommandResult,
} from '../beads.ts'

const temps: string[] = []

function tempRepo(withBeads: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'dispatch-beads-'))
  temps.push(dir)
  if (withBeads) mkdirSync(join(dir, '.beads'))
  return dir
}

function ok(stdout = ''): CommandResult {
  return { status: 0, stdout, stderr: '' }
}

afterEach(() => {
  setBeadsCommandRunner(null)
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('dispatch beadsMode helper', () => {
  test('pulls, claims, primes, and pushes a bound issue run', () => {
    const cwd = tempRepo(true)
    const calls: string[] = []
    setBeadsCommandRunner((command, args) => {
      calls.push(`${command} ${args.join(' ')}`)
      if (command === 'git') return ok(`${cwd}\n`)
      if (command === 'beads-bridge' && args[0] === 'pull') return ok('Synced binding 1\n')
      if (command === 'bd' && args[0] === 'list') {
        return ok(JSON.stringify([{ id: 'bd-a3f8', external_ref: 'flightdeck:FLIGHTDECK:3' }]))
      }
      if (command === 'bd' && args[0] === 'update') return ok()
      if (command === 'bd' && args[0] === 'prime') return ok('prime text\n')
      if (command === 'beads-bridge' && args[0] === 'push') return ok()
      return { status: 1, stdout: '', stderr: `unexpected ${command}` }
    })

    const prepared = prepareIssueBeads({
      cwd,
      issueId: 3,
      issueIdentifier: 'FLIGHTDECK-3',
      prompt: 'Do the work',
      systemPrompt: 'System',
      actor: 'grok',
    })
    expect(prepared?.beadId).toBe('bd-a3f8')
    expect(prepared?.prompt).toBe('Work on bead bd-a3f8.\n\nDo the work')
    expect(prepared?.systemPrompt).toContain('prime text')
    pushIssueBeads(prepared!.cwd)
    expect(calls).toEqual([
      'git rev-parse --show-toplevel',
      `beads-bridge pull --repo ${cwd}`,
      'bd list --json --all',
      'bd update bd-a3f8 --claim',
      'bd prime',
      `beads-bridge push --repo ${cwd}`,
    ])
  })

  test('skips chat-shaped work with no issue id and unbound checkouts', () => {
    const cwd = tempRepo(true)
    setBeadsCommandRunner((command) => {
      if (command === 'git') return ok(`${cwd}\n`)
      return { status: 1, stdout: '', stderr: 'This repository is not bound. Run beads-bridge init first.' }
    })
    expect(
      prepareIssueBeads({
        cwd,
        issueId: null,
        issueIdentifier: null,
        prompt: 'chat',
        systemPrompt: '',
        actor: 'grok',
      }),
    ).toBeNull()
    expect(
      prepareIssueBeads({
        cwd,
        issueId: 3,
        issueIdentifier: 'FLIGHTDECK-3',
        prompt: 'Do the work',
        systemPrompt: '',
        actor: 'grok',
      }),
    ).toBeNull()
  })
})
