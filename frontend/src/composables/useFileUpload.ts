// 檔案上傳管理 Composable
import { ref } from 'vue'
import { filesApi } from '@/api/files'
import { useError } from './useError'
import type { MediaFileInfo } from '@/api/files'
import { uploadFileWithXhr } from './file-upload/uploadTransport'

export interface UploadOptions {
  generateThumbnail?: boolean
  compress?: boolean
  maxSize?: number
  allowedTypes?: string[]
}

export interface UploadResult {
  fileName: string
  success: boolean
  url?: string
  fileId?: string
  error?: string
}

export function useFileUpload() {
  const { error, handleError, clearError } = useError()

  const uploadProgress = ref(0)
  const files = ref<MediaFileInfo[]>([])
  const totalCount = ref(0)

  // 默認上傳選項
  const defaultOptions: UploadOptions = {
    generateThumbnail: true,
    compress: false,
    maxSize: 10 * 1024 * 1024, // 10MB
    allowedTypes: [
      'image/jpeg',
      'image/png', 
      'image/gif',
      'image/webp',
      'video/mp4',
      'video/quicktime',
      'audio/mpeg',
      'audio/wav',
      'audio/ogg',
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ]
  }

  // 驗證檔案
  const validateFile = (file: globalThis.File, options: UploadOptions = defaultOptions): string | null => {
    // 檢查檔案類型
    if (options.allowedTypes && !options.allowedTypes.includes(file.type)) {
      return '不支援的檔案格式'
    }
    
    // 檢查檔案大小
    if (options.maxSize && file.size > options.maxSize) {
      return `檔案過大，最大限制 ${formatFileSize(options.maxSize)}`
    }
    
    // 檢查檔案名
    if (file.name.length > 255) {
      return '檔案名過長'
    }
    
    return null
  }

  // 單檔案上傳
  const uploadSingleFile = async (
    file: globalThis.File,
    options: UploadOptions = {},
    onProgress?: (_progress: number) => void
  ): Promise<UploadResult> => {
    const mergedOptions = { ...defaultOptions, ...options }
    
    // 驗證檔案
    const validationError = validateFile(file, mergedOptions)
    if (validationError) {
      return {
        fileName: file.name,
        success: false,
        error: validationError
      }
    }

    try {
      const formData = new globalThis.FormData()
      formData.append('file', file)
      formData.append('generateThumbnail', String(mergedOptions.generateThumbnail))
      formData.append('compress', String(mergedOptions.compress))

      // 使用 XHR 上傳，提供真實進度追蹤
      const response = await uploadFileWithXhr(formData, (progress) => {
        uploadProgress.value = progress
        if (onProgress) {
          onProgress(progress)
        }
      })

      if (response.success) {
        return {
          fileName: file.name,
          success: true,
          url: response.data?.url || '',
          fileId: response.data?.fileId || ''
        }
      } else {
        return {
          fileName: file.name,
          success: false,
          error: response.error || '上傳失敗'
        }
      }
    } catch (err) {
      return {
        fileName: file.name,
        success: false,
        error: err instanceof Error ? err.message : '上傳過程中發生錯誤'
      }
    }
  }

  // 刪除檔案
  const deleteFile = async (fileId: string): Promise<boolean> => {
    try {
      const response = await filesApi.deleteFile(fileId)

      if (response.success) {
        // 從列表中移除已刪除的檔案
        files.value = files.value.filter(file => file.id !== fileId)
        totalCount.value = Math.max(0, totalCount.value - 1)
        return true
      } else {
        handleError(new Error(response.error || '刪除失敗'))
        return false
      }
    } catch (err) {
      handleError(err)
      return false
    }
  }

  // 工具方法
  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) {return '0 B'}
    const k = 1024
    const sizes = ['B', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return `${Math.round(bytes / Math.pow(k, i) * 100) / 100  } ${  sizes[i]}`
  }

  const isImageFile = (file: globalThis.File | MediaFileInfo): boolean => {
    const mimeType = 'type' in file ? file.type : file.mimeType
    return mimeType.startsWith('image/')
  }

  const isVideoFile = (file: globalThis.File | MediaFileInfo): boolean => {
    const mimeType = 'type' in file ? file.type : file.mimeType
    return mimeType.startsWith('video/')
  }

  const isAudioFile = (file: globalThis.File | MediaFileInfo): boolean => {
    const mimeType = 'type' in file ? file.type : file.mimeType
    return mimeType.startsWith('audio/')
  }

  return {
    // 狀態
    uploadProgress,
    error,
    files,
    totalCount,

    // 傳統上傳方法 (通過 Worker)
    uploadSingleFile,

    // 檔案管理方法
    deleteFile,
    validateFile,
    clearError,

    // 工具方法
    formatFileSize,
    isImageFile,
    isVideoFile,
    isAudioFile
  }
}
