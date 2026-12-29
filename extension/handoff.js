const ui = Object.fromEntries(
  ['none', 'workspace', 'editorName', 'editorPill', 'recordingField', 'recording', 'markerCount', 'facts', 'notes',
    'picked', 'edits', 'title', 'destination', 'shape', 'length', 'includeTimeline', 'includeClicks', 'includeNotes',
    'includeHouseStyle', 'prompt', 'copy', 'save', 'feedback', 'commandLabel', 'command', 'copyCommand',
    'bridgeStatus', 'bridgeDetail', 'toolWarning', 'bridgeSetup', 'setupCommand', 'copySetup', 'checkBridge', 'send',
    'stopRun', 'runStatus', 'runLog'].map((id) => [id, document.getElementById(id)])
)

const REMEMBERED_FIELDS = ['edits', 'destination', 'shape', 'length', 'includeTimeline', 'includeClicks', 'includeNotes', 'includeHouseStyle']
const INCLUDE_FIELDS = ['includeTimeline', 'includeClicks', 'includeNotes', 'includeHouseStyle']
const SOURCE_NAMES = { tab: 'One Chrome tab', browser: 'Chrome, following tabs', app: 'An app window', screen: 'Entire screen', camera: 'Camera only' }
const MAX_LOG_CHARACTERS = 200_000

