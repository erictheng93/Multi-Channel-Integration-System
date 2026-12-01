import { applyAuthenticatedXhrHeaders } from '@/api/authenticatedFetch'
import { getApiUrl } from '@/config/runtime'

interface XhrUploadResponse {
  success: boolean
  data?: {
    fileId: string
    url: string
    filename: string
    mimeType: string
    size: number
  }
  error?: string
}

export function uploadFileWithXhr(
  formData: globalThis.FormData,
  onProgress?: (_progress: number) => void
): Promise<XhrUploadResponse> {
  return new Promise((resolve) => {
    const xhr = new globalThis.XMLHttpRequest()
    const url = getApiUrl('/api/files/upload')

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const percentComplete = Math.round((event.loaded / event.total) * 100)
        onProgress(Math.min(percentComplete, 95))
      }
    }

    xhr.onload = () => {
      onProgress?.(100)

      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const response = JSON.parse(xhr.responseText)
          resolve({
            success: true,
            data: response.data || response
          })
        } catch {
          resolve({
            success: false,
            error: '解析伺服器響應失敗'
          })
        }
      } else {
        try {
          const errorResponse = JSON.parse(xhr.responseText)
          resolve({
            success: false,
            error: errorResponse.error || errorResponse.message || `上傳失敗 (${xhr.status})`
          })
        } catch {
          resolve({
            success: false,
            error: `上傳失敗 (${xhr.status})`
          })
        }
      }
    }

    xhr.onerror = () => {
      resolve({
        success: false,
        error: '網路錯誤，請檢查網路連線'
      })
    }

    xhr.ontimeout = () => {
      resolve({
        success: false,
        error: '上傳超時，請稍後重試'
      })
    }

    xhr.open('POST', url, true)
    xhr.timeout = 120000

    applyAuthenticatedXhrHeaders(xhr, 'POST')

    xhr.send(formData)
  })
}
