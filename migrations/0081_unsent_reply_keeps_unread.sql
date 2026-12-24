-- Migration 0081: a failed, held or recalled agent reply no longer clears unread
-- ===============================================================
-- Date: 2026-12-24
--
-- WHY: the marker trigger of 0071/0080 moved conversations.last_agent_message_at when an agent row was
-- INSERTED, which is before the platform answers. A reply that then failed, or was recalled inside the
-- recall window, had already cleared the customer's unread messages for the whole team.
--
-- RULE (src/modules/conversations/services/message-markers-service.ts, the single definition; the nightly
-- heal and the fallback unread query use it): an agent message counts only once the platform accepted it
-- (is_sent = 1, the same test as the accepted human reply of 待回覆) and while it is not recalled. System
-- messages (auto-reply, welcome) count as before. The broadcastKeepsUnread rule of 0080 is unchanged.
--
-- HISTORY: no backfill. Markers already moved by an unsent or recalled reply stay until the conversation
-- is re-derived: by the nightly heal (conversations with a message in the last 2 days), or by a later
-- change of is_sent / is_recalled / deleted_at on one of its agent or system rows. Those recently active
-- conversations can show unread again after the first heal. Older ones keep their marker.
--
-- DEPLOY ORDER: apply this migration first (db:migrate), then deploy the Worker right away. The other way
-- round the new nightly heal can lower a marker that the old triggers never raise again on delivery.
--
-- The first two triggers are re-created from 0080 under the same names; re-run this file after re-running
-- 0080. Delivery has its own trigger because it runs for every reply: it only moves the marker forward,
-- like an insert, instead of reading the conversation's whole message history. Safe to re-run.
-- tests/unit/modules/conversations/broadcast-unread.test.ts fails on drift.

DROP TRIGGER IF EXISTS trg_messages_marker_agent_insert;
DROP TRIGGER IF EXISTS trg_messages_marker_agent_deleted;
DROP TRIGGER IF EXISTS trg_messages_marker_agent_sent;

CREATE TRIGGER IF NOT EXISTS trg_messages_marker_agent_insert
AFTER INSERT ON messages
WHEN NEW.sender_type IN ('agent', 'system') AND NEW.deleted_at IS NULL
  AND (NEW.metadata IS NULL OR NEW.metadata NOT LIKE '%"broadcastKeepsUnread"%')
      AND (NEW.sender_type = 'system' OR (COALESCE(NEW.is_sent, 1) = 1 AND COALESCE(NEW.is_recalled, 0) = 0))
BEGIN
  UPDATE conversations
  SET last_agent_message_at = NEW.created_at
  WHERE id = NEW.conversation_id
    AND (last_agent_message_at IS NULL OR last_agent_message_at < NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_marker_agent_sent
AFTER UPDATE OF is_sent ON messages
WHEN NEW.sender_type = 'agent' AND COALESCE(OLD.is_sent, 1) = 0 AND NEW.deleted_at IS NULL
  AND (NEW.metadata IS NULL OR NEW.metadata NOT LIKE '%"broadcastKeepsUnread"%')
      AND (NEW.sender_type = 'system' OR (COALESCE(NEW.is_sent, 1) = 1 AND COALESCE(NEW.is_recalled, 0) = 0))
BEGIN
  UPDATE conversations
  SET last_agent_message_at = NEW.created_at
  WHERE id = NEW.conversation_id
    AND (last_agent_message_at IS NULL OR last_agent_message_at < NEW.created_at);
END;

-- Also covers recall and a withdrawn is_sent, despite the name kept from 0071.
CREATE TRIGGER IF NOT EXISTS trg_messages_marker_agent_deleted
AFTER UPDATE OF is_sent, is_recalled, deleted_at ON messages
WHEN NEW.sender_type IN ('agent', 'system')
  AND ((COALESCE(OLD.is_sent, 1) = 1 AND NEW.is_sent = 0)
    OR COALESCE(OLD.is_recalled, 0) <> COALESCE(NEW.is_recalled, 0)
    OR (OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL))
BEGIN
  UPDATE conversations
  SET last_agent_message_at = (
    SELECT MAX(m.created_at) FROM messages m
    WHERE m.conversation_id = NEW.conversation_id AND m.sender_type IN ('agent', 'system') AND m.deleted_at IS NULL
      AND (m.metadata IS NULL OR m.metadata NOT LIKE '%"broadcastKeepsUnread"%')
      AND (m.sender_type = 'system' OR (COALESCE(m.is_sent, 1) = 1 AND COALESCE(m.is_recalled, 0) = 0)))
  WHERE id = NEW.conversation_id;
END;
