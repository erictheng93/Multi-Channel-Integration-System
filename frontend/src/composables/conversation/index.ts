/**
 * Conversation Composables Module
 *
 * 统一导出所有对话相关的 composables
 *
 * @module composables/conversation
 */

export * from './useConversationFilters'

// Legacy (for ConversationDetail page - not part of ConversationList refactoring)
export * from './useConversationController'

// Team Assignment (extracted from AdvancedAssignActions.vue)
export * from './useTeamAssignment'
