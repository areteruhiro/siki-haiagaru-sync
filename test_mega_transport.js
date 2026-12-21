const assert = require('node:assert/strict')
const test = require('node:test')

const { buildReceivedPhoneDocument, parsePhonePosts } = require('./mega-transport')

function snapshot(threads) {
  return Buffer.from(JSON.stringify({
    format: 'siki-haiagaru-sync',
    version: 2,
    createdAtMs: 1,
    threads: threads.map((id, index) => ({
      url: `https://example.org/test/read.cgi/board/${id}/`,
      title: `Thread ${id}`,
      lastOpenedAtMs: 100 + index,
      bookmarkStar: 0,
      readCount: -1,
      positionUpdatedAtMs: 0
    }))
  }))
}

function receivedIds(result) {
  return JSON.parse(result.document.toString('utf8')).threads.map(row => row.url.split('/').at(-2))
}

test('phone posting history displays the post time and excludes private post fields', () => {
  const source = Buffer.from(JSON.stringify({ format: 'siki-haiagaru-thread-details', version: 1, threads: [
    { url: 'https://example.org/test/read.cgi/board/100001/', title: 'Thread',
      postedAtMs: 1797770000000, responseCount: 9, body: 'private' }
  ] }))
  const [row] = parsePhonePosts(source).threads
  assert.equal(row.lastOpenedAtMs, 1797770000000)
  assert.equal(row.readCount, -1)
  assert.equal(Object.hasOwn(row, 'body'), false)
  assert.equal(parsePhonePosts(Buffer.from(source.toString().replace('1797770000000', '0'))).threads.length, 0)
  assert.throws(() => parsePhonePosts(Buffer.from(source.toString().replace('1797770000000', '-1'))))
})

test('merged snapshots stay out of the phone-only view; explicit phone origins are shown', () => {
  const legacyMerged = new Map([
    ['haiagaru-siki-sync-1797770000000-ab12.v2.json', snapshot([100001])]
  ])
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(legacyMerged, null, null, false)), [])

  const explicitPhone = new Map([
    ['haiagaru-siki-origin-phone-0123456789abcdef0123456789abcdef-1797770000000-ab12.v1.json',
      snapshot([100002])]
  ])
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(explicitPhone, null, null, false)), ['100002'])
})

test('a standalone ChMate legacy history remains a verified phone source', () => {
  const legacyPhone = Buffer.from(JSON.stringify({
    format: 'siki-haiagaru-reading-history',
    version: 1,
    entries: [{ url: 'https://example.org/test/read.cgi/board/100003/', title: 'Thread 100003', updatedAtMs: 103 }]
  }))
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(new Map(), legacyPhone, null, false)), ['100003'])
})

test('PC-origin files do not replace the phone received view', () => {
  const pc = new Map([
    ['haiagaru-siki-origin-pc-0123456789abcdef0123456789abcdef-1797770000000-ab12.v1.json',
      snapshot([100003])]
  ])
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(pc, null, null, false)), [])
})

test('the last verified phone view is retained while phone data is missing or invalid', () => {
  const previous = snapshot([100004])
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(new Map(), null, previous, false)), ['100004'])
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(new Map(), null, previous, true)), ['100004'])
})

test('a new verified phone origin is merged with the prior view when another phone file is invalid', () => {
  const previous = snapshot([100005])
  const current = new Map([
    ['haiagaru-siki-origin-phone-0123456789abcdef0123456789abcdef-1797770000000-ab12.v1.json',
      snapshot([100006])]
  ])
  assert.deepEqual(receivedIds(buildReceivedPhoneDocument(current, null, previous, true)),
    ['100005', '100006'])
})