let recordings = []
let recording = null
let brief = { ...DEFAULT_BRIEF }
let bridge = null
let port = null
let autoSend = new URLSearchParams(location.search).get('send') === '1'

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function folderOf(path) {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

async function waitForDownload(downloadId) {
  for (;;) {
    const [item] = await chrome.downloads.search({ id: downloadId })
    if (item.state === 'complete') return item.filename
    if (item.state === 'interrupted') throw new Error('The brief could not be saved.')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

async function saveBriefFile() {
  const fileName = recording.fileName.replace(/\.[^.]+$/, '-edit-brief.md')
  const url = URL.createObjectURL(new Blob([`${ui.prompt.textContent}\n`], { type: 'text/markdown' }))
  const downloadId = await chrome.downloads.download({ url, filename: fileName, conflictAction: 'overwrite' })
  return { fileName, filePath: await waitForDownload(downloadId) }
}

function buildCommand(template, briefPath) {
  const recordingPath = recording.filePath || recording.fileName
  const values = {
    brief: shellQuote(briefPath),
    recording: shellQuote(recordingPath),
    folder: shellQuote(folderOf(recording.filePath || briefPath)),
    prompt: shellQuote(ui.prompt.textContent),
  }
  return template.replace(/\{(brief|recording|folder|prompt)\}/g, (match, name) => values[name])
}

function briefKey(recordingId) {
  return `brief:${recordingId}`
}

function fillSelect(select, options) {
  select.replaceChildren(...options.map((option) => new Option(option.label, option.id)))
}

function addFact(term, description) {
  const name = document.createElement('dt')
  const value = document.createElement('dd')
  name.textContent = term
  value.textContent = description
  ui.facts.append(name, value)
}

function countLabel(count, one, many) {
  return `${count} ${count === 1 ? one : many}`
}

function markerSummary() {
  const count = (kinds) => recording.markers.filter((marker) => kinds.includes(marker.kind)).length
  const pages = count(['page', 'tab', 'back'])
  const sections = count(['section', 'step'])
  const clicks = count(['click'])
  const flags = count(['flag'])
  const parts = []
  if (pages > 0) parts.push(countLabel(pages, 'page', 'pages'))
  if (sections > 0) parts.push(countLabel(sections, 'notes section', 'notes sections'))
  if (clicks > 0) parts.push(countLabel(clicks, 'click', 'clicks'))
  if (flags > 0) parts.push(countLabel(flags, 'mark', 'marks'))
  return parts.length > 0 ? `${parts.join(', ')} timed` : 'No timings'
}

function cameraFact() {
  const camera = recording.camera
  if (!camera) return 'Not recorded'
  const placement = camera.placement ?? 'page'
  if (placement === 'only') return 'Full frame'
  if (placement === 'separate') {
    if (!camera.file || camera.file.failed) return 'Separate file, not saved'
    return `Separate file: ${camera.file.filePath || camera.file.fileName}`
  }
  return `In the picture, ${(camera.corner ?? 'bottom-right').replace('-', ' ')}`
}

function renderRecording() {
  const notes = recordingNotes(recording)
  ui.facts.replaceChildren()
  addFact('File', recording.filePath || `${recording.fileName} in Downloads`)
  addFact('Length', formatClock(recording.durationMilliseconds))
  addFact('Picture', `${recording.width} × ${recording.height}`)
  addFact('Size', formatSize(recording.sizeBytes))
  addFact('Recorded', formatRecordedAt(recording.recordedAt))
  addFact('Source', SOURCE_NAMES[recordingSurface(recording)])
  if (recording.page && (recording.page.title || recording.page.address)) addFact('Page', recording.page.title || recording.page.address)
  addFact('Camera', cameraFact())
  if (notes) addFact('Notes', notes.title)
  ui.markerCount.textContent = markerSummary()
  ui.includeNotes.disabled = !notes
  ui.includeTimeline.disabled = !recording.markers.some((marker) => marker.kind !== 'click')
  ui.includeClicks.disabled = !recording.markers.some((marker) => marker.kind === 'click')
}

function renderBrief() {
  ui.notes.value = brief.notes
  ui.title.value = brief.title
  ui.destination.value = brief.destination
  ui.shape.value = brief.shape
  ui.length.value = brief.length
  INCLUDE_FIELDS.forEach((name) => {
    ui[name].checked = brief[name]
  })
  ui.edits.querySelectorAll('input').forEach((input) => {
    input.checked = brief.edits.includes(input.value)
  })
  renderPicked()
}

function renderPicked() {
  const picked = intentLabels(brief)
  ui.picked.textContent = picked.length > 0 ? `Picked up from your words: ${picked.join(' · ')}. Change anything below if that is not what you meant.` : ''
}

function renderPrompt() {
  ui.prompt.textContent = buildHandoffPrompt(recording, brief)
}

async function saveBrief() {
  const remembered = Object.fromEntries(REMEMBERED_FIELDS.map((name) => [name, brief[name]]))
  await chrome.storage.local.set({ [briefKey(recording.id)]: brief, briefDefaults: remembered })
}

function readBrief(fromWords) {
  const read = {
    ...brief,
    notes: ui.notes.value,
    title: ui.title.value,
    edits: [...ui.edits.querySelectorAll('input:checked')].map((input) => input.value),
    destination: ui.destination.value,
    shape: ui.shape.value,
    length: ui.length.value,
  }
  INCLUDE_FIELDS.forEach((name) => {
    read[name] = ui[name].checked
  })
  brief = fromWords ? applyIntent(read) : read
  ui.feedback.textContent = ''
  if (fromWords) renderBrief()
  renderPrompt()
  saveBrief()
}

async function selectRecording(recordingId) {
  recording = recordings.find((candidate) => candidate.id === recordingId) ?? recordings[0]
  ui.recording.value = recording.id
  const key = briefKey(recording.id)
  const stored = await chrome.storage.local.get({ [key]: null, briefDefaults: {} })
  brief = normaliseBrief(stored[key] ?? stored.briefDefaults)
  renderRecording()
  renderBrief()
  renderPrompt()
  renderBridge()
}

// The bridge is a small helper on this computer that runs the editor's command line.
function askBridge() {
  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'ping' }, (response) => {
      resolve(chrome.runtime.lastError || !response ? null : response)
    })
  })
}

function setRunStatus(text) {
  ui.runStatus.textContent = text
}

