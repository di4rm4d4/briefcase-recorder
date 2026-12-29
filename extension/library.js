const ui = Object.fromEntries(
  ['lede', 'filterField', 'filter', 'stranded', 'strandedText', 'recover', 'forget', 'feedback', 'none', 'list'].map((id) => [
    id,
    document.getElementById(id),
  ])
)

const SOURCE_NAMES = { tab: 'One Chrome tab', browser: 'Chrome, following tabs', app: 'An app window', screen: 'Entire screen', camera: 'Camera only' }
const FILTER_FROM = 7
const SVG = 'http://www.w3.org/2000/svg'

let recordings = []
let posters = {}
let files = {}
let stranded = []
let confirming = ''

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function button(label, className, onClick) {
  const node = element('button', className, label)
  node.type = 'button'
  node.addEventListener('click', onClick)
  return node
}

function say(text) {
  ui.feedback.textContent = text
}

async function send(message) {
  const response = await chrome.runtime.sendMessage(message)
  if (response && response.error) throw new Error(response.error)
  return response
}

function titleOf(recording) {
  return recording.title || (recording.page && recording.page.title) || ''
}

function playIcon() {
  const holder = element('span', 'play')
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', 'M7 4l13 8-13 8z')
  svg.append(path)
  holder.append(svg)
  return holder
}

// Is the video still where it was saved?
async function findFiles() {
  const found = {}
  await Promise.all(
    recordings.map(async (recording) => {
      if (recording.downloadId === null || recording.downloadId === undefined) return
      const [item] = await chrome.downloads.search({ id: recording.downloadId })
      found[recording.id] = Boolean(item && item.exists && item.state === 'complete')
    })
  )
  files = found
}

async function play(recording) {
  say('')
  try {
    await chrome.downloads.open(recording.downloadId)
  } catch (error) {
    say('The video could not be opened. It may have been moved or deleted.')
  }
}

function show(recording) {
  say('')
  chrome.downloads.show(recording.downloadId)
}

async function remove(recording, removeFile) {
  confirming = ''
  await send({ type: 'delete-recording', id: recording.id, removeFile })
  say(removeFile ? 'Deleted, along with its video.' : 'Removed from this list. The video is still in your Downloads folder.')
}

function pills(recording, saved) {
  const row = element('div', 'pills')
  const add = (text, tone) => row.append(element('span', `pill ${tone}`, text))
  if (recording.failed) add('Not saved', 'warning')
  else if (!recording.filePath) add('Saving', 'info')
  else if (!saved) add('File moved or deleted', 'warning')
  if (recording.recovered) add('Recovered', 'info')
  if (recording.zoom) add('Zooms on clicks', '')
  if (recording.blurred) add('Blurred parts', '')
  if (recording.camera && recording.camera.placement === 'separate') add('Camera file', '')
  const flags = recording.markers.filter((marker) => marker.kind === 'flag').length
  if (flags > 0) add(`${flags} ${flags === 1 ? 'mark' : 'marks'}`, '')
  if (recording.hasMicrophone && recording.microphoneHeard === false) add('No voice heard', 'warning')
  return row
}

function card(recording) {
  const saved = files[recording.id] === true
  const item = element('li', 'card panel')
  const poster = element('button', 'poster')
  poster.type = 'button'
  poster.disabled = !saved
  poster.title = saved ? 'Play' : ''
  poster.setAttribute('aria-label', `Play ${titleOf(recording) || 'recording'}`)
  if (posters[recording.id]) {
    const image = element('img')
    image.src = posters[recording.id]
    image.alt = ''
    poster.append(image)
  } else {
    poster.append(element('span', 'blank', 'No preview'))
  }
  poster.append(playIcon(), element('span', 'length numerals', formatClock(recording.durationMilliseconds)))
  poster.addEventListener('click', () => play(recording))

  const body = element('div', 'body')
  const title = element('input', 'title')
  title.type = 'text'
  title.value = titleOf(recording)
  title.placeholder = 'Untitled recording'
  title.setAttribute('aria-label', 'Title')
  title.addEventListener('change', () => send({ type: 'rename-recording', id: recording.id, title: title.value }))
  title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') title.blur()
  })
  const size = recording.width && recording.height ? ` · ${recording.width} × ${recording.height}` : ''
  const facts = element(
    'p',
    'meta facts numerals',
    `${formatRecordedAt(recording.recordedAt)}${size} · ${formatSize(recording.sizeBytes)} · ${SOURCE_NAMES[recordingSurface(recording)]}`
  )
  const path = element('p', 'meta path', recording.fileName)
  path.title = recording.filePath || recording.fileName
  body.append(title, facts, pills(recording, saved), path)

  if (confirming === recording.id) {
    const confirm = element('div', 'confirm')
    const actions = element('div', 'actions')
    actions.append(
      button('Remove from this list', '', () => remove(recording, false)),
      button('Delete the video too', '', () => remove(recording, true)),
      button('Cancel', 'quiet', () => {
        confirming = ''
        render()
      })
    )
    confirm.append(element('p', 'meta', 'Removing it from the list leaves the video in your Downloads folder.'), actions)
    body.append(confirm)
  } else {
    const actions = element('div', 'actions')
    const playButton = button('Play', 'primary', () => play(recording))
    const showButton = button('Show in folder', '', () => show(recording))
    playButton.disabled = !saved
    showButton.disabled = !saved
    actions.append(
      playButton,
      showButton,
      button('Edit brief', '', () => {
        location.href = `handoff.html?id=${encodeURIComponent(recording.id)}`
      }),
      button('Delete', 'quiet', () => {
        confirming = recording.id
        render()
      })
    )
    body.append(actions)
  }
  item.append(poster, body)
  return item
}

