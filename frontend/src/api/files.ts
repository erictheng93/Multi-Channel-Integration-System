// 檔案相關 API
import {
  fileContracts,
  type FileListResponse,
  type FileUploadResponse,
  type MediaFileInfo
} from '@shared/api-contracts'
import { callApiContract } from './contract-client'
import type { ApiResponse } from '@/types'

export type {
  FileListResponse,
  FileMetadata,
  FileUploadResponse,
  MediaFileInfo
} from '@shared/api-contracts'

export const filesApi = {
  // 上傳檔案
  uploadFile: async (formData: globalThis.FormData): Promise<ApiResponse<FileUploadResponse>> => {
    return callApiContract(fileContracts.uploadFile, {}, formData)
  },

  // 刪除檔案
  deleteFile: async (fileId: string): Promise<ApiResponse<{ success: boolean }>> => {
    return callApiContract(fileContracts.delete, { fileId })
  },

  // 根據對話ID獲取檔案
  getFilesByConversation: async (conversationId: string, page = 1, pageSize = 20): Promise<ApiResponse<FileListResponse>> => {
    return callApiContract(fileContracts.byConversation, { conversationId, page, pageSize })
  },

  // 根據訊息ID獲取檔案
  getFilesByMessage: async (messageId: string): Promise<ApiResponse<MediaFileInfo[]>> => {
    return callApiContract(fileContracts.byMessage, { messageId })
  }
}

export default filesApi
