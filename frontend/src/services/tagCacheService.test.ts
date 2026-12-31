import { expect, it, vi } from 'vitest'

vi.mock('@/api/tags', () => ({
  getTags: async () => ({ success: true, data: [{ id: 1, name: 'a' }] }),
}))

import { tagCacheService, type Tag } from './tagCacheService'

it('never shares its array, so in-place edits and re-adds cannot duplicate a tag', async () => {
  const extra = { id: 2, name: 'b' } as Tag
  const loaded = await tagCacheService.preloadTags()
  loaded.unshift(extra)
  tagCacheService.getAllTags().unshift(extra)
  ;(await tagCacheService.ensureTagsLoaded()).unshift(extra)
  expect(tagCacheService.getAllTags().map(t => t.id)).toEqual([1])
  tagCacheService.optimisticAddTag(extra)
  tagCacheService.optimisticAddTag(extra)
  expect(tagCacheService.getAllTags().map(t => t.id)).toEqual([2, 1])
})
