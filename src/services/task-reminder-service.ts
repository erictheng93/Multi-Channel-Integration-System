// src/services/task-reminder-service.ts
// 任務提醒服務 - CRUD 操作與排程處理

import { createDbClient } from '../db/drizzle-factory';
import { taskReminders, type TaskReminder } from '../db/schema';
import { eq, and, lte } from 'drizzle-orm';
import { triggerTaskReminderNotification } from '../utils/notification-trigger';
import type { Bindings } from '../types';
import { nowISO, nowMs } from '@/utils/timestamp'

/**
 * 創建任務提醒的請求參數
 */
export interface CreateTaskReminderRequest {
  userId: string;
  title: string;
  content?: string;
  remindAt: Date | string;
  conversationId?: string;
  repeatType?: 'none' | 'daily' | 'weekly' | 'monthly';
  repeatInterval?: number;
}

type RepeatType = NonNullable<CreateTaskReminderRequest['repeatType']>;

/**
 * 任務提醒服務
 */
export class TaskReminderService {
  private db: ReturnType<typeof createDbClient>;
  private env: Bindings;

  constructor(database: D1Database, env: Bindings) {
    this.db = createDbClient(database);
    this.env = env;
  }

  /**
   * 創建新的任務提醒
   */
  async create(request: CreateTaskReminderRequest): Promise<string> {
    const reminderId = `reminder_${nowMs()}_${Math.random().toString(36).substr(2, 9)}`;

    const remindAt = request.remindAt instanceof Date
      ? request.remindAt.toISOString()
      : request.remindAt;

    await this.db.insert(taskReminders).values({
      id: reminderId,
      userId: request.userId,
      title: request.title,
      content: request.content || null,
      remindAt,
      conversationId: request.conversationId || null,
      repeatType: request.repeatType || 'none',
      repeatInterval: request.repeatInterval || 0,
      isCompleted: false,
      isSent: false,
      createdAt: nowISO()
    });

    console.log('[TaskReminder] Created:', {
      reminderId,
      userId: request.userId,
      title: request.title,
      remindAt
    });

    return reminderId;
  }

  /**
   * 處理到期的任務提醒 (由 Cron Job 調用)
   * 返回處理的提醒數量
   */
  async processDueReminders(): Promise<number> {
    const now = nowISO();

    // 查詢所有到期但未發送的提醒
    const dueReminders = await this.db
      .select()
      .from(taskReminders)
      .where(and(
        lte(taskReminders.remindAt, now),
        eq(taskReminders.isCompleted, false),
        eq(taskReminders.isSent, false)
      ))
      .all();

    if (dueReminders.length === 0) {
      return 0;
    }

    console.log(`[TaskReminder] Processing ${dueReminders.length} due reminders`);

    let processedCount = 0;

    for (const reminder of dueReminders) {
      try {
        // 觸發通知
        await triggerTaskReminderNotification(this.env, {
          userId: reminder.userId,
          reminderId: reminder.id,
          title: reminder.title,
          content: reminder.content || '',
          conversationId: reminder.conversationId || undefined
        });

        // 標記為已發送
        await this.db
          .update(taskReminders)
          .set({
            isSent: true,
            sentAt: nowISO()
          })
          .where(eq(taskReminders.id, reminder.id));

        // 如果是重複提醒，創建下一個
        if (reminder.repeatType && reminder.repeatType !== 'none') {
          await this.scheduleNextReminder(reminder);
        }

        processedCount++;
      } catch (error) {
        console.error(`[TaskReminder] Failed to process reminder ${reminder.id}:`, error);
      }
    }

    console.log(`[TaskReminder] Processed ${processedCount}/${dueReminders.length} reminders`);

    return processedCount;
  }

  /**
   * 創建重複提醒的下一個實例
   */
  private async scheduleNextReminder(reminder: TaskReminder): Promise<void> {
    const currentRemindAt = new Date(reminder.remindAt);
    let nextRemindAt: Date;

    switch (reminder.repeatType) {
      case 'daily':
        nextRemindAt = new Date(currentRemindAt.getTime() + (reminder.repeatInterval || 1) * 24 * 60 * 60 * 1000);
        break;
      case 'weekly':
        nextRemindAt = new Date(currentRemindAt.getTime() + (reminder.repeatInterval || 1) * 7 * 24 * 60 * 60 * 1000);
        break;
      case 'monthly':
        nextRemindAt = new Date(currentRemindAt);
        nextRemindAt.setMonth(nextRemindAt.getMonth() + (reminder.repeatInterval || 1));
        break;
      default:
        return; // 不重複
    }

    await this.create({
      userId: reminder.userId,
      title: reminder.title,
      content: reminder.content || undefined,
      remindAt: nextRemindAt,
      conversationId: reminder.conversationId || undefined,
      repeatType: this.normalizeRepeatType(reminder.repeatType),
      repeatInterval: reminder.repeatInterval || 1
    });

    console.log(`[TaskReminder] Scheduled next reminder for ${nextRemindAt.toISOString()}`);
  }

  private normalizeRepeatType(repeatType: string | null): RepeatType {
    return repeatType === 'daily' || repeatType === 'weekly' || repeatType === 'monthly'
      ? repeatType
      : 'none';
  }

}
