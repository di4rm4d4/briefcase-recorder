const FONT_SIZES = [13, 15, 17, 20, 24]
const SEARCH_DELAY = 300

const ui = Object.fromEntries(
  ['connection', 'message', 'connect', 'token', 'connectButton', 'library', 'query', 'libraryStatus', 'results', 'back',
    'disconnect', 'reader', 'float', 'refresh', 'change', 'source', 'screenWarning', 'prompter'].map((id) => [
    id,
    document.getElementById(id),
  ])
)

let token = ''
let workspace = ''
let notes = null
let sectionIndex = 0
let fontIndex = 2
let view = 'connect'
let recorder = null
let recordingSource = DEFAULT_SETTINGS.source
let pipWindow = null
let searchTimer = null
let searchRun = 0

function showMessage(text) {
  ui.message.textContent = text
  ui.message.hidden = !text
}

function element(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function button(doc, label, title, onClick) {
  const node = element(doc, 'button', '', label)
  node.type = 'button'
  if (title) node.title = title
  node.addEventListener('click', onClick)
  return node
}

function recorderLabel() {
  if (!recorder) return 'Not recording'
  if (recorder.phase === 'choosing') return 'Choosing what to share'
  if (recorder.phase === 'countdown') return 'Starting'
  if (recorder.phase === 'paused') return 'Paused'
  return recorder.limit > 0 ? `Recording, stops at ${formatElapsed(recorder.limit)}` : 'Recording'
}

function sendRecorder(type) {
  chrome.runtime.sendMessage({ type }).catch(() => {})
}

// The clock and the recording controls, shown above the notes.
function buildStrip(doc) {
  const strip = element(doc, 'div', `strip ${recorder ? recorder.phase : 'idle'}`)
  strip.append(
    element(doc, 'span', 'dot'),
    element(doc, 'span', 'clock', formatElapsed(elapsedMilliseconds(recorder))),
    element(doc, 'span', 'state', recorderLabel())
  )
  if (recorder && (recorder.phase === 'recording' || recorder.phase === 'paused')) {
    strip.append(
      button(doc, recorder.phase === 'paused' ? 'Resume' : 'Pause', 'Option+Shift+P', () => sendRecorder('toggle-pause')),
      button(doc, 'Stop', 'Option+Shift+R', () => sendRecorder('stop'))
    )
  }
  return strip
}

function buildLines(doc, section) {
  const list = element(doc, 'ol')
  let number = 0
  section.lines.forEach((line) => {
    const item = element(doc, 'li', line.kind, line.text)
    item.style.setProperty('--depth', String(line.depth ?? 0))
    number = line.kind === 'number' ? number + 1 : 0
    if (line.kind === 'number') item.dataset.number = String(number)
    if (line.checked) item.classList.add('checked')
    list.append(item)
  })
  return list
}

function buildPrompter(doc) {
  const root = element(doc, 'section', 'prompter')
  root.style.setProperty('--size', `${FONT_SIZES[fontIndex]}px`)
  root.append(buildStrip(doc))
  const sections = notes ? notes.sections : []
  if (sections.length === 0) {
    root.append(element(doc, 'p', 'empty', notes ? 'This page has no text yet. Add some in Notion, then refresh.' : 'Choose a note to see it here.'))
    return root
  }
  const section = sections[sectionIndex] ?? sections[0]
  const nav = element(doc, 'nav')
  nav.append(
    button(doc, '←', 'Previous section (Option+Shift+←)', () => moveSection(-1)),
    element(doc, 'span', 'title', `${sectionIndex + 1}/${sections.length} · ${section.title}`),
    button(doc, 'A−', 'Smaller text', () => changeFont(-1)),
    button(doc, 'A+', 'Larger text', () => changeFont(1)),
    button(doc, '→', 'Next section (Option+Shift+→)', () => moveSection(1))
  )
  root.append(nav, buildLines(doc, section))
  if (section.lines.length === 0) root.append(element(doc, 'p', 'empty', 'Nothing under this heading.'))
  if (sectionIndex + 1 < sections.length) root.append(element(doc, 'p', 'next', `Next: ${sections[sectionIndex + 1].title}`))
  return root
}

function renderPrompter() {
  ui.prompter.replaceChildren(buildPrompter(document))
  if (pipWindow) pipWindow.document.body.replaceChildren(buildPrompter(pipWindow.document))
}

function renderClock() {
  const text = formatElapsed(elapsedMilliseconds(recorder))
  ;[document, pipWindow ? pipWindow.document : null].forEach((doc) => {
    const clock = doc ? doc.querySelector('.strip .clock') : null
    if (clock && clock.textContent !== text) clock.textContent = text
  })
}

function sourceLine() {
  if (!notes) return ''
  const time = new Date(notes.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const count = notes.sections.length
  return `${notes.icon ? `${notes.icon} ` : ''}${notes.title} · ${count} ${count === 1 ? 'section' : 'sections'} · read from Notion at ${time}`
}

function render() {
  ui.connection.textContent = token ? `Connected to ${workspace || 'Notion'}` : 'Not connected'
  ui.connection.classList.toggle('positive', Boolean(token))
  ui.connect.hidden = view !== 'connect'
  ui.library.hidden = view !== 'library'
  ui.reader.hidden = view !== 'reader'
  ui.back.hidden = !notes
  ui.source.textContent = sourceLine()
  ui.screenWarning.hidden = recordingSource !== 'screen'
  renderPrompter()
}

function setView(next) {
  view = next
  showMessage('')
  render()
  if (view === 'library') {
    ui.query.focus()
    search()
  }
}

async function moveSection(delta) {
  if (!notes || notes.sections.length === 0) return
  const next = Math.min(notes.sections.length - 1, Math.max(0, sectionIndex + delta))
  await chrome.storage.local.set({ notesSection: next })
}

async function changeFont(delta) {
  await chrome.storage.local.set({ notesFontIndex: Math.min(FONT_SIZES.length - 1, Math.max(0, fontIndex + delta)) })
}

function relativeTime(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (!Number.isFinite(minutes)) return ''
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

function renderResults(pages, emptyText) {
  ui.results.replaceChildren(
    ...pages.map((page) => {
      const item = document.createElement('li')
      const open = button(document, '', page.title, () => openNote(page))
      open.append(
        element(document, 'span', 'icon', page.icon || '📄'),
        element(document, 'span', 'name', page.title),
        element(document, 'span', 'when meta', relativeTime(page.editedAt))
      )
      item.append(open)
      return item
    })
  )
  ui.libraryStatus.textContent = pages.length > 0 ? '' : emptyText
}

async function handleNotionError(error) {
  if (error.status === 401) {
    await chrome.storage.local.remove(['notionToken', 'notionWorkspace'])
    token = ''
    workspace = ''
    view = 'connect'
    render()
  }
  showMessage(error.message)
}

async function search() {
  searchRun += 1
  const run = searchRun
  const query = ui.query.value.trim()
  const pageId = pageIdFrom(query)
  ui.libraryStatus.textContent = 'Looking in Notion…'
  try {
    const pages = pageId ? [await notionPage(token, pageId)] : await notionSearch(token, query)
    if (run !== searchRun) return
    showMessage('')
    renderResults(
      pages,
      query
        ? 'Nothing matched. Notion only shows pages your integration has been added to.'
        : 'No pages yet. On a Notion page, open ••• → Connections and add your integration.'
    )
  } catch (error) {
    if (run !== searchRun) return
    ui.libraryStatus.textContent = ''
    ui.results.replaceChildren()
    await handleNotionError(error)
  }
}

async function openNote(page) {
  showMessage('')
  ui.libraryStatus.textContent = `Reading ${page.title}…`
  try {
    const sections = notesFromBlocks(await notionBlocks(token, page.id), page.title)
    notes = { pageId: page.id, title: page.title, url: page.url, icon: page.icon, sections, syncedAt: Date.now() }
    sectionIndex = Math.min(sectionIndex, Math.max(0, sections.length - 1))
    if (view === 'library') sectionIndex = 0
    await chrome.storage.local.set({ notes, notesSection: sectionIndex })
    view = 'reader'
    render()
  } catch (error) {
    ui.libraryStatus.textContent = ''
    await handleNotionError(error)
  }
}

async function connect() {
  const candidate = ui.token.value.trim()
  if (!candidate) {
    showMessage('Paste your integration secret first.')
    return
  }
  ui.connectButton.disabled = true
  showMessage('')
  try {
    workspace = await notionWorkspace(candidate)
    token = candidate
    await chrome.storage.local.set({ notionToken: token, notionWorkspace: workspace })
    ui.token.value = ''
    setView(notes ? 'reader' : 'library')
  } catch (error) {
    showMessage(error.message)
  }
  ui.connectButton.disabled = false
}

async function disconnect() {
  await chrome.storage.local.remove(['notionToken', 'notionWorkspace', 'notes', 'notesSection'])
  token = ''
  workspace = ''
  notes = null
  sectionIndex = 0
  ui.results.replaceChildren()
  setView('connect')
}

async function updateNotesWindow(changes) {
  const notesWindow = await chrome.windows.getCurrent()
  await chrome.windows.update(notesWindow.id, changes).catch(() => {})
}

// A small always-on-top window. It is not part of a tab or a window recording.
async function floatWindow() {
  if (!('documentPictureInPicture' in window)) {
    showMessage('This version of Chrome cannot float a window. Drag this window beside the one you record instead.')
    return
  }
  if (pipWindow) {
    pipWindow.focus()
    await updateNotesWindow({ state: 'minimized' })
    return
  }
  pipWindow = await documentPictureInPicture.requestWindow({ width: 440, height: 300 })
  pipWindow.document.title = 'Notes'
  pipWindow.document.body.className = 'floating'
  const styles = pipWindow.document.createElement('link')
  styles.rel = 'stylesheet'
  styles.href = chrome.runtime.getURL('notes.css')
  pipWindow.document.head.append(styles)
  pipWindow.document.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight' || event.key === ' ') moveSection(1)
    if (event.key === 'ArrowLeft') moveSection(-1)
  })
  pipWindow.addEventListener('pagehide', () => {
    pipWindow = null
    updateNotesWindow({ state: 'normal', focused: true })
  })
  renderPrompter()
  await updateNotesWindow({ state: 'minimized' })
}

function bind() {
  ui.connectButton.addEventListener('click', connect)
  ui.token.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') connect()
  })
  ui.query.addEventListener('input', () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(search, SEARCH_DELAY)
  })
  ui.back.addEventListener('click', () => setView('reader'))
  ui.change.addEventListener('click', () => setView('library'))
  ui.disconnect.addEventListener('click', disconnect)
  ui.float.addEventListener('click', floatWindow)
  ui.refresh.addEventListener('click', () => {
    if (notes) openNote({ id: notes.pageId, title: notes.title, url: notes.url, icon: notes.icon })
  })
  document.addEventListener('keydown', (event) => {
    if (view !== 'reader' || ['INPUT', 'TEXTAREA', 'BUTTON'].includes(event.target.tagName)) return
    if (event.key === 'ArrowRight') moveSection(1)
    if (event.key === 'ArrowLeft') moveSection(-1)
  })
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.state) {
      const previous = recorder ? recorder.phase : ''
      recorder = changes.state.newValue ? changes.state.newValue.recording : null
      if ((recorder ? recorder.phase : '') !== previous) renderPrompter()
      return
    }
    if (area !== 'local') return
    if (changes.notesSection) sectionIndex = changes.notesSection.newValue ?? 0
    if (changes.notesFontIndex) fontIndex = changes.notesFontIndex.newValue
    if (changes.notesSection || changes.notesFontIndex) renderPrompter()
    if (changes.source) {
      recordingSource = changes.source.newValue
      ui.screenWarning.hidden = recordingSource !== 'screen'
    }
  })
}

async function start() {
  const stored = await chrome.storage.local.get({
    notionToken: '',
    notionWorkspace: '',
    notes: null,
    notesSection: 0,
    notesFontIndex: fontIndex,
  })
  const session = await chrome.storage.session.get({ state: null })
  token = stored.notionToken
  workspace = stored.notionWorkspace
  notes = stored.notes
  sectionIndex = stored.notesSection
  fontIndex = stored.notesFontIndex
  recorder = session.state ? session.state.recording : null
  recordingSource = (await loadSettings()).source
  bind()
  if (!token) setView('connect')
  else setView(notes ? 'reader' : 'library')
  if (token && !workspace) {
    notionWorkspace(token).then(
      (name) => {
        workspace = name
        chrome.storage.local.set({ notionWorkspace: name })
        render()
      },
      (error) => handleNotionError(error)
    )
  }
  setInterval(renderClock, 250)
}

start()
