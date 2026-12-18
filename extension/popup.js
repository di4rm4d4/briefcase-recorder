const ui = Object.fromEntries(
  ['status', 'permission', 'allow', 'error', 'live', 'clock', 'clockLimit', 'clockNote', 'pause', 'stop', 'restart',
    'discard', 'idle', 'source', 'sourceHint', 'record', 'notes', 'brief', 'intent', 'autoSend', 'bridge',
    'cameraSummary', 'cameraMode', 'cameraId', 'corner', 'size', 'mirror', 'soundSummary', 'microphoneId',
    'cleanVoice', 'captureAudio', 'pictureSummary', 'quality', 'frameRate', 'backdrop', 'clickRings', 'timerSummary',
    'timeLimit', 'openBrief'].map((id) => [id, document.getElementById(id)])
)

const SELECT_SETTINGS = ['source', 'cameraMode', 'cameraId', 'microphoneId', 'corner', 'size', 'quality', 'backdrop']
const NUMBER_SETTINGS = ['frameRate', 'timeLimit']
const CHECK_SETTINGS = ['mirror', 'cleanVoice', 'captureAudio', 'clickRings', 'openBrief', 'autoSend']
const CAMERA_LABELS = { picture: 'In the picture', separate: 'Separate file', off: 'Off' }

let activeTab = null
let state = { bubbleTabId: null, recording: null, lastError: '' }
let settings = { ...DEFAULT_SETTINGS }
let localError = ''
let bridgeText = ''

async function send(message) {
  const response = await chrome.runtime.sendMessage(message)
  if (response && response.error) throw new Error(response.error)
  return response
}

function statusText() {
  const recording = state.recording
  if (!recording) return 'Ready'
  if (recording.phase === 'choosing') return recording.source === 'screen' ? 'Pick a screen' : 'Pick a window'
  if (recording.phase === 'countdown') return 'Starting'
  if (recording.phase === 'paused') return 'Paused'
  const elsewhere = recording.tabId !== null && activeTab && recording.tabId !== activeTab.id
  return elsewhere ? 'Recording another tab' : 'Recording'
}

function clockNote(recording) {
  if (recording.phase === 'choosing') return 'Choose what to share in the Chrome window that opened.'
  if (recording.phase === 'countdown') return 'Counting in from 3.'
  if (recording.phase === 'paused') return 'Paused. Nothing is being recorded.'
  const source = SOURCES.find((candidate) => candidate.id === recording.source)
  return source ? source.label : ''
}

function renderSummaries() {
  const source = SOURCES.find((candidate) => candidate.id === settings.source)
  ui.sourceHint.textContent = source.hint
  const cameraOnly = settings.source === 'camera'
  ui.cameraSummary.textContent = cameraOnly ? 'Full frame' : CAMERA_LABELS[settings.cameraMode]
  ui.soundSummary.textContent = settings.microphoneId === 'none' ? 'No microphone' : 'Microphone on'
  const backdrop = settings.backdrop === 'none' || cameraOnly ? '' : `, ${BACKDROPS[settings.backdrop].label} background`
  ui.pictureSummary.textContent = `${QUALITIES[settings.quality].label}, ${settings.frameRate} fps${backdrop}`
  ui.timerSummary.textContent = settings.timeLimit > 0 ? `Stops at ${formatElapsed(settings.timeLimit * 60_000)}` : 'No limit'
}

function renderIntent() {
  const picked = intentLabels(applyIntent({ ...DEFAULT_BRIEF, notes: ui.intent.value, inferred: [] }))
  const parts = []
  if (picked.length > 0) parts.push(`Picked up: ${picked.join(' · ')}.`)
  if (bridgeText) parts.push(bridgeText)
  ui.bridge.textContent = parts.join(' ')
}

function render() {
  const recording = state.recording
  const busy = Boolean(recording)
  const message = localError || state.lastError
  ui.status.textContent = statusText()
  ui.status.classList.toggle('live', busy && recording.phase === 'recording')
  ui.status.classList.toggle('info', busy)
  ui.error.textContent = message
  ui.error.hidden = !message
  ui.live.hidden = !busy
  ui.idle.hidden = busy
  if (busy) {
    const taking = recording.phase === 'recording' || recording.phase === 'paused'
    ui.clock.textContent = formatElapsed(elapsedMilliseconds(recording))
    ui.clockLimit.textContent = recording.limit > 0 ? `of ${formatElapsed(recording.limit)}` : ''
    ui.clockNote.textContent = clockNote(recording)
    ui.pause.textContent = recording.phase === 'paused' ? 'Resume' : 'Pause'
    ui.pause.disabled = !taking
    ui.restart.disabled = !taking
    ui.stop.textContent = taking ? 'Stop and save' : 'Cancel'
    ui.discard.hidden = !taking
    ui.restart.hidden = !taking
  }
  const cameraOnly = settings.source === 'camera'
  const cameraInPicture = settings.cameraMode === 'picture' && !cameraOnly
  ;['source', 'cameraMode', 'microphoneId', 'cleanVoice', 'quality', 'frameRate', 'timeLimit'].forEach((name) => {
    ui[name].disabled = busy
  })
  ui.cameraMode.disabled = busy || cameraOnly
  ui.cameraId.disabled = settings.cameraMode === 'off' && !cameraOnly
  ui.corner.disabled = !cameraInPicture
  ui.size.disabled = !cameraInPicture
  ui.mirror.disabled = !cameraInPicture
  ui.captureAudio.disabled = busy || settings.source === 'browser' || cameraOnly
  ui.backdrop.disabled = busy || cameraOnly
  ui.clickRings.disabled = !isChromeSource(settings.source)
}

