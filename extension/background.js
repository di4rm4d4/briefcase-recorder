importScripts('settings.js', 'handoff-prompt.js')

const BUBBLE_DIAMETERS = { small: 140, medium: 200, large: 280 }
const BUBBLE_MARGIN = 24
const COMPOSITE_RATIOS = { small: 0.16, medium: 0.22, large: 0.3 }
const COMPOSITE_MARGIN = 0.03
const MAX_STORED_RECORDINGS = 20
const MAX_CLICKS = 600
const DEFAULT_STATE = { bubbleTabId: null, recording: null, lastError: '', pendingDownloads: [] }
const COUNTDOWN_SECONDS = 3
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

async function getState() {
  const stored = await chrome.storage.session.get({ state: DEFAULT_STATE })
  return { ...DEFAULT_STATE, ...stored.state }
}

function changeState(change) {
  return stateQueue(async () => {
    const state = await getState()
    change(state)
    await chrome.storage.session.set({ state })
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

// The tracker notes where the presenter clicks, so the editor knows where to zoom.
async function injectTracker(tabId) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['tracker.js'] })
  await chrome.tabs.sendMessage(tabId, { type: 'tracker', active: true })
}

async function stopTracker(tabId) {
  await chrome.tabs.sendMessage(tabId, { type: 'tracker', active: false }).catch(() => {})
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

async function runCountdown() {
  countdownRun += 1
  const run = countdownRun
  for (let remaining = COUNTDOWN_SECONDS; remaining > 0; remaining -= 1) {
    if (run !== countdownRun) return
    await setBadge(String(remaining))
    await sleep(1000)
  }
}

async function clearRecording(lastError) {
  countdownRun += 1
  await setBadge('')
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

function cameraPlan(settings, source) {
  if (source === 'camera') return { mode: 'only', cameraId: settings.cameraId }
  if (settings.cameraMode === 'separate') return { mode: 'separate', cameraId: settings.cameraId }
  if (settings.cameraMode === 'picture' && !isChromeSource(source)) {
    return {
      mode: 'composite',
      cameraId: settings.cameraId,
      corner: settings.corner,
      ratio: COMPOSITE_RATIOS[settings.size] ?? COMPOSITE_RATIOS.medium,
      marginRatio: COMPOSITE_MARGIN,
      mirror: settings.mirror,
    }
  }
  return null
}

// What the edit brief says about the camera.
function cameraRecord(settings, source, tab) {
  if (source === 'camera') return { placement: 'only' }
  if (settings.cameraMode === 'off') return null
  if (settings.cameraMode === 'separate') return { placement: 'separate', corner: settings.corner }
  if (isChromeSource(source)) {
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

async function beginLog(tab, source, settings) {
  await setLog({
    tabId: tab ? tab.id : null,
    source,
    surface: source,
    startedAt: null,
    page: tab ? { title: tab.title ?? '', address: pageAddress(tab.url ?? '') } : { title: '', address: '' },
    viewport: tab && isChromeSource(source) ? { width: tab.width, height: tab.height } : null,
    camera: cameraRecord(settings, source, tab),
    backdrop: source === 'camera' ? 'none' : settings.backdrop,
    frameRate: settings.frameRate,
    notes: await notesSnapshot(),
    intent: settings.intent,
    markers: [],
  })
}

async function saveRecording(message, downloadId, cameraDownloadId) {
  const log = await getLog()
  if (!log) return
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
  await recordingsQueue(async () => {
    const { recordings } = await chrome.storage.local.get({ recordings: [] })
    recordings.unshift({
      id: String(log.startedAt),
      fileName: message.fileName,
      filePath: '',
      downloadId,
      recordedAt: log.startedAt,
      ...message.details,
      source: log.source,
      surface: log.surface,
      backdrop: log.backdrop,
      page: log.page,
      viewport: log.viewport,
      camera,
      notes: log.notes,
      intent: log.intent,
      markers: log.markers,
    })
    await chrome.storage.local.set({ recordings: recordings.slice(0, MAX_STORED_RECORDINGS) })
  })
  await setLog(null)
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
  const tab = tabId === null || tabId === undefined ? null : await chrome.tabs.get(tabId).catch(() => null)
  if (inChrome && (!tab || !tab.width || !tab.height)) throw new Error('Open the tab you want to record, then start again.')
  if (inChrome && settings.cameraMode === 'picture') await showBubble(tab.id)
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
  await beginLog(tracked, source, settings)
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
      pausedAt: null,
      pausedTotal: 0,
      limit: Math.max(0, Number(settings.timeLimit) || 0) * 60_000,
    },
    lastError: '',
  })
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
    camera: cameraPlan(settings, source),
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
    phase,
  })
  await changeLog((log) => {
    log.surface = response.surface
  })
  if (phase === 'countdown') runCountdown()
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
}

