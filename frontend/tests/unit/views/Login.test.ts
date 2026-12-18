import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import Login from '@/views/Login.vue'

const login = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ login, loading: ref(false), error: ref(null), clearError: vi.fn() })
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({}) }))
vi.mock('@/composables/useI18n', () => ({ useI18n: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/composables/useLoginAttempts', () => ({
  useLoginAttempts: () => ({ checkAndClearLock: vi.fn(), isLocked: { value: false }, reset: vi.fn() })
}))

function mountLogin(attachTo?: HTMLElement) {
  const wrapper = mount(Login, {
    attachTo,
    global: {
      mocks: { $route: { query: {} } },
      stubs: { DiscRing: true, ForcedPasswordChange: true }
    }
  })
  const email = wrapper.get<HTMLInputElement>('#email')
  const password = wrapper.get<HTMLInputElement>('#password')
  const submit = () => wrapper.get('form').trigger('submit')
  return { wrapper, email, password, submit }
}

describe('login field validation', () => {
  beforeEach(() => {
    login.mockReset().mockResolvedValue({ success: true })
  })

  it('keeps valid fields clear of required errors after blur', async () => {
    const { wrapper, email, password } = mountLogin()
    await email.trigger('focus')
    await email.setValue('agent@example.com')
    await email.trigger('blur')
    await password.trigger('focus')
    await password.setValue('example')
    await password.trigger('blur')
    expect(wrapper.findAll('.field-error').map(field => field.text())).toEqual([])
    expect(email.attributes('aria-invalid')).toBe('false')
    expect(password.attributes('aria-invalid')).toBe('false')
  })

  it('updates errors while correcting a rejected submission', async () => {
    const { wrapper, email, password, submit } = mountLogin()
    expect(wrapper.find('.field-error').exists()).toBe(false)
    await submit()
    expect(login).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('請輸入電子郵件')
    expect(wrapper.text()).toContain('請輸入密碼')
    email.element.value = 'invalid'
    await email.trigger('input')
    expect(wrapper.text()).toContain('請輸入有效的電子郵件格式')
    await email.setValue('agent@example.com')
    await password.setValue('example')
    expect(wrapper.find('.field-error').exists()).toBe(false)
    await submit()
    expect(login).toHaveBeenCalledWith({ email: 'agent@example.com', password: 'example' })
  })

  it('focuses the first invalid field on each submit and handles change-only corrections', async () => {
    const { wrapper, email, password, submit } = mountLogin(document.body)
    try {
      await submit()
      expect(document.activeElement).toBe(email.element)

      email.element.value = 'agent@example.com'
      await email.trigger('change')
      await submit()
      expect(document.activeElement).toBe(password.element)
      expect(login).not.toHaveBeenCalled()

      password.element.value = 'example'
      await password.trigger('change')
      expect(wrapper.find('.field-error').exists()).toBe(false)
    } finally {
      wrapper.unmount()
    }
  })

  it('checks both autofilled fields on blur without input events', async () => {
    const { wrapper, email, password } = mountLogin()
    await email.trigger('blur')
    await password.trigger('blur')
    expect(wrapper.findAll('.field-error')).toHaveLength(2)
    email.element.value = 'agent@example.com'
    password.element.value = 'example'
    await email.trigger('blur')
    expect(wrapper.find('.field-error').exists()).toBe(false)
  })

  it('reads autofilled values on submit even without input events', async () => {
    const { email, password, submit } = mountLogin()
    email.element.value = 'agent@example.com'
    password.element.value = 'example'
    await submit()
    expect(login).toHaveBeenCalledWith({ email: 'agent@example.com', password: 'example' })
  })
})
