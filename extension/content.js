// The camera circle on a Chrome page. It can be dragged, and settles in the nearest corner.
;(() => {
  if (globalThis.tabCameraRecorderBubbleLoaded) return
  globalThis.tabCameraRecorderBubbleLoaded = true

  const DIAMETERS = { small: 140, medium: 200, large: 280 }
  const MARGIN = 24
  const DRAG_STARTS_AFTER = 4
  const SETTLE_MILLISECONDS = 180
  const layout = { corner: 'top-right', size: 'medium' }
  let bubble = null
  let drag = null
  let settleTimer = null

  function diameter() {
    return DIAMETERS[layout.size] ?? DIAMETERS.medium
  }

  // Where the circle's top left corner sits for a given corner of the page.
  function cornerPosition(corner) {
    const size = diameter()
    return {
      left: corner.endsWith('left') ? MARGIN : window.innerWidth - MARGIN - size,
      top: corner.startsWith('top') ? MARGIN : window.innerHeight - MARGIN - size,
    }
  }

  function applyLayout() {
    if (!bubble) return
    const size = diameter()
    const free = drag && drag.position
    const styles = {
      all: 'initial',
      position: 'fixed',
      'z-index': '2147483647',
      width: `${size}px`,
      height: `${size}px`,
      top: free ? `${drag.position.top}px` : layout.corner.startsWith('top') ? `${MARGIN}px` : 'auto',
      bottom: !free && layout.corner.startsWith('bottom') ? `${MARGIN}px` : 'auto',
      left: free ? `${drag.position.left}px` : layout.corner.endsWith('left') ? `${MARGIN}px` : 'auto',
      right: !free && layout.corner.endsWith('right') ? `${MARGIN}px` : 'auto',
      'border-radius': '50%',
      border: '3px solid rgba(255, 255, 255, 0.95)',
      'box-shadow': '0 8px 28px rgba(0, 0, 0, 0.35)',
      'box-sizing': 'border-box',
      overflow: 'hidden',
      background: '#111',
      display: 'block',
      cursor: drag && drag.moving ? 'grabbing' : 'grab',
      'touch-action': 'none',
      'user-select': 'none',
      transition: drag && drag.settling ? `left ${SETTLE_MILLISECONDS}ms ease-out, top ${SETTLE_MILLISECONDS}ms ease-out` : 'none',
      'color-scheme': 'normal',
    }
    bubble.removeAttribute('style')
    Object.entries(styles).forEach(([name, value]) => bubble.style.setProperty(name, value, 'important'))
  }

  function onPointerDown(event) {
    if (event.button !== 0 || !event.isPrimary) return
    event.preventDefault()
    clearTimeout(settleTimer)
    const box = bubble.getBoundingClientRect()
    drag = { startX: event.clientX, startY: event.clientY, offsetX: event.clientX - box.left, offsetY: event.clientY - box.top, moving: false, settling: false, position: null }
    bubble.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event) {
    if (!drag || drag.settling) return
    if (!drag.moving && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_STARTS_AFTER) return
    drag.moving = true
    const size = diameter()
    drag.position = {
      left: Math.min(window.innerWidth - size, Math.max(0, event.clientX - drag.offsetX)),
      top: Math.min(window.innerHeight - size, Math.max(0, event.clientY - drag.offsetY)),
    }
    applyLayout()
  }

  function onPointerUp(event) {
    if (!drag || drag.settling) return
    if (bubble.hasPointerCapture(event.pointerId)) bubble.releasePointerCapture(event.pointerId)
    if (!drag.moving) {
      drag = null
      return
    }
    const size = diameter()
    const centreX = drag.position.left + size / 2
    const centreY = drag.position.top + size / 2
    const corner = `${centreY < window.innerHeight / 2 ? 'top' : 'bottom'}-${centreX < window.innerWidth / 2 ? 'left' : 'right'}`
    // Glide to the corner, then hand over to the corner's own anchors so it follows a resize.
    drag.moving = false
    drag.settling = true
    drag.position = cornerPosition(corner)
    layout.corner = corner
    applyLayout()
    chrome.storage.local.set({ corner })
    settleTimer = setTimeout(() => {
      drag = null
      applyLayout()
    }, SETTLE_MILLISECONDS + 40)
  }

  function show() {
    if (bubble && bubble.isConnected) return
    bubble = document.createElement('div')
    bubble.setAttribute('data-briefcase-recorder', 'camera')
    bubble.setAttribute('aria-hidden', 'true')
    const frame = document.createElement('iframe')
    frame.src = chrome.runtime.getURL('camera.html')
    frame.allow = 'camera'
    frame.tabIndex = -1
    const frameStyles = { all: 'initial', display: 'block', width: '100%', height: '100%', border: '0', 'pointer-events': 'none' }
    Object.entries(frameStyles).forEach(([name, value]) => frame.style.setProperty(name, value, 'important'))
    bubble.append(frame)
    bubble.addEventListener('pointerdown', onPointerDown)
    bubble.addEventListener('pointermove', onPointerMove)
    bubble.addEventListener('pointerup', onPointerUp)
    bubble.addEventListener('pointercancel', onPointerUp)
    applyLayout()
    document.documentElement.append(bubble)
  }

  function hide() {
    clearTimeout(settleTimer)
    if (bubble) bubble.remove()
    bubble = null
    drag = null
  }

  chrome.storage.local.get({ corner: layout.corner, size: layout.size }).then((stored) => {
    Object.assign(layout, stored)
    applyLayout()
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes.corner) layout.corner = changes.corner.newValue
    if (changes.size) layout.size = changes.size.newValue
    applyLayout()
  })

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'bubble') return
    if (message.visible) show()
    else hide()
  })
})()
