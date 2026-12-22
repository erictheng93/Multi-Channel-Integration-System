import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// These greys are about 2.6-3.3:1 on white; text must use the --ui-* tokens.
const files = [
  'DuplicateMemberModal.vue',
  'member-edit/MemberEditModal.vue',
  'qr-section/QRInfoPanel.vue',
  'multi-team/TeamChipList.vue',
  'SelectMemberToTeamModal.vue'
]

describe('team dialog text colours', () => {
  it.each(files)('%s has no faint grey text', file => {
    // Disabled controls are exempt from the contrast requirement
    const css = readFileSync(`src/components/team/${file}`, 'utf8').replace(/[^{}]*:disabled[^{}]*\{[^}]*\}/g, '')

    expect(css).not.toMatch(/[\s;{]color:\s*#(8e8e93|94a3b8|9ca3af)\b/i)
  })
})
