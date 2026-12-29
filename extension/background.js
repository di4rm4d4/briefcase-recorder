importScripts('settings.js', 'handoff-prompt.js')

const BUBBLE_DIAMETERS = { small: 140, medium: 200, large: 280 }
const BUBBLE_MARGIN = 24
const COMPOSITE_RATIOS = { small: 0.16, medium: 0.22, large: 0.3 }
const COMPOSITE_MARGIN = 0.03
const MAX_STORED_RECORDINGS = 50
const STAGE_CLEAR_MILLISECONDS = 220
const MAX_CLICKS = 600
const MAX_BLUR_RULES = 80
const DEFAULT_STATE = { bubbleTabId: null, recording: null, lastError: '', pendingDownloads: [], savingTakes: [] }
const COUNTDOWN_SECONDS = 3
const TAKE_SNAPSHOT_SECONDS = 15
const QUIET_NOTICE = 'microphone-quiet'
const MAX_CAPTURE_SCALE = 2
const FOCUS_SETTLE_MILLISECONDS = 400
const RESTRICTED_PAGE_MESSAGE = 'Chrome does not allow recording or adding a camera on this page. Try a normal website tab, or record another app or your entire screen instead.'
const OLD_SCRIPT_KEYS = ['scriptSteps', 'scriptStep', 'scriptStepCount', 'scriptSource', 'scriptFontIndex', 'notionPageId']

let countdownRun = 0

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

// Reads and writes of the same stored value run one at a time, so a click logged
// while the clock ticks cannot overwrite it.
function serialQueue() {
  let tail = Promise.resolve()
  return (task) => {
    const run = tail.then(task, task)
    tail = run.catch(() => {})
    return run
  }
}

const stateQueue = serialQueue()
const logQueue = serialQueue()
const recordingsQueue = serialQueue()
const takesQueue = serialQueue()
const blurQueue = serialQueue()

async function getState() {
  const stored = await chrome.storage.session.get({ state: DEFAULT_STATE })
  return { ...DEFAULT_STATE, ...stored.state }
}

// What the tools on the recorded page need to know about the recording.
function stageView(recording) {
  if (!recording) return null
  const { phase, startedAt, pausedAt, pausedTotal, limit, beginsAt, muted, microphoneQuiet, hasMicrophone, source } = recording
  return { phase, startedAt, pausedAt, pausedTotal, limit, beginsAt, muted, microphoneQuiet, hasMicrophone, source }
}

function tellStage(tabId, message) {
  if (tabId === null || tabId === undefined) return
  chrome.tabs.sendMessage(tabId, message).catch(() => {})
}

function changeState(change) {
  return stateQueue(async () => {
    const state = await getState()
    const before = state.recording
    change(state)
    await chrome.storage.session.set({ state })
    const after = state.recording
    if (JSON.stringify(stageView(before)) !== JSON.stringify(stageView(after))) {
      if (after) tellStage(after.tabId, { type: 'stage', recording: stageView(after) })
      else tellStage(before.tabId, { type: 'stage', recording: null })
    }
    return state
  })
}

function patchState(patch) {
  return changeState((state) => Object.assign(state, patch))
}

function patchRecording(patch) {
  return changeState((state) => {
    if (state.recording) state.recording = { ...state.recording, ...patch }
  })
}

async function setBadge(text) {
  await chrome.action.setBadgeBackgroundColor({ color: '#14252D' })
  await chrome.action.setBadgeTextColor({ color: '#81CBC8' })
  await chrome.action.setBadgeText({ text })
}

async function injectBubble(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] })
  await chrome.tabs.sendMessage(tabId, { type: 'bubble', visible: true })
}

async function removeBubble(tabId) {
  await chrome.tabs.sendMessage(tabId, { type: 'bubble', visible: false }).catch(() => {})
}

async function showBubble(tabId) {
  const state = await getState()
  if (state.bubbleTabId !== null && state.bubbleTabId !== tabId) await removeBubble(state.bubbleTabId)
  try {
    await injectBubble(tabId)
  } catch (error) {
    throw new Error(RESTRICTED_PAGE_MESSAGE)
  }
  await patchState({ bubbleTabId: tabId })
}

async function hideBubble() {
  const state = await getState()
  if (state.bubbleTabId === null) return
  await removeBubble(state.bubbleTabId)
  await patchState({ bubbleTabId: null })
}

function originOf(url) {
  try {
    return new URL(url).origin
  } catch (error) {
    return ''
  }
}

async function getBlurRules(origin) {
  const { blurRules } = await chrome.storage.session.get({ blurRules: {} })
  return blurRules[origin] ?? []
}

// The tracker notes where the presenter clicks, so the editor knows where to zoom. The
// stage puts the countdown, the controls and the drawing and blurring tools on the page.
async function injectTracker(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['tracker.js', 'stage.js'] })
  await chrome.tabs.sendMessage(tabId, { type: 'tracker', active: true })
  const [{ recording }, tab] = await Promise.all([getState(), chrome.tabs.get(tabId)])
  if (!recording || recording.tabId !== tabId) return
  const blurs = await getBlurRules(originOf(tab.url || ''))
  await chrome.tabs.sendMessage(tabId, { type: 'stage', recording: stageView(recording), blurs })
}

async function stopTracker(tabId) {
  await chrome.tabs.sendMessage(tabId, { type: 'tracker', active: false }).catch(() => {})
  await chrome.tabs.sendMessage(tabId, { type: 'stage', recording: null }).catch(() => {})
}

async function hasOffscreenDocument() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })
  return contexts.length > 0
}

async function ensureOffscreenDocument() {
  if (await hasOffscreenDocument()) return
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA', 'DISPLAY_MEDIA'],
    justification: 'Record the tab, window or screen with the camera and the microphone',
  })
}

