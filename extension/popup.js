const ui = Object.fromEntries(
  ['status', 'permission', 'allow', 'error', 'stranded', 'strandedText', 'recover', 'forget', 'live', 'clock', 'clockLimit',
    'clockNote', 'pause', 'stop', 'restart', 'discard', 'mute', 'mark', 'draw', 'blur', 'quiet', 'idle',
    'source', 'sourceHint', 'record', 'micCheck', 'micName', 'micLevel', 'notes', 'brief', 'library', 'intent', 'autoSend',
    'bridge', 'cameraSummary', 'cameraMode', 'cameraId', 'corner', 'size', 'mirror', 'soundSummary', 'microphoneId',
    'cleanVoice', 'captureAudio', 'pictureSummary', 'quality', 'frameRate', 'backdrop', 'toolsSummary', 'pageControls',
    'pointerHighlight', 'clickRings', 'showKeys', 'autoZoom', 'toolsHint', 'timerSummary', 'timeLimit', 'openBrief'].map(
    (id) => [id, document.getElementById(id)]
  )
)

const SELECT_SETTINGS = ['source', 'cameraMode', 'cameraId', 'microphoneId', 'corner', 'size', 'quality', 'backdrop']
const NUMBER_SETTINGS = ['frameRate', 'timeLimit']
const CHECK_SETTINGS = ['mirror', 'cleanVoice', 'captureAudio', 'clickRings', 'pointerHighlight', 'showKeys', 'autoZoom',
  'pageControls', 'openBrief', 'autoSend']
const PAGE_TOOLS = ['pageControls', 'pointerHighlight', 'clickRings', 'showKeys']
const CAMERA_LABELS = { picture: 'In the picture', separate: 'Separate file', off: 'Off' }
const TOOLS_HINT = 'While recording a Chrome page: Option+Shift+D draws, Option+Shift+B blurs anything confidential, Option+Shift+M marks a moment for the editor.'
const ZOOM_HINT = 'With the zoom on, the recorder adds your camera to the video itself, so the circle leaves the page while you record.'
const METER_HEARD = 0.02
const METER_QUIET_AFTER = 4000

let activeTab = null
let state = { bubbleTabId: null, recording: null, lastError: '' }
let settings = { ...DEFAULT_SETTINGS }
let localError = ''
let bridgeText = ''
let stranded = []
let meter = null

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
  const muted = recording.muted ? ' · microphone muted' : ''
  return source ? `${source.label}${muted}` : ''
}

// The tools that live on a page need a Chrome page to live on.
function hasPageTools(source) {
  return source !== 'app' && source !== 'camera'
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
  const zooming = settings.autoZoom && canZoom(settings.source)
  const tools = [
    zooming ? 'Zoom' : '',
    hasPageTools(settings.source) && settings.pointerHighlight ? 'Highlight' : '',
    hasPageTools(settings.source) && settings.clickRings ? 'Rings' : '',
    hasPageTools(settings.source) && settings.showKeys ? 'Shortcuts' : '',
  ].filter(Boolean)
  ui.toolsSummary.textContent = !hasPageTools(settings.source) ? 'Chrome pages only' : tools.length > 0 ? tools.join(', ') : 'Draw, blur, mark'
  const cameraMoves = zooming && isChromeSource(settings.source) && settings.cameraMode === 'picture'
  ui.toolsHint.textContent = cameraMoves ? `${ZOOM_HINT} ${TOOLS_HINT}` : TOOLS_HINT
}

function renderIntent() {
  const picked = intentLabels(applyIntent({ ...DEFAULT_BRIEF, notes: ui.intent.value, inferred: [] }))
  const parts = []
  if (picked.length > 0) parts.push(`Picked up: ${picked.join(' · ')}.`)
  if (bridgeText) parts.push(bridgeText)
  ui.bridge.textContent = parts.join(' ')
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
  ui.stranded.hidden = stranded.length === 0 || Boolean(state.recording)
  if (stranded.length === 0) return
  const time = new Date(stranded[0].startedAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  ui.strandedText.textContent = stranded.length === 1
    ? `A recording from ${time} was interrupted before it reached your Downloads folder. It is still here.`
    : `${stranded.length} recordings were interrupted before they reached your Downloads folder. They are still here.`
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
    ui.mute.hidden = !taking || !recording.hasMicrophone
    ui.mute.textContent = recording.muted ? 'Unmute microphone' : 'Mute microphone'
    ui.mark.hidden = !taking
    ui.mark.disabled = recording.phase !== 'recording'
    ui.mark.classList.toggle('wide', ui.mute.hidden)
    ui.draw.hidden = !taking || recording.tabId === null
    ui.blur.hidden = ui.draw.hidden
    ui.quiet.hidden = recording.microphoneQuiet !== true
  }
  renderStranded()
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
  PAGE_TOOLS.forEach((name) => {
    ui[name].disabled = !hasPageTools(settings.source)
  })
  ui.autoZoom.disabled = busy || !canZoom(settings.source)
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
  return statuses[1].state === 'granted'
}

