// Draws each frame of the recording: the shared tab, window or screen, cropped and
// framed, with the camera circle on top when the camera is not part of the page. It can
// also move in on each click and ease back out again.

let canvas = null
let context = null
let writer = null
let timer = null
let busy = false
let announced = false
let latestFrame = null
let latestCamera = null
let crop = { left: 0, top: 0, width: 1, height: 1 }
let backdrop = null
let cameraLayout = null
let frameInterval = 1000 / 30
let zooming = false
const LIFE_SIZE_TOLERANCE = 0.005

// The zoom is a spring: it eases in on a click, follows the next click across, and eases
// back out once the presenter has stopped clicking and typing for a moment.
const ZOOM_SCALE = 1.6
const ZOOM_HOLD = 2800
const ZOOM_SPEED = 7.5
const ZOOM_REST = 0.0005
const view = {
  scale: { value: 1, speed: 0, target: 1 },
  x: { value: 0.5, speed: 0, target: 0.5 },
  y: { value: 0.5, speed: 0, target: 0.5 },
  holdUntil: 0,
  steppedAt: 0,
}

function springStep(spring, seconds) {
  const pull = ZOOM_SPEED * ZOOM_SPEED * (spring.target - spring.value) - 2 * ZOOM_SPEED * spring.speed
  spring.speed += pull * seconds
  spring.value += spring.speed * seconds
}

function stepView(now) {
  const seconds = Math.min(0.1, Math.max(0, (now - view.steppedAt) / 1000))
  view.steppedAt = now
  if (view.scale.target > 1 && now > view.holdUntil) view.scale.target = 1
  springStep(view.scale, seconds)
  springStep(view.x, seconds)
  springStep(view.y, seconds)
  if (view.scale.target === 1 && Math.abs(view.scale.value - 1) < ZOOM_REST && Math.abs(view.scale.speed) < ZOOM_REST) {
    view.scale.value = 1
    view.scale.speed = 0
  }
}

function focusOn(x, y, now) {
  if (!zooming || !Number.isFinite(x) || !Number.isFinite(y)) return
  const resting = view.scale.value === 1
  view.x.target = Math.min(1, Math.max(0, x))
  view.y.target = Math.min(1, Math.max(0, y))
  // From rest, start on the spot that was clicked so the picture moves straight in on it.
  if (resting) {
    view.x.value = view.x.target
    view.y.value = view.y.target
    view.x.speed = 0
    view.y.speed = 0
  }
  view.scale.target = ZOOM_SCALE
  view.holdUntil = now + ZOOM_HOLD
}

// The part of the picture in view: all of it at rest, a smaller box round the click when moved in.
function viewBox(width, height) {
  const scale = Math.max(1, view.scale.value)
  if (scale === 1) return { left: 0, top: 0, width, height }
  const boxWidth = width / scale
  const boxHeight = height / scale
  return {
    left: Math.min(width - boxWidth, Math.max(0, view.x.value * width - boxWidth / 2)),
    top: Math.min(height - boxHeight, Math.max(0, view.y.value * height - boxHeight / 2)),
    width: boxWidth,
    height: boxHeight,
  }
}

async function pump(readable, keep) {
  const reader = readable.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (!writer) {
        value.close()
        break
      }
      keep(value)
    }
  } catch (error) {
  }
  reader.cancel().catch(() => {})
}

function keepFrame(frame) {
  if (!announced) {
    announced = true
    postMessage({ type: 'first-frame', width: frame.displayWidth, height: frame.displayHeight })
  }
  if (latestFrame) latestFrame.close()
  latestFrame = frame
}

function keepCamera(frame) {
  if (latestCamera) latestCamera.close()
  latestCamera = frame
}

function pictureArea() {
  if (!backdrop) return { x: 0, y: 0, width: canvas.width, height: canvas.height }
  const padding = Math.round(Math.min(canvas.width, canvas.height) * backdrop.padding)
  return { x: padding, y: padding, width: canvas.width - padding * 2, height: canvas.height - padding * 2 }
}

