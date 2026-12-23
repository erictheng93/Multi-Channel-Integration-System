<!--
  AdvancedSettingsForm.vue

  Advanced system configuration: how long a sent message can still be recalled.
  Saved through the page-head 儲存變更 button (submit button pointing at this form by id).
-->

<template>
  <form
    :id="SETTINGS_FORM_ID"
    class="advanced-form"
    @submit.prevent="handleSave"
  >
    <SettingsGroup :title="t('systemSettings.advanced.messaging')">
      <SettingsRow
        :label="t('systemSettings.advanced.recallWindow.label')"
        :hint="t('systemSettings.advanced.recallWindow.hint')"
        for-id="recallWindowSeconds"
      >
        <select
          id="recallWindowSeconds"
          v-model.number="localSettings.recallWindowSeconds"
          class="ui-select"
        >
          <option
            v-for="option in recallWindowOptions"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>
      </SettingsRow>
    </SettingsGroup>
  </form>
</template>

<script setup lang="ts">
import { reactive, watch, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { AdvancedSettings } from '@/types/system-settings'
import SettingsGroup from './SettingsGroup.vue'
import SettingsRow from './SettingsRow.vue'
import { SETTINGS_FORM_ID } from './settings-pages'

// Props
interface Props {
  settings: AdvancedSettings
  saving: boolean
}

const props = defineProps<Props>()

// Events
const emit = defineEmits<{
  save: [settings: AdvancedSettings]
  'update:settings': [settings: AdvancedSettings]
}>()

// Composables
const { t } = useI18n()

// 撤回窗口選項（值需與後端 RECALL_WINDOW_ALLOWED_VALUES 一致）
const recallWindowOptions = computed(() => [
  { value: 0, label: t('systemSettings.advanced.recallWindow.off') },
  { value: 5, label: t('systemSettings.advanced.recallWindow.s5') },
  { value: 10, label: t('systemSettings.advanced.recallWindow.s10') },
  { value: 15, label: t('systemSettings.advanced.recallWindow.s15') },
  { value: 30, label: t('systemSettings.advanced.recallWindow.s30') },
  { value: 60, label: t('systemSettings.advanced.recallWindow.m1') },
  { value: 120, label: t('systemSettings.advanced.recallWindow.m2') },
  { value: 300, label: t('systemSettings.advanced.recallWindow.m5') }
])

// Local state
const localSettings = reactive<AdvancedSettings>({
  recallWindowSeconds: 0
})

// Watch for prop changes
watch(
  () => props.settings,
  (newSettings) => {
    Object.assign(localSettings, newSettings)
  },
  { immediate: true, deep: true }
)

// Local -> parent, so the page can tell whether anything changed (save stays disabled until then)
watch(
  localSettings,
  (next) => {
    emit('update:settings', { ...next })
  },
  { deep: true }
)

// Methods
function handleSave() {
  // Pass the local edits out — the parent controller merges them before
  // persisting (the prop object is a clone; edits don't flow back on their own)
  emit('save', { ...localSettings })
}
</script>

<style scoped>
.advanced-form {
  display: grid;
  gap: 22px;
}
</style>
