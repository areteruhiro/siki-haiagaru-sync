module.exports.type = 'startup'
module.exports.meta = {
  name: 'siki-haiagaru-sync',
  description: 'SikiとChMateの閲覧履歴・お気に入り・既読位置をMEGAで同期します',
  version: require('./package.json').version,
  needVersion: '0.43.14'
}

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')
const { pathToFileURL } = require('url')

// -I omits the script directory. Add only the installed plugin directory.
function pythonScript(directory, script) {
  return ['-c', 'import runpy, sys; sys.path.insert(0, sys.argv.pop(1)); filename = sys.argv.pop(1); sys.argv[0] = filename; runpy.run_path(filename, run_name="__main__")', directory, script]
}

const SESSION_FILE = '.siki-haiagaru-mega-session.v1.enc'
const CREDENTIALS_FILE = '.siki-haiagaru-mega-credentials.v1.enc'
const CREDENTIALS_HEADER = 'SikiHaiagaruMegaCredentials:1\n'
let timer
let active = false
let running = false
let syncStatus = null
let megaStorage
let loginWindow
let loginPromptOpened = false
let syncAfterLogin = false
let settingsWindow
const historyWindows = new Map()
let pluginConfig
let megaRuntime
let removeSyncMenu

function readConfigFile(directory) {
  const file = path.join(directory, 'sync-config.json')
  const metadata = fs.lstatSync(file)
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16 * 1024) {
    throw new Error('sync-config.json must be a small regular file')
  }

  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function readConfig(directory) {
  const config = readConfigFile(directory)
  const backupDirectory = config.megaDirect === true ? null : requiredDirectory(config.backupDirectory)
  const exchangeDirectory = requiredDirectory(config.exchangeDirectory)
  const receivedDirectory = config.megaDirect === true ? null : requiredDirectory(config.receivedDirectory)
  const profileDirectory = config.profileDirectory
    ? requiredDirectory(config.profileDirectory)
    : path.resolve(directory, '..', '..')
  const minutes = config.intervalMinutes

  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440) {
    throw new Error('intervalMinutes must be from 5 through 1440')
  }
  if (exchangeDirectory === receivedDirectory) {
    throw new Error('receivedDirectory must be a separate existing folder')
  }
  if (config.megaDirect === true && !fs.existsSync(path.join(profileDirectory, 'pastlog.sqlite'))) {
    throw new Error('profileDirectory must contain the active Siki pastlog.sqlite')
  }
  const helperName = process.platform === 'win32' ? 'siki-sync-worker.exe' : 'siki-sync-worker'
  const helperPath = path.join(directory, helperName)
  const helper = fs.existsSync(helperPath) && fs.lstatSync(helperPath).isFile() ? helperPath : null
  if (!helper && (typeof config.pythonExecutable !== 'string' ||
      config.pythonExecutable.length < 1 || config.pythonExecutable.length > 1024 ||
      !/^(?:python(?:3(?:\.\d+)?)?|py)(?:\.exe)?$/i.test(path.basename(config.pythonExecutable)))) {
    throw new Error('pythonExecutable must be an executable path')
  }
  if (config.megaDirect !== undefined && typeof config.megaDirect !== 'boolean') {
    throw new Error('megaDirect must be a boolean')
  }
  if (config.megaDirect !== true && !backupDirectory) {
    throw new Error('backupDirectory is required when megaDirect is disabled')
  }

  const args = config.pythonArgs === undefined ? ['-I'] : config.pythonArgs
  const allowedArgs = new Set(['', '-3', '-I', '-3 -I'])
  if (!Array.isArray(args) || args.some(item => typeof item !== 'string') ||
      !allowedArgs.has(args.join(' '))) {
    throw new Error('pythonArgs may only be [], ["-3"], ["-I"] or ["-3", "-I"]')
  }

  return {
    backupDirectory,
    profileDirectory,
    exchangeDirectory,
    receivedDirectory,
    minutes,
    autoSync: config.autoSync !== false,
    syncOnStartup: config.syncOnStartup !== false,
    helper,
    pythonExecutable: config.pythonExecutable,
    pythonArgs: args,
    megaDirect: config.megaDirect === true
  }
}