async function closeOffscreenDocument() {
  if (await hasOffscreenDocument()) await chrome.offscreen.closeDocument()
}

function sendOffscreen(message) {
  return chrome.runtime.sendMessage({ target: 'offscreen', ...message })
}

async function runCountdown(beginsAt) {
  countdownRun += 1
  const run = countdownRun
  for (;;) {
    const left = beginsAt - Date.now()
    if (run !== countdownRun || left <= 0) return
    const remaining = Math.ceil(left / 1000)
    await setBadge(String(remaining))
    await sleep(Math.max(50, left - (remaining - 1) * 1000))
  }
}

// The screen should not dim or lock in the middle of a take.
function keepAwake(on) {
  if (!chrome.power) return
  if (on) chrome.power.requestKeepAwake('display')
  else chrome.power.releaseKeepAwake()
}

function quietNotice(show) {
  if (!chrome.notifications) return
  if (!show) {
    chrome.notifications.clear(QUIET_NOTICE)
    return
  }
  chrome.notifications.create(QUIET_NOTICE, {
    type: 'basic',
    iconUrl: 'icons/icon-128.png',
    title: 'No sound from your microphone',
    message: 'Nothing has been heard yet. If you are speaking, check which microphone the recorder is using.',
  })
}

async function clearRecording(lastError) {
  countdownRun += 1
  keepAwake(false)
  quietNotice(false)
  await setBadge('')
  await chrome.storage.session.remove('blurRules')
  await patchState({ recording: null, lastError })
}

function pageAddress(url) {
  try {
    const parsed = new URL(url)
    return `${parsed.origin}${parsed.pathname}`
  } catch (error) {
    return ''
  }
}

async function getLog() {
  const stored = await chrome.storage.session.get({ recordingLog: null })
  return stored.recordingLog
}

async function setLog(recordingLog) {
  await chrome.storage.session.set({ recordingLog })
}

function changeLog(change) {
  return logQueue(async () => {
    const log = await getLog()
    if (!log) return null
    change(log)
    await setLog(log)
    return log
  })
}

async function addMarker(marker, time) {
  const { recording } = await getState()
  if (!recording || !recording.startedAt) return
  const at = time === undefined ? elapsedMilliseconds(recording) : time
  await changeLog((log) => {
    if (marker.kind === 'click' && log.markers.filter((candidate) => candidate.kind === 'click').length >= MAX_CLICKS) return
    log.markers.push({ ...marker, time: Math.max(0, Math.round(at)) })
  })
}

async function notesSnapshot() {
  const stored = await chrome.storage.local.get({ notes: null, notesSection: 0 })
  if (!stored.notes || !stored.notes.sections || stored.notes.sections.length === 0) return null
  return {
    title: stored.notes.title,
    url: stored.notes.url,
    sections: stored.notes.sections,
    startSection: Math.min(stored.notesSection, stored.notes.sections.length - 1),
  }
}

function compositeLayout(settings) {
  return {
    corner: settings.corner,
    ratio: COMPOSITE_RATIOS[settings.size] ?? COMPOSITE_RATIOS.medium,
    marginRatio: COMPOSITE_MARGIN,
    mirror: settings.mirror,
  }
}

// The camera is normally part of a Chrome page, where the presenter can see it. With the
// click zoom on it has to be drawn by the recorder instead, or it would be zoomed too.
function cameraOnPage(settings, source, zoom) {
  return isChromeSource(source) && settings.cameraMode === 'picture' && !zoom
}

function cameraPlan(settings, source, zoom) {
  if (source === 'camera') return { mode: 'only', cameraId: settings.cameraId }
  if (settings.cameraMode === 'separate') return { mode: 'separate', cameraId: settings.cameraId }
  if (settings.cameraMode === 'picture' && !cameraOnPage(settings, source, zoom)) {
    return { mode: 'composite', cameraId: settings.cameraId, ...compositeLayout(settings) }
  }
  return null
}

// What the edit brief says about the camera.
function cameraRecord(settings, source, tab, zoom) {
  if (source === 'camera') return { placement: 'only' }
  if (settings.cameraMode === 'off') return null
  if (settings.cameraMode === 'separate') return { placement: 'separate', corner: settings.corner }
  if (cameraOnPage(settings, source, zoom)) {
    const diameter = BUBBLE_DIAMETERS[settings.size] ?? BUBBLE_DIAMETERS.medium
    return {
      placement: 'page',
      corner: settings.corner,
      across: diameter / tab.height,
      inset: BUBBLE_MARGIN / tab.height,
      mirrored: settings.mirror,
    }
  }
  return {
    placement: 'composite',
    corner: settings.corner,
    across: COMPOSITE_RATIOS[settings.size] ?? COMPOSITE_RATIOS.medium,
    inset: COMPOSITE_MARGIN,
    mirrored: settings.mirror,
  }
}

async function beginLog(tab, source, settings, zoom) {
  await setLog({
    tabId: tab ? tab.id : null,
    source,
    surface: source,
    startedAt: null,
    page: tab ? { title: tab.title ?? '', address: pageAddress(tab.url ?? '') } : { title: '', address: '' },
    viewport: tab && isChromeSource(source) ? { width: tab.width, height: tab.height } : null,
    camera: cameraRecord(settings, source, tab, zoom),
    backdrop: source === 'camera' ? 'none' : settings.backdrop,
    zoom,
    blurred: false,
    controls: Boolean(tab) && settings.pageControls === true,
    frameRate: settings.frameRate,
    notes: await notesSnapshot(),
    intent: settings.intent,
    markers: [],
  })
}

async function getTakes() {
  const { unsavedTakes } = await chrome.storage.local.get({ unsavedTakes: [] })
  return unsavedTakes
}

function changeTakes(change) {
  return takesQueue(async () => {
    const takes = change(await getTakes())
    await chrome.storage.local.set({ unsavedTakes: takes })
    return takes
  })
}