function renderBridge() {
  const running = Boolean(port)
  const found = Boolean(bridge && bridge.cli && bridge.cli.found)
  ui.bridgeStatus.className = `pill ${found ? 'positive' : ''}`
  ui.bridgeSetup.hidden = Boolean(bridge)
  ui.toolWarning.hidden = true
  if (!bridge) {
    ui.bridgeStatus.textContent = 'Not connected'
    ui.bridgeDetail.textContent = ''
  } else if (!found) {
    ui.bridgeStatus.textContent = 'Command line not found'
    ui.bridgeDetail.textContent = `The helper is installed, but it could not find the ${EDITOR_NAME} command line (codex) on this Mac. Install it, or set its path in native/config.json.`
  } else {
    ui.bridgeStatus.textContent = 'Connected'
    ui.bridgeDetail.textContent = `${bridge.cli.version || 'codex'} · model ${bridge.model} · it may only change files in the recording's folder. Keep this tab open while it works.`
    if (bridge.tools && !bridge.tools.ffmpeg) {
      ui.toolWarning.hidden = false
      ui.toolWarning.textContent = `ffmpeg is not installed on this Mac, so ${EDITOR_NAME} has nothing to cut video with. Install it first, for example with: brew install ffmpeg`
    }
  }
  ui.send.textContent = `Send to ${EDITOR_NAME}`
  ui.send.disabled = running || !found || !recording || !recording.filePath
  ui.stopRun.hidden = !running
  if (found && recording && !recording.filePath && !running) setRunStatus('Waiting for the recording to finish saving.')
}

async function checkBridge() {
  ui.bridgeStatus.textContent = 'Checking'
  bridge = await askBridge()
  if (bridge && bridge.cli && bridge.cli.found && !ui.command.value.trim()) {
    ui.command.value = `${shellQuote(bridge.cli.path)} exec --model ${bridge.model} --sandbox workspace-write --skip-git-repo-check --cd {folder} - < {brief}`
    ui.copyCommand.disabled = false
  }
  renderBridge()
}

function appendLog(text) {
  ui.runLog.hidden = false
  const next = `${ui.runLog.textContent}${text}\n`
  ui.runLog.textContent = next.length > MAX_LOG_CHARACTERS ? next.slice(-MAX_LOG_CHARACTERS) : next
  ui.runLog.scrollTop = ui.runLog.scrollHeight
}

function endRun(status) {
  if (port) port.disconnect()
  port = null
  setRunStatus(status)
  renderBridge()
}

function onBridgeMessage(message) {
  if (message.type === 'started') appendLog(`$ ${message.command}\n`)
  if (message.type === 'output') appendLog(message.text)
  if (message.type === 'report') appendLog(`\n${EDITOR_NAME} reports:\n${message.text}`)
  if (message.type === 'error') endRun(message.message)
  if (message.type === 'done') {
    endRun(message.code === 0 ? `${EDITOR_NAME} has finished. Its report is above, and saved beside the recording.` : `${EDITOR_NAME} stopped with an error (code ${message.code}). The output above says why.`)
  }
}

async function sendToEditor() {
  if (port || !recording || !recording.filePath) return
  if (!brief.notes.trim() && brief.edits.length === 0) {
    setRunStatus('Nothing has been asked for yet. Say how it should be edited, then send.')
    return
  }
  ui.runLog.textContent = ''
  setRunStatus('Saving the brief…')
  let saved = null
  try {
    saved = await saveBriefFile()
  } catch (error) {
    setRunStatus(error.message)
    return
  }
  const folder = folderOf(recording.filePath)
  port = chrome.runtime.connectNative(NATIVE_HOST)
  port.onMessage.addListener(onBridgeMessage)
  port.onDisconnect.addListener(() => {
    const reason = chrome.runtime.lastError ? chrome.runtime.lastError.message : ''
    if (!port) return
    port = null
    setRunStatus(`The connection to ${EDITOR_NAME} closed before it finished.${reason ? ` ${reason}` : ''}`)
    renderBridge()
  })
  port.postMessage({
    type: 'run',
    prompt: ui.prompt.textContent,
    folder,
    recording: recording.filePath,
    brief: saved.filePath,
    report: `${folder}/${recording.fileName.replace(/\.[^.]+$/, '-edit-report.md')}`,
  })
  setRunStatus(`${EDITOR_NAME} is working. This can take a few minutes.`)
  renderBridge()
}