function requiredDirectory(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 4096 ||
      /[\x00\r\n]/.test(value)) {
    throw new Error('A directory path is missing')
  }
  const resolved = path.resolve(value)
  const stat = fs.statSync(resolved)
  if (!stat.isDirectory()) throw new Error('Configured directory does not exist')
  return resolved
}

function runPythonOnce(directory, config) {
  const script = path.join(directory, 'siki_periodic.py')
  const args = (config.helper ? ['--worker', 'periodic'] : config.pythonArgs.concat(pythonScript(directory, script))).concat([
    config.backupDirectory,
    config.exchangeDirectory,
    config.receivedDirectory,
    '--minutes', String(config.minutes),
    '--once'
  ])

  return new Promise((resolve, reject) => {
    execFile(config.helper || config.pythonExecutable, args, {
      cwd: directory,
      shell: false,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 256 * 1024
    }, error => error ? reject(error) : resolve())
  })
}

function runProfileSync(directory, config, incomingFile) {
  const script = path.join(directory, 'siki_profile_sync.py')
  const args = (config.helper ? ['--worker', 'profile'] : config.pythonArgs.concat(pythonScript(directory, script))).concat([config.profileDirectory,
    config.exchangeDirectory, ...incomingFile])
  return new Promise((resolve, reject) => {
    execFile(config.helper || config.pythonExecutable, args, {
      cwd: directory,
      shell: false,
      windowsHide: true,
      timeout: 120000,
      maxBuffer: 256 * 1024
    }, error => error ? reject(error) : resolve())
  })
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

async function importPendingFavorites(directory, electron) {
  if (!electron || !electron.BrowserWindow) return
  const file = path.join(pluginConfig.exchangeDirectory, 'siki-pending-bookmarks.v2.json')
  let rows
  try {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) return
    rows = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (_error) { return }
  if (!Array.isArray(rows) || rows.length > 10000) return

  // Siki 0.43.14 exposes its own favorites command to renderer windows. Add only
  // missing favorites so existing folders and local classifications stay intact.
  for (const row of rows) {
    if (!active || typeof row.url !== 'string' || row.url.length > 2048 ||
        !Number.isInteger(row.bookmarkStar) || row.bookmarkStar < 1 || row.bookmarkStar > 5) continue
    const window = electron.BrowserWindow.getAllWindows()
      .find(candidate => candidate !== loginWindow && !candidate.isDestroyed() && !candidate.webContents.isLoading() &&
        candidate.webContents.getURL().startsWith('file:') &&
        !candidate.webContents.getURL().startsWith(pathToFileURL(directory + path.sep).href))
    if (!window) return
    try {
      window.webContents.send('renderExecCommand', `favorites:add.star${row.bookmarkStar}`, row.url, 1)
    } catch (_error) { return }
    await wait(5)
  }
}

function logFailure(message) {
  console.error(`[siki-haiagaru-sync] ${message}`)
}

function isExpiredMegaSession(error) {
  const message = error && typeof error.message === 'string' ? error.message : ''
  return /ESID\s*\(-15\)|invalid or expired user session/i.test(message)
}

async function runSync(directory, config) {
  if (!active) return 'inactive'
  if (running) return 'running'
  if (config.megaDirect && (!megaStorage || loginPromptOpened)) return 'login'
  running = true
  let outcome = '失敗'
  try {
    if (config.megaDirect) {
      const storage = megaRuntime.Storage.fromJSON({ ...megaStorage, options: { ...megaStorage.options, keepalive: false } })
      const { syncMegaSnapshot } = require('./mega-transport')
      try {
        const result = await syncMegaSnapshot(storage, config, async incoming => {
          await runProfileSync(directory, config, incoming)
          await importPendingFavorites(directory, megaRuntime.electron)
        })
        outcome = result.changed ? '成功' : '変更なし'
      } finally {
        storage.api.close()
      }
    } else {
      await runPythonOnce(directory, config)
      outcome = '成功'
    }
    return 'success'
  } catch (error) {
    if (config.megaDirect && isExpiredMegaSession(error) && megaRuntime) {
      outcome = 'MEGAへの再ログインが必要です'
      megaStorage = null
      try { fs.unlinkSync(sessionPath(directory)) } catch (_ignored) {}
      requestMegaLogin(directory, config, true)
      return 'login'
    }
    logFailure(config.megaDirect ? 'MEGA同期に失敗しました。設定・接続・Sikiログを確認してください。' : 'ローカル同期に失敗しました。設定とSikiログを確認してください。')
    return 'failed'
  } finally {
    running = false
    const next = { at: Date.now(), result: outcome }
    if (outcome === '成功' || outcome === '変更なし') next.lastSuccess = next.at
    else next.lastSuccess = syncStatus?.lastSuccess || 0
    syncStatus = next
    try {
      const file = path.join(config.exchangeDirectory, 'siki-sync-status.v1.json')
      const temporary = file + '.' + process.pid + '.' + Date.now() + '.tmp'
      const old = fs.existsSync(file) ? fs.lstatSync(file) : null
      if (old && (!old.isFile() || old.isSymbolicLink())) throw Error('Invalid status file')
      fs.writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
      try { fs.renameSync(temporary, file) }
      finally { try { fs.unlinkSync(temporary) } catch (_error) {} }
    } catch (_error) { logFailure('同期状況を保存できませんでした。') }
  }
}

function requestMegaLogin(directory, config, startSync = false) {
  if (!active || !megaRuntime) return false
  syncAfterLogin ||= startSync
  if (loginWindow && !loginWindow.isDestroyed()) {
    if (loginWindow.isMinimized()) loginWindow.restore()
    loginWindow.focus()
  } else {
    const { electron } = megaRuntime
    void openLoginWindow(electron, electron.safeStorage, sessionPath(directory), config, directory)
      .catch(() => {
        if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close()
        loginPromptOpened = false
        syncAfterLogin = false
        logFailure('MEGAログイン画面を開けませんでした。Sikiを再起動してください。')
      })
  }
  return true
}

async function runManualSync(electron, owner, directory, config) {
  const result = await runSync(directory, config)
  if (!active || result === 'inactive') return
  if (result === 'login' && requestMegaLogin(directory, config, true)) return
  const messages = {
    success: '同期が完了しました。',
    running: '同期はすでに実行中です。',
    login: 'MEGAログイン機能を初期化できませんでした。Sikiのログを確認してください。',
    failed: '同期に失敗しました。設定・接続・Sikiのログを確認してください。'
  }
  await showSyncMessage(electron, owner, messages[result], result === 'success' || result === 'running' ? 'info' : 'error')
}

async function showSyncMessage(electron, owner, message, type) {
  const options = { title: 'Siki・ChMate同期', type, message, buttons: ['OK'] }
  try {
    if (owner && !owner.isDestroyed()) await electron.dialog.showMessageBox(owner, options)
    else await electron.dialog.showMessageBox(options)
  } catch (_error) {
    logFailure(message)
  }
}

async function removeMergedHistory(electron, owner, config) {
  if (running || loginPromptOpened || !megaStorage) {
    await showSyncMessage(electron, owner, 'MEGAに接続し、同期が終わってから実行してください。', 'info')
    return
  }
  const confirmation = {
    title: '従来の統合ファイルを削除',
    type: 'warning',
    message: 'MEGA上の従来の統合同期ファイルを削除しますか？',
    detail: '送受信元の記録と端末の履歴・お気に入りは保持します。次回の同期で統合ファイルが再作成されます。',
    buttons: ['キャンセル', '削除'], defaultId: 0, cancelId: 0
  }
  const answer = owner && !owner.isDestroyed() ? await electron.dialog.showMessageBox(owner, confirmation)
    : await electron.dialog.showMessageBox(confirmation)
  if (answer.response !== 1) return
  if (!active || running || loginPromptOpened || !megaStorage) return
  running = true
  try {
    const storage = megaRuntime.Storage.fromJSON({ ...megaStorage, options: { ...megaStorage.options, keepalive: false } })
    try {
      const count = await require('./mega-transport').deleteMergedSnapshots(storage, config)
      await showSyncMessage(electron, owner, count + '件の統合ファイルを削除しました。', 'info')
    } finally { storage.api.close() }
  } catch (_error) {
    await showSyncMessage(electron, owner, '統合ファイルの削除を完了できませんでした。', 'error')
  } finally { running = false }
}

function installSyncMenu(directory, config) {
  const electron = require('electron')
  const { Menu, dialog } = electron
  if (!Menu || !dialog) return
  const original = Menu.buildFromTemplate
  const menuId = 'siki-haiagaru-sync.tools'
  function buildWithSync(template) {
    // Siki 0.43.14 uses the same template for the hamburger and native menus.
    // Check the Tools commands so other menus built by Electron pass through.
    const tools = template.find(item => Array.isArray(item?.submenu) &&
      item.submenu.some(action => action.command === 'sync:setting') &&
      item.submenu.some(action => action.command === 'core:window.open.dataviewer'))
    if (!active || !tools || tools.submenu.some(item => item.id === menuId)) {
      return original.call(this, template)
    }
    const item = {
      id: menuId,
      label: 'Siki・ChMate同期',
      submenu: [{
        label: '今すぐ同期',
        click: (_entry, owner) => { void runManualSync(electron, owner, directory, config) }
      }, {
        label: '同期設定',
        click: () => {
          void openSyncSettings(electron, directory, config).catch(() => {
            logFailure('同期設定の画面を開けませんでした。')
          })
        }
      }]
    }
    item.submenu.push({
      label: '同期したスレ／板',
      submenu: [
        { label: '送信したスレ／板', click: () => openHistoryWindow(electron, directory, config, 'sent') },
        { label: 'スマホ側から受信したスレ／板', click: () => openHistoryWindow(electron, directory, config, 'received') },
        { label: '同期済み全体（出所不明を含む）', click: () => openHistoryWindow(electron, directory, config, 'all') }
      ]
    })
    if (config.megaDirect) item.submenu.push({
      label: megaStorage ? 'MEGAに再ログイン' : 'MEGAにログイン',
      click: (_entry, owner) => {
        if (!active) return
        if (running) {
          void showSyncMessage(electron, owner, '同期が終わってからMEGAにログインしてください。', 'info')
        } else if (!requestMegaLogin(directory, config)) {
          void showSyncMessage(electron, owner, 'MEGAログイン機能を初期化できませんでした。Sikiのログを確認してください。', 'error')
        }
      }
    })
    if (config.megaDirect) item.submenu.push({
      label: '従来の統合ファイルを削除',
      click: (_entry, owner) => {
        void removeMergedHistory(electron, owner, config).catch(() => logFailure('統合ファイルの削除を完了できませんでした。'))
      }
    })
    const submenu = [...tools.submenu]
    const syncIndex = submenu.findIndex(action => action.command === 'sync:setting')
    submenu.splice(syncIndex + 1, 0, item)
    return original.call(this, template.map(entry => entry === tools ? { ...tools, submenu } : entry))
  }
  Menu.buildFromTemplate = buildWithSync
  return () => {
    if (Menu.buildFromTemplate === buildWithSync) Menu.buildFromTemplate = original
  }
}

function boardOf(url) {
  try {
    const parsed = new URL(url)
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password ||
        parsed.port || parsed.search || parsed.hash || !parsed.hostname.includes('.')) return null
    const match = /^\/(test|bbs)\/read[.]cgi\/([A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?)\/[0-9]+\/?$/.exec(parsed.pathname)
    if (!match || (match[1] === 'test') === match[2].includes('/')) return null
    return parsed.origin + '/' + match[2] + '/'
  } catch (_error) { return null }
}

async function openHistoryWindow(electron, directory, config, kind) {
  try {
    const titles = { sent: '送信したスレ／板', received: 'スマホ側から受信したスレ／板',
      all: '同期済み全体（出所不明を含む）' }
    const files = { sent: 'siki-origin-sent.v1.json', received: 'siki-origin-received.v1.json',
      all: 'siki-sync-data.v2.json' }
    const prior = historyWindows.get(kind)
    if (prior && !prior.isDestroyed()) {
      if (prior.isMinimized()) prior.restore()
      prior.focus()
      return
    }
    const file = path.join(config.exchangeDirectory, files[kind])
    let rows = [], updatedAt = 0
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) throw Error('Invalid history state')
      const doc = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (doc.format !== 'siki-haiagaru-sync' || doc.version !== 2 ||
          !Array.isArray(doc.threads) || doc.threads.length > 10000) throw Error('Invalid history format')
      rows = doc.threads.flatMap(row => {
        const board = typeof row?.url === 'string' && row.url.length <= 2048 ? boardOf(row.url) : null
        if (!board) return []
        return [{ url: row.url, board, title: typeof row.title === 'string' ? row.title.slice(0, 512) : '',
          updatedAt: Math.max(Number(row.lastOpenedAtMs) || 0, Number(row.positionUpdatedAtMs) || 0),
          star: Number(row.bookmarkStar) || 0, read: Number(row.readCount) || 0 }]
      })
      updatedAt = stat.mtimeMs
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const win = new electron.BrowserWindow({
      width: 840, height: 640, minWidth: 500, minHeight: 400,
      title: titles[kind], show: false, autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false }
    })
    historyWindows.set(kind, win)
    const targets = new Set(rows.flatMap(row => [row.url, row.board]))
    let poll
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    win.once('closed', () => {
      clearInterval(poll)
      if (historyWindows.get(kind) === win) historyWindows.delete(kind)
    })
    try {
      await win.loadFile(path.join(directory, 'sync-history.html'))
      await win.webContents.executeJavaScript(`window.loadSyncHistory(${JSON.stringify({ title: titles[kind], rows, updatedAt, syncStatus })})`)
      win.show()
    } catch (error) {
      if (!win.isDestroyed()) win.close()
      throw error
    }
    let polling = false
    poll = setInterval(async () => {
      if (!active || win.isDestroyed() || polling) return
      polling = true
      try {
        const target = await win.webContents.executeJavaScript('window.takeHistoryTarget()')
        if (!targets.has(target)) return
        const host = electron.BrowserWindow.getAllWindows().find(candidate =>
          !candidate.isDestroyed() && !candidate.webContents.isLoading() &&
          /[/\\]index[.]html(?:$|[?#])/.test(candidate.webContents.getURL()) &&
          !candidate.webContents.getURL().startsWith(pathToFileURL(directory + path.sep).href))
        if (!host) {
          await showSyncMessage(electron, win, 'Sikiのメイン画面を開いてください。', 'info')
          return
        }
        host.webContents.send('renderExecCommand', 'uri:request', target)
        if (host.isMinimized()) host.restore()
        host.focus()
      } catch (_error) {
        // A closed history window must not affect Siki.
      } finally { polling = false }
    }, 250)
  } catch (_error) {
    logFailure('同期履歴の画面を開けませんでした。')
    await showSyncMessage(electron, null, '同期履歴を読み込めませんでした。', 'error')
  }
}

function scheduleSync(directory, config) {
  clearInterval(timer)
  timer = active && config.autoSync
    ? setInterval(() => { void runSync(directory, config) }, config.minutes * 60 * 1000)
    : undefined
}

function saveSyncSettings(directory, config, values) {
  const { intervalMinutes, autoSync, syncOnStartup } = values
  if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 1440 ||
      typeof autoSync !== 'boolean' || typeof syncOnStartup !== 'boolean') {
    throw new RangeError('Invalid sync schedule')
  }
  const saved = readConfigFile(directory)
  const text = JSON.stringify({ ...saved, intervalMinutes, autoSync, syncOnStartup }, null, 2) + '\n'
  if (Buffer.byteLength(text) > 16 * 1024) throw new Error('Sync config is too large')
  const file = path.join(directory, 'sync-config.json')
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(temporary, file)
  } finally {
    try { fs.unlinkSync(temporary) } catch (_ignored) {}
  }
  const timerChanged = intervalMinutes !== config.minutes || autoSync !== config.autoSync
  Object.assign(config, { minutes: intervalMinutes, autoSync, syncOnStartup })
  if (timerChanged) scheduleSync(directory, config)
}

