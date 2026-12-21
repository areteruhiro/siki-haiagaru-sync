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
const DETAILS_NAME = /^haiagaru-siki-details-pc-([a-f0-9]{32})-([0-9]{13})-[a-f0-9]{4}[.]v1[.]json$/
const DETAILS_LOCAL = 'siki-thread-details.v1.json'
const PHONE_DETAILS_NAME = /^haiagaru-siki-details-phone-([a-f0-9]{32})-([0-9]{13})-[a-f0-9]{4}[.]v1[.]json$/
const PHONE_POSTS = 'siki-phone-posts.v1.json'
const PHONE_COUNTS = 'siki-phone-counts.v1.json'
const PHONE_BOARDS = 'siki-phone-boards.v1.json'
const PHONE_MARKS = 'siki-phone-marks.v1.json'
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
  const document = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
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
  const doc = JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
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
  try { validateSyncDocument(contents) }
  catch (cause) {
    const error = new Error('Invalid MEGA sync snapshot', { cause })
    error.code = 'INVALID_SYNC_SNAPSHOT'
    throw error
  }
  return contents
}

function safeLocalFile(directory, name) {
  if (![PHONE_POSTS, PHONE_COUNTS, PHONE_BOARDS, PHONE_MARKS].includes(name) && !/^(?:siki-reading-history[.]v1[.]json|chmate-reading-history(?:-[0-9]{13})?[.]v1[.]json|siki-sync-data[.]v2[.]json|siki-sync-input(?:-[0-9]+)?[.]v2[.]json|siki-origin-(?:local|sent|received)[.]v1[.]json|siki-thread-details[.]v1[.]json)$/.test(name)) {
    throw new Error('Unexpected local history filename')
  }
  const destination = path.join(directory, name)
  if (path.dirname(destination) !== path.resolve(directory)) throw new Error('Unsafe local history path')
  return destination
}

function parsePhonePosts(contents) {
  const doc = JSON.parse(contents.toString('utf8'))
  if (doc?.format !== 'siki-haiagaru-thread-details' || doc.version !== 1 ||
      !Array.isArray(doc.threads) || doc.threads.length > MAX_ROWS) throw Error('Invalid phone post history')
  const snapshot = { format: SYNC_FORMAT, version: SYNC_VERSION, threads: doc.threads.map(row => {
    if (!row || !Number.isSafeInteger(row.postedAtMs) || row.postedAtMs < 0 || row.postedAtMs > 253402300799999)
      throw Error('Invalid phone post date')
    return { url: row.url, title: row.title, lastOpenedAtMs: row.postedAtMs,
      bookmarkStar: 0, readCount: -1, positionUpdatedAtMs: 0 }
  }) }
  const validated = validateSyncDocument(Buffer.from(JSON.stringify(snapshot), 'utf8'))
  return { ...validated, threads: validated.threads.filter(row => row.lastOpenedAtMs > 0) }
}

