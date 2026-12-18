;(() => {
  if (globalThis.tabCameraRecorderBubbleLoaded) return
  globalThis.tabCameraRecorderBubbleLoaded = true

  const DIAMETERS = { small: 140, medium: 200, large: 280 }
  const MARGIN = 24
  const layout = { corner: 'bottom-right', size: 'medium' }
  let frame = null

  function applyLayout() {
    if (!frame) return
    const diameter = DIAMETERS[layout.size] ?? DIAMETERS.medium
    const styles = {
      all: 'initial',
      position: 'fixed',
      'z-index': '2147483647',
      width: `${diameter}px`,
      height: `${diameter}px`,
      top: layout.corner.startsWith('top') ? `${MARGIN}px` : 'auto',
      bottom: layout.corner.startsWith('bottom') ? `${MARGIN}px` : 'auto',
      left: layout.corner.endsWith('left') ? `${MARGIN}px` : 'auto',
      right: layout.corner.endsWith('right') ? `${MARGIN}px` : 'auto',
      'border-radius': '50%',
      border: '3px solid rgba(255, 255, 255, 0.95)',
      'box-shadow': '0 8px 28px rgba(0, 0, 0, 0.35)',
      'box-sizing': 'border-box',
      overflow: 'hidden',
      background: '#111',
      display: 'block',
      'pointer-events': 'none',
      'color-scheme': 'normal',
    }
    frame.removeAttribute('style')
    Object.entries(styles).forEach(([name, value]) => frame.style.setProperty(name, value, 'important'))
  }

  function show() {
    if (frame && frame.isConnected) return
    frame = document.createElement('iframe')
    frame.src = chrome.runtime.getURL('camera.html')
    frame.allow = 'camera'
    frame.setAttribute('aria-hidden', 'true')
    frame.tabIndex = -1
    applyLayout()
    document.documentElement.append(frame)
  }

  function hide() {
    if (frame) frame.remove()
    frame = null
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
