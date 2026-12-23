-- Migration 0080: sending a broadcast no longer clears unread customer messages
-- ===============================================================
-- Date: 2026-12-23
--
-- WHY: unread = customer messages after conversations.last_agent_message_at (0071), and a broadcast is
-- written back as an agent message. A broadcast to a tag therefore marked every recipient's open question
-- as read for all agents, although nobody had answered it (待回覆 already ignores broadcasts, 0070).
--
-- RULE (src/modules/conversations/services/message-markers-service.ts, the single definition; the nightly
-- heal and the fallback unread query use it): an agent / system message moves last_agent_message_at unless
-- its metadata carries "broadcastKeepsUnread". The Worker's broadcast write-back adds that key, next to
-- "broadcastId".
--
-- HISTORY: no backfill on purpose. Broadcast rows written before the Worker change have only "broadcastId",
-- so they keep counting as before and long-read questions do not become unread again.
--
-- The two triggers are re-created from 0071 under the same names. Safe to re-run. Re-running the 0071
-- CREATE TRIGGER statements after a rebuild restores the OLD rule, so run this file afterwards.
-- tests/unit/modules/conversations/broadcast-unread.test.ts fails on drift.

DROP TRIGGER IF EXISTS trg_messages_marker_agent_insert;
DROP TRIGGER IF EXISTS trg_messages_marker_agent_deleted;

CREATE TRIGGER IF NOT EXISTS trg_messages_marker_agent_insert
AFTER INSERT ON messages
WHEN NEW.sender_type IN ('agent', 'system') AND NEW.deleted_at IS NULL
  AND (NEW.metadata IS NULL OR NEW.metadata NOT LIKE '%"broadcastKeepsUnread"%')
BEGIN
  UPDATE conversations
  SET last_agent_message_at = NEW.created_at
  WHERE id = NEW.conversation_id
    AND (last_agent_message_at IS NULL OR last_agent_message_at < NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_marker_agent_deleted
AFTER UPDATE OF deleted_at ON messages
WHEN NEW.sender_type IN ('agent', 'system') AND (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)
BEGIN
  UPDATE conversations
  SET last_agent_message_at = (
    SELECT MAX(m.created_at) FROM messages m
    WHERE m.conversation_id = NEW.conversation_id AND m.sender_type IN ('agent', 'system') AND m.deleted_at IS NULL
      AND (m.metadata IS NULL OR m.metadata NOT LIKE '%"broadcastKeepsUnread"%'))
  WHERE id = NEW.conversation_id;
END;
