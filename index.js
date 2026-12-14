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
let megaStorage
let loginWindow
let loginPromptOpened = false
let pluginConfig
let megaRuntime

function readConfig(directory) {
  const file = path.join(directory, 'sync-config.json')
  const metadata = fs.lstatSync(file)
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16 * 1024) {
    throw new Error('sync-config.json must be a small regular file')
  }

  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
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
  if (!active || running) return
  running = true
  try {
    if (config.megaDirect) {
      if (!megaStorage) return
      const storage = megaRuntime.Storage.fromJSON({ ...megaStorage, options: { ...megaStorage.options, keepalive: false } })
      const { syncMegaSnapshot } = require('./mega-transport')
      try {
        await syncMegaSnapshot(storage, config, async incoming => {
          await runProfileSync(directory, config, incoming)
          await importPendingFavorites(directory, megaRuntime.electron)
        })
      } finally {
        storage.api.close()
      }
    } else {
      await runPythonOnce(directory, config)
    }
  } catch (error) {
    if (config.megaDirect && isExpiredMegaSession(error) && megaRuntime) {
      megaStorage = null
      try { fs.unlinkSync(sessionPath(directory)) } catch (_ignored) {}
      loginPromptOpened = false
      void openLoginWindow(megaRuntime.electron, megaRuntime.electron.safeStorage,
        sessionPath(directory), config, directory).catch(() => {
        logFailure('MEGA再ログイン画面を開けませんでした。Sikiを再起動してください。')
      })
      return
    }
    logFailure(config.megaDirect ? 'MEGA同期に失敗しました。設定・接続・Sikiログを確認してください。' : 'ローカル同期に失敗しました。設定とSikiログを確認してください。')
  } finally {
    running = false
  }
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
  win.on('closed', () => { if (loginWindow === win) loginWindow = null })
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
        clearInterval(poll)
        megaStorage = storage.toJSON()
        storage.api.close()
        let persisted = false
        let credentialsUpdated = true
        try {
          if (encrypted) {
            saveSession(safeStorage, file, storage)
            persisted = true
          }
        } catch (_error) { /* The in-memory session can still be used. */ }
        try {
          if (encrypted && request.save === true) saveCredentials(safeStorage, credentialsFile, email, password)
          else removeCredentials(credentialsFile)
        } catch (_error) {
          credentialsUpdated = false
        }
        const message = !credentialsUpdated
          ? 'ログインしました。PCへのログイン情報の保存または削除を完了できませんでした。'
          : persisted ? 'ログインしました。同期を開始します。'
            : 'ログインしました。次回起動時に再ログインが必要です。'
        await setLoginStatus(win, message)
        setTimeout(() => {
          if (!win.isDestroyed()) win.close()
          if (active) void runSync(directory, config)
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
        if (active) void runSync(directory, config)
        return
      }
    } catch (_error) {
      try { fs.unlinkSync(file) } catch (_ignored) {}
    }
    await openLoginWindow(electron, electron.safeStorage, file, config, directory)
  } catch (_error) {
    logFailure('MEGAログイン機能を初期化できませんでした。プラグイン依存関係とSikiのバージョンを確認してください。')
  }
}

module.exports.mainScript = async (_settings, _tools) => {
  const directory = __dirname
  try {
    pluginConfig = readConfig(directory)
    active = true
    process.once('exit', () => {
      active = false
      if (timer) clearInterval(timer)
      if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close()
    })
    timer = setInterval(() => { void runSync(directory, pluginConfig) }, pluginConfig.minutes * 60 * 1000)
    if (pluginConfig.megaDirect) {
      // Do not hold Siki's startup while the user signs in or the network is contacted.
      void initializeDirectMega(directory, pluginConfig)
    } else {
      void runSync(directory, pluginConfig)
    }
  } catch (_error) {
    logFailure('sync-config.jsonを読み込めません。READMEの設定手順を確認してください。')
  }
}

module.exports.stop = () => {
  active = false
  if (timer) clearInterval(timer)
  if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close()
  loginWindow = null
  megaStorage = null
}
