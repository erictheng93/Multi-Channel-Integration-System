import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./base', () => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    uploadFile: vi.fn()
  }
}))

import { filesApi } from './files'
import { apiClient } from './base'

describe('filesApi', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uploads a single file through the upload transport', async () => {
    const formData = new globalThis.FormData()
    vi.mocked(apiClient.uploadFile).mockResolvedValueOnce({
      success: true,
      data: { fileId: 'file-1', filename: 'a.png', url: '/a.png' }
    })

    await filesApi.uploadFile(formData)

    expect(apiClient.uploadFile).toHaveBeenCalledWith('/files/upload', formData)
  })
})
