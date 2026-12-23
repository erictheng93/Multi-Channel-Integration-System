import { defineApiContract, pathSegment } from './core'

export interface FileUploadResponse {
  fileId: string
  filename: string
  url: string
  publicUrl?: string
  thumbnailUrl?: string
  size: number
  mimeType: string
  platform: string
}

export interface FileMetadata {
  filename: string
  originalFilename?: string
  mimeType: string
  size: number
  extension: string
  encoding?: string
  lastModified?: Date
}

export interface MediaFileInfo {
  id: string
  filename: string
  originalFilename?: string
  mimeType: string
  size: number
  extension: string
  url: string
  publicUrl?: string
  thumbnailUrl?: string
  downloadUrl?: string
  platform: 'line' | 'facebook' | 'system' | 'admin'
  messageId?: string
  conversationId?: string
  uploadedBy?: string
  metadata: FileMetadata
  processingStatus: 'pending' | 'processing' | 'completed' | 'failed'
  createdAt: string
  updatedAt: string
  expiresAt?: string
}

export interface FileListResponse {
  items: MediaFileInfo[]
  total: number
  page: number
  pageSize: number
}

export const fileContracts = {
  uploadFile: defineApiContract<Record<string, never>, globalThis.FormData, FileUploadResponse>({
    method: 'POST',
    transport: 'upload',
    path: () => '/files/upload'
  }),

  delete: defineApiContract<{ fileId: string }, void, { success: boolean }>({
    method: 'DELETE',
    path: ({ fileId }) => `/files/${pathSegment(fileId)}`
  }),

  byConversation: defineApiContract<{ conversationId: string; page: number; pageSize: number }, void, FileListResponse>({
    method: 'GET',
    path: ({ conversationId, page, pageSize }) =>
      `/conversations/${pathSegment(conversationId)}/files?page=${page}&pageSize=${pageSize}`
  }),

  byMessage: defineApiContract<{ messageId: string }, void, MediaFileInfo[]>({
    method: 'GET',
    path: ({ messageId }) => `/messages/${pathSegment(messageId)}/files`
  })
} as const