async function removeTakeFiles(names) {
  const root = await navigator.storage.getDirectory()
  for (const name of names.filter(Boolean)) await root.removeEntry(name).catch(() => {})
}

// A take is written to the extension's own file store while it records. Until it is safely
// in the Downloads folder it is remembered here, so it can still be saved after a crash.
async function rememberTake(startedAt, take) {
  if (!take || !take.name) return ''
  const id = String(startedAt)
  const log = await getLog()
  await changeTakes((takes) => [
    ...takes.filter((candidate) => candidate.name !== take.name),
    { id, startedAt, name: take.name, cameraName: take.cameraName || '', log },
  ])
  return id
}

async function snapshotTake() {
  const log = await getLog()
  if (!log || !log.startedAt) return
  const id = String(log.startedAt)
  await changeTakes((takes) => takes.map((take) => (take.id === id ? { ...take, log } : take)))
}

async function forgetTake(id) {
  if (!id) return
  const take = (await getTakes()).find((candidate) => candidate.id === id)
  if (!take) return
  await changeTakes((takes) => takes.filter((candidate) => candidate.id !== id))
  await removeTakeFiles([take.name, take.cameraName])
}

// Files left in the store that no take remembers are of no use to anyone.
async function sweepTakes() {
  const kept = new Set((await getTakes()).flatMap((take) => [take.name, take.cameraName]))
  const root = await navigator.storage.getDirectory()
  for await (const name of root.keys()) {
    if (!kept.has(name)) await root.removeEntry(name).catch(() => {})
  }
}

// Takes that were recorded but are not in the Downloads folder: left by a crash, or by a
// download that failed.
async function strandedTakes() {
  const state = await getState()
  const active = state.recording ? state.recording.takeId : ''
  return (await getTakes())
    .filter((take) => take.id !== active && !state.savingTakes.includes(take.id))
    .map((take) => ({ id: take.id, startedAt: take.startedAt, title: take.log && take.log.page ? take.log.page.title : '' }))
}

async function saveRecording(message, downloadId, cameraDownloadId, log) {
  const id = String(log.startedAt)
  const camera = log.camera ? { ...log.camera } : null
  if (camera && message.camera) {
    camera.file = {
      fileName: message.camera.fileName,
      filePath: '',
      downloadId: cameraDownloadId,
      failed: cameraDownloadId === null,
      width: message.camera.width,
      height: message.camera.height,
      sizeBytes: message.camera.sizeBytes,
    }
  }
  if (message.poster) await chrome.storage.local.set({ [`poster:${id}`]: message.poster })
  await recordingsQueue(async () => {
    const { recordings } = await chrome.storage.local.get({ recordings: [] })
    const earlier = recordings.find((candidate) => candidate.id === id)
    const kept = recordings.filter((candidate) => candidate.id !== id)
    kept.unshift({
      id,
      title: earlier ? earlier.title : '',
      fileName: message.fileName,
      filePath: '',
      downloadId,
      recordedAt: log.startedAt,
      frameRate: log.frameRate,
      hasMicrophone: Boolean(log.hasMicrophone),
      hasCaptureAudio: Boolean(log.hasCaptureAudio),
      ...message.details,
      recovered: Boolean(message.recovered),
      source: log.source,
      surface: log.surface,
      backdrop: log.backdrop,
      zoom: Boolean(log.zoom),
      blurred: Boolean(log.blurred),
      controls: Boolean(log.controls),
      page: log.page,
      viewport: log.viewport,
      camera,
      notes: log.notes,
      intent: log.intent,
      markers: log.markers,
    })
    const dropped = kept.slice(MAX_STORED_RECORDINGS)
    await chrome.storage.local.set({ recordings: kept.slice(0, MAX_STORED_RECORDINGS) })
    if (dropped.length > 0) {
      await chrome.storage.local.remove(dropped.flatMap((recording) => [`brief:${recording.id}`, `poster:${recording.id}`]))
    }
  })
}

async function viewportCrop(tabId) {
  const tab = await chrome.tabs.get(tabId)
  const browserWindow = await chrome.windows.get(tab.windowId)
  if (!tab.width || !tab.height) return null
  return {
    left: 0,
    top: Math.max(0, browserWindow.height - tab.height) / browserWindow.height,
    width: Math.min(1, tab.width / browserWindow.width),
    height: Math.min(1, tab.height / browserWindow.height),
  }
}

async function sendCrop(tabId) {
  const crop = await viewportCrop(tabId).catch(() => null)
  if (crop) await sendOffscreen({ type: 'crop', crop }).catch(() => {})
}

function isOwnPage(tab) {
  return (tab.url || tab.pendingUrl || '').startsWith(chrome.runtime.getURL(''))
}

// Keep up with the presenter. A Chrome-window recording follows them from tab to tab in
// that window. A whole-screen recording follows whichever Chrome tab is in front, in any
// window, and notes when they leave Chrome for another app and come back.
async function followTab(tabId, windowId) {
  const state = await getState()
  const recording = state.recording
  if (!recording || recording.tabId === tabId) return
  const sameWindow = recording.follow && recording.windowId === windowId
  if (!sameWindow && !recording.trackTabs) return
  const tab = await chrome.tabs.get(tabId).catch(() => null)
  if (!tab) return
  if (!sameWindow) {
    if (isOwnPage(tab)) return
    const browserWindow = await chrome.windows.get(windowId).catch(() => null)
    if (!browserWindow || !browserWindow.focused) return
  }
  const bubble = sameWindow && state.bubbleTabId !== null
  if (bubble) await removeBubble(state.bubbleTabId)
  if (recording.tabId !== null) await stopTracker(recording.tabId)
  await changeState((latest) => {
    if (latest.recording) latest.recording = { ...latest.recording, tabId, windowId, away: false }
    if (bubble) latest.bubbleTabId = tabId
  })
  if (bubble) await injectBubble(tabId).catch(() => {})
  await injectTracker(tabId).catch(() => {})
  if (sameWindow) await sendCrop(tabId)
  const log = await changeLog((latest) => {
    latest.tabId = tabId
  })
  if (log) await addMarker({ kind: recording.away ? 'back' : 'tab', address: pageAddress(tab.url || tab.pendingUrl || '') })
}

