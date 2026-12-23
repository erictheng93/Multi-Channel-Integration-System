// Activities Module - Restore Handler Registry

import type { Bindings } from '@/types'
import {
  assignedTeamDeleted,
  autoReplyRule,
  autoReplySchedule,
  channelUpdate,
  conversationClose,
  conversationReopen,
  customerTagsSet,
  membersUpdate,
  messageUpdate,
  settingsUpdate,
  teamDelete,
  teamInUse
} from './restore-snapshots'
import {
  addTeamMembership,
  addTagToCustomer,
  removeTagFromCustomer,
  restoreField,
  restoreFields,
  restoreSoftDeleted,
  softDelete
} from './restore-helpers'

export interface RestoredContext {
  env: Bindings
  resourceId: string
  previousState: Record<string, unknown>
  /** What the restore replaced. */
  replacedState: Record<string, unknown>
  callerId: string
}

export interface RestoreHandler {
  allowMissingCurrentState?: boolean

  buildMutation(
    db: D1Database,
    previousState: Record<string, unknown>
  ): D1PreparedStatement | D1PreparedStatement[]

  getCurrentState(
    db: D1Database,
    resourceId: string,
    recordedNewState: Record<string, unknown>
  ): Promise<Record<string, unknown> | null>

  /** A reason the state cannot be written back even when forced, as an error code for the client. */
  blockedBy?(db: D1Database, previousState: Record<string, unknown>): Promise<string | null>

  /** Caches, sockets and events the original operation also updates. Runs after commit; a failure is only logged. */
  afterRestore?(context: RestoredContext): Promise<void>

  /** True when restoring would change the caller's own role or status, which is refused. */
  affectsCallerAccess?(previousState: Record<string, unknown>, callerId: string): boolean
}

export const RestoreRegistry: Record<string, RestoreHandler> = {
  'agent.create': softDelete('agents'),
  'agent.delete': restoreSoftDeleted('agents'),
  'agent.update': restoreFields('agents'),
  'auto_reply.rule': autoReplyRule,
  'auto_reply.schedule': autoReplySchedule,
  'channel.update': channelUpdate,
  'conversation.assign': { ...restoreFields('conversations'), blockedBy: assignedTeamDeleted },
  'conversation.close': conversationClose,
  'conversation.reopen': conversationReopen,
  // No 'conversation.delete'. Conversations are not soft-deletable: no handler,
  // bulk action or UI deletes one, so nothing ever emits that activity and
  // conversations.deleted_at cannot become non-NULL. The entry was an un-delete
  // for an unreachable state.
  'conversation.status': restoreField('conversations', 'status'),
  'conversation.transfer': { ...restoreFields('conversations'), blockedBy: assignedTeamDeleted },
  'conversation.unassign': { ...restoreFields('conversations'), blockedBy: assignedTeamDeleted },
  'customer.create': softDelete('customers'),
  'customer.delete': restoreSoftDeleted('customers'),
  'customer.tag-assign': removeTagFromCustomer,
  'customer.tag-unassign': addTagToCustomer,
  'customer.tags': customerTagsSet,
  'customer.update': restoreFields('customers'),
  'members.update': membersUpdate,
  'message.update': messageUpdate,
  'settings.update': settingsUpdate,
  'tag.create': softDelete('tags'),
  'tag.delete': restoreFields('tags'),
  'tag.update': restoreFields('tags'),
  'team.create': { ...softDelete('teams'), blockedBy: teamInUse },
  'team.delete': teamDelete,
  'team.update': restoreFields('teams'),
  'team_member.remove': addTeamMembership
}