async function receivePhonePosts(folder, directory, receivePosts, receiveCounts, receiveBoards, receiveMarks) {
  const selected = new Map()
  for (const file of folder.children || []) {
    const device = PHONE_DETAILS_NAME.exec(file.name)?.[1]
    if (!device || file.directory) continue
    if (!selected.has(device) || file.name > selected.get(device).name) selected.set(device, file)
  }
  if (!selected.size) return false
  if (selected.size > 32) throw Error('Too many phone post history files')
  const documents = []
  const counts = new Map()
  const boards = new Map()
  const marks = new Map()
  for (const file of selected.values()) {
    if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_EXCHANGE_BYTES)
      throw Error('Invalid phone post history size')
    const data = await file.downloadBuffer({ forceHttps: true, maxConnections: 1 })
    if (data.length !== file.size) throw Error('Incomplete phone post history')
    documents.push(parsePhonePosts(data))
    if (receiveMarks) {
      for (const row of JSON.parse(data.toString('utf8')).threads) {
        const numbers = row.ownResponses ?? []
        if (!Array.isArray(numbers) || numbers.length > MAX_ROWS ||
            numbers.some(number => !Number.isInteger(number) || number < 1 || number > 1000000))
          throw Error('Invalid own-response marks')
        if (!numbers.length) continue
        const stored = marks.get(row.url) || { url: row.url, title: row.title, ownResponses: new Set() }
        for (const number of numbers) stored.ownResponses.add(number)
        if (stored.ownResponses.size > MAX_ROWS) throw Error('Too many own-response marks')
        marks.set(row.url, stored)
      }
      if (marks.size > MAX_ROWS) throw Error('Too many threads with own-response marks')
    }
    if (receiveBoards) {
      const rows = JSON.parse(data.toString('utf8')).boardFavorites ?? []
      if (!Array.isArray(rows) || rows.length > MAX_ROWS) throw Error('Invalid board favorites')
      for (const row of rows) {
        if (!row || typeof row.url !== 'string' || row.url.length > 2048 ||
            !Number.isInteger(row.bookmarkStar) || row.bookmarkStar < 1 || row.bookmarkStar > 5)
          throw Error('Invalid board favorite')
        const url = new URL(row.url)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
            url.search || url.hash || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
            !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?\/?$/.test(url.pathname)) continue
        if (row.bookmarkStar > (boards.get(url.href)?.bookmarkStar || 0))
          boards.set(url.href, { url: url.href, bookmarkStar: row.bookmarkStar })
      }
      if (boards.size > MAX_ROWS) throw Error('Too many board favorites')
    }
    if (receiveCounts) {
      for (const row of JSON.parse(data.toString('utf8')).threads) {
        if (!Number.isInteger(row.responseCount) || row.responseCount < 0 || row.responseCount > 2147483647)
          throw Error('Invalid phone response count')
        if (row.responseCount > (counts.get(row.url) || 0)) counts.set(row.url, row.responseCount)
      }
      if (counts.size > MAX_ROWS) throw Error('Too many phone response counts')
    }
  }
  let countsChanged = false
  if (receiveMarks) {
    const data = Buffer.from(JSON.stringify([...marks.values()].sort((a,b) => a.url.localeCompare(b.url))
      .map(row => ({ ...row, ownResponses: [...row.ownResponses].sort((a,b) => a-b) }))))
    if (data.length > MAX_EXCHANGE_BYTES) throw Error('Own-response marks exceed maximum size')
    const target = safeLocalFile(directory, PHONE_MARKS)
    const prior = fs.lstatSync(target, { throwIfNoEntry: false })
    if (!prior?.isFile() || prior.isSymbolicLink() || prior.size !== data.length || !fs.readFileSync(target).equals(data)) {
      replaceLocalFile(directory, PHONE_MARKS, data)
      countsChanged = true
    }
  }
  if (receiveBoards) {
    const data = Buffer.from(JSON.stringify([...boards.values()].sort((a,b) => a.url.localeCompare(b.url))))
    const target = safeLocalFile(directory, PHONE_BOARDS)
    const prior = fs.lstatSync(target, { throwIfNoEntry: false })
    if (!prior?.isFile() || prior.isSymbolicLink() || prior.size !== data.length || !fs.readFileSync(target).equals(data)) {
      replaceLocalFile(directory, PHONE_BOARDS, data)
      countsChanged = true
    }
  }
  if (receiveCounts) {
    const data = Buffer.from(JSON.stringify([...counts].sort(([a], [b]) => a.localeCompare(b))))
    const target = safeLocalFile(directory, PHONE_COUNTS)
    const prior = fs.lstatSync(target, { throwIfNoEntry: false })
    if (!prior?.isFile() || prior.isSymbolicLink() || prior.size !== data.length || !fs.readFileSync(target).equals(data)) {
      replaceLocalFile(directory, PHONE_COUNTS, data)
      countsChanged = true
    }
  }
  if (!receivePosts) return countsChanged
  const merged = mergeOriginDocuments(documents)
  const target = safeLocalFile(directory, PHONE_POSTS)
  const prior = fs.lstatSync(target, { throwIfNoEntry: false })
  if (prior?.isFile() && !prior.isSymbolicLink() && prior.size <= MAX_EXCHANGE_BYTES) {
    try { if (syncDigest(fs.readFileSync(target)) === syncDigest(merged)) return countsChanged }
    catch (_error) { /* Replace a malformed cache with the verified download. */ }
  }
  replaceLocalFile(directory, PHONE_POSTS, merged)
  return true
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

