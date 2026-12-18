// Draws each frame of the recording: the shared tab, window or screen, cropped and
// framed, with the camera circle on top when the camera is not part of the page.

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
  const sourceLeft = latestFrame.displayWidth * crop.left
  const sourceTop = latestFrame.displayHeight * crop.top
  const sourceWidth = latestFrame.displayWidth * crop.width
  const sourceHeight = latestFrame.displayHeight * crop.height
  const scale = Math.min(area.width / sourceWidth, area.height / sourceHeight)
  const drawn = {
    x: area.x + (area.width - sourceWidth * scale) / 2,
    y: area.y + (area.height - sourceHeight * scale) / 2,
    width: sourceWidth * scale,
    height: sourceHeight * scale,
  }
  context.fillStyle = backdrop ? backdrop.color : '#000'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.save()
  if (backdrop) {
    context.beginPath()
    context.roundRect(drawn.x, drawn.y, drawn.width, drawn.height, Math.min(canvas.width, canvas.height) * backdrop.radius)
    context.clip()
  }
  context.drawImage(latestFrame, sourceLeft, sourceTop, sourceWidth, sourceHeight, drawn.x, drawn.y, drawn.width, drawn.height)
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
  timer = setInterval(tick, frameInterval)
}

onmessage = ({ data }) => {
  if (data.type === 'start') {
    crop = data.crop ?? crop
    backdrop = data.backdrop ?? null
    cameraLayout = data.cameraLayout ?? null
    frameInterval = 1000 / (data.frameRate || 30)
    writer = data.output.getWriter()
    pump(data.source, keepFrame)
    if (data.camera) pump(data.camera, keepCamera)
    if (data.size) setSize(data.size.width, data.size.height)
  }
  if (data.type === 'size') setSize(data.width, data.height)
  if (data.type === 'crop') crop = data.crop
  if (data.type === 'stop') {
    clearInterval(timer)
    if (writer) writer.close().catch(() => {})
    writer = null
    if (latestFrame) latestFrame.close()
    if (latestCamera) latestCamera.close()
    latestFrame = null
    latestCamera = null
    close()
  }
}
