(() => {
  const form = document.getElementById('sync-form')
  const auto = document.getElementById('auto-sync')
  const interval = document.getElementById('interval')
  const startup = document.getElementById('startup-sync')
  const save = document.getElementById('save-settings')
  const status = document.getElementById('status')
  let pending

  form.addEventListener('submit', event => {
    event.preventDefault()
    if (save.disabled) return
    pending = {
      intervalMinutes: interval.valueAsNumber,
      autoSync: auto.checked,
      syncOnStartup: startup.checked
    }
    save.disabled = true
    status.textContent = ''
  })

  window.loadSyncSettings = settings => {
    interval.value = settings.intervalMinutes
    auto.checked = settings.autoSync
    startup.checked = settings.syncOnStartup
    save.disabled = false
  }
  window.takeSyncSettings = () => {
    const values = pending
    pending = null
    return values
  }
  window.syncSettingsSaved = error => {
    status.dataset.error = String(Boolean(error))
    status.textContent = error || '設定を保存しました。'
    save.disabled = false
  }
})()
