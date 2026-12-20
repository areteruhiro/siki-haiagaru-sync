const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { createReadStream } = require('fs')
const { pipeline } = require('stream/promises')

const FORMAT = 'siki-haiagaru-reading-history'
const VERSION = 1
const SYNC_FORMAT = 'siki-haiagaru-sync'
const SYNC_VERSION = 2
const MAX_EXCHANGE_BYTES = 8 * 1024 * 1024
const MAX_ROWS = 10000
const SIKI_NAME = /^siki-reading-history(?:-([0-9]{13}))?[.]v1[.]json$/
const CHMATE_NAME = /^chmate-reading-history(?:-([0-9]{13}))?[.]v1[.]json$/
const SYNC_NAME = /^haiagaru-siki-sync-([0-9]{13})(?:-[a-f0-9]{4})?[.]v2[.]json$/
const SYNC_LOCAL_NAME = 'siki-sync-data.v2.json'
const ORIGIN_NAME = /^haiagaru-siki-origin-(pc|phone)-([a-f0-9]{32})-([0-9]{13})-[a-f0-9]{4}[.]v1[.]json$/
const ORIGIN_LOCAL = 'siki-origin-local.v1.json'
const ORIGIN_SENT = 'siki-origin-sent.v1.json'
const ORIGIN_RECEIVED = 'siki-origin-received.v1.json'

function digest(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function validateDocument(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1 || buffer.length > MAX_EXCHANGE_BYTES) {
    throw new Error('History exchange file size is outside the allowed range')
  }
  const document = JSON.parse(buffer.toString('utf8'))
  if (!document || document.format !== FORMAT || document.version !== VERSION ||
      !Array.isArray(document.entries) || document.entries.length > MAX_ROWS) {
    throw new Error('History exchange file format is not supported')
  }
  return document
}

function validateSyncDocument(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1 || buffer.length > MAX_EXCHANGE_BYTES) {
    throw new Error('Sync exchange file size is outside the allowed range')
  }
  const doc = JSON.parse(buffer.toString('utf8'))
  if (!doc || doc.format !== SYNC_FORMAT || doc.version !== SYNC_VERSION ||
      !Array.isArray(doc.threads) || doc.threads.length > MAX_ROWS) {
    throw new Error('Sync exchange file format is not supported')
  }
  for (const row of doc.threads) {
    if (!row || typeof row.url !== 'string' || row.url.length > 2048 ||
        typeof row.title !== 'string' || row.title.length > 2048 ||
        !Number.isSafeInteger(row.lastOpenedAtMs) || row.lastOpenedAtMs < 0 ||
        !Number.isInteger(row.bookmarkStar) || row.bookmarkStar < 0 || row.bookmarkStar > 5 ||
        !Number.isInteger(row.readCount) || row.readCount < -1 || row.readCount > 2147483647 ||
        !Number.isSafeInteger(row.positionUpdatedAtMs) || row.positionUpdatedAtMs < 0) {
      throw new Error('Sync exchange row is invalid')
    }
    let url
    try { url = new URL(row.url) } catch (_error) { throw new Error('Sync thread URL is invalid') }
    if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.port || url.username || url.password ||
        url.search || url.hash || !/^\/(?:test|bbs)\/read\.cgi\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?\/[0-9]{1,18}(?:\/[0-9]+)?\/?$/.test(url.pathname)) {
      throw new Error('Sync thread URL is outside the supported format')
    }
  }
  return doc
}

function syncDigest(buffer) {
  const doc = validateSyncDocument(buffer)
  const rows = doc.threads.map(row => ({
    url: row.url,
    title: row.title,
    lastOpenedAtMs: row.lastOpenedAtMs,
    bookmarkStar: row.bookmarkStar,
    readCount: row.readCount,
    positionUpdatedAtMs: row.positionUpdatedAtMs
  })).sort((a, b) => a.url < b.url ? -1 : a.url > b.url ? 1 : 0)
  return digest(Buffer.from(JSON.stringify({ format: SYNC_FORMAT, version: SYNC_VERSION, threads: rows }), 'utf8'))
}