async function openSyncSettings(electron, directory, config) {
  if (!active) return
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (settingsWindow.isMinimized()) settingsWindow.restore()
    settingsWindow.focus()
    return
  }
  const win = new electron.BrowserWindow({
    width: 480,
    height: 450,
    minWidth: 400,
    minHeight: 390,
    show: false,
    autoHideMenuBar: true,
    title: 'Siki・ChMate 同期設定',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, devTools: false }
  })
  settingsWindow = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  let poll
  win.once('closed', () => {
    clearInterval(poll)
    if (settingsWindow === win) settingsWindow = null
  })
  try {
    await win.loadFile(path.join(directory, 'sync-settings.html'))
    const { minutes, autoSync, syncOnStartup } = config
    await win.webContents.executeJavaScript(`window.loadSyncSettings(${JSON.stringify({
      intervalMinutes: minutes, autoSync, syncOnStartup
    })})`)
    win.show()
  } catch (error) {
    if (!win.isDestroyed()) win.close()
    throw error
  }
  let polling = false
  poll = setInterval(async () => {
    if (!active || win.isDestroyed() || polling) return
    polling = true
    try {
      const values = await win.webContents.executeJavaScript('window.takeSyncSettings()')
      if (!values || !active || win.isDestroyed()) return
      let error = ''
      try {
        saveSyncSettings(directory, config, values)
      } catch (failure) {
        error = failure instanceof RangeError ? '同期間隔は5〜1440分の整数で指定してください。'
          : '設定を保存できませんでした。プラグインのフォルダを確認してください。'
      }
      await win.webContents.executeJavaScript(`window.syncSettingsSaved(${JSON.stringify(error)})`)
    } catch (_error) {
      // The settings window can be closed while it is being polled.
    } finally {
      polling = false
    }
  }, 250)
}