async function onWindowFocus(windowId) {
  const { recording } = await getState()
  if (!recording || !recording.trackTabs) return
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    await sleep(FOCUS_SETTLE_MILLISECONDS)
    const front = await chrome.windows.getLastFocused().catch(() => null)
    if (front && front.focused) return
    const latest = (await getState()).recording
    if (!latest || !latest.trackTabs || latest.away) return
    await patchRecording({ away: true })
    await addMarker({ kind: 'away' })
    return
  }
  const [tab] = await chrome.tabs.query({ active: true, windowId })
  if (!tab || isOwnPage(tab)) return
  const latest = (await getState()).recording
  if (!latest || !latest.trackTabs) return
  if (latest.tabId !== tab.id) {
    await followTab(tab.id, windowId)
    return
  }
  if (!latest.away) return
  await patchRecording({ away: false })
  await addMarker({ kind: 'back', address: pageAddress(tab.url || tab.pendingUrl || '') })
}

function captureSize(tab, quality) {
  const scale = Math.min(quality.width / tab.width, quality.height / tab.height, MAX_CAPTURE_SCALE)
  return {
    width: Math.round((tab.width * scale) / 2) * 2,
    height: Math.round((tab.height * scale) / 2) * 2,
  }
}

async function startRecording(tabId) {
  const state = await getState()
  if (state.recording) throw new Error('A recording is already running.')
  const settings = await loadSettings()
  const source = settings.source
  const inChrome = isChromeSource(source)
  const zoom = Boolean(settings.autoZoom) && canZoom(source)
  const tab = tabId === null || tabId === undefined ? null : await chrome.tabs.get(tabId).catch(() => null)
  if (inChrome && (!tab || !tab.width || !tab.height)) throw new Error('Open the tab you want to record, then start again.')
  if (cameraOnPage(settings, source, zoom)) await showBubble(tab.id)
  else await hideBubble()
  let streamId = null
  if (source === 'tab') {
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })
    } catch (error) {
      throw new Error(`Could not capture this tab: ${error.message}`)
    }
  }
  const quality = QUALITIES[settings.quality]
  let crop = null
  let windowAspect = 0
  if (source === 'browser') {
    const browserWindow = await chrome.windows.get(tab.windowId)
    crop = await viewportCrop(tab.id)
    windowAspect = browserWindow.width / browserWindow.height
  }
  const tracked = inChrome || (source === 'screen' && tab && !isOwnPage(tab)) ? tab : null
  await beginLog(tracked, source, settings, zoom)
  await sweepTakes().catch(() => {})
  await ensureOffscreenDocument()
  await patchState({
    recording: {
      tabId: tracked ? tracked.id : null,
      windowId: tracked ? tracked.windowId : null,
      source,
      surface: source,
      follow: source === 'browser',
      trackTabs: false,
      away: false,
      phase: source === 'tab' || source === 'camera' ? 'countdown' : 'choosing',
      startedAt: null,
      beginsAt: null,
      pausedAt: null,
      pausedTotal: 0,
      limit: Math.max(0, Number(settings.timeLimit) || 0) * 60_000,
      zoom,
      compositeCamera: settings.cameraMode === 'picture' && source !== 'camera' && !cameraOnPage(settings, source, zoom),
      hasMicrophone: settings.microphoneId !== 'none',
      muted: false,
      microphoneQuiet: false,
      takeId: '',
    },
    lastError: '',
  })
  keepAwake(true)
  const response = await sendOffscreen({
    type: 'start',
    source,
    streamId,
    crop,
    windowAspect,
    size: inChrome ? captureSize(tab, quality) : null,
    maxWidth: quality.width,
    maxHeight: quality.height,
    frameRate: settings.frameRate,
    videoBitsPerSecond: Math.round(quality.bitsPerSecond * (settings.frameRate > 30 ? 1.5 : 1)),
    delayMilliseconds: COUNTDOWN_SECONDS * 1000,
    microphoneId: settings.microphoneId,
    cleanVoice: settings.cleanVoice,
    captureAudio: settings.captureAudio,
    backdrop: source === 'camera' || settings.backdrop === 'none'
      ? null
      : { color: BACKDROPS[settings.backdrop].color, padding: BACKDROP_PADDING, radius: BACKDROP_RADIUS },
    camera: cameraPlan(settings, source, zoom),
    zoom,
  })
  if (response && response.error === 'Recording cancelled.') return
  if (!response || response.error) {
    const message = response ? response.error : 'The recorder did not start. Try again.'
    await clearRecording(message)
    await closeOffscreenDocument()
    throw new Error(message)
  }
  const latest = await getState()
  if (!latest.recording) return
  const phase = latest.recording.phase === 'choosing' ? 'countdown' : latest.recording.phase
  await patchRecording({
    follow: source === 'browser' && response.surface === 'window',
    trackTabs: source === 'screen' && response.surface === 'monitor',
    surface: response.surface,
    beginsAt: response.beginsAt,
    hasMicrophone: response.hasMicrophone === true,
    phase,
  })
  await changeLog((log) => {
    log.surface = response.surface
    log.hasMicrophone = response.hasMicrophone === true
    log.hasCaptureAudio = response.hasCaptureAudio === true
  })
  if (phase === 'countdown') runCountdown(response.beginsAt)
  if (tracked) await injectTracker(tracked.id).catch(() => {})
}

