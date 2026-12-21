(() => {
  const title = document.getElementById('title')
  const status = document.getElementById('status')
  const search = document.getElementById('search')
  const kind = document.getElementById('kind')
  const order = document.getElementById('order')
  const count = document.getElementById('count')
  const container = document.getElementById('rows')
  const more = document.getElementById('more')
  let rows = [], pending, limit = 100, showPostDate = false

  function render() {
    const query = search.value.trim().toLocaleLowerCase()
    let matched = rows.filter(row => [row.title, row.url, row.board].join(' ').toLocaleLowerCase().includes(query))
    if (kind.value === 'board') {
      const boards = new Map()
      for (const row of matched) {
        const board = boards.get(row.board)
        if (board) { board.total++; board.updatedAt = Math.max(board.updatedAt, row.updatedAt) }
        else boards.set(row.board, { title: row.board, url: row.board, updatedAt: row.updatedAt, total: 1 })
      }
      matched = [...boards.values()]
    }
    matched.sort(order.value === 'title'
      ? (a, b) => (a.title || a.url).localeCompare(b.title || b.url, 'ja')
      : (a, b) => b.updatedAt - a.updatedAt || a.url.localeCompare(b.url))
    count.textContent = matched.length + (kind.value === 'board' ? ' 板' : ' スレ')
    container.replaceChildren()
    for (const row of matched.slice(0, limit)) {
      const line = document.createElement('article')
      const text = document.createElement('div')
      const name = document.createElement('strong')
      name.textContent = row.title || row.url
      const detail = document.createElement('small')
      detail.textContent = kind.value === 'board' ? row.total + ' スレ'
        : row.url + (row.star > 0 ? '　' + '★'.repeat(Math.min(5, row.star)) : '') +
          (row.read >= 0 ? '　既読 ' + row.read : '') +
          (showPostDate ? '　最終書き込み ' + new Date(row.updatedAt).toLocaleString('ja-JP') : '')
      text.append(name, detail)
      line.append(text)
      const open = document.createElement('button')
      open.textContent = '開く'
      open.addEventListener('click', () => { pending = row.url })
      line.append(open)
      container.append(line)
    }
    more.hidden = matched.length <= limit
  }

  for (const control of [search, kind, order]) {
    control.addEventListener(control === search ? 'input' : 'change', () => { limit = 100; render() })
  }
  more.addEventListener('click', () => { limit += 100; render() })
  window.loadSyncHistory = data => {
    rows = data.rows
    showPostDate = data.kind === 'posts'
    title.textContent = data.title
    const state = data.syncStatus
    status.textContent = (data.updatedAt ? '記録更新 ' + new Date(data.updatedAt).toLocaleString('ja-JP')
      : '更新後の同期記録はまだありません。') +
      (state ? '　最終同期結果 ' + state.result + '（' + new Date(state.at).toLocaleString('ja-JP') + '）' : '')
    if (!rows.length && data.kind === 'sent') {
      status.textContent += '　出所の記録開始後にSikiで閲覧・既読位置・お気に入りを更新し、同期が完了するとここに表示されます。'
    } else if (!rows.length && data.kind === 'received') {
      status.textContent += '　スマホ由来の記録をまだ受信していません。従来の統合データは同期済み全体で確認できます。'
    }
    render()
  }
  window.takeHistoryTarget = () => { const target = pending; pending = null; return target }
})()