async function resumeRecording() {
  const { recording } = await getState()
  if (!recording || recording.phase !== 'paused') return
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
  await patchRecording({ phase: 'countdown', startedAt: null, pausedAt: null, pausedTotal: 0 })
  runCountdown()
}

async function onRecordingStarted(startedAt) {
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
}

async function onRecordingFinished(message) {
  const state = await getState()
  let downloadId = null
  let cameraDownloadId = null
  try {
    downloadId = await chrome.downloads.download({ url: message.url, filename: message.fileName })
    if (message.camera) {
      cameraDownloadId = await chrome.downloads.download({ url: message.camera.url, filename: message.camera.fileName })
    }
  } catch (error) {
    if (downloadId === null) {
      await clearRecording(`The recording could not be saved: ${error.message}`)
      await hideBubble()
      return
    }
  }
  await saveRecording(message, downloadId, cameraDownloadId)
  await chrome.storage.local.set({ intent: '' })
  if (state.recording && state.recording.tabId !== null) await stopTracker(state.recording.tabId)
  await changeState((latest) => {
    latest.pendingDownloads = [...latest.pendingDownloads, downloadId, cameraDownloadId].filter((id) => id !== null)
  })
  await clearRecording('')
  await hideBubble()
}

async function onRecordingEnded(message) {
  const state = await getState()
  if (state.recording && state.recording.tabId !== null) await stopTracker(state.recording.tabId)
  await setLog(null)
  await clearRecording(message)
  await hideBubble()
  if (state.pendingDownloads.length === 0) await closeOffscreenDocument()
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
  if (!settings.openBrief && !settings.autoSend) return
  const send = settings.autoSend ? '&send=1' : ''
  await chrome.tabs.create({ url: chrome.runtime.getURL(`handoff.html?id=${recording.id}${send}`) })
}

async function settleDownload(downloadId, complete) {
  const state = await getState()
  if (state.pendingDownloads.includes(downloadId)) {
    const latest = await changeState((next) => {
      next.pendingDownloads = next.pendingDownloads.filter((id) => id !== downloadId)
    })
    if (latest.pendingDownloads.length === 0 && !latest.recording) await closeOffscreenDocument()
  }
  const ready = await recordingsQueue(async () => {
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
      if (!complete) return null
      recording.filePath = filePath
    } else {
      recording.camera.file.filePath = filePath
      recording.camera.file.failed = !complete
    }
    const cameraFile = recording.camera ? recording.camera.file : null
    const settled = Boolean(recording.filePath) && (!cameraFile || Boolean(cameraFile.filePath) || cameraFile.failed === true)
    const first = settled && !recording.briefed
    if (first) recording.briefed = true
    await chrome.storage.local.set({ recordings })
    return first ? recording : null
  })
  if (ready) await prepareBrief(ready)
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
  if (message.type === 'pointer') {
    const onScreen = recording.source === 'screen'
    if (onScreen && (recording.surface !== 'monitor' || message.extended)) return
    const x = Math.min(1, Math.max(0, Number(onScreen ? message.screenX : message.x)))
    const y = Math.min(1, Math.max(0, Number(onScreen ? message.screenY : message.y)))
    if (Number.isFinite(x) && Number.isFinite(y)) await addMarker({ kind: 'click', x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 })
    return
  }
  await addMarker({ kind: 'keys', keys: String(message.keys).slice(0, 24) })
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

async function handleMessage(message, sender) {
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
  if (['stop', 'discard', 'pause', 'resume', 'toggle-pause', 'restart'].includes(message.type)) return getState()
  if (message.type === 'pointer' || message.type === 'keys') await onTrackerEvent(message, sender)
  if (message.type === 'tick') await onTick()
  if (message.type === 'recording-started') await onRecordingStarted(message.startedAt)
  if (message.type === 'recording-finished') await onRecordingFinished(message)
  if (message.type === 'recording-cancelled') await onRecordingEnded('')
  if (message.type === 'recording-failed') await onRecordingEnded(message.message)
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

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return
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
