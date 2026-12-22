import { describe, expect, it } from 'vitest'
import { RestoreRegistry } from '@/modules/activities/services/restore-registry'

describe('RestoreRegistry', () => {
  it('registers every restore handler key', () => {
    expect(Object.keys(RestoreRegistry).sort()).toEqual([
      'agent.create',
      'agent.delete',
      'agent.update',
      'auto_reply.rule',
      'auto_reply.schedule',
      'channel.update',
      'conversation.assign',
      'conversation.close',
      // No 'conversation.delete': conversations are not soft-deletable. Nothing
      // emits that activity and nothing can set conversations.deleted_at, so the
      // handler was an un-delete for a state that cannot be reached.
      'conversation.reopen',
      'conversation.status',
      'conversation.transfer',
      'conversation.unassign',
      'customer.create',
      'customer.delete',
      'customer.tag-assign',
      'customer.tag-unassign',
      'customer.tags',
      'customer.update',
      'members.update',
      'message.update',
      'settings.update',
      'tag.create',
      'tag.delete',
      'tag.update',
      'team.create',
      'team.delete',
      'team.update',
      'team_member.remove'
    ])
  })
})