function safeStorageCanPersist(safeStorage) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false
    const backend = typeof safeStorage.getSelectedStorageBackend === 'function'
      ? safeStorage.getSelectedStorageBackend()
      : ''
    if (backend === 'basic_text') return false
    if (process.platform === 'linux' && !backend) return false
    return true
  } catch (_error) {
    return false
  }
}

function sessionPath(directory) {
  return path.join(directory, SESSION_FILE)
}

function loadCredentials(safeStorage, file) {
  try {
    const metadata = fs.lstatSync(file)
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16384) return null
    const envelope = fs.readFileSync(file, 'utf8')
    if (!envelope.startsWith(CREDENTIALS_HEADER)) return null
    const data = Buffer.from(envelope.slice(CREDENTIALS_HEADER.length).trim(), 'base64')
    const value = JSON.parse(safeStorage.decryptString(data))
    if (typeof value.email !== 'string' || value.email.length < 1 || value.email.length > 320 ||
        typeof value.password !== 'string' || value.password.length < 1 || value.password.length > 1024) return null
    return { email: value.email, password: value.password }
  } catch (_error) { return null }
}

function removeCredentials(file) {
  try { fs.unlinkSync(file) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function saveCredentials(safeStorage, file, email, password) {
  if (!safeStorageCanPersist(safeStorage)) throw new Error('Credential encryption unavailable')
  const data = safeStorage.encryptString(JSON.stringify({ email, password }))
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, CREDENTIALS_HEADER + data.toString('base64') + '\n', { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(temporary, file)
  } finally {
    try { fs.unlinkSync(temporary) } catch (_error) {}
  }
}

function loadSession(safeStorage, file) {
  if (!fs.existsSync(file)) return null
  const metadata = fs.lstatSync(file)
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 96 * 1024) {
    throw new Error('Stored MEGA session file is not safe')
  }
  const envelope = fs.readFileSync(file, 'utf8')
  if (!envelope.startsWith('SikiHaiagaruMegaSession:1\n')) {
    throw new Error('Stored MEGA session format is not supported')
  }
  const ciphertext = Buffer.from(envelope.slice('SikiHaiagaruMegaSession:1\n'.length).trim(), 'base64')
  if (!ciphertext.length || ciphertext.length > 64 * 1024) throw new Error('Stored MEGA session is invalid')
  const session = JSON.parse(safeStorage.decryptString(ciphertext))
  if (!session || typeof session !== 'object' || typeof session.sid !== 'string' || typeof session.key !== 'string') {
    throw new Error('Stored MEGA session is invalid')
  }
  if (session.options && typeof session.options === 'object') {
    delete session.options.email
    delete session.options.password
    delete session.options.secondFactorCode
  }
  return session
}

function saveSession(safeStorage, file, storage) {
  if (fs.existsSync(file)) {
    const metadata = fs.lstatSync(file)
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('Stored MEGA session path is not a regular file')
  }
  const session = storage.toJSON()
  session.options = Object.assign({}, session.options)
  delete session.options.email
  delete session.options.password
  delete session.options.secondFactorCode
  const ciphertext = safeStorage.encryptString(JSON.stringify(session))
  const body = `SikiHaiagaruMegaSession:1\n${Buffer.from(ciphertext).toString('base64')}\n`
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temporary, body, { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(temporary, file)
  } finally {
    try { fs.unlinkSync(temporary) } catch (_error) {}
  }
}

async function openLoginWindow(electron, safeStorage, file, config, directory) {
  if (loginPromptOpened || !active) return
  loginPromptOpened = true
  await electron.app.whenReady()
  if (!active) return

  const win = new electron.BrowserWindow({
    width: 460,
    height: 720,
    minWidth: 420,
    minHeight: 560,
    resizable: true,
    show: false,
    autoHideMenuBar: true,
    title: 'Siki・ChMate MEGA同期',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: false,
      devTools: false,
      partition: `siki-haiagaru-mega-login-${Date.now()}-${Math.random().toString(16).slice(2)}`
    }
  })
  loginWindow = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.once('ready-to-show', () => { if (!win.isDestroyed()) win.show() })
  win.on('closed', () => {
    if (loginWindow === win) {
      loginWindow = null
      loginPromptOpened = false
      syncAfterLogin = false
    }
  })
  await win.loadFile(path.join(__dirname, 'mega-login.html'))

  const encrypted = safeStorageCanPersist(safeStorage)
  const credentialsFile = path.join(directory, CREDENTIALS_FILE)
  const persistMessage = encrypted
    ? 'ログイン情報の保存は任意です。保存した情報は再ログインの入力欄に復元されます。'
    : 'OSの安全な資格情報ストアが使えないため、ログイン状態は再起動後に保持されません。'
  await win.webContents.executeJavaScript(`window.configureSikiMegaCredentials(${JSON.stringify({
    available: encrypted, saved: encrypted ? loadCredentials(safeStorage, credentialsFile) : null
  })})`)
  await setLoginStatus(win, persistMessage)

  let polling = false
  const poll = setInterval(async () => {
    if (!active || win.isDestroyed() || polling) return
    polling = true
    try {
      const { request, forget } = await win.webContents.executeJavaScript(
        `(() => {
          const request = window.__sikiMegaCredentials || null;
          const forget = window.__sikiMegaForget === true;
          window.__sikiMegaCredentials = null;
          window.__sikiMegaForget = false;
          return { request, forget };
        })()`)
      if (forget) {
        try {
          removeCredentials(credentialsFile)
          await win.webContents.executeJavaScript('window.sikiMegaCredentialsDeleted()')
          await setLoginStatus(win, '保存済みのログイン情報を削除しました。')
        } catch (_error) {
          await setLoginStatus(win, '保存済みのログイン情報を削除できませんでした。', true)
          return
        }
      }
      if (!request) return
      const email = typeof request.email === 'string' ? request.email.trim().slice(0, 320) : ''
      const password = typeof request.password === 'string' ? request.password.slice(0, 1024) : ''
      const secondFactorCode = typeof request.secondFactorCode === 'string' ? request.secondFactorCode.trim().slice(0, 32) : ''
      request.email = ''
      request.password = ''
      request.secondFactorCode = ''
      if (!email || !password) {
        await setLoginStatus(win, 'メールアドレスとパスワードを入力してください。', true)
        return
      }

      try {
        await setLoginStatus(win, 'MEGAへログインしています…')
        const { Storage } = megaRuntime
        const storage = new Storage({
          email,
          password,
          secondFactorCode: secondFactorCode || undefined,
          userAgent: `Siki-Haiagaru-Sync/${module.exports.meta.version}`,
          keepalive: false,
          autoload: false
        })
        await storage.ready
        if (storage.options && typeof storage.options === 'object') {
          delete storage.options.email
          delete storage.options.password
          delete storage.options.secondFactorCode
        }
        if (!active || win.isDestroyed()) {
          storage.api.close()
          return
        }
        const session = storage.toJSON()
        storage.api.close()
        let persisted = false
        let credentialsUpdated = true
        try {
          if (encrypted) {
            saveSession(safeStorage, file, storage)
            persisted = true
          }
        } catch (_error) { /* The in-memory session can still be used. */ }
        if (!persisted) {
          // Do not silently restore the old account on the next Siki startup.
          try {
            fs.unlinkSync(file)
          } catch (error) {
            if (error.code !== 'ENOENT') {
              await setLoginStatus(win, '保存済みの接続を置き換えられませんでした。以前の接続を維持します。', true)
              return
            }
          }
        }
        clearInterval(poll)
        megaStorage = session
        try {
          if (encrypted && request.save === true) saveCredentials(safeStorage, credentialsFile, email, password)
          else removeCredentials(credentialsFile)
        } catch (_error) {
          credentialsUpdated = false
        }
        const startSync = syncAfterLogin
        syncAfterLogin = false
        const message = !credentialsUpdated
          ? 'ログインしました。PCへのログイン情報の保存または削除を完了できませんでした。'
          : persisted ? (startSync ? 'ログインしました。同期を開始します。' : 'ログインしました。')
            : 'ログインしました。次回起動時に再ログインが必要です。'
        await setLoginStatus(win, message)
        setTimeout(() => {
          if (!win.isDestroyed()) win.close()
          if (active && startSync) void runSync(directory, config)
        }, persisted && credentialsUpdated ? 900 : 3000)
      } catch (_error) {
        await setLoginStatus(win, 'ログインできませんでした。入力内容、2段階認証コード、通信状態を確認してください。', true)
      }
    } catch (_error) {
      // A closed or reloaded login window must not affect Siki.
    } finally {
      polling = false
    }
  }, 250)
  win.on('closed', () => clearInterval(poll))
}