async function syncThreadDetails(folder, directory, device) {
  const filePath = safeLocalFile(directory, DETAILS_LOCAL)
  try {
    const stat = fs.lstatSync(filePath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_EXCHANGE_BYTES) throw Error('Invalid thread details file')
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  const contents = fs.readFileSync(filePath)
  const doc = JSON.parse(contents.toString('utf8'))
  if (doc.format !== 'siki-haiagaru-thread-details' || doc.version !== 1 ||
      !Array.isArray(doc.threads) || doc.threads.length > MAX_ROWS) throw Error('Invalid thread details file')
  if (!doc.threads.length && !doc.boardFavorites?.length) return false
  const old = (folder.children || []).filter(node => !node.directory && DETAILS_NAME.exec(node.name)?.[1] === device)
    .sort((a, b) => b.name.localeCompare(a.name))
  if (old[0]?.size === contents.length && digest(await old[0].downloadBuffer({forceHttps: true, maxConnections: 1})) === digest(contents)) return false
  const stamp = Math.max(Date.now(), Number(old[0] && DETAILS_NAME.exec(old[0].name)[2]) + 1 || 0)
  const name = `haiagaru-siki-details-pc-${device}-${stamp}-${crypto.randomBytes(2).toString('hex')}.v1.json`
  const upload = folder.upload({ name, size: contents.length, forceHttps: true })
  const [, uploaded] = await Promise.all([pipeline(createReadStream(filePath), upload), upload.complete])
  if (!uploaded || uploaded.size !== contents.length ||
      digest(await uploaded.downloadBuffer({forceHttps: true, maxConnections: 1})) !== digest(contents)) {
    throw Error('MEGA thread details upload verification failed')
  }
  for (const file of old) {
    try { await new Promise((resolve, reject) => file.delete(false, error => error ? reject(error) : resolve())) } catch (_error) {}
  }
  return true
}

function legacyPhoneDocument(buffer) {
  const entries = validateDocument(buffer).entries
  const threads = []
  for (const entry of entries) {
    if (!entry || typeof entry.url !== 'string') continue
    const row = { url: entry.url, title: typeof entry.title === 'string' ? entry.title.slice(0, 512) : '',
      lastOpenedAtMs: Number.isSafeInteger(entry.updatedAtMs) && entry.updatedAtMs > 0 ? entry.updatedAtMs : 0,
      bookmarkStar: 0, readCount: -1, positionUpdatedAtMs: 0 }
    try {
      const url = new URL(row.url)
      if (url.hostname.endsWith('.5ch.net')) {
        url.hostname = url.hostname.replace(/\.net$/, '.io')
        url.protocol = 'https:'
      }
      row.url = url.href
      validateSyncDocument(Buffer.from(JSON.stringify({ format: SYNC_FORMAT, version: SYNC_VERSION, threads: [row] })))
      threads.push(row)
    } catch (_error) {}
  }
  return { threads }
}

function buildReceivedPhoneDocument(origins, legacyPhone, previous, invalidPhoneOrigin) {
  const phoneDocuments = [...origins].filter(([name]) => name.startsWith('haiagaru-siki-origin-phone-'))
    .map(([, data]) => validateSyncDocument(data))
  if (legacyPhone) phoneDocuments.push(legacyPhoneDocument(legacyPhone))
  const previousDocument = previous ? validateSyncDocument(previous) : null
  const retainedPrevious = Boolean(previousDocument && (invalidPhoneOrigin || !phoneDocuments.length))
  if (retainedPrevious) phoneDocuments.push(previousDocument)
  return { document: mergeOriginDocuments(phoneDocuments), retainedPrevious }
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
  const verifiedRemotes = []
  let skipped = 0
  let invalidPhoneOrigin = false
  let receivedChanged = false
  try {
    const legacyPhone = newest(folder.children || [], CHMATE_NAME)
    let legacyPhoneData = null
    if (legacyPhone) {
      try { legacyPhoneData = await readRemote(legacyPhone) }
      catch (error) {
        if (!remotes.length && !downloads.length) throw error
        skipped++
        invalidPhoneOrigin = true
      }
    }
    const legacyPc = remotes.length ? null : newest(folder.children || [], SIKI_NAME)
    for (const data of [legacyPhoneData, legacyPc ? await readRemote(legacyPc) : null].filter(Boolean)) {
      inputPaths.push(replaceLocalFile(config.exchangeDirectory, `siki-sync-input-${inputPaths.length}.v2.json`, data))
    }
    for (const remote of remotes) {
      let data
      try { data = await readRemoteSync(remote) }
      catch (error) {
        if (error.code !== 'INVALID_SYNC_SNAPSHOT') throw error
        skipped++
        continue
      }
      verifiedRemotes.push(remote)
      digests.add(syncDigest(data))
      inputPaths.push(replaceLocalFile(config.exchangeDirectory, `siki-sync-input-${inputPaths.length}.v2.json`, data))
    }
    for (const file of downloads) {
      let data
      try { data = await readRemoteSync(file) }
      catch (error) {
        if (error.code !== 'INVALID_SYNC_SNAPSHOT') throw error
        skipped++
        invalidPhoneOrigin ||= file.name.startsWith('haiagaru-siki-origin-phone-')
        continue
      }
      origins.set(file.name, data)
      inputPaths.push(replaceLocalFile(config.exchangeDirectory, `siki-sync-input-${inputPaths.length}.v2.json`, data))
    }
    const last = safeLocalFile(config.exchangeDirectory, ORIGIN_RECEIVED)
    let previous
    try {
      const stat = fs.lstatSync(last)
      if (stat.isFile() && !stat.isSymbolicLink() && stat.size <= MAX_EXCHANGE_BYTES) {
        previous = fs.readFileSync(last)
        validateSyncDocument(previous)
      }
    } catch (_error) { previous = null }
    const receivedState = buildReceivedPhoneDocument(origins, legacyPhoneData, previous, invalidPhoneOrigin)
    if (receivedState.retainedPrevious && validateSyncDocument(previous).threads.length) {
      inputPaths.push(replaceLocalFile(config.exchangeDirectory,
        `siki-sync-input-${inputPaths.length}.v2.json`, previous))
    }
    if (!inputPaths.length && skipped) throw Error('有効な同期ファイルを取得できませんでした。')
    if (!inputPaths.length) inputPaths.push(replaceLocalFile(config.exchangeDirectory, 'siki-sync-input-0.v2.json',
      mergeOriginDocuments([])))
    await runLocalRefresh(inputPaths)
    const received = receivedState.document
    receivedChanged = !previous || syncDigest(received) !== syncDigest(previous)
    if (receivedChanged) replaceLocalFile(config.exchangeDirectory, ORIGIN_RECEIVED, received)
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
    for (const file of verifiedRemotes.slice(4)) {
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
  if (config.sendThreadDetails !== false || config.syncBoardFavorites === true || config.syncOwnMarks === true) {
    changed = await syncThreadDetails(folder, config.exchangeDirectory, state.device) || changed
  }
  try {
    if (config.receivePostHistory !== false || config.receiveResponseCounts !== false ||
        config.syncBoardFavorites === true || config.syncOwnMarks === true)
      changed = await receivePhonePosts(folder, config.exchangeDirectory, config.receivePostHistory !== false,
        config.receiveResponseCounts !== false, config.syncBoardFavorites === true, config.syncOwnMarks === true) || changed
  }
  catch (_error) { skipped++ }
  return { changed: changed || receivedChanged, receivedChanged, skipped }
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

module.exports = { syncMegaSnapshot, mergeOriginDocuments, buildReceivedPhoneDocument, deleteMergedSnapshots, parsePhonePosts }
