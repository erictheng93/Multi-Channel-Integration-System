// src/modules/system/handlers/task-reminder-main.ts
// 任務提醒排程處理器

import { createContextLogger } from '@/utils/logger'

const log = createContextLogger('TaskReminder')

import type { Bindings } from '@/types';
import { TaskReminderService } from '@/services/task-reminder-service';

/**
 * Cron Handler - 處理定時任務
 * 由 wrangler.toml 中的 cron trigger 調用
 */
export async function handleScheduledEvent(env: Bindings): Promise<void> {
  log.info('Processing due task reminders');

  try {
    const service = new TaskReminderService(env.DB, env);
    const processedCount = await service.processDueReminders();

    log.info(`Processed ${processedCount} due reminders`);
  } catch (error) {
    log.error('Failed to process reminders', {}, error as Error);
  }
}
