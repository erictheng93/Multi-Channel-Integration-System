// CSS silently drops an @import that follows any rule. MessageBubble lost all bubble styles that way (2026-12-01).
import { globSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('SFC <style> @import order', () => {
  it('puts every @import before the first rule', () => {
    const offenders: string[] = []
    for (const file of globSync('src/**/*.vue')) {
      const sfc = readFileSync(file, 'utf8')
      for (const [, body] of sfc.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
        const css = body!.replace(/\/\*[\s\S]*?\*\//g, '')
        const at = css.indexOf('@import')
        if (at > 0 && css.slice(0, at).includes('{')) { offenders.push(file) }
      }
    }
    expect(offenders).toEqual([])
  })
})
