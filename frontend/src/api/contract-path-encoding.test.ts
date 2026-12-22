import { describe, expect, it } from 'vitest'
import * as contracts from '@shared/api-contracts'
import { pathSegment, type ApiContractEndpoint } from '@shared/api-contracts'

const hostile = '../a#b'
// Every parameter a contract reads is hostile, whatever its declared type: routes can feed strings in
// (a one-item array stringifies to the same text and also satisfies query builders)
const value = Object.assign([hostile], { trim: () => hostile })
const params = new Proxy({}, { get: () => value })

const endpoints = Object.entries(contracts).flatMap(([group, value]) =>
  typeof value !== 'object'
    ? []
    : Object.entries(value as Record<string, ApiContractEndpoint<unknown, unknown, unknown>>)
      .filter(([, contract]) => typeof contract?.path === 'function')
      .map(([name, contract]) => [`${group}.${name}`, contract] as const)
)

describe('contract paths', () => {
  it.each(endpoints)('%s keeps an id inside its path segment', (_name, contract) => {
    const [pathname] = contract.path(params).split('?')

    expect(pathname).not.toContain('../')
    expect(pathname).not.toContain('#')
  })

  it('rejects the dot segments that encoding cannot neutralise', () => {
    expect(() => pathSegment('..')).toThrow()
    expect(() => pathSegment('.')).toThrow()
    expect(pathSegment('a/b?c')).toBe('a%2Fb%3Fc')
  })
})