function drawPicture() {
  const area = pictureArea()
  const sourceLeft = Math.round(latestFrame.displayWidth * crop.left)
  const sourceTop = Math.round(latestFrame.displayHeight * crop.top)
  const sourceWidth = latestFrame.displayWidth * crop.width
  const sourceHeight = latestFrame.displayHeight * crop.height
  const fit = Math.min(area.width / sourceWidth, area.height / sourceHeight)
  // Within a pixel or two of life size, draw pixel for pixel on whole pixels: the
  // slightest stretch or half-pixel shift softens every line of text.
  const scale = Math.abs(fit - 1) < LIFE_SIZE_TOLERANCE ? 1 : fit
  const drawn = {
    x: Math.floor(area.x + (area.width - sourceWidth * scale) / 2),
    y: Math.floor(area.y + (area.height - sourceHeight * scale) / 2),
    width: sourceWidth * scale,
    height: sourceHeight * scale,
  }
  const box = viewBox(sourceWidth, sourceHeight)
  context.fillStyle = backdrop ? backdrop.color : '#000'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.save()
  if (backdrop) {
    context.beginPath()
    context.roundRect(drawn.x, drawn.y, drawn.width, drawn.height, Math.min(canvas.width, canvas.height) * backdrop.radius)
    context.clip()
  }
  context.imageSmoothingQuality = box.width === sourceWidth ? 'low' : 'high'
  context.drawImage(
    latestFrame,
    sourceLeft + box.left,
    sourceTop + box.top,
    box.width,
    box.height,
    drawn.x,
    drawn.y,
    drawn.width,
    drawn.height
  )
  context.restore()
  return drawn
}

function drawCamera(picture) {
  if (!cameraLayout || !latestCamera) return
  const diameter = canvas.height * cameraLayout.ratio
  const margin = canvas.height * cameraLayout.marginRatio
  const left = cameraLayout.corner.endsWith('left') ? picture.x + margin : picture.x + picture.width - margin - diameter
  const top = cameraLayout.corner.startsWith('top') ? picture.y + margin : picture.y + picture.height - margin - diameter
  const centreX = left + diameter / 2
  const centreY = top + diameter / 2
  const side = Math.min(latestCamera.displayWidth, latestCamera.displayHeight)
  const border = Math.max(2, canvas.height * 0.003)
  context.save()
  context.beginPath()
  context.arc(centreX, centreY, diameter / 2, 0, Math.PI * 2)
  context.clip()
  if (cameraLayout.mirror) {
    context.translate(centreX * 2, 0)
    context.scale(-1, 1)
  }
  context.imageSmoothingQuality = 'high'
  context.drawImage(
    latestCamera,
    (latestCamera.displayWidth - side) / 2,
    (latestCamera.displayHeight - side) / 2,
    side,
    side,
    left,
    top,
    diameter,
    diameter
  )
  context.restore()
  context.lineWidth = border
  context.strokeStyle = 'rgba(255, 255, 255, 0.95)'
  context.beginPath()
  context.arc(centreX, centreY, diameter / 2 - border / 2, 0, Math.PI * 2)
  context.stroke()
}

async function tick() {
  if (busy || !writer || !canvas || !latestFrame) return
  busy = true
  try {
    if (zooming) stepView(performance.now())
    drawCamera(drawPicture())
    const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) })
    await writer.write(frame)
    frame.close()
  } catch (error) {
  }
  busy = false
}

function setSize(width, height) {
  if (canvas) return
  canvas = new OffscreenCanvas(width, height)
  context = canvas.getContext('2d', { alpha: false })
  view.steppedAt = performance.now()
  timer = setInterval(tick, frameInterval)
}

onmessage = ({ data }) => {
  if (data.type === 'start') {
    crop = data.crop ?? crop
    backdrop = data.backdrop ?? null
    cameraLayout = data.cameraLayout ?? null
    zooming = Boolean(data.zoom)
    frameInterval = 1000 / (data.frameRate || 30)
    writer = data.output.getWriter()
    pump(data.source, keepFrame)
    if (data.camera) pump(data.camera, keepCamera)
    if (data.size) setSize(data.size.width, data.size.height)
  }
  if (data.type === 'size') setSize(data.width, data.height)
  if (data.type === 'crop') crop = data.crop
  if (data.type === 'camera-layout' && cameraLayout) cameraLayout = { ...cameraLayout, ...data.cameraLayout }
  if (data.type === 'focus') focusOn(data.x, data.y, performance.now())
  if (data.type === 'activity' && view.scale.target > 1) view.holdUntil = performance.now() + ZOOM_HOLD
  if (data.type === 'stop') {
    clearInterval(timer)
    if (writer) writer.close().catch(() => {})
    writer = null
    if (latestFrame) latestFrame.close()
    latestFrame = null
    if (latestCamera) latestCamera.close()
    latestCamera = null
    close()
  }
}