function stopMeter() {
  if (!meter) return
  clearInterval(meter.timer)
  meter.stream.getTracks().forEach((track) => track.stop())
  meter.context.close().catch(() => {})
  meter = null
  ui.micCheck.hidden = true
}

// Show the microphone working before the take, not after it.
async function startMeter() {
  stopMeter()
  if (state.recording || settings.microphoneId === 'none') return
  // Asking for access from the popup would close it, so only listen once it has been given.
  const access = await navigator.permissions.query({ name: 'microphone' })
  if (access.state !== 'granted') return
  let stream = null
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: settings.microphoneId ? { exact: settings.microphoneId } : undefined },
    })
  } catch (error) {
    return
  }
  if (state.recording) {
    stream.getTracks().forEach((track) => track.stop())
    return
  }
  const context = new AudioContext()
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  context.createMediaStreamSource(stream).connect(analyser)
  const samples = new Float32Array(analyser.fftSize)
  const name = stream.getAudioTracks()[0].label || 'Microphone'
  const startedAt = Date.now()
  let heard = false
  ui.micName.textContent = name
  ui.micCheck.hidden = false
  const timer = setInterval(() => {
    analyser.getFloatTimeDomainData(samples)
    let peak = 0
    for (let index = 0; index < samples.length; index += 1) peak = Math.max(peak, Math.abs(samples[index]))
    if (peak >= METER_HEARD) heard = true
    // Speech is far quieter than full scale, so the bar is stretched to make it readable.
    const level = Math.min(1, Math.sqrt(peak) * 1.4)
    ui.micLevel.style.transform = `scaleX(${level.toFixed(3)})`
    ui.micLevel.parentElement.setAttribute('aria-valuenow', String(Math.round(level * 100)))
    const quiet = !heard && Date.now() - startedAt > METER_QUIET_AFTER
    ui.micName.textContent = quiet ? `${name}: nothing heard yet` : name
  }, 80)
  meter = { stream, context, timer }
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

async function loadStranded() {
  const response = await send({ type: 'stranded' }).catch(() => null)
  stranded = response && response.takes ? response.takes : []
  renderStranded()
}

function control(type) {
  return () =>
    run(async () => {
      state = await send({ type })
    })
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
  ui.microphoneId.addEventListener('change', startMeter)
  ui.intent.addEventListener('input', () => {
    chrome.storage.local.set({ intent: ui.intent.value })
    settings.intent = ui.intent.value
    renderIntent()
  })
  ui.brief.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('handoff.html') }))
  ui.library.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('library.html') }))
  ui.allow.addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') }))
  ui.notes.addEventListener('click', openNotes)
  ui.record.addEventListener('click', () =>
    run(async () => {
      stopMeter()
      state = await send({ type: 'start', tabId: activeTab.id })
      window.close()
    })
  )
  ui.stop.addEventListener('click', control('stop'))
  ui.pause.addEventListener('click', control('toggle-pause'))
  ui.restart.addEventListener('click', control('restart'))
  ui.discard.addEventListener('click', control('discard'))
  ui.mute.addEventListener('click', control('toggle-mute'))
  ui.mark.addEventListener('click', control('mark'))
  ;['draw', 'blur'].forEach((tool) => {
    ui[tool].addEventListener('click', () =>
      run(async () => {
        state = await send({ type: 'tool', tool })
        window.close()
      })
    )
  })
  ui.recover.addEventListener('click', () =>
    run(async () => {
      ui.recover.disabled = true
      try {
        for (const take of stranded) await send({ type: 'recover', id: take.id })
      } finally {
        ui.recover.disabled = false
        await loadStranded()
      }
    })
  )
  ui.forget.addEventListener('click', () => {
    if (!confirmForget(ui.forget)) return
    run(async () => {
      for (const take of stranded) await send({ type: 'forget', id: take.id })
      await loadStranded()
    })
  })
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
    if (state.recording) stopMeter()
    render()
  })
  await run(async () => {
    state = await send({ type: 'popup-opened', tabId: activeTab.id })
  })
  if (state.recording === null) chrome.action.setBadgeText({ text: '' })
  const allowed = await checkPermissions()
  await listDevices()
  await loadStranded()
  if (allowed) startMeter()
  checkBridge()
  setInterval(render, 250)
}

start()
