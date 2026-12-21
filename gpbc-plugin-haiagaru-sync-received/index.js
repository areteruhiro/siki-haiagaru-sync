const fs = require('node:fs')
const path = require('node:path')

const siteKey = 'haiagaru-sync-received'
const location = `siki://${siteKey}/`
const title = '同期受信スレ一覧'

async function readReceived() {
  const configPath = path.join(__dirname, '..', 'siki-haiagaru-sync', 'sync-config.json')
  const config = JSON.parse(await fs.promises.readFile(configPath, 'utf8'))
  if (config.showReceivedTab === false || typeof config.exchangeDirectory !== 'string') return []
  const file = path.join(config.exchangeDirectory, 'siki-origin-received.v1.json')
  try {
    const stat = await fs.promises.lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024) return []
    const doc = JSON.parse(await fs.promises.readFile(file, 'utf8'))
    if (doc.format !== 'siki-haiagaru-sync' || doc.version !== 2 ||
        !Array.isArray(doc.threads) || doc.threads.length > 10000) return []
    return doc.threads
  } catch (_error) { return [] }
}

function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password || url.search ||
        url.hash || !/^[A-Za-z0-9.-]+\.[A-Za-z][A-Za-z0-9-]*$/.test(url.hostname) ||
        /(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname) ||
        !/^\/(?:test|bbs)\/read[.]cgi\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)?\/[0-9]+\/?$/.test(url.pathname)) return null
    return url.href
  } catch (_error) { return null }
}

module.exports = {
  meta: { name: siteKey, siteKey },
  SiteOverride: {
    uo_regexp() {
      return [[/^siki:\/\/haiagaru-sync-received\/?$/, async () => ({
        type: 'board', local: true, server: siteKey, board: siteKey, sitename: siteKey, location, _org: location
      })]]
    },
    urlize() { return location }
  },
  Option: {
    dsv_board_header: ['location', 'threadkey', 'boardname', 'title', 'resnum', 'readdate'],
    postable_res: false, postable_thread: false, board_no_residue: true, dropmode: true,
    no_length_message: 'スマホ由来の受信スレはまだありません。'
  },
  BoardOverride: {
    async fetch_setting() { return { body: `BBS_TITLE=${title}\n` } },
    async fetch_subject() {
      const rows = await readReceived()
      const delimiter = this.site_option.dsv_thread_delimiter
      const field = value => String(value ?? '').replace(/[\x00-\x1f]/g, ' ').split(delimiter).join(' ')
      const body = rows.flatMap(row => {
        const url = safeUrl(row?.url)
        if (!url) return []
        const updated = Math.max(Number(row.lastOpenedAtMs) || 0, Number(row.positionUpdatedAtMs) || 0)
        const name = typeof row.title === 'string' && row.title ? row.title.slice(0, 512) : url
        return [[url, url, new URL(url).hostname, name, '', updated || ''].map(field).join(delimiter)]
      }).join('\n')
      return { body, statusCode: 200, fetchtime: Date.now(), headers: {}, source_url: location,
        href: location, datalength: Buffer.byteLength(body), additional: {}, error: null }
    }
  }
}
