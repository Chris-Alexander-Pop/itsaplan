import { describe, expect, test } from 'bun:test'
import {
  canonicalRemote,
  matchCheckout,
  parseProjects,
  projectKeyFromIssue,
  type Checkout,
} from '../repos.ts'

const home = '/home/chris' // gitleaks:allow
const roots = ['/home/chris/Engineering'] // gitleaks:allow

function checkout(path: string, remotes: string[]): Checkout {
  return { path, name: path.slice(path.lastIndexOf('/') + 1), remotes }
}

describe('canonicalRemote', () => {
  test('treats ssh, https, and a port as the same repository', () => {
    expect(canonicalRemote('git@github.com:Chris-Alexander-Pop/itsaplan.git')).toBe(
      'github.com/chris-alexander-pop/itsaplan',
    )
    expect(canonicalRemote('https://github.com/Chris-Alexander-Pop/itsaplan')).toBe(
      'github.com/chris-alexander-pop/itsaplan',
    )
    expect(canonicalRemote('ssh://git@100.85.88.36:2222/chris-alexander-pop/itsaplan.git')).toBe( // gitleaks:allow
      '100.85.88.36/chris-alexander-pop/itsaplan', // gitleaks:allow
    )
    expect(canonicalRemote('https://100.85.88.36:8444/chris-alexander-pop/itsaplan')).toBe( // gitleaks:allow
      '100.85.88.36/chris-alexander-pop/itsaplan', // gitleaks:allow
    )
  })
})

describe('parseProjects', () => {
  test('reads the single project a run names', () => {
    const prompt = [
      '## Where you work',
      'You work in the project "Flightdeck", key PLAN. Your tools act in this project.',
      '',
    ].join('\n')
    expect(parseProjects(prompt)).toEqual([{ name: "Flightdeck", key: 'PLAN' }])
  })

  test('reads every project a chat names', () => {
    const prompt = ['- "Marketing", key MKT', '- "Support", key SUP'].join('\n')
    expect(parseProjects(prompt)).toEqual([
      { name: 'Marketing', key: 'MKT' },
      { name: 'Support', key: 'SUP' },
    ])
  })
})

describe('projectKeyFromIssue', () => {
  test('keeps a hyphenated key', () => {
    expect(projectKeyFromIssue('MKT-12')).toBe('MKT')
    expect(projectKeyFromIssue('SOME-KEY-3')).toBe('SOME-KEY')
    expect(projectKeyFromIssue(null)).toBeNull()
  })
})

describe('matchCheckout', () => {
  const checkouts = [
    checkout('/home/chris/Engineering/other', ['forgejo.example/chris/flightdeck']), // gitleaks:allow
    checkout('/home/chris/Engineering/flightdeck', [ // gitleaks:allow
      'github.com/chris-alexander-pop/itsaplan',
    ]),
    checkout('/home/chris/Engineering/beads', ['github.com/chris-alexander-pop/beads']), // gitleaks:allow
    checkout('/home/chris/Engineering/tmp/flightdeck', []), // gitleaks:allow
  ]

  test('uses the checkout whose remote is the connected repository', () => {
    const match = matchCheckout({
      key: 'PLAN',
      name: "Flightdeck",
      repos: [
        {
          fullName: 'Chris-Alexander-Pop/itsaplan',
          webUrl: 'https://github.com/Chris-Alexander-Pop/itsaplan',
        },
      ],
      checkouts,
      overrides: {},
      home,
      roots,
    })
    expect(match).toEqual({ ok: true, path: '/home/chris/Engineering/flightdeck' }) // gitleaks:allow
  })

  test('does not substitute a similar folder when the connected remote is missing', () => {
    const match = matchCheckout({
      key: 'PLAN',
      name: "Flightdeck",
      repos: [{ fullName: 'croffasia/itsaplan', webUrl: 'https://github.com/croffasia/itsaplan' }],
      checkouts,
      overrides: {},
      home,
      roots,
    })
    expect(match.ok).toBe(false)
  })

  test('matches a folder name when the project has no repository yet', () => {
    const match = matchCheckout({
      key: 'BEADS',
      name: 'Beads',
      repos: [],
      checkouts,
      overrides: {},
      home,
      roots,
    })
    expect(match).toEqual({ ok: true, path: '/home/chris/Engineering/beads' }) // gitleaks:allow
  })

  test('an override wins', () => {
    const match = matchCheckout({
      key: 'PLAN',
      repos: [],
      checkouts,
      overrides: { plan: '~/Engineering/flightdeck' },
      home,
      roots,
    })
    expect(match).toEqual({ ok: true, path: '/home/chris/Engineering/flightdeck' }) // gitleaks:allow
  })

  test('asks for an override when two folders share the name', () => {
    const match = matchCheckout({
      key: 'FLIGHTDECK',
      name: 'flightdeck',
      repos: [],
      checkouts,
      overrides: {},
      home,
      roots,
    })
    expect(match.ok).toBe(false)
    if (!match.ok) expect(match.error).toContain('more than one folder')
  })
})
