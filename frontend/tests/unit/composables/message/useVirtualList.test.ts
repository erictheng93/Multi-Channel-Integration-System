import { describe, it, expect } from 'vitest'
import { effectScope, reactive, ref } from 'vue'
import { useVirtualList } from '@/composables/message/useVirtualList'
import type { Message } from '@/types'

const message = (id: string) => ({ id, content: id, createdAt: '2026-12-01T00:00:00Z' }) as Message

describe('useVirtualList', () => {
  it('keeps the measured height with its message when older history is prepended', () => {
    const scope = effectScope()
    scope.run(() => {
      const props = reactive({ messages: [message('a'), message('b')], showDateSeparators: false })
      const { virtualizer } = useVirtualList({ props, scrollContainer: ref<HTMLElement>() })
      const keyOf = (index: number) => virtualizer.value.options.getItemKey(index)

      expect(keyOf(0)).toBe('message-a')
      props.messages = [message('older'), ...props.messages]
      expect([keyOf(0), keyOf(1)]).toEqual(['message-older', 'message-a'])
    })
    scope.stop()
  })
})