async function stopRecording() {
  if (await hasOffscreenDocument()) {
    await sendOffscreen({ type: 'stop' })
    return
  }
  await clearRecording('')
}

async function discardRecording() {
  if (await hasOffscreenDocument()) {
    await sendOffscreen({ type: 'discard' })
    return
  }
  await clearRecording('')
}

async function pauseRecording() {
  const { recording } = await getState()
  if (!recording || recording.phase !== 'recording') return
  const response = await sendOffscreen({ type: 'pause' })
  if (!response || !response.pausedAt) return
  await addMarker({ kind: 'pause' }, response.pausedAt - recording.startedAt - recording.pausedTotal)
  await patchRecording({ phase: 'paused', pausedAt: response.pausedAt })
  await setBadge('II')
  await snapshotTake()
}

async function resumeRecording() {
  const { recording } = await getState()
  if (!recording || recording.phase !== 'paused') return
  // The page puts its controls away first, so they are not in the frames that follow.
  if (recording.tabId !== null && (await loadSettings()).pageControls) {
    tellStage(recording.tabId, { type: 'stage-clear' })
    await new Promise((resolve) => setTimeout(resolve, STAGE_CLEAR_MILLISECONDS))
  }
  const response = await sendOffscreen({ type: 'resume' })
  if (!response || response.pausedTotal === undefined) return
  await patchRecording({ phase: 'recording', pausedAt: null, pausedTotal: response.pausedTotal })
  const latest = await getState()
  await setBadge(badgeClock(elapsedMilliseconds(latest.recording)))
}

async function togglePause() {
  const { recording } = await getState()
  if (!recording) return
  if (recording.phase === 'paused') await resumeRecording()
  else await pauseRecording()
}

async function toggleMute() {
  const { recording } = await getState()
  if (!recording || !recording.hasMicrophone || (recording.phase !== 'recording' && recording.phase !== 'paused')) return
  const response = await sendOffscreen({ type: 'mute', muted: !recording.muted })
  if (!response || response.muted === undefined) return
  await patchRecording({ muted: response.muted, microphoneQuiet: false })
  quietNotice(false)
  await addMarker({ kind: response.muted ? 'mute' : 'unmute' })
}

// A note from the presenter to the editor: something happened here.
async function addFlag() {
  const { recording } = await getState()
  if (!recording || recording.phase !== 'recording') return
  await addMarker({ kind: 'flag' })
}

// Turn the drawing or blurring tool on the recorded page on or off.
async function toggleTool(tool) {
  const { recording } = await getState()
  if (!recording || recording.tabId === null) return
  tellStage(recording.tabId, { type: 'stage-tool', tool })
}

// Throw away the take so far and count in again, without choosing the window again.
async function restartRecording() {
  const { recording } = await getState()
  if (!recording || (recording.phase !== 'recording' && recording.phase !== 'paused')) return
  const response = await sendOffscreen({ type: 'restart' })
  if (!response || !response.ok) return
  const tab = recording.tabId === null ? null : await chrome.tabs.get(recording.tabId).catch(() => null)
  const notes = await notesSnapshot()
  await changeLog((log) => {
    log.startedAt = null
    log.markers = []
    log.notes = notes
    if (tab) log.page = { title: tab.title ?? '', address: pageAddress(tab.url ?? '') }
  })
  await changeTakes((takes) => takes.filter((take) => take.id !== recording.takeId))
  quietNotice(false)
  await patchRecording({
    phase: 'countdown',
    startedAt: null,
    beginsAt: response.beginsAt,
    pausedAt: null,
    pausedTotal: 0,
    muted: false,
    microphoneQuiet: false,
    takeId: '',
  })
  await sendOffscreen({ type: 'mute', muted: false }).catch(() => {})
  runCountdown(response.beginsAt)
}

async function onRecordingStarted(startedAt, take) {
  const state = await getState()
  if (!state.recording) return
  countdownRun += 1
  await patchRecording({ phase: 'recording', startedAt, pausedAt: null, pausedTotal: 0 })
  await setBadge(badgeClock(0))
  await changeLog((log) => {
    log.startedAt = startedAt
    log.markers = []
    if (log.page.address) log.markers.push({ time: 0, kind: 'page', address: log.page.address })
    if (log.notes) {
      const section = log.notes.sections[log.notes.startSection]
      if (section) log.markers.push({ time: 0, kind: 'section', index: log.notes.startSection, title: section.title })
    }
  })
  await patchRecording({ takeId: await rememberTake(startedAt, take) })
}

async function onTick() {
  const { recording } = await getState()
  if (!recording || recording.phase !== 'recording') return
  const elapsed = elapsedMilliseconds(recording)
  if (recording.limit > 0 && elapsed >= recording.limit) {
    await stopRecording()
    return
  }
  await setBadge(badgeClock(elapsed))
  const seconds = Math.floor(elapsed / 1000)
  if (seconds > 0 && seconds % TAKE_SNAPSHOT_SECONDS === 0) await snapshotTake()
}

async function onMicrophoneQuiet(quiet) {
  const { recording } = await getState()
  if (!recording || recording.microphoneQuiet === quiet) return
  await patchRecording({ microphoneQuiet: quiet })
  // On a Chrome page the warning is shown on the page itself.
  if (!isChromeSource(recording.source)) quietNotice(quiet)
}

// Send a finished take to the Downloads folder and list it. Returns the downloads that were
// started, or null if the recording could not be sent at all.
async function deliver(message, log) {
  const id = String(log.startedAt)
  let downloadId = null
  let cameraDownloadId = null
  await changeState((state) => {
    state.savingTakes = [...state.savingTakes, id]
  })
  try {
    downloadId = await chrome.downloads.download({ url: message.url, filename: message.fileName })
    if (message.camera) {
      cameraDownloadId = await chrome.downloads.download({ url: message.camera.url, filename: message.camera.fileName })
    }
  } catch (error) {
    if (downloadId === null) {
      await changeState((state) => {
        state.savingTakes = state.savingTakes.filter((candidate) => candidate !== id)
      })
      return null
    }
  }
  await saveRecording(message, downloadId, cameraDownloadId, log)
  const downloads = [downloadId, cameraDownloadId].filter((candidate) => candidate !== null)
  await changeState((state) => {
    state.pendingDownloads = [...state.pendingDownloads, ...downloads]
  })
  return downloads
}

