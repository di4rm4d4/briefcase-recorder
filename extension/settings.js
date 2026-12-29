// Shared by the service worker, the popup and the notes window.

const SETTINGS_VERSION = 5

const DEFAULT_SETTINGS = {
  source: 'browser',
  cameraMode: 'picture',
  cameraId: '',
  microphoneId: '',
  captureAudio: true,
  cleanVoice: true,
  corner: 'top-right',
  size: 'medium',
  mirror: true,
  backdrop: 'none',
  quality: '2160',
  frameRate: 30,
  clickRings: false,
  pointerHighlight: false,
  showKeys: false,
  autoZoom: false,
  pageControls: true,
  timeLimit: 0,
  openBrief: true,
  autoSend: false,
  intent: '',
}

const SOURCES = [
  {
    id: 'browser',
    label: 'Chrome, following my tabs',
    hint: 'Chrome asks which window to share. Pick this one. The recording follows you from tab to tab and leaves out the toolbar.',
  },
  { id: 'tab', label: 'This tab only', hint: 'Records this tab and its sound. Nothing else on your screen is in the video.' },
  {
    id: 'app',
    label: 'Another app or window',
    hint: 'Chrome asks which window to share. Pick any app that is open, such as Excel, Xero desktop or Finder.',
  },
  {
    id: 'screen',
    label: 'Everything: tabs and other apps',
    hint: 'Chrome asks which screen to share. One take then follows you across Chrome tabs and any other app. Notifications and anything floating on top are recorded too.',
  },
  { id: 'camera', label: 'Camera only', hint: 'Records you full frame, with no screen.' },
]

const QUALITIES = {
  720: { label: '720p', width: 1280, height: 720, bitsPerSecond: 5_000_000 },
  1080: { label: '1080p', width: 1920, height: 1080, bitsPerSecond: 8_000_000 },
  1440: { label: '1440p', width: 2560, height: 1440, bitsPerSecond: 14_000_000 },
  2160: { label: '4K', width: 3840, height: 2160, bitsPerSecond: 24_000_000 },
}

const BACKDROPS = {
  none: { label: 'None', color: '' },
  ink: { label: 'Ink', color: '#14252D' },
  paper: { label: 'Paper', color: '#F7F8FA' },
  teal: { label: 'Teal', color: '#2E7480' },
}
const BACKDROP_PADDING = 0.045
const BACKDROP_RADIUS = 0.018

const NATIVE_HOST = 'so.briefcase.recorder'

function isChromeSource(source) {
  return source === 'tab' || source === 'browser'
}

// Zooming in on clicks needs to know where the clicks are. The recorder learns that from
// Chrome pages, so a take of another app's window cannot zoom.
function canZoom(source) {
  return source === 'tab' || source === 'browser' || source === 'screen'
}

// Time on the recording itself: the clock stops while the recording is paused.
function elapsedMilliseconds(recording, now = Date.now()) {
  if (!recording || !recording.startedAt) return 0
  return Math.max(0, (recording.pausedAt || now) - recording.startedAt - (recording.pausedTotal || 0))
}

function formatElapsed(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

// The toolbar badge has room for four characters.
function badgeClock(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  if (minutes < 10) return `${minutes}:${String(totalSeconds % 60).padStart(2, '0')}`
  if (minutes < 100) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h`
}

// Settings saved by versions before 1.3 used followTabs, cameraOn and tabAudio.
function migrateSettings(stored) {
  const settings = {}
  Object.keys(DEFAULT_SETTINGS).forEach((name) => {
    settings[name] = stored[name] === undefined ? DEFAULT_SETTINGS[name] : stored[name]
  })
  if ((stored.settingsVersion || 1) < SETTINGS_VERSION) {
    if (stored.source === undefined && stored.followTabs === false) settings.source = 'tab'
    if (stored.cameraMode === undefined && stored.cameraOn === false) settings.cameraMode = 'off'
    if (stored.captureAudio === undefined && stored.tabAudio === false) settings.captureAudio = false
  }
  // Until version 3 the camera started in the bottom right, where it covered totals and buttons.
  if ((stored.settingsVersion || 1) < 3 && stored.corner === 'bottom-right') settings.corner = 'top-right'
  // Until version 4 recordings started at 1080p, which keeps about a third of the pixels a Retina screen shows.
  if ((stored.settingsVersion || 1) < 4 && stored.quality === '1080') settings.quality = '2160'
  if (!SOURCES.some((source) => source.id === settings.source)) settings.source = DEFAULT_SETTINGS.source
  if (!QUALITIES[settings.quality]) settings.quality = DEFAULT_SETTINGS.quality
  if (!BACKDROPS[settings.backdrop]) settings.backdrop = DEFAULT_SETTINGS.backdrop
  return settings
}

async function loadSettings() {
  const stored = await chrome.storage.local.get([
    ...Object.keys(DEFAULT_SETTINGS),
    'settingsVersion',
    'followTabs',
    'cameraOn',
    'tabAudio',
  ])
  const settings = migrateSettings(stored)
  if ((stored.settingsVersion || 1) < SETTINGS_VERSION) {
    await chrome.storage.local.set({ ...settings, settingsVersion: SETTINGS_VERSION })
    await chrome.storage.local.remove(['followTabs', 'cameraOn', 'tabAudio'])
  }
  return settings
}

if (typeof module !== 'undefined') {
  module.exports = { DEFAULT_SETTINGS, SOURCES, QUALITIES, BACKDROPS, elapsedMilliseconds, formatElapsed, badgeClock, migrateSettings, isChromeSource, canZoom }
}