function buildForm() {
  ui.editorName.textContent = EDITOR_NAME
  ui.editorPill.textContent = `For ${EDITOR_NAME}`
  document.querySelectorAll('.editorName').forEach((node) => {
    node.textContent = EDITOR_NAME
  })
  ui.setupCommand.textContent = `sh native/install.sh ${chrome.runtime.id}`
  fillSelect(ui.destination, DESTINATIONS)
  fillSelect(ui.shape, SHAPES)
  fillSelect(ui.length, LENGTHS)
  COMMON_EDITS.forEach((edit) => {
    const label = document.createElement('label')
    const input = document.createElement('input')
    label.className = 'check'
    input.type = 'checkbox'
    input.value = edit.id
    label.append(input, edit.label)
    ui.edits.append(label)
  })
  ui.commandLabel.textContent = `${EDITOR_NAME} command`
  document.querySelector('#workspace').addEventListener('input', (event) => {
    if (event.target === ui.command) {
      ui.copyCommand.disabled = !ui.command.value.trim()
      chrome.storage.local.set({ editorCommand: ui.command.value })
      return
    }
    if (event.target !== ui.recording) readBrief(event.target === ui.notes)
  })
  ui.copyCommand.addEventListener('click', async () => {
    try {
      const saved = await saveBriefFile()
      await navigator.clipboard.writeText(buildCommand(ui.command.value.trim(), saved.filePath))
      ui.feedback.textContent = 'Command copied. Paste it into Terminal.'
    } catch (error) {
      ui.feedback.textContent = error.message
    }
  })
  ui.recording.addEventListener('change', () => selectRecording(ui.recording.value))
  ui.copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(ui.prompt.textContent)
    ui.feedback.textContent = 'Prompt copied'
  })
  ui.save.addEventListener('click', async () => {
    const saved = await saveBriefFile()
    ui.feedback.textContent = `Saved as ${saved.fileName}`
  })
  ui.copySetup.addEventListener('click', () => navigator.clipboard.writeText(ui.setupCommand.textContent))
  ui.checkBridge.addEventListener('click', checkBridge)
  ui.send.addEventListener('click', sendToEditor)
  ui.stopRun.addEventListener('click', () => {
    if (!port) return
    port.postMessage({ type: 'cancel' })
    setRunStatus('Stopping…')
  })
}

function recordingLabel(candidate) {
  const name = candidate.title || (candidate.page && candidate.page.title) || ''
  const page = name ? ` · ${name}` : ''
  return `${formatRecordedAt(candidate.recordedAt)} · ${formatClock(candidate.durationMilliseconds)}${page}`
}

async function loadRecordings(preferredId) {
  const stored = await chrome.storage.local.get({ recordings: [] })
  recordings = stored.recordings
  ui.none.hidden = recordings.length > 0
  ui.workspace.hidden = recordings.length === 0
  if (recordings.length === 0) return
  ui.recording.replaceChildren(...recordings.map((candidate) => new Option(recordingLabel(candidate), candidate.id)))
  ui.recordingField.hidden = recordings.length < 2
  await selectRecording(preferredId)
}

async function start() {
  buildForm()
  const stored = await chrome.storage.local.get({ editorCommand: '' })
  ui.command.value = stored.editorCommand
  ui.copyCommand.disabled = !stored.editorCommand.trim()
  await loadRecordings(new URLSearchParams(location.search).get('id'))
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.recordings && !port) loadRecordings(recording ? recording.id : null)
  })
  await checkBridge()
  if (!autoSend) return
  autoSend = false
  history.replaceState(null, '', `handoff.html?id=${recording ? recording.id : ''}`)
  if (bridge && bridge.cli && bridge.cli.found) await sendToEditor()
  else setRunStatus(`This was meant to go to ${EDITOR_NAME} straight away, but it is not connected yet.`)
}

start()
