(() => {
  const form = document.getElementById('sync-form')
  const auto = document.getElementById('auto-sync')
  const interval = document.getElementById('interval')
  const startup = document.getElementById('startup-sync')
  const nativeHistory = document.getElementById('native-history')
  const receivedTab = document.getElementById('received-tab')
  const threadDetails = document.getElementById('thread-details')
  const receivedButton = document.querySelector('[data-action="received-tab"]')
  const save = document.getElementById('save-settings')
  const status = document.getElementById('status')
  const lastSync = document.getElementById('last-sync')
  let pending

  function showHistoryDestination() {
    nativeHistory.disabled = !receivedTab.checked
    document.getElementById('history-destination').hidden = receivedTab.checked
  }
  receivedTab.addEventListener('change', showHistoryDestination)

  for (const button of document.querySelectorAll('button[data-action]')) {
    button.addEventListener('click', () => { pending = { action: button.dataset.action } })
  }

  window.setSyncResult = state => {
    lastSync.textContent = state ? '前回の同期 ' + new Date(state.at).toLocaleString('ja-JP') + '　' + state.result
      : '同期記録はまだありません。'
  }

  form.addEventListener('submit', event => {
    event.preventDefault()
    if (save.disabled) return
    pending = { action: 'save', values: {
      intervalMinutes: interval.valueAsNumber,
      autoSync: auto.checked,
      syncOnStartup: startup.checked,
      importNativeHistory: nativeHistory.checked,
      showReceivedTab: receivedTab.checked,
      sendThreadDetails: threadDetails.checked
    } }
    save.disabled = true
    status.textContent = ''
  })

  window.loadSyncSettings = settings => {
    interval.value = settings.intervalMinutes
    auto.checked = settings.autoSync
    startup.checked = settings.syncOnStartup
    nativeHistory.checked = settings.importNativeHistory
    receivedTab.checked = settings.showReceivedTab
    showHistoryDestination()
    receivedButton.disabled = !receivedTab.checked
    threadDetails.checked = settings.sendThreadDetails
    save.disabled = false
    const login = document.querySelector('[data-action="login"]')
    login.hidden = !settings.megaDirect
    login.textContent = settings.loggedIn ? 'MEGAに再ログイン' : 'MEGAにログイン'
    document.querySelector('[data-action="delete"]').hidden = !settings.megaDirect
    window.setSyncResult(settings.syncStatus)
  }
  window.takeSyncSettings = () => {
    const values = pending
    pending = null
    return values
  }
  window.syncSettingsSaved = error => {
    status.dataset.error = String(Boolean(error))
    status.textContent = error || '設定を保存しました。'
    if (!error) receivedButton.disabled = !receivedTab.checked
    save.disabled = false
  }
})()