function timestamp(file) {
  if (file.timestamp instanceof Date) return file.timestamp.getTime()
  if (typeof file.timestamp === 'number' && Number.isFinite(file.timestamp)) {
    return file.timestamp < 100000000000 ? Math.floor(file.timestamp * 1000) : file.timestamp
  }
  const match = file.name.match(/-([0-9]{13})[.]v1[.]json$/)
  return match ? Number(match[1]) : 0
}

function newest(files, pattern) {
  return files
    .filter(file => file && file.directory !== true && pattern.test(file.name) &&
      Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_EXCHANGE_BYTES)
    .sort((a, b) => timestamp(b) - timestamp(a) || a.name.localeCompare(b.name))[0] || null
}

async function childFolder(parent, name, create) {
  const matches = (Array.isArray(parent.children) ? parent.children : [])
    .filter(file => file.name === name)
  if (matches.length > 1) throw new Error(`MEGA folder '${name}' is ambiguous`)
  if (matches.length === 1) {
    if (matches[0].directory !== true) throw new Error(`MEGA path '${name}' is not a folder`)
    return matches[0]
  }
  return create ? parent.mkdir(name) : null
}

async function ensureSikiFolder(storage) {
  const root = storage.root
  if (!root || root.directory !== true) throw new Error('MEGA root folder is unavailable')
  const haiagaru = await childFolder(root, 'Haiagaru', true)
  return childFolder(haiagaru, 'SikiSync', true)
}

async function readRemote(file) {
  const contents = await file.downloadBuffer({ forceHttps: true, maxConnections: 1 })
  if (!Buffer.isBuffer(contents) || contents.length !== file.size || contents.length > MAX_EXCHANGE_BYTES) {
    throw new Error('MEGA history download size did not match')
  }
  validateDocument(contents)
  return contents
}

async function readRemoteSync(file) {
  const contents = await file.downloadBuffer({ forceHttps: true, maxConnections: 1 })
  if (!Buffer.isBuffer(contents) || contents.length !== file.size || contents.length > MAX_EXCHANGE_BYTES) {
    throw new Error('MEGA sync download size did not match')
  }
  validateSyncDocument(contents)
  return contents
}

function safeLocalFile(directory, name) {
  if (!/^(?:siki-reading-history[.]v1[.]json|chmate-reading-history(?:-[0-9]{13})?[.]v1[.]json|siki-sync-data[.]v2[.]json|siki-sync-input(?:-[0-9]+)?[.]v2[.]json|siki-origin-(?:local|sent|received)[.]v1[.]json)$/.test(name)) {
    throw new Error('Unexpected local history filename')
  }
  const destination = path.join(directory, name)
  if (path.dirname(destination) !== path.resolve(directory)) throw new Error('Unsafe local history path')
  return destination
}

function replaceLocalFile(directory, name, contents) {
  const destination = safeLocalFile(directory, name)
  const old = fs.existsSync(destination) ? fs.lstatSync(destination) : null
  if (old && (!old.isFile() || old.isSymbolicLink())) throw new Error('Local history path is not a regular file')
  const temporary = path.join(directory, `.${name}.${process.pid}.${Date.now()}.tmp`)
  fs.writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 })
  try {
    fs.renameSync(temporary, destination)
  } finally {
    try { fs.unlinkSync(temporary) } catch (_error) {}
  }
  return destination
}

async function uploadSikiSnapshot(folder, filePath, contents) {
  let timestampValue = Date.now()
  const names = new Set((folder.children || []).map(file => file.name))
  let name
  do {
    name = `haiagaru-siki-sync-${String(timestampValue).padStart(13, '0')}.v2.json`
    timestampValue += 1
  } while (names.has(name))

  const upload = folder.upload({ name, size: contents.length, forceHttps: true })
  const [, uploaded] = await Promise.all([pipeline(createReadStream(filePath), upload), upload.complete])
  if (!uploaded || uploaded.size !== contents.length) throw new Error('MEGA upload size did not match')
  const verification = await readRemoteSync(uploaded)
  if (digest(verification) !== digest(contents)) throw new Error('MEGA upload verification failed')
  return uploaded
}