// A small file can finish downloading before it has been listed, and that news is then
// missed. Ask again once it is listed.
async function settleFinished(downloads) {
  for (const downloadId of downloads) {
    const [item] = await chrome.downloads.search({ id: downloadId })
    if (item && item.state !== 'in_progress') await settleDownload(downloadId, item.state === 'complete')
  }
}

async function onRecordingFinished(message) {
  const state = await getState()
  const log = await getLog()
  let lastError = message.warning ? `${message.warning.replace(/[.\s]+$/, '')}. What was recorded has been saved.` : ''
  const downloads = log ? await deliver(message, log) : null
  if (log && !downloads) {
    const kept = (await getTakes()).some((take) => take.id === String(log.startedAt))
    lastError = kept
      ? 'The recording could not be saved to your Downloads folder. It has been kept: open the recorder to save it again.'
      : 'The recording could not be saved to your Downloads folder.'
  }
  await chrome.storage.local.set({ intent: '' })
  if (state.recording && state.recording.tabId !== null) await stopTracker(state.recording.tabId)
  await setLog(null)
  await clearRecording(lastError)
  await hideBubble()
  if (downloads) await settleFinished(downloads)
  const latest = await getState()
  if (latest.pendingDownloads.length === 0 && latest.savingTakes.length === 0 && !latest.recording) await closeOffscreenDocument()
}

// kept: the take is still in the file store and can be saved again.
async function onRecordingEnded(message, kept) {
  const state = await getState()
  if (state.recording && state.recording.tabId !== null) await stopTracker(state.recording.tabId)
  if (kept) await snapshotTake()
  else if (state.recording) await forgetTake(state.recording.takeId)
  await setLog(null)
  await clearRecording(kept && message ? `${message} It has been kept: open the recorder to save it again.` : message)
  await hideBubble()
  if (state.pendingDownloads.length === 0) await closeOffscreenDocument()
}

// Save a take that never reached the Downloads folder.
async function recoverTake(id) {
  const state = await getState()
  if (state.recording) throw new Error('Stop the recording that is running first.')
  const take = (await getTakes()).find((candidate) => candidate.id === id)
  if (!take) return
  await ensureOffscreenDocument()
  const response = await sendOffscreen({ type: 'recover', take })
  if (!response || response.error || response.missing) {
    await forgetTake(id)
    const latest = await getState()
    if (latest.pendingDownloads.length === 0 && !latest.recording) await closeOffscreenDocument()
    throw new Error('Nothing could be recovered from that recording.')
  }
  const log = take.log ?? { startedAt: take.startedAt, source: 'tab', surface: 'tab', page: { title: '', address: '' }, markers: [] }
  const downloads = await deliver({ ...response, recovered: true }, { ...log, startedAt: take.startedAt, markers: log.markers ?? [] })
  if (!downloads) throw new Error('The recording could not be saved to your Downloads folder.')
  await settleFinished(downloads)
}

async function deleteRecording(id, removeFile) {
  const removed = await recordingsQueue(async () => {
    const { recordings } = await chrome.storage.local.get({ recordings: [] })
    await chrome.storage.local.set({ recordings: recordings.filter((candidate) => candidate.id !== id) })
    await chrome.storage.local.remove([`brief:${id}`, `poster:${id}`])
    return recordings.find((candidate) => candidate.id === id)
  })
  if (!removed || !removeFile) return
  const downloads = [removed.downloadId, removed.camera && removed.camera.file ? removed.camera.file.downloadId : null]
  for (const downloadId of downloads) {
    if (downloadId === null || downloadId === undefined) continue
    await chrome.downloads.removeFile(downloadId).catch(() => {})
    await chrome.downloads.erase({ id: downloadId }).catch(() => {})
  }
}

async function renameRecording(id, title) {
  await recordingsQueue(async () => {
    const { recordings } = await chrome.storage.local.get({ recordings: [] })
    const recording = recordings.find((candidate) => candidate.id === id)
    if (!recording) return
    recording.title = String(title).trim().slice(0, 120)
    await chrome.storage.local.set({ recordings })
  })
}

function briefFileName(recording) {
  return recording.fileName.replace(/\.[^.]+$/, '-edit-brief.md')
}

// Once the files are on disk, write the handoff from what the presenter asked for.
async function prepareBrief(recording) {
  const settings = await loadSettings()
  const key = `brief:${recording.id}`
  const stored = await chrome.storage.local.get({ [key]: null, briefDefaults: {} })
  let brief = stored[key]
  if (!brief) {
    brief = applyIntent(normaliseBrief({ ...stored.briefDefaults, notes: recording.intent || '', inferred: [], applied: [] }))
    await chrome.storage.local.set({ [key]: brief })
  }
  const text = `${buildHandoffPrompt(recording, brief)}\n`
  await chrome.downloads
    .download({
      url: `data:text/markdown;charset=utf-8,${encodeURIComponent(text)}`,
      filename: briefFileName(recording),
      conflictAction: 'overwrite',
    })
    .catch(() => {})
  if (recording.recovered || (!settings.openBrief && !settings.autoSend)) return
  const send = settings.autoSend ? '&send=1' : ''
  await chrome.tabs.create({ url: chrome.runtime.getURL(`handoff.html?id=${recording.id}${send}`) })
}

