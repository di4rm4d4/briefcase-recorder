// Runs in the tab being recorded. It tells the recorder where the presenter clicks and
// which keyboard shortcuts they press, so the editor knows where to zoom. Ordinary
// typing is never read: at most the recorder is told that a key was pressed, not which.
// It can also draw a ring on each click.
;(() => {
  if (globalThis.tabCameraRecorderTracker) {
    globalThis.tabCameraRecorderTracker.active = true
    return
  }
  const tracker = { active: true }
  globalThis.tabCameraRecorderTracker = tracker

  const MINIMUM_GAP = 150
  const ACTIVITY_GAP = 700
  const RING_SIZE = 44
  const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn']
  let lastPointer = 0
  let lastActivity = 0
  let rings = false
  let zoom = false

  // Clicks on the recorder's own controls, and clicks that draw or blur, are not part of the demo.
  function ownEvent(event) {
    const stage = globalThis.briefcaseRecorderStage
    if (stage && (stage.busy() || stage.owns(event))) return true
    return Boolean(event.target && event.target.closest && event.target.closest('[data-briefcase-recorder]'))
  }

  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {})
    } catch (error) {
      tracker.active = false
    }
  }

  function drawRing(x, y) {
    const ring = document.createElement('div')
    const styles = {
      all: 'initial',
      position: 'fixed',
      left: `${x - RING_SIZE / 2}px`,
      top: `${y - RING_SIZE / 2}px`,
      width: `${RING_SIZE}px`,
      height: `${RING_SIZE}px`,
      'border-radius': '50%',
      border: '3px solid #2E7480',
      background: 'rgba(129, 203, 200, 0.25)',
      'box-sizing': 'border-box',
      'pointer-events': 'none',
      'z-index': '2147483646',
    }
    Object.entries(styles).forEach(([name, value]) => ring.style.setProperty(name, value, 'important'))
    document.documentElement.append(ring)
    const animation = ring.animate(
      [
        { transform: 'scale(0.35)', opacity: 1 },
        { transform: 'scale(1)', opacity: 0 },
      ],
      { duration: 450, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
    )
    animation.onfinish = () => ring.remove()
    animation.oncancel = () => ring.remove()
  }

  function shortcutName(event) {
    const parts = []
    if (event.metaKey) parts.push('Cmd')
    if (event.ctrlKey) parts.push('Ctrl')
    if (event.altKey) parts.push('Option')
    if (event.shiftKey) parts.push('Shift')
    const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
    return [...parts, key].join('+')
  }

  window.addEventListener(
    'pointerdown',
    (event) => {
      if (!tracker.active || !event.isPrimary || ownEvent(event)) return
      const now = Date.now()
      if (now - lastPointer < MINIMUM_GAP) return
      lastPointer = now
      if (rings) drawRing(event.clientX, event.clientY)
      send({
        type: 'pointer',
        x: event.clientX / window.innerWidth,
        y: event.clientY / window.innerHeight,
        screenX: event.screenX / window.screen.width,
        screenY: event.screenY / window.screen.height,
        extended: window.screen.isExtended === true,
      })
    },
    true
  )

  window.addEventListener(
    'keydown',
    (event) => {
      if (!tracker.active || MODIFIER_KEYS.includes(event.key)) return
      const stage = globalThis.briefcaseRecorderStage
      if (stage && stage.isHotkey(event)) return
      // Typing keeps the zoom where it is, without saying what was typed.
      const now = Date.now()
      if (zoom && now - lastActivity > ACTIVITY_GAP) {
        lastActivity = now
        send({ type: 'activity' })
      }
      if (event.repeat || (!event.metaKey && !event.ctrlKey && !event.altKey)) return
      send({ type: 'keys', keys: shortcutName(event) })
    },
    true
  )

  chrome.storage.local.get({ clickRings: false, autoZoom: false }).then((stored) => {
    rings = stored.clickRings
    zoom = stored.autoZoom
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.clickRings) rings = changes.clickRings.newValue
    if (changes.autoZoom) zoom = changes.autoZoom.newValue
  })

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'tracker') tracker.active = message.active
  })
})()