function fillSelect(select, devices, selectedId, extraOptions) {
  select.replaceChildren()
  select.add(new Option('System default', ''))
  devices
    .filter((device) => device.deviceId && device.deviceId !== 'default')
    .forEach((device, position) => select.add(new Option(device.label || `Device ${position + 1}`, device.deviceId)))
  extraOptions.forEach(([label, value]) => select.add(new Option(label, value)))
  select.value = [...select.options].some((option) => option.value === selectedId) ? selectedId : ''
}

async function listDevices() {
  const devices = await navigator.mediaDevices.enumerateDevices()
  fillSelect(ui.cameraId, devices.filter((device) => device.kind === 'videoinput'), settings.cameraId, [])
  fillSelect(ui.microphoneId, devices.filter((device) => device.kind === 'audioinput'), settings.microphoneId, [
    ['No microphone', 'none'],
  ])
}

async function checkPermissions() {
  const statuses = await Promise.all(['camera', 'microphone'].map((name) => navigator.permissions.query({ name })))
  ui.permission.hidden = statuses.every((status) => status.state === 'granted')
}

// Is the local bridge to the editor's command line installed?
function checkBridge() {
  chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'ping' }, (response) => {
    const failed = Boolean(chrome.runtime.lastError) || !response
    if (failed) bridgeText = `${EDITOR_NAME} is not connected yet. Open Edit brief to set it up.`
    else if (!response.cli || !response.cli.found) bridgeText = `The ${EDITOR_NAME} command line was not found on this Mac.`
    else bridgeText = `${EDITOR_NAME} is connected.`
    renderIntent()
  })
}

async function saveSetting(name, value) {
  settings[name] = value
  await chrome.storage.local.set({ [name]: value })
  renderSummaries()
  render()
}

async function run(action) {
  localError = ''
  try {
    await action()
  } catch (error) {
    localError = error.message
  }
  render()
}

async function previewCamera() {
  if (state.recording) return
  const visible = settings.cameraMode !== 'off' && settings.source !== 'camera'
  state = await send({ type: 'set-bubble', tabId: activeTab.id, visible }).catch(() => state)
}

async function openNotes() {
  const notesUrl = chrome.runtime.getURL('notes.html')
  const [open] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [notesUrl] })
  if (open) await chrome.windows.update(open.windowId, { state: 'normal', focused: true })
  else await chrome.windows.create({ url: notesUrl, type: 'popup', width: 480, height: 640 })
  window.close()
}

function bindSettings() {
  SELECT_SETTINGS.forEach((name) => {
    ui[name].addEventListener('change', () => saveSetting(name, ui[name].value))
  })
  NUMBER_SETTINGS.forEach((name) => {
    ui[name].addEventListener('change', () => saveSetting(name, Number(ui[name].value)))
  })
  CHECK_SETTINGS.forEach((name) => {
    ui[name].addEventListener('change', () => saveSetting(name, ui[name].checked))
  })
  ;['source', 'cameraMode'].forEach((name) => {
    ui[name].addEventListener('change', () => run(previewCamera))
  })
  ui.intent.addEventListener('input', () => {
    chrome.storage.local.set({ intent: ui.intent.value })
    settings.intent = ui.intent.value
    renderIntent()
  })
  ui.brief.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('handoff.html') }))
  ui.allow.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') }))
  ui.notes.addEventListener('click', openNotes)
  ui.record.addEventListener('click', () =>
    run(async () => {
      state = await send({ type: 'start', tabId: activeTab.id })
      window.close()
    })
  )
  ui.stop.addEventListener('click', () =>
    run(async () => {
      state = await send({ type: 'stop' })
    })
  )
  ui.pause.addEventListener('click', () =>
    run(async () => {
      state = await send({ type: 'toggle-pause' })
    })
  )
  ui.restart.addEventListener('click', () =>
    run(async () => {
      state = await send({ type: 'restart' })
    })
  )
  ui.discard.addEventListener('click', () =>
    run(async () => {
      state = await send({ type: 'discard' })
    })
  )
}

function fillChoices() {
  ui.source.replaceChildren(...SOURCES.map((source) => new Option(source.label, source.id)))
  ui.quality.replaceChildren(...Object.entries(QUALITIES).map(([id, quality]) => new Option(quality.label, id)))
  ui.backdrop.replaceChildren(...Object.entries(BACKDROPS).map(([id, backdrop]) => new Option(backdrop.label, id)))
  document.querySelectorAll('.editorName').forEach((node) => {
    node.textContent = EDITOR_NAME
  })
}

async function start() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
  activeTab = tabs[0]
  settings = await loadSettings()
  fillChoices()
  SELECT_SETTINGS.filter((name) => name !== 'cameraId' && name !== 'microphoneId').forEach((name) => {
    ui[name].value = settings[name]
  })
  NUMBER_SETTINGS.forEach((name) => {
    ui[name].value = String(settings[name])
  })
  CHECK_SETTINGS.forEach((name) => {
    ui[name].checked = settings[name]
  })
  ui.intent.value = settings.intent
  const { recordings } = await chrome.storage.local.get({ recordings: [] })
  ui.brief.disabled = recordings.length === 0
  bindSettings()
  renderSummaries()
  renderIntent()
  chrome.storage.session.onChanged.addListener((changes) => {
    if (changes.state) state = changes.state.newValue
    render()
  })
  await run(async () => {
    state = await send({ type: 'popup-opened', tabId: activeTab.id })
  })
  if (state.recording === null) chrome.action.setBadgeText({ text: '' })
  await checkPermissions()
  await listDevices()
  checkBridge()
  setInterval(render, 250)
}

start()
