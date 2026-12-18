// Runs in the tab being recorded. It tells the recorder where the presenter clicks and
// which keyboard shortcuts they press, so the editor knows where to zoom. Ordinary
// typing is never read. It can also draw a ring on each click.
;(() => {
  if (globalThis.tabCameraRecorderTracker) {
    globalThis.tabCameraRecorderTracker.active = true
    return
  }
  const tracker = { active: true }
  globalThis.tabCameraRecorderTracker = tracker

  const MINIMUM_GAP = 150
  const RING_SIZE = 44
  const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn']
  let lastPointer = 0
  let rings = false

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
      if (!tracker.active || !event.isPrimary) return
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
      if (!tracker.active || event.repeat || MODIFIER_KEYS.includes(event.key)) return
      if (!event.metaKey && !event.ctrlKey && !event.altKey) return
      send({ type: 'keys', keys: shortcutName(event) })
    },
    true
  )

  chrome.storage.local.get({ clickRings: false }).then((stored) => {
    rings = stored.clickRings
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.clickRings) rings = changes.clickRings.newValue
  })

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'tracker') tracker.active = message.active
  })
})()
