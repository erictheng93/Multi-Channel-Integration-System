// File Management 主處理器
// 統一的檔案管理API端點

import { Hono, type Context } from 'hono';
import { jwtAuth } from '@/middleware/auth';
import type { Bindings } from '@/types';
import {
  unauthorizedResponse,
  badRequestResponse,
  handleApiError
} from '@/utils/api-response';
import { checkConversationBinding, canDeleteFile } from '@modules/file-management/middleware/file-auth';
import { FileService } from '@modules/file-management/services/file-service';
import type {
  FileUploadRequest,
  PlatformType
} from '@modules/file-management/types/file-types';
import { nowISO } from '@/utils/timestamp'
import { createContextLogger } from '@/utils/logger';
import { fileContracts } from '@shared/api-contracts';
import { contractJson } from '@/utils/api-contract-response';
import { ActivityService, ACTIVITY_ACTIONS, RESOURCE_TYPES } from '@modules/activities';
import { activityMeta } from '@modules/activities/utils/activity-meta';
import { irreversibleDetails } from '@modules/activities/utils/reversible';

const log = createContextLogger('FileMain');

type FileContext = Context<{ Bindings: Bindings }>;

const fileMainHandler = new Hono<{ Bindings: Bindings }>();

function toFileUploadResponse(
  file: NonNullable<Awaited<ReturnType<FileService['uploadFile']>>['file']>,
  thumbnailUrl?: string
) {
  return {
    fileId: file.id,
    filename: file.filename,
    size: file.size,
    mimeType: file.mimeType,
    platform: file.platform,
    url: file.url,
    publicUrl: file.publicUrl,
    thumbnailUrl
  };
}

async function handleFileUpload(c: FileContext) {
  const payload = c.get('jwtPayload');
  if (!payload || !payload.userId) {
    return unauthorizedResponse(c, 'Authentication required');
  }

  // 解析 multipart/form-data
  const formData = await c.req.formData();
  const file = formData.get('file');
  const platform = (formData.get('platform') as PlatformType) || 'system';
  const conversationId = formData.get('conversationId') as string | undefined;
  const messageId = formData.get('messageId') as string | undefined;

  // 驗證文件
  if (!file || !(file instanceof File)) {
    return badRequestResponse(c, 'File is required');
  }

  const denied = await checkConversationBinding(c, { conversationId, messageId });
  if (denied) return denied;

  // 獲取文件內容
  const fileBuffer = await file.arrayBuffer();

  // 構建上傳請求
  const uploadRequest: FileUploadRequest = {
    file: fileBuffer,
    filename: file.name,
    mimeType: file.type,
    platform,
    conversationId,
    messageId,
    uploadedBy: payload.userId.toString()
  };

  // 執行上傳
  const fileService = new FileService(c.env);
  const result = await fileService.uploadFile(uploadRequest);

  if (!result.success) {
    return contractJson(c, fileContracts.uploadFile, {
      success: false,
      error: result.error || 'Upload failed',
      metadata: result.errors ? { errors: result.errors } : undefined
    }, 400);
  }

  return contractJson(c, fileContracts.uploadFile, {
    success: true,
    data: toFileUploadResponse(result.file!, result.thumbnailUrl),
    message: 'File uploaded successfully',
    timestamp: nowISO()
  }, 201);
}

// 檔案上傳
fileMainHandler.post('/upload', jwtAuth, async (c) => {
  try {
    return handleFileUpload(c);

  } catch (error) {
    log.error('File upload error:', {}, error instanceof Error ? error : new Error(String(error)));
    return handleApiError(error, c);
  }
});

// 檔案刪除
fileMainHandler.delete('/:fileId', jwtAuth, async (c) => {
  try {
    const payload = c.get('jwtPayload');
    if (!payload || !payload.userId) {
      return unauthorizedResponse(c, 'Authentication required');
    }

    const fileId = c.req.param('fileId');

    if (!fileId) {
      return badRequestResponse(c, 'File ID is required');
    }

    const allowed = await canDeleteFile(c, fileId);
    if (allowed === 'not_found') {
      return contractJson(c, fileContracts.delete, { success: false, error: 'File not found' }, 404);
    }
    if (allowed === 'forbidden') {
      return contractJson(c, fileContracts.delete, { success: false, error: 'Not allowed to delete this file' }, 403);
    }

    // 執行刪除
    const fileService = new FileService(c.env);
    const result = await fileService.deleteFile(fileId, payload.userId.toString());

    if (!result.success) {
      return contractJson(c, fileContracts.delete, {
        success: false,
        error: result.error || 'Delete failed'
      }, result.error?.includes('not found') ? 404 : 400);
    }

    await new ActivityService(c.env.DB).logActivity({
      ...activityMeta(c),
      action: ACTIVITY_ACTIONS.FILE_DELETE,
      resourceType: RESOURCE_TYPES.FILE,
      resourceId: fileId,
      details: { filename: result.filename, ...irreversibleDetails('檔案內容已永久刪除') }
    });

    return contractJson(c, fileContracts.delete, {
      success: true,
      data: { success: true },
      message: 'File deleted successfully',
      timestamp: nowISO()
    });

  } catch (error) {
    log.error('File deletion error:', {}, error instanceof Error ? error : new Error(String(error)));
    return handleApiError(error, c);
  }
});

export default fileMainHandler;