async function settleDownload(downloadId, complete) {
  const state = await getState()
  if (state.pendingDownloads.includes(downloadId)) {
    await changeState((next) => {
      next.pendingDownloads = next.pendingDownloads.filter((id) => id !== downloadId)
    })
  }
  const outcome = await recordingsQueue(async () => {
    const { recordings } = await chrome.storage.local.get({ recordings: [] })
    const recording = recordings.find(
      (candidate) =>
        candidate.downloadId === downloadId ||
        (candidate.camera && candidate.camera.file && candidate.camera.file.downloadId === downloadId)
    )
    if (!recording) return null
    const [item] = complete ? await chrome.downloads.search({ id: downloadId }) : []
    const filePath = item ? item.filename : ''
    if (recording.downloadId === downloadId) {
      recording.filePath = filePath
      recording.failed = !complete
    } else {
      recording.camera.file.filePath = filePath
      recording.camera.file.failed = !complete
    }
    const cameraFile = recording.camera ? recording.camera.file : null
    const settled = Boolean(recording.filePath) && (!cameraFile || Boolean(cameraFile.filePath) || cameraFile.failed === true)
    const first = settled && !recording.briefed
    if (first) recording.briefed = true
    await chrome.storage.local.set({ recordings })
    return { id: recording.id, settled, failed: recording.failed === true, brief: first ? recording : null }
  })
  if (outcome && (outcome.settled || outcome.failed)) {
    // Safely in Downloads: the copy in the file store can go. If the download failed, the
    // copy stays and the recorder offers to save it again.
    if (outcome.settled) await forgetTake(outcome.id)
    await changeState((next) => {
      next.savingTakes = next.savingTakes.filter((id) => id !== outcome.id)
    })
  }
  const latest = await getState()
  if (latest.pendingDownloads.length === 0 && !latest.recording && latest.savingTakes.length === 0) await closeOffscreenDocument()
  if (outcome && outcome.brief) await prepareBrief(outcome.brief)
}

async function onPopupOpened(tabId) {
  const state = await getState()
  const settings = await loadSettings()
  if (state.recording || settings.cameraMode === 'off' || settings.source === 'camera') return state
  try {
    await showBubble(tabId)
  } catch (error) {
    if (!isChromeSource(settings.source)) return getState()
    return { ...(await getState()), lastError: error.message }
  }
  return getState()
}

async function onTrackerEvent(message, sender) {
  const { recording } = await getState()
  if (!recording || recording.phase !== 'recording' || !sender.tab || sender.tab.id !== recording.tabId) return
  if (message.type === 'activity') {
    if (recording.zoom) await sendOffscreen({ type: 'activity' }).catch(() => {})
    return
  }
  if (message.type === 'pointer') {
    const onScreen = recording.source === 'screen'
    if (onScreen && (recording.surface !== 'monitor' || message.extended)) return
    const x = Math.min(1, Math.max(0, Number(onScreen ? message.screenX : message.x)))
    const y = Math.min(1, Math.max(0, Number(onScreen ? message.screenY : message.y)))
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (recording.zoom) sendOffscreen({ type: 'focus', x, y }).catch(() => {})
    await addMarker({ kind: 'click', x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 })
    return
  }
  await addMarker({ kind: 'keys', keys: String(message.keys).slice(0, 24) })
}

// The parts of a site the presenter has blurred, kept for the rest of the recording so
// they stay blurred from page to page.
async function onBlurRules(message, sender) {
  const origin = originOf(sender.tab.url || '')
  if (!origin || !Array.isArray(message.rules)) return
  const rules = message.rules.filter((rule) => typeof rule === 'string' && rule.length < 600).slice(0, MAX_BLUR_RULES)
  await blurQueue(async () => {
    const { blurRules } = await chrome.storage.session.get({ blurRules: {} })
    blurRules[origin] = rules
    await chrome.storage.session.set({ blurRules })
  })
  if (rules.length === 0) return
  const log = await getLog()
  if (!log || log.blurred) return
  await changeLog((latest) => {
    latest.blurred = true
  })
  await addMarker({ kind: 'blur' })
}

// Messages from the tools on the recorded page. Only the page being recorded may send them.
async function onStageMessage(message, sender) {
  const { recording } = await getState()
  if (!recording || !sender.tab || sender.tab.id !== recording.tabId) return { ok: false }
  if (message.type === 'pointer' || message.type === 'keys' || message.type === 'activity') await onTrackerEvent(message, sender)
  if (message.type === 'blur-rules') await onBlurRules(message, sender)
  if (message.type === 'drew' && recording.phase === 'recording') await addMarker({ kind: 'draw' })
  if (message.type === 'stage-ready') {
    const blurs = await getBlurRules(originOf(sender.tab.url || ''))
    return { recording: stageView(recording), blurs }
  }
  return { ok: true }
}

async function toggleRecording(tab) {
  const state = await getState()
  if (state.recording) {
    await stopRecording()
    return
  }
  let target = tab
  if (!target) [target] = await chrome.tabs.query({ active: true, lastFocusedWindow: true })
  try {
    await startRecording(target ? target.id : null)
  } catch (error) {
    await patchState({ lastError: error.message })
    await setBadge('!')
  }
}

const CONTROL_MESSAGES = ['stop', 'discard', 'pause', 'resume', 'toggle-pause', 'restart', 'toggle-mute', 'mark']
const STAGE_MESSAGES = ['pointer', 'keys', 'activity', 'blur-rules', 'drew', 'stage-ready']

// A content script speaks for a web page; the recorder's own pages speak for the presenter.
function fromWebPage(sender) {
  return Boolean(sender && sender.tab) && !(sender.url || '').startsWith(chrome.runtime.getURL(''))
}

