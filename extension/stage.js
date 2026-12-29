// Runs in the tab being recorded. It puts the recorder's tools on the page: the count in,
// the controls, a pen, a blur for anything confidential, a highlight round the pointer and
// the shortcuts as they are pressed. Whatever it draws on the page is in the video, so the
// controls stay hidden until the pointer goes to their corner.
;(() => {
  if (globalThis.briefcaseRecorderStage) return

  const SVG = 'http://www.w3.org/2000/svg'
  const MARK = 'data-briefcase-recorder'
  const BLUR = 'data-briefcase-blur'
  const COLOURS = ['#D98D79', '#2E7480', '#14252D', '#F7D154']
  const TOOLS = ['pen', 'highlighter', 'arrow', 'box']
  const HOTKEYS = { KeyD: 'draw', KeyB: 'blur', KeyM: 'mark' }
  const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn']
  const KEY_NAMES = { ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '↵', Escape: 'Esc', Backspace: '⌫', Tab: '⇥' }
  const HINTS = {
    countdown: 'Your controls. They hide while you record. Move the pointer to this corner to bring them back. While they show, they are in the video.',
    paused: 'Paused. Nothing is being recorded.',
  }
  // The count in leaves the page a little before the take starts, so it is never in the video.
  const COUNT_CLEARS_EARLY = 300
  const DOCK_ZONE = { width: 420, height: 110 }
  const DOCK_LINGER = 700
  const KEYS_LINGER = 1400
  const CONFIRM_LINGER = 3000
  const RULES_SETTLE = 150
  const MINIMUM_STROKE = 3

  const ICONS = {
    pause: 'M8 5v14M16 5v14',
    resume: 'M8 5l11 7-11 7z',
    stop: 'M7 7h10v10H7z',
    restart: 'M4 12a8 8 0 1 0 2.6-5.9M4 4v5h5',
    discard: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10 11v6M14 11v6',
    draw: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
    blur: 'M12 3s6 6.2 6 10.5A6 6 0 0 1 6 13.5C6 9.2 12 3 12 3zM9.5 14.5a2.5 2.5 0 0 0 2.5 2.5',
    mark: 'M6 21V4M6 4h11l-2.5 4L17 12H6',
    microphone: 'M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4',
    muted: 'M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4M4 4l16 16',
    pen: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
    highlighter: 'M9 14l6-9 4 3-6 9zM9 14l-2 4 5 1 1-2M5 21h8',
    arrow: 'M5 19L19 5M10 5h9v9',
    box: 'M5 6h14v12H5z',
    undo: 'M9 7L4 12l5 5M4 12h10a5 5 0 0 1 0 10h-2',
    clear: 'M6 6l12 12M18 6L6 18',
    done: 'M5 12l5 5 9-10',
  }

  const STYLES = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .ink { position: fixed; inset: 0; width: 100%; height: 100%; overflow: visible; pointer-events: none; }
    .ink.on { pointer-events: auto; cursor: crosshair; touch-action: none; }
    .aim { position: fixed; display: none; border: 2px solid #2E7480; border-radius: 4px; background: rgba(129, 203, 200, 0.24); pointer-events: none; }
    .aim.on { display: block; }
    .halo {
      position: fixed; left: 0; top: 0; width: 44px; height: 44px; margin: -22px 0 0 -22px; display: none;
      border-radius: 50%; background: rgba(129, 203, 200, 0.4); box-shadow: 0 0 0 1.5px rgba(46, 116, 128, 0.6);
      pointer-events: none; will-change: transform;
    }
    .halo.on { display: block; }
    .keys {
      position: fixed; left: 50%; bottom: 44px; transform: translateX(-50%); padding: 10px 16px; border-radius: 10px;
      background: rgba(20, 37, 45, 0.94); color: #fff; font: 600 18px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      letter-spacing: 0.05em; white-space: nowrap; opacity: 0; transition: opacity 160ms; pointer-events: none;
    }
    .keys.on { opacity: 1; }
    .count { position: fixed; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(20, 37, 45, 0.3); pointer-events: none; }
    .count.on { display: flex; }
    .count b {
      display: flex; align-items: center; justify-content: center; width: 168px; height: 168px; border-radius: 50%;
      background: #14252D; color: #fff; box-shadow: 0 0 0 6px rgba(129, 203, 200, 0.55);
      font: 600 88px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-variant-numeric: tabular-nums;
    }
    .note {
      position: fixed; left: 50%; top: 16px; transform: translateX(-50%); display: none; align-items: center; gap: 10px;
      max-width: min(560px, calc(100vw - 32px)); padding: 10px 10px 10px 14px; border-radius: 10px;
      background: #14252D; color: #fff; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14), 0 6px 20px rgba(0, 0, 0, 0.28);
      font: 500 13px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; pointer-events: auto;
    }
    .note.on { display: flex; }
    .note::before { content: ''; flex: none; width: 8px; height: 8px; border-radius: 50%; background: #D98D79; }
    .dock {
      position: fixed; left: 16px; bottom: 16px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px;
      opacity: 0; transform: translateY(6px); transition: opacity 160ms, transform 160ms; pointer-events: none;
      font: 500 13px/1 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #fff;
    }
    .dock.right { left: auto; right: 16px; align-items: flex-end; }
    .dock.on { opacity: 1; transform: none; pointer-events: auto; }
    .bar, .tools {
      display: flex; align-items: center; gap: 2px; min-height: 44px; padding: 6px; border-radius: 12px;
      background: #14252D; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14), 0 6px 20px rgba(0, 0, 0, 0.28);
    }
    .bar[hidden], .tools[hidden], [hidden] { display: none; }
    .hint { max-width: 300px; padding: 8px 12px; border-radius: 10px; background: #14252D; color: #D7E3E6; line-height: 1.4; box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.14); }
    .time { display: flex; align-items: center; gap: 8px; padding: 0 8px 0 6px; font-weight: 600; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .time i { width: 8px; height: 8px; border-radius: 50%; background: #7C8D94; }
    .dock.recording .time i { background: #D98D79; }
    .label { padding: 0 8px; color: #D7E3E6; white-space: nowrap; }
    .gap { width: 1px; height: 20px; margin: 0 4px; background: rgba(255, 255, 255, 0.18); }
    button {
      all: unset; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 32px; height: 32px;
      padding: 0 6px; border-radius: 8px; color: #fff; cursor: pointer; font: inherit; white-space: nowrap;
    }
    button:hover { background: rgba(255, 255, 255, 0.14); }
    button:focus-visible { outline: 2px solid #81CBC8; outline-offset: 1px; }
    button[aria-pressed='true'] { background: #2E7480; }
    button[disabled] { opacity: 0.4; cursor: default; background: none; }
    button.danger { background: #A63A2C; padding: 0 10px; }
    button svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    button.swatch { min-width: 26px; width: 26px; height: 26px; padding: 0; border-radius: 50%; }
    button.swatch i { width: 16px; height: 16px; border-radius: 50%; background: var(--colour); box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.5); }
    button.swatch[aria-pressed='true'] { background: none; box-shadow: 0 0 0 2px #81CBC8; }
    @media (prefers-reduced-motion: reduce) { .dock, .keys { transition: none; } }
  `

  let host = null
  let root = null
  let parts = null
  let pageSheet = null
  let recording = null
  let settings = { pageControls: true, pointerHighlight: false, showKeys: false, corner: 'top-right', cameraMode: 'picture' }
  let mode = ''
  let tool = 'pen'
  let colour = COLOURS[0]
  let stroke = null
  let drewThisTime = false
  let rules = []
  let observer = null
  let rulesTimer = null
  let ticker = null
  let countTimer = null
  let near = false
  let nearTimer = null
  let keysTimer = null
  let confirmTimer = null
  let confirming = false
  let stopping = false
  let clearing = false
  let noteDismissed = false
  let pointer = null
  let frameRequested = false

  function send(message) {
    try {
      return chrome.runtime.sendMessage(message).catch(() => null)
    } catch (error) {
      return Promise.resolve(null)
    }
  }

  function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function shape(tag, attributes) {
    const node = document.createElementNS(SVG, tag)
    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, String(value)))
    return node
  }

  function icon(name) {
    const svg = shape('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' })
    svg.append(shape('path', { d: ICONS[name] }))
    return svg
  }

  function button(name, label, onClick) {
    const node = element('button')
    node.type = 'button'
    node.title = label
    node.setAttribute('aria-label', label)
    node.append(icon(name))
    node.addEventListener('click', onClick)
    return node
  }

  function setIcon(node, name, label) {
    node.replaceChildren(icon(name))
    node.title = label
    node.setAttribute('aria-label', label)
  }

  function clock(milliseconds) {
    const total = Math.max(0, Math.floor(milliseconds / 1000))
    const hours = Math.floor(total / 3600)
    const minutes = Math.floor((total % 3600) / 60)
    const seconds = String(total % 60).padStart(2, '0')
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
  }

  function elapsed() {
    if (!recording || !recording.startedAt) return 0
    return Math.max(0, (recording.pausedAt || Date.now()) - recording.startedAt - (recording.pausedTotal || 0))
  }

  function taking() {
    return Boolean(recording) && (recording.phase === 'recording' || recording.phase === 'paused')
  }

  function build() {
    host = document.createElement('div')
    host.setAttribute(MARK, 'stage')
    const styles = { all: 'initial', position: 'fixed', inset: '0', 'z-index': '2147483646', 'pointer-events': 'none', display: 'block' }
    Object.entries(styles).forEach(([name, value]) => host.style.setProperty(name, value, 'important'))
    root = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(STYLES)
    root.adoptedStyleSheets = [sheet]

    const ink = shape('svg', { class: 'ink' })
    const strokes = shape('g', {})
    ink.append(strokes)
    const count = element('div', 'count')
    const number = element('b')
    count.append(number)
    const note = element('div', 'note')
    note.setAttribute('role', 'alert')
    const noteText = element('span', '', 'No sound from your microphone yet. If you are speaking, check which microphone the recorder is using.')
    const noteClose = button('clear', 'Dismiss', () => {
      noteDismissed = true
      render()
    })
    note.append(noteText, noteClose)

    const dock = element('div', 'dock')
    dock.setAttribute('role', 'toolbar')
    dock.setAttribute('aria-label', 'Recording controls')
    const hint = element('div', 'hint')

    const drawTools = element('div', 'tools')
    const toolButtons = Object.fromEntries(
      TOOLS.map((name) => [name, button(name, { pen: 'Pen', highlighter: 'Highlighter', arrow: 'Arrow', box: 'Box' }[name], () => {
        tool = name
        render()
      })])
    )
    const swatches = COLOURS.map((value) => {
      const swatch = element('button', 'swatch')
      swatch.type = 'button'
      swatch.title = 'Colour'
      swatch.setAttribute('aria-label', `Colour ${value}`)
      swatch.style.setProperty('--colour', value)
      swatch.append(element('i'))
      swatch.addEventListener('click', () => {
        colour = value
        render()
      })
      return swatch
    })
    drawTools.append(
      ...Object.values(toolButtons), element('span', 'gap'), ...swatches, element('span', 'gap'),
      button('undo', 'Undo the last mark', undo),
      button('clear', 'Clear the drawing', clearInk),
      button('done', 'Finish drawing (Esc)', () => setMode(''))
    )

    const blurTools = element('div', 'tools')
    blurTools.append(
      element('span', 'label', 'Click anything on the page to blur it'),
      button('clear', 'Remove every blur', clearBlurs),
      button('done', 'Finish blurring (Esc)', () => setMode(''))
    )

    const bar = element('div', 'bar')
    const time = element('span', 'time')
    const timeText = element('span', '', '0:00')
    time.append(element('i'), timeText)
    const pause = button('pause', 'Pause', () => send({ type: 'toggle-pause' }))
    const stop = button('stop', 'Stop and save', () => {
      stopping = true
      render()
      send({ type: 'stop' })
    })
    const draw = button('draw', 'Draw on the page (Option+Shift+D)', () => setMode(mode === 'draw' ? '' : 'draw'))
    const blur = button('blur', 'Blur parts of the page (Option+Shift+B)', () => setMode(mode === 'blur' ? '' : 'blur'))
    const mark = button('mark', 'Mark this moment for the editor (Option+Shift+M)', flag)
    const mute = button('microphone', 'Mute the microphone', () => send({ type: 'toggle-mute' }))
    const restart = button('restart', 'Start again', () => {
      setMode('')
      send({ type: 'restart' })
    })
    const discard = button('discard', 'Discard this take', () => {
      if (!confirming) {
        confirming = true
        clearTimeout(confirmTimer)
        confirmTimer = setTimeout(() => {
          confirming = false
          render()
        }, CONFIRM_LINGER)
        render()
        return
      }
      stopping = true
      render()
      send({ type: 'discard' })
    })
    bar.append(time, pause, stop, element('span', 'gap'), draw, blur, mark, mute, element('span', 'gap'), restart, discard)
    dock.append(hint, drawTools, blurTools, bar)

    parts = {
      ink, strokes, aim: element('div', 'aim'), halo: element('div', 'halo'), keys: element('div', 'keys'), count, number,
      note, dock, hint, drawTools, blurTools, bar, timeText, pause, stop, draw, blur, mark, mute, restart, discard, toolButtons, swatches,
    }
    root.append(ink, parts.aim, parts.halo, parts.keys, count, note, dock)

    ink.addEventListener('pointerdown', startStroke)
    ink.addEventListener('pointermove', extendStroke)
    ink.addEventListener('pointerup', endStroke)
    ink.addEventListener('pointercancel', endStroke)
    dock.addEventListener('pointerenter', () => setNear(true))
  }

  function attach() {
    if (!host) build()
    if (!host.isConnected) document.documentElement.append(host)
    if (!ticker) ticker = setInterval(render, 250)
  }

  // ---- Drawing. Marks are kept in page coordinates, so they stay on what they point at
  // when the page scrolls.

  function pagePoint(event) {
    return { x: event.clientX + window.scrollX, y: event.clientY + window.scrollY }
  }

  function followScroll() {
    if (parts) parts.strokes.setAttribute('transform', `translate(${-window.scrollX} ${-window.scrollY})`)
  }

  function penPath(points) {
    if (points.length === 1) return `M${points[0].x} ${points[0].y}l0.01 0`
    let path = `M${points[0].x} ${points[0].y}`
    for (let index = 1; index < points.length - 1; index += 1) {
      const middle = { x: (points[index].x + points[index + 1].x) / 2, y: (points[index].y + points[index + 1].y) / 2 }
      path += `Q${points[index].x} ${points[index].y} ${middle.x} ${middle.y}`
    }
    const last = points[points.length - 1]
    return `${path}L${last.x} ${last.y}`
  }

  function arrowPath(from, to) {
    const length = Math.hypot(to.x - from.x, to.y - from.y)
    const head = Math.min(22, Math.max(10, length * 0.3))
    const angle = Math.atan2(to.y - from.y, to.x - from.x)
    const wing = (turn) => `${to.x - head * Math.cos(angle + turn)} ${to.y - head * Math.sin(angle + turn)}`
    return `M${from.x} ${from.y}L${to.x} ${to.y}M${wing(0.5)}L${to.x} ${to.y}L${wing(-0.5)}`
  }

  function startStroke(event) {
    if (mode !== 'draw' || event.button !== 0) return
    event.preventDefault()
    parts.ink.setPointerCapture(event.pointerId)
    const start = pagePoint(event)
    const common = { fill: 'none', stroke: colour, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }
    let node = null
    if (tool === 'box') node = shape('rect', { ...common, 'stroke-width': 4, x: start.x, y: start.y, width: 0, height: 0, rx: 6 })
    else if (tool === 'highlighter') node = shape('path', { ...common, 'stroke-width': 20, 'stroke-opacity': 0.42, d: penPath([start]) })
    else node = shape('path', { ...common, 'stroke-width': 4, d: penPath([start]) })
    parts.strokes.append(node)
    stroke = { node, start, points: [start], moved: 0 }
  }

  function extendStroke(event) {
    if (!stroke) return
    const point = pagePoint(event)
    const last = stroke.points[stroke.points.length - 1]
    const step = Math.hypot(point.x - last.x, point.y - last.y)
    if (step < 2) return
    stroke.moved += step
    if (tool === 'box') {
      stroke.node.setAttribute('x', Math.min(stroke.start.x, point.x))
      stroke.node.setAttribute('y', Math.min(stroke.start.y, point.y))
      stroke.node.setAttribute('width', Math.abs(point.x - stroke.start.x))
      stroke.node.setAttribute('height', Math.abs(point.y - stroke.start.y))
      stroke.points = [stroke.start, point]
    } else if (tool === 'arrow') {
      stroke.points = [stroke.start, point]
      stroke.node.setAttribute('d', arrowPath(stroke.start, point))
    } else {
      stroke.points.push(point)
      stroke.node.setAttribute('d', penPath(stroke.points))
    }
  }

  function endStroke(event) {
    if (!stroke) return
    if (parts.ink.hasPointerCapture(event.pointerId)) parts.ink.releasePointerCapture(event.pointerId)
    // A click with the arrow or the box leaves nothing worth keeping. With a pen it is a dot.
    if (stroke.moved < MINIMUM_STROKE && (tool === 'arrow' || tool === 'box')) stroke.node.remove()
    else if (!drewThisTime) {
      drewThisTime = true
      send({ type: 'drew' })
    }
    stroke = null
  }

  function undo() {
    const last = parts.strokes.lastElementChild
    if (last) last.remove()
  }

  function clearInk() {
    if (parts) parts.strokes.replaceChildren()
  }

  // ---- Blurring. A blurred part is remembered by where it sits in the page, so it is
  // blurred again when the page is redrawn or another page of the same site opens.

  function pageStyles(on) {
    if (on && !pageSheet) {
      pageSheet = new CSSStyleSheet()
      pageSheet.replaceSync(`[${BLUR}] { filter: blur(10px) !important; user-select: none !important; }`)
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, pageSheet]
    }
    if (!on && pageSheet) {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== pageSheet)
      pageSheet = null
    }
  }

  function selectorFor(target) {
    const steps = []
    let node = target
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const id = node.getAttribute('id')
      if (id && /^[A-Za-z][\w-]*$/.test(id) && !/\d{4,}/.test(id) && document.querySelectorAll(`#${CSS.escape(id)}`).length === 1) {
        steps.unshift(`#${CSS.escape(id)}`)
        return steps.join(' > ')
      }
      const name = node.localName
      const twins = node.parentElement ? [...node.parentElement.children].filter((child) => child.localName === name) : [node]
      steps.unshift(twins.length > 1 ? `${name}:nth-of-type(${twins.indexOf(node) + 1})` : name)
      node = node.parentElement
    }
    return steps.join(' > ')
  }

  function matches(selector) {
    try {
      return [...document.querySelectorAll(selector)]
    } catch (error) {
      return []
    }
  }

  function applyRules() {
    rulesTimer = null
    if (rules.length === 0) return
    pageStyles(true)
    rules.forEach((selector) => matches(selector).forEach((node) => node.setAttribute(BLUR, '')))
  }

  function watchPage() {
    if (rules.length === 0) {
      if (observer) observer.disconnect()
      observer = null
      return
    }
    if (observer) return
    observer = new MutationObserver(() => {
      if (!rulesTimer) rulesTimer = setTimeout(applyRules, RULES_SETTLE)
    })
    observer.observe(document.documentElement, { childList: true, subtree: true })
  }

  function setRules(next, tell) {
    rules = next
    applyRules()
    watchPage()
    if (tell) send({ type: 'blur-rules', rules })
  }

  function blurTarget(x, y) {
    const found = document.elementFromPoint(x, y)
    if (!found || found === host || found === document.documentElement || found === document.body) return null
    if (found.closest(`[${MARK}]`)) return null
    return found.closest(`[${BLUR}]`) ?? found
  }

  function toggleBlur(x, y) {
    const target = blurTarget(x, y)
    if (!target) return
    if (target.hasAttribute(BLUR)) {
      target.removeAttribute(BLUR)
      setRules(rules.filter((selector) => !matches(selector).includes(target)), true)
      return
    }
    pageStyles(true)
    target.setAttribute(BLUR, '')
    const selector = selectorFor(target)
    setRules(selector && !rules.includes(selector) ? [...rules, selector] : rules, true)
  }

  function clearBlurs() {
    document.querySelectorAll(`[${BLUR}]`).forEach((node) => node.removeAttribute(BLUR))
    setRules([], true)
  }

  function aimAt(x, y) {
    const target = mode === 'blur' ? blurTarget(x, y) : null
    parts.aim.classList.toggle('on', Boolean(target))
    if (!target) return
    const box = target.getBoundingClientRect()
    Object.assign(parts.aim.style, { left: `${box.left - 2}px`, top: `${box.top - 2}px`, width: `${box.width + 4}px`, height: `${box.height + 4}px` })
  }

  // ---- The tools as a whole.

  function setMode(next) {
    if (next && !taking()) return
    if (next === 'draw' && mode !== 'draw') drewThisTime = false
    mode = next
    if (parts) {
      parts.aim.classList.remove('on')
      if (mode !== 'draw' && stroke) stroke = null
    }
    render()
  }

  function flag() {
    if (!recording || recording.phase !== 'recording') return
    send({ type: 'mark' })
    showKeys('Marked for the editor')
  }

  function showKeys(text) {
    if (!parts) return
    parts.keys.textContent = text
    parts.keys.classList.add('on')
    clearTimeout(keysTimer)
    keysTimer = setTimeout(() => parts.keys.classList.remove('on'), KEYS_LINGER)
  }

  function keyCombination(event) {
    const pieces = []
    if (event.ctrlKey) pieces.push('⌃')
    if (event.altKey) pieces.push('⌥')
    if (event.shiftKey) pieces.push('⇧')
    if (event.metaKey) pieces.push('⌘')
    const key = KEY_NAMES[event.key] ?? (event.code.startsWith('Key') ? event.code.slice(3) : event.key.length === 1 ? event.key.toUpperCase() : event.key)
    return [...pieces, key].join(' ')
  }

  function hotkey(event) {
    if (!event.altKey || !event.shiftKey || event.metaKey || event.ctrlKey) return ''
    return HOTKEYS[event.code] ?? ''
  }

  function owns(event) {
    const target = event.target
    if (target === host) return true
    return Boolean(target && target.closest && target.closest(`[${MARK}]`))
  }

  function setNear(value) {
    clearTimeout(nearTimer)
    nearTimer = null
    if (value) {
      if (!near) {
        near = true
        render()
      }
      return
    }
    if (!near) return
    nearTimer = setTimeout(() => {
      near = false
      render()
    }, DOCK_LINGER)
  }

  function dockOnRight() {
    return settings.corner === 'bottom-left' && settings.cameraMode === 'picture'
  }

  function inDockZone(x, y) {
    if (y < window.innerHeight - DOCK_ZONE.height) return false
    return dockOnRight() ? x > window.innerWidth - DOCK_ZONE.width : x < DOCK_ZONE.width
  }

  function dockShown() {
    if (!recording || stopping) return false
    if (mode) return true
    if (!settings.pageControls) return false
    if (near) return true
    // Nothing is recorded while counting in or paused, so the controls can stay up. They
    // leave just before the take starts or carries on, so they are not in its first frames.
    if (recording.phase === 'countdown') return !recording.beginsAt || Date.now() < recording.beginsAt - COUNT_CLEARS_EARLY
    if (recording.phase === 'paused') return !clearing
    return recording.phase !== 'recording'
  }

  // Redraw exactly when the number changes and when the count in has to leave, not on the
  // next tick of the clock.
  function scheduleCount(now) {
    clearTimeout(countTimer)
    countTimer = null
    if (!recording || recording.phase !== 'countdown' || !recording.beginsAt) return
    const clearsAt = recording.beginsAt - COUNT_CLEARS_EARLY
    if (now >= clearsAt) return
    const nextNumber = now + ((recording.beginsAt - now - 1) % 1000) + 1
    countTimer = setTimeout(render, Math.max(0, Math.min(clearsAt, nextNumber) - now))
  }

  function render() {
    if (!parts) return
    const now = Date.now()
    const phase = recording ? recording.phase : ''
    const counting = phase === 'countdown' && recording.beginsAt && now < recording.beginsAt - COUNT_CLEARS_EARLY
    parts.count.classList.toggle('on', Boolean(counting))
    if (counting) {
      const left = String(Math.ceil((recording.beginsAt - now) / 1000))
      if (parts.number.textContent !== left) parts.number.textContent = left
    }
    scheduleCount(now)
    parts.ink.classList.toggle('on', mode === 'draw')
    parts.halo.classList.toggle('on', Boolean(recording) && settings.pointerHighlight && pointer !== null && mode !== 'draw')
    parts.note.classList.toggle('on', Boolean(recording) && recording.microphoneQuiet === true && !noteDismissed)

    const shown = dockShown()
    parts.dock.classList.toggle('on', shown)
    parts.dock.classList.toggle('right', dockOnRight())
    parts.dock.classList.toggle('recording', phase === 'recording')
    if (!shown) return
    const active = taking()
    const limit = recording.limit > 0 ? ` / ${clock(recording.limit)}` : ''
    const text = `${clock(elapsed())}${limit}`
    if (parts.timeText.textContent !== text) parts.timeText.textContent = text
    // The words go above the bar, so the buttons never move under the pointer.
    const words = phase === 'countdown' ? HINTS.countdown : phase === 'paused' ? HINTS.paused : ''
    if (parts.hint.textContent !== words) parts.hint.textContent = words
    parts.bar.hidden = !settings.pageControls
    parts.hint.hidden = !words || !settings.pageControls || Boolean(mode)
    parts.drawTools.hidden = mode !== 'draw'
    parts.blurTools.hidden = mode !== 'blur'
    const paused = phase === 'paused'
    if (parts.pause.dataset.paused !== String(paused)) {
      parts.pause.dataset.paused = String(paused)
      setIcon(parts.pause, paused ? 'resume' : 'pause', paused ? 'Resume (Option+Shift+P)' : 'Pause (Option+Shift+P)')
    }
    const muted = recording.muted === true
    if (parts.mute.dataset.muted !== String(muted)) {
      parts.mute.dataset.muted = String(muted)
      setIcon(parts.mute, muted ? 'muted' : 'microphone', muted ? 'Unmute the microphone' : 'Mute the microphone')
    }
    parts.mute.setAttribute('aria-pressed', String(muted))
    parts.mute.hidden = recording.hasMicrophone !== true
    parts.stop.title = active ? 'Stop and save (Option+Shift+R)' : 'Cancel'
    parts.stop.setAttribute('aria-label', parts.stop.title)
    ;[parts.pause, parts.draw, parts.blur, parts.restart, parts.mute].forEach((node) => {
      node.disabled = !active
    })
    parts.mark.disabled = phase !== 'recording'
    parts.discard.hidden = !active
    parts.draw.setAttribute('aria-pressed', String(mode === 'draw'))
    parts.blur.setAttribute('aria-pressed', String(mode === 'blur'))
    if (parts.discard.classList.contains('danger') !== confirming) {
      parts.discard.classList.toggle('danger', confirming)
      if (confirming) parts.discard.replaceChildren('Discard?')
      else setIcon(parts.discard, 'discard', 'Discard this take')
    }
    TOOLS.forEach((name) => parts.toolButtons[name].setAttribute('aria-pressed', String(tool === name)))
    parts.swatches.forEach((swatch, index) => swatch.setAttribute('aria-pressed', String(COLOURS[index] === colour)))
  }

  function teardown() {
    recording = null
    mode = ''
    stroke = null
    near = false
    stopping = false
    confirming = false
    noteDismissed = false
    pointer = null
    clearInterval(ticker)
    ticker = null
    clearTimeout(countTimer)
    countTimer = null
    clearTimeout(rulesTimer)
    rulesTimer = null
    if (observer) observer.disconnect()
    observer = null
    rules = []
    document.querySelectorAll(`[${BLUR}]`).forEach((node) => node.removeAttribute(BLUR))
    pageStyles(false)
    clearInk()
    if (host) host.remove()
  }

  function update(next, blurs) {
    if (!next) {
      teardown()
      return
    }
    const restarted = recording && recording.phase !== 'countdown' && next.phase === 'countdown'
    recording = next
    clearing = false
    if (restarted) {
      clearInk()
      noteDismissed = false
      stopping = false
    }
    if (!taking() && mode) mode = ''
    attach()
    if (Array.isArray(blurs)) setRules(blurs, false)
    followScroll()
    render()
  }

  // ---- What the page is doing.

  window.addEventListener(
    'pointermove',
    (event) => {
      if (!recording) return
      pointer = { x: event.clientX, y: event.clientY }
      if (frameRequested) return
      frameRequested = true
      requestAnimationFrame(() => {
        frameRequested = false
        if (!recording || !parts || !pointer) return
        if (settings.pointerHighlight) {
          parts.halo.style.transform = `translate(${pointer.x}px, ${pointer.y}px)`
          parts.halo.classList.toggle('on', mode !== 'draw')
        }
        if (mode === 'blur') aimAt(pointer.x, pointer.y)
        setNear(inDockZone(pointer.x, pointer.y))
      })
    },
    { capture: true, passive: true }
  )

  window.addEventListener('scroll', followScroll, { capture: true, passive: true })

  // While blurring, a click picks what to blur. It must not also press the button under it.
  ;['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu'].forEach((type) => {
    window.addEventListener(
      type,
      (event) => {
        if (mode !== 'blur' || owns(event)) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (type === 'click') toggleBlur(event.clientX, event.clientY)
      },
      true
    )
  })

  window.addEventListener(
    'keydown',
    (event) => {
      if (!recording) return
      const pressed = hotkey(event)
      if (pressed && taking()) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (event.repeat) return
        if (pressed === 'mark') flag()
        else setMode(mode === pressed ? '' : pressed)
        return
      }
      if (mode && event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        setMode('')
        return
      }
      if (mode === 'draw' && (event.metaKey || event.ctrlKey) && event.code === 'KeyZ') {
        event.preventDefault()
        event.stopImmediatePropagation()
        undo()
        return
      }
      if (!settings.showKeys || recording.phase !== 'recording' || event.repeat || MODIFIER_KEYS.includes(event.key)) return
      if (!event.metaKey && !event.ctrlKey && !event.altKey) return
      showKeys(keyCombination(event))
    },
    true
  )

  chrome.storage.local.get(settings).then((stored) => {
    settings = { ...settings, ...stored }
    render()
  })

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    Object.keys(settings).forEach((name) => {
      if (changes[name]) settings[name] = changes[name].newValue
    })
    render()
  })

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === 'stage') update(message.recording, message.blurs)
    if (message.type === 'stage-clear' && recording) {
      clearing = true
      render()
    }
    if (message.type === 'stage-tool' && recording) {
      if (message.tool === 'mark') flag()
      else setMode(mode === message.tool ? '' : message.tool)
    }
  })

  globalThis.briefcaseRecorderStage = {
    owns,
    isHotkey: (event) => Boolean(recording) && Boolean(hotkey(event)),
    busy: () => mode !== '',
    // For the recorder's own tests: the shadow root is closed to the page.
    inspect: () => ({ root, parts, mode, tool, colour, rules, recording, settings, near }),
  }

  send({ type: 'stage-ready' }).then((reply) => {
    if (reply && reply.recording && !recording) update(reply.recording, reply.blurs)
  })
})()
