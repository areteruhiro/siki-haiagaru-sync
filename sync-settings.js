(() => {
  const form = document.getElementById('sync-form')
  const auto = document.getElementById('auto-sync')
  const interval = document.getElementById('interval')
  const startup = document.getElementById('startup-sync')
  const nativeHistory = document.getElementById('native-history')
  const receivedTab = document.getElementById('received-tab')
  const syncItems = {
    syncReadingHistory: document.getElementById('sync-reading-history'),
    syncReadPosition: document.getElementById('sync-read-position'),
    syncThreadFavorites: document.getElementById('sync-thread-favorites'),
    syncBoardFavorites: document.getElementById('sync-board-favorites'),
    syncPostHistory: document.getElementById('sync-post-history'),
    syncOwnMarks: document.getElementById('sync-own-marks'),
    syncResponseCounts: document.getElementById('sync-response-counts')
  }
  const receivedButton = document.querySelector('[data-action="received-tab"]')
  const syncButton = document.querySelector('[data-action="sync"]')
  const deleteButton = document.querySelector('[data-action="delete"]')
  const save = document.getElementById('save-settings')
  const status = document.getElementById('status')
  const lastSync = document.getElementById('last-sync')
  const pending = []
  let syncing = false

  function enqueue(request, button) {
    if (pending.length >= 16) {
      status.textContent = '操作が混み合っています。少し待ってからもう一度お試しください。'
      return false
    }
    pending.push(request)
    if (button) button.disabled = true
    status.textContent = request.action === 'sync' ? '同期を開始しています…'
      : (button?.textContent.trim() || '操作') + 'を受け付けました。'
    return true
  }

  function showHistoryDestination() {
    nativeHistory.disabled = !receivedTab.checked
    document.getElementById('history-destination').hidden = receivedTab.checked
  }
  receivedTab.addEventListener('change', showHistoryDestination)

  for (const button of document.querySelectorAll('button[data-action]')) {
    button.addEventListener('click', () => enqueue({ action: button.dataset.action },
      button.dataset.action === 'sync' || button.dataset.action === 'delete' ? button : null))
  }

  window.syncSettingsActionFinished = (action, message = '') => {
    if (action === 'sync') syncButton.disabled = syncing
    if (action === 'delete') deleteButton.disabled = false
    if (message) status.textContent = message
  }

  window.setSyncProcessing = (isRunning, state) => {
    syncing = Boolean(isRunning)
    if (isRunning) {
      syncButton.textContent = '同期中…'
      syncButton.disabled = true
      status.textContent = '同期中です。一覧を開く操作は続けて行えます。'
    } else {
      syncButton.textContent = '今すぐ同期'
      syncButton.disabled = false
      window.setSyncResult(state)
    }
  }

  window.setSyncResult = state => {
    lastSync.textContent = state ? '前回の同期 ' + new Date(state.at).toLocaleString('ja-JP') + '　' + state.result
      : '同期記録はまだありません。'
  }

  form.addEventListener('submit', event => {
    event.preventDefault()
    if (save.disabled) return
    const queued = enqueue({ action: 'save', values: {
      intervalMinutes: interval.valueAsNumber,
      autoSync: auto.checked,
      syncOnStartup: startup.checked,
      importNativeHistory: nativeHistory.checked,
      showReceivedTab: receivedTab.checked,
      ...Object.fromEntries(Object.entries(syncItems).map(([key, element]) => [key, element.checked]))
    } })
    if (!queued) return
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
    for (const [key, element] of Object.entries(syncItems)) element.checked = settings[key] !== false
    save.disabled = false
    const login = document.querySelector('[data-action="login"]')
    login.hidden = !settings.megaDirect
    login.textContent = settings.loggedIn ? 'MEGAに再ログイン' : 'MEGAにログイン'
    document.querySelector('[data-action="delete"]').hidden = !settings.megaDirect
    window.setSyncProcessing(settings.syncing, settings.syncStatus)
  }
  window.takeSyncSettings = () => {
    return pending.shift() || null
  }
  window.syncSettingsSaved = error => {
    status.dataset.error = String(Boolean(error))
    status.textContent = error || '設定を保存しました。'
    if (!error) receivedButton.disabled = !receivedTab.checked
    save.disabled = false
  }
})()