function matchesFilter(recording, words) {
  if (!words) return true
  const haystack = [titleOf(recording), recording.page ? recording.page.address : '', recording.fileName, formatRecordedAt(recording.recordedAt)]
    .join(' ')
    .toLowerCase()
  return words.split(/\s+/).every((word) => haystack.includes(word))
}

// A take that never reached Downloads cannot be got back, so deleting it takes two clicks.
let forgetTimer = null
function confirmForget(button) {
  if (forgetTimer) {
    clearTimeout(forgetTimer)
    forgetTimer = null
    button.textContent = 'Delete'
    return true
  }
  button.textContent = 'Delete for good'
  forgetTimer = setTimeout(() => {
    forgetTimer = null
    button.textContent = 'Delete'
  }, 4000)
  return false
}

function renderStranded() {
  ui.stranded.hidden = stranded.length === 0
  if (stranded.length === 0) return
  ui.strandedText.textContent = stranded.length === 1
    ? `A recording from ${formatRecordedAt(stranded[0].startedAt)} was interrupted before it reached your Downloads folder. It is still here.`
    : `${stranded.length} recordings were interrupted before they reached your Downloads folder. They are still here.`
}

function render() {
  const words = ui.filter.value.trim().toLowerCase()
  const shown = recordings.filter((recording) => matchesFilter(recording, words))
  ui.none.hidden = recordings.length > 0
  ui.filterField.hidden = recordings.length < FILTER_FROM
  const total = recordings.reduce((sum, recording) => sum + (recording.sizeBytes || 0), 0)
  ui.lede.textContent = recordings.length > 0
    ? `${recordings.length} ${recordings.length === 1 ? 'recording' : 'recordings'}, ${formatSize(total)} in all. The videos themselves are in your Downloads folder.`
    : 'What you have recorded on this computer. The videos themselves are in your Downloads folder.'
  ui.list.replaceChildren(...shown.map(card))
  if (recordings.length > 0 && shown.length === 0) ui.list.append(element('li', 'meta', 'Nothing matches.'))
  renderStranded()
}

async function load() {
  const stored = await chrome.storage.local.get({ recordings: [] })
  recordings = stored.recordings
  const keys = recordings.map((recording) => `poster:${recording.id}`)
  const images = keys.length > 0 ? await chrome.storage.local.get(keys) : {}
  posters = Object.fromEntries(recordings.map((recording) => [recording.id, images[`poster:${recording.id}`] || '']))
  await findFiles()
  const response = await send({ type: 'stranded' }).catch(() => null)
  stranded = response && response.takes ? response.takes : []
  render()
}

async function start() {
  ui.filter.addEventListener('input', render)
  ui.recover.addEventListener('click', async () => {
    ui.recover.disabled = true
    say('Saving…')
    try {
      for (const take of stranded) await send({ type: 'recover', id: take.id })
      say('Saved to your Downloads folder.')
    } catch (error) {
      say(error.message)
    }
    ui.recover.disabled = false
    await load()
  })
  ui.forget.addEventListener('click', async () => {
    if (!confirmForget(ui.forget)) return
    for (const take of stranded) await send({ type: 'forget', id: take.id })
    say('Deleted.')
    await load()
  })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.recordings || changes.unsavedTakes)) load()
  })
  chrome.downloads.onChanged.addListener((delta) => {
    if (delta.exists || delta.state) load()
  })
  await load()
}

start()
