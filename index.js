module.exports.type = 'startup'
module.exports.meta = {
  name: 'siki-haiagaru-sync',
  description: 'ユーザーが指定した交換フォルダを一定間隔で確認します',
  version: '1.0.0',
  needVersion: '0.43.14'
}

const fs = require('fs')
const path = require('path')
const { execFile } = require('child_process')

let timer
let active = false
let running = false

function readConfig(directory) {
  const file = path.join(directory, 'sync-config.json')
  const metadata = fs.lstatSync(file)
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 16 * 1024) {
    throw new Error('sync-config.json must be a small regular file')
  }

  const config = JSON.parse(fs.readFileSync(file, 'utf8'))
  const backupDirectory = requiredDirectory(config.backupDirectory)
  const exchangeDirectory = requiredDirectory(config.exchangeDirectory)
  const receivedDirectory = requiredDirectory(config.receivedDirectory)
  const minutes = config.intervalMinutes

  if (!Number.isInteger(minutes) || minutes < 15 || minutes > 1440) {
    throw new Error('intervalMinutes must be from 15 through 1440')
  }
  if (exchangeDirectory === receivedDirectory) {
    throw new Error('receivedDirectory must be a separate existing folder')
  }
  if (typeof config.pythonExecutable !== 'string' ||
      config.pythonExecutable.length < 1 || config.pythonExecutable.length > 1024 ||
      !/[\\/](python3?|python\.exe|python3\.exe|py\.exe)$|^(python3?|python|py)$/i.test(config.pythonExecutable)) {
    throw new Error('pythonExecutable must be an executable path')
  }

  const args = config.pythonArgs === undefined ? ['-I'] : config.pythonArgs
  const allowedArgs = new Set(['', '-3', '-I', '-3 -I'])
  if (!Array.isArray(args) || args.some(item => typeof item !== 'string') ||
      !allowedArgs.has(args.join(' '))) {
    throw new Error('pythonArgs may only be [], ["-3"], ["-I"] or ["-3", "-I"]')
  }

  return {
    backupDirectory,
    exchangeDirectory,
    receivedDirectory,
    minutes,
    pythonExecutable: config.pythonExecutable,
    pythonArgs: args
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

function runSync(directory, config) {
  if (!active || running) return
  running = true
  const script = path.join(directory, 'siki_periodic.py')
  const args = config.pythonArgs.concat([
    script,
    config.backupDirectory,
    config.exchangeDirectory,
    config.receivedDirectory,
    '--minutes', String(config.minutes),
    '--once'
  ])

  execFile(config.pythonExecutable, args, {
    cwd: directory,
    shell: false,
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 256 * 1024
  }, error => {
    running = false
    if (error && active) console.error('[siki-haiagaru-sync] Sync check failed')
  })
}

module.exports.mainScript = async (_settings, tools) => {
  const directory = __dirname
  try {
    const config = readConfig(directory)
    active = true
    runSync(directory, config)
    timer = setInterval(() => runSync(directory, config), config.minutes * 60 * 1000)
    process.once('exit', () => {
      active = false
      if (timer) clearInterval(timer)
    })
  } catch (_error) {
    console.error('[siki-haiagaru-sync] Configure sync-config.json to start')
  }
}

module.exports.stop = () => {
  active = false
  if (timer) clearInterval(timer)
}