function setLoginStatus(win, message, isError = false) {
  if (!win || win.isDestroyed()) return Promise.resolve()
  const encoded = JSON.stringify({ message, isError })
  return win.webContents.executeJavaScript(`window.setSikiMegaStatus(${encoded})`, true).catch(() => {})
}

async function initializeDirectMega(directory, config) {
  try {
    const electron = require('electron')
    const Storage = require('megajs').Storage
    if (!electron || !electron.BrowserWindow || !electron.safeStorage || typeof Storage !== 'function') {
      throw new Error('Required Siki runtime APIs are unavailable')
    }
    megaRuntime = { electron, Storage }
    const file = sessionPath(directory)
    try {
      const stored = loadSession(electron.safeStorage, file)
      if (stored) {
        megaStorage = stored
        if (active && config.syncOnStartup) void runSync(directory, config)
        return
      }
    } catch (_error) {
      try { fs.unlinkSync(file) } catch (_ignored) {}
    }
    requestMegaLogin(directory, config, config.syncOnStartup)
  } catch (_error) {
    logFailure('MEGAログイン機能を初期化できませんでした。プラグイン依存関係とSikiのバージョンを確認してください。')
  }
}

module.exports.mainScript = async (_settings, _tools) => {
  const directory = __dirname
  try {
    pluginConfig = readConfig(directory)
    try {
      const file = path.join(pluginConfig.exchangeDirectory, 'siki-sync-status.v1.json')
      const stat = fs.lstatSync(file)
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size < 4096) {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (typeof data.result === 'string' && Number.isSafeInteger(data.at)) syncStatus = data
      }
    } catch (_error) {}
    active = true
    try {
      removeSyncMenu = installSyncMenu(directory, pluginConfig)
    } catch (_error) {
      logFailure('「今すぐ同期」メニューを追加できませんでした。')
    }
    process.once('exit', module.exports.stop)
    scheduleSync(directory, pluginConfig)
    if (pluginConfig.megaDirect) {
      // Do not hold Siki's startup while the user signs in or the network is contacted.
      void initializeDirectMega(directory, pluginConfig)
    } else if (pluginConfig.syncOnStartup) {
      void runSync(directory, pluginConfig)
    }
  } catch (_error) {
    logFailure('sync-config.jsonを読み込めません。READMEの設定手順を確認してください。')
  }
}

module.exports.stop = () => {
  active = false
  if (timer) clearInterval(timer)
  removeSyncMenu?.()
  removeSyncMenu = null
  if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close()
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close()
  for (const win of historyWindows.values()) if (!win.isDestroyed()) win.close()
  historyWindows.clear()
  loginWindow = null
  settingsWindow = null
  syncAfterLogin = false
  loginPromptOpened = false
  megaStorage = null
}