async function handleMessage(message, sender) {
  if (STAGE_MESSAGES.includes(message.type)) return onStageMessage(message, sender)
  if (fromWebPage(sender)) {
    const { recording } = await getState()
    if (!recording || sender.tab.id !== recording.tabId || !CONTROL_MESSAGES.includes(message.type)) return { ok: false }
  }
  if (message.type === 'popup-opened') return onPopupOpened(message.tabId)
  if (message.type === 'set-bubble') {
    if (message.visible) await showBubble(message.tabId)
    else await hideBubble()
    return getState()
  }
  if (message.type === 'start') {
    await startRecording(message.tabId)
    return getState()
  }
  if (message.type === 'stop') await stopRecording()
  if (message.type === 'discard') await discardRecording()
  if (message.type === 'pause') await pauseRecording()
  if (message.type === 'resume') await resumeRecording()
  if (message.type === 'toggle-pause') await togglePause()
  if (message.type === 'restart') await restartRecording()
  if (message.type === 'toggle-mute') await toggleMute()
  if (message.type === 'mark') await addFlag()
  if (message.type === 'tool') await toggleTool(message.tool)
  if ([...CONTROL_MESSAGES, 'tool'].includes(message.type)) return getState()
  if (message.type === 'stranded') return { takes: await strandedTakes() }
  if (message.type === 'recover') {
    await recoverTake(message.id)
    return { ok: true }
  }
  if (message.type === 'forget') {
    await forgetTake(message.id)
    return { ok: true }
  }
  if (message.type === 'delete-recording') await deleteRecording(message.id, message.removeFile === true)
  if (message.type === 'rename-recording') await renameRecording(message.id, message.title)
  if (message.type === 'tick') await onTick()
  if (message.type === 'microphone-quiet') await onMicrophoneQuiet(message.quiet === true)
  if (message.type === 'recording-started') await onRecordingStarted(message.startedAt, message.take)
  if (message.type === 'recording-finished') await onRecordingFinished(message)
  if (message.type === 'recording-cancelled') await onRecordingEnded('', false)
  if (message.type === 'recording-failed') await onRecordingEnded(message.message, message.kept === true)
  return { ok: true }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === 'offscreen') return false
  handleMessage(message, sender).then(sendResponse, (error) => sendResponse({ error: error.message }))
  return true
})

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'complete') return
  const state = await getState()
  if (state.bubbleTabId === tabId) await injectBubble(tabId).catch(() => {})
  const recording = state.recording
  if (!recording || recording.tabId !== tabId) return
  await injectTracker(tabId).catch(() => {})
  if (recording.follow) await sendCrop(tabId)
})

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState()
  if (state.bubbleTabId === tabId) await patchState({ bubbleTabId: null })
})

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url) return
  const { recording } = await getState()
  // A new page: put the tools back at once, so anything blurred is blurred again before
  // the page has finished loading.
  if (recording && recording.tabId === tabId) {
    chrome.scripting
      .executeScript({ target: { tabId }, files: ['tracker.js', 'stage.js'], injectImmediately: true })
      .catch(() => {})
  }
  const log = await getLog()
  if (!log || log.tabId !== tabId) return
  const address = pageAddress(changeInfo.url)
  const lastPage = log.markers.filter((marker) => marker.kind === 'page').pop()
  if (address && (!lastPage || lastPage.address !== address)) await addMarker({ kind: 'page', address })
})

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => followTab(tabId, windowId))

chrome.windows.onFocusChanged.addListener((windowId) => onWindowFocus(windowId))

chrome.windows.onBoundsChanged.addListener(async (browserWindow) => {
  const state = await getState()
  const recording = state.recording
  if (recording && recording.follow && recording.windowId === browserWindow.id) await sendCrop(recording.tabId)
})

// The camera can be moved or resized while recording. When the recorder draws it, pass the
// change on; either way, tell the editor where it went.
async function onCameraChanged(changes) {
  const { recording } = await getState()
  if (!recording || recording.source === 'camera') return
  const settings = await loadSettings()
  if (settings.cameraMode !== 'picture') return
  if (recording.compositeCamera) await sendOffscreen({ type: 'camera-layout', cameraLayout: compositeLayout(settings) }).catch(() => {})
  if (changes.corner && recording.phase === 'recording') await addMarker({ kind: 'camera', corner: settings.corner })
}

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return
  if (changes.corner || changes.size || changes.mirror) await onCameraChanged(changes)
  if (changes.notes) {
    const notes = await notesSnapshot()
    await changeLog((log) => {
      log.notes = notes
    })
  }
  if (!changes.notesSection) return
  const log = await getLog()
  if (!log || !log.notes) return
  const index = changes.notesSection.newValue
  const section = log.notes.sections[index]
  if (section) await addMarker({ kind: 'section', index, title: section.title })
})

chrome.downloads.onChanged.addListener(async (delta) => {
  if (!delta.state || delta.state.current === 'in_progress') return
  await settleDownload(delta.id, delta.state.current === 'complete')
})

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command === 'toggle-recording') await toggleRecording(tab)
  if (command === 'toggle-pause') await togglePause()
  if (command === 'toggle-mute') await toggleMute()
  if (command === 'add-marker') await addFlag()
  if (command === 'toggle-draw') await toggleTool('draw')
  if (command === 'toggle-blur') await toggleTool('blur')
  if (command !== 'notes-next' && command !== 'notes-previous') return
  const stored = await chrome.storage.local.get({ notes: null, notesSection: 0 })
  const count = stored.notes && stored.notes.sections ? stored.notes.sections.length : 0
  if (count === 0) return
  const delta = command === 'notes-next' ? 1 : -1
  await chrome.storage.local.set({ notesSection: Math.min(count - 1, Math.max(0, stored.notesSection + delta)) })
})

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  if (reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('setup.html') })
  if (reason !== 'update') return
  await loadSettings()
  await chrome.storage.local.remove(OLD_SCRIPT_KEYS)
})