function mergeOriginDocuments(documents) {
  const merged = new Map()
  for (const doc of documents) for (const row of doc.threads) {
    const old = merged.get(row.url)
    if (!old) { merged.set(row.url, { ...row }); continue }
    if (row.lastOpenedAtMs > old.lastOpenedAtMs && row.title) old.title = row.title
    else if (!old.title) old.title = row.title
    old.lastOpenedAtMs = Math.max(old.lastOpenedAtMs, row.lastOpenedAtMs)
    old.bookmarkStar = Math.max(old.bookmarkStar, row.bookmarkStar)
    if (row.readCount > old.readCount || row.readCount === old.readCount && row.positionUpdatedAtMs > old.positionUpdatedAtMs) {
      old.readCount = row.readCount
      old.positionUpdatedAtMs = row.positionUpdatedAtMs
    }
  }
  if (merged.size > MAX_ROWS) throw new Error('Origin row limit exceeded')
  const data = Buffer.from(JSON.stringify({format: SYNC_FORMAT, version: SYNC_VERSION,
    createdAtMs: Date.now(), threads: [...merged.values()].sort((a, b) => a.url.localeCompare(b.url))}), 'utf8')
  validateSyncDocument(data)
  return data
}

function originFiles(folder) {
  const selected = new Map()
  for (const file of folder.children || []) {
    const match = ORIGIN_NAME.exec(file.name)
    if (file.directory || !match) continue
    const key = match[1] + '-' + match[2]
    const old = selected.get(key)
    if (!old || file.name > old.name) selected.set(key, file)
  }
  if (selected.size > 32 || [...selected.values()].some(file =>
      !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_EXCHANGE_BYTES)) {
    throw new Error('Origin snapshot limits exceeded')
  }
  return [...selected.values()]
}

async function uploadOrigin(folder, localPath, contents, device) {
  const prefix = 'haiagaru-siki-origin-pc-' + device + '-'
  const name = prefix + String(Date.now()).padStart(13, '0') + '-' + crypto.randomBytes(2).toString('hex') + '.v1.json'
  const old = (folder.children || []).filter(file => !file.directory &&
      ORIGIN_NAME.test(file.name) && file.name.startsWith(prefix))
  const upload = folder.upload({ name, size: contents.length, forceHttps: true })
  const [, uploaded] = await Promise.all([pipeline(createReadStream(localPath), upload), upload.complete])
  if (!uploaded || uploaded.size !== contents.length || digest(await readRemoteSync(uploaded)) !== digest(contents)) {
    throw new Error('MEGA origin upload verification failed')
  }
  for (const file of old) {
    try { await new Promise((resolve, reject) => file.delete(false, error => error ? reject(error) : resolve())) } catch (_error) {}
  }
}

async function downloadLegacySnapshots(folder) {
  const files = [newest(folder.children || [], SIKI_NAME), newest(folder.children || [], CHMATE_NAME)].filter(Boolean)
  if (files.length) return Promise.all(files.map(readRemote))
  return [Buffer.from(JSON.stringify({ format: SYNC_FORMAT, version: SYNC_VERSION, threads: [] }), 'utf8')]
}

async function syncMegaSnapshot(storage, config, runLocalRefresh) {
  await storage.reload(true)
  const folder = await ensureSikiFolder(storage)
  const localPath = safeLocalFile(config.exchangeDirectory, SYNC_LOCAL_NAME)
  const remotes = (folder.children || []).filter(file => file && file.directory !== true && SYNC_NAME.test(file.name))
    .sort((a, b) => timestamp(b) - timestamp(a) || b.name.localeCompare(a.name))
  if (remotes.length > 32 || remotes.some(file => !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_EXCHANGE_BYTES)) {
    throw new Error('MEGA snapshot limits exceeded')
  }
  const inputPaths = []
  const digests = new Set()
  const origins = new Map()
  const downloads = originFiles(folder)
  try {
    const legacy = remotes.length ? [] : await downloadLegacySnapshots(folder)
    for (const [index, data] of legacy.entries()) {
      inputPaths.push(replaceLocalFile(config.exchangeDirectory, `siki-sync-input-${index}.v2.json`, data))
    }
    for (const [index, remote] of remotes.entries()) {
      const data = await readRemoteSync(remote)
      digests.add(syncDigest(data))
      inputPaths.push(replaceLocalFile(config.exchangeDirectory, `siki-sync-input-${index}.v2.json`, data))
    }
    for (const file of downloads) {
      const data = await readRemoteSync(file)
      origins.set(file.name, data)
      inputPaths.push(replaceLocalFile(config.exchangeDirectory, `siki-sync-input-${inputPaths.length}.v2.json`, data))
    }
    await runLocalRefresh(inputPaths)
    const received = mergeOriginDocuments([...origins].filter(([name]) => name.startsWith('haiagaru-siki-origin-phone-'))
      .map(([, data]) => validateSyncDocument(data)))
    replaceLocalFile(config.exchangeDirectory, ORIGIN_RECEIVED, received)
  } finally {
    for (const file of inputPaths) fs.unlinkSync(file)
  }

  const localStat = fs.lstatSync(localPath)
  if (!localStat.isFile() || localStat.isSymbolicLink() || localStat.size < 1 || localStat.size > MAX_EXCHANGE_BYTES) {
    throw new Error('Local Siki sync snapshot is not safe')
  }
  const localContents = fs.readFileSync(localPath)
  validateSyncDocument(localContents)
  let changed = false
  if (!digests.has(syncDigest(localContents))) {
    changed = true
    await uploadSikiSnapshot(folder, localPath, localContents)
    // Prune only nodes whose contents contributed to the verified upload.
    for (const file of remotes.slice(4)) {
      try { await new Promise((resolve, reject) => file.delete(false, error => error ? reject(error) : resolve())) } catch (_error) {}
    }
  }

  const stateFile = path.join(config.exchangeDirectory, 'siki-origin-state.v1.json')
  const stateStat = fs.lstatSync(stateFile)
  if (!stateStat.isFile() || stateStat.isSymbolicLink() || stateStat.size > MAX_EXCHANGE_BYTES * 2 + 4096) {
    throw new Error('Invalid origin state')
  }
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
  if (!/^[a-f0-9]{32}$/.test(state.device)) throw new Error('Invalid origin device')
  const originPath = safeLocalFile(config.exchangeDirectory, ORIGIN_LOCAL)
  const originStat = fs.lstatSync(originPath)
  if (!originStat.isFile() || originStat.isSymbolicLink() || originStat.size > MAX_EXCHANGE_BYTES) throw new Error('Invalid local origin')
  const origin = fs.readFileSync(originPath)
  const own = validateSyncDocument(origin)
  const known = [...origins].find(([name]) => name.startsWith('haiagaru-siki-origin-pc-' + state.device + '-'))
  if (own.threads.length && (!known || syncDigest(known[1]) !== syncDigest(origin))) {
    await uploadOrigin(folder, originPath, origin, state.device)
    changed = true
  }
  replaceLocalFile(config.exchangeDirectory, ORIGIN_SENT, origin)
  return { changed }
}

async function deleteMergedSnapshots(storage, config) {
  await storage.reload(true)
  const haiagaru = await childFolder(storage.root, 'Haiagaru', false)
  const folder = haiagaru ? await childFolder(haiagaru, 'SikiSync', false) : null
  const files = (folder?.children || []).filter(file => file && !file.directory && SYNC_NAME.test(file.name))
  let deleted = 0
  for (const file of files) {
    await new Promise((resolve, reject) => file.delete(false, error => error ? reject(error) : resolve()))
    deleted++
  }
  const local = safeLocalFile(config.exchangeDirectory, SYNC_LOCAL_NAME)
  try {
    const stat = fs.lstatSync(local)
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid integrated history cache')
    fs.unlinkSync(local)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  return deleted
}

module.exports = { syncMegaSnapshot, mergeOriginDocuments, deleteMergedSnapshots }
