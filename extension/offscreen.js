const AUDIO_BITS_PER_SECOND = 160_000
const CAMERA_BITS_PER_SECOND = 4_000_000
const FIRST_FRAME_WAIT = 3000
const TICK_MILLISECONDS = 1000
const WINDOW_SHAPE_TOLERANCE = 0.05
const CANCELLED = 'Recording cancelled.'

const SCREEN_ACCESS_HELP =
  'If nothing is listed, allow Google Chrome under System Settings → Privacy & Security → Screen & System Audio Recording, then restart Chrome.'
const CAPTURE_HELP = {
  browser: `No window was shared. Start again and pick this Chrome window under Window. ${SCREEN_ACCESS_HELP} Or record this tab only.`,
  app: `No window was shared. Start again and pick the app you want under Window. ${SCREEN_ACCESS_HELP}`,
  screen: `No screen was shared. Start again and pick a screen under Entire Screen. ${SCREEN_ACCESS_HELP}`,
}
const WRONG_WINDOW_HELP = 'That was a different window. Start again and pick the Chrome window you are recording.'

let session = null

function pickMimeType(hasAudio) {
  const candidates = hasAudio
    ? ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E028,mp4a.40.2', 'video/mp4',
      'video/webm;codecs=vp9,opus', 'video/webm']
    : ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? ''
}

function fileExtension(mimeType) {
  return mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'
}

function recordingStamp() {
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

function stopStream(stream) {
  if (stream) stream.getTracks().forEach((track) => track.stop())
}

function displayOptions(source, frameRate, captureAudio) {
  const video = { frameRate: { max: frameRate }, width: { max: 3840 }, height: { max: 2400 } }
  if (source === 'browser') {
    return {
      audio: false,
      video: { ...video, displaySurface: 'window' },
      monitorTypeSurfaces: 'exclude',
      surfaceSwitching: 'exclude',
    }
  }
  if (source === 'app') {
    return {
      audio: captureAudio,
      video: { ...video, displaySurface: 'window' },
      monitorTypeSurfaces: 'exclude',
      surfaceSwitching: 'exclude',
      systemAudio: 'include',
      windowAudio: 'window',
    }
  }
  return {
    audio: captureAudio,
    video: { ...video, displaySurface: 'monitor' },
    monitorTypeSurfaces: 'include',
    surfaceSwitching: 'exclude',
    systemAudio: 'include',
  }
}

async function openCapture({ source, streamId, size, frameRate, captureAudio }) {
  if (source !== 'tab') {
    try {
      return await navigator.mediaDevices.getDisplayMedia(displayOptions(source, frameRate, captureAudio))
    } catch (error) {
      throw new Error(CAPTURE_HELP[source])
    }
  }
  const tab = { chromeMediaSource: 'tab', chromeMediaSourceId: streamId }
  return navigator.mediaDevices.getUserMedia({
    audio: captureAudio ? { mandatory: tab } : false,
    video: {
      mandatory: {
        ...tab,
        minWidth: size.width,
        maxWidth: size.width,
        minHeight: size.height,
        maxHeight: size.height,
        maxFrameRate: frameRate,
      },
    },
  })
}

async function openCamera(cameraId, fullFrame) {
  const constraints = (id) => ({
    video: {
      deviceId: id ? { exact: id } : undefined,
      width: { ideal: fullFrame ? 1920 : 1280 },
      height: { ideal: fullFrame ? 1080 : 720 },
      frameRate: { ideal: 30 },
    },
  })
  try {
    return await navigator.mediaDevices.getUserMedia(constraints(cameraId))
  } catch (error) {
    if (cameraId && error.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia(constraints(''))
    throw new Error('The camera is not available. Open the recorder popup and allow camera access, or turn the camera off.')
  }
}

async function openMicrophone(microphoneId, cleanVoice) {
  const constraints = (id) => ({
    audio: {
      deviceId: id ? { exact: id } : undefined,
      noiseSuppression: cleanVoice,
      echoCancellation: cleanVoice,
      autoGainControl: cleanVoice,
    },
  })
  try {
    return await navigator.mediaDevices.getUserMedia(constraints(microphoneId))
  } catch (error) {
    if (microphoneId && error.name === 'OverconstrainedError') return navigator.mediaDevices.getUserMedia(constraints(''))
    throw new Error('The microphone is not available. Open the recorder popup and allow microphone access, or choose "No microphone".')
  }
}

function compose(current, sourceTrack, cameraTrack, options) {
  const processor = new MediaStreamTrackProcessor({ track: sourceTrack })
  const cameraProcessor = cameraTrack ? new MediaStreamTrackProcessor({ track: cameraTrack }) : null
  const generator = new MediaStreamTrackGenerator({ kind: 'video' })
  current.worker = new Worker('compositor.js')
  current.firstFrame = new Promise((resolve) => {
    current.worker.onmessage = ({ data }) => {
      if (data.type === 'first-frame') resolve(data)
    }
    setTimeout(() => resolve(null), FIRST_FRAME_WAIT)
  })
  const transfer = [processor.readable, generator.writable]
  if (cameraProcessor) transfer.push(cameraProcessor.readable)
  current.worker.postMessage(
    {
      type: 'start',
      source: processor.readable,
      camera: cameraProcessor ? cameraProcessor.readable : null,
      output: generator.writable,
      ...options,
    },
    transfer
  )
  current.outputTrack = generator
  return generator
}

function fitSize(width, height, maxWidth, maxHeight) {
  const scale = Math.min(maxWidth / width, maxHeight / height, 1)
  return {
    width: Math.max(2, Math.round((width * scale) / 2) * 2),
    height: Math.max(2, Math.round((height * scale) / 2) * 2),
  }
}

function isExpectedWindow(frame, windowAspect) {
  if (!frame || !windowAspect) return true
  return Math.abs(frame.width / frame.height / windowAspect - 1) <= WINDOW_SHAPE_TOLERANCE
}

function releaseSession() {
  if (!session) return
  clearTimeout(session.timer)
  clearInterval(session.ticker)
  if (session.worker) session.worker.postMessage({ type: 'stop' })
  if (session.outputTrack) session.outputTrack.stop()
  stopStream(session.captureStream)
  stopStream(session.cameraStream)
  stopStream(session.microphoneStream)
  if (session.audioContext) session.audioContext.close().catch(() => {})
  session = null
}

// One sound track: what is being shared, plus the microphone. A recorded tab goes
// silent for the presenter, so its sound is also played back to them.
function mixAudio(current, playBack) {
  const captureTracks = current.captureStream ? current.captureStream.getAudioTracks() : []
  const microphoneTracks = current.microphoneStream ? current.microphoneStream.getAudioTracks() : []
  if (captureTracks.length + microphoneTracks.length === 0) return []
  current.audioContext = new AudioContext()
  current.audioContext.resume().catch(() => {})
  const destination = current.audioContext.createMediaStreamDestination()
  if (captureTracks.length > 0) {
    const captureSource = current.audioContext.createMediaStreamSource(new MediaStream(captureTracks))
    captureSource.connect(destination)
    if (playBack) captureSource.connect(current.audioContext.destination)
  }
  if (microphoneTracks.length > 0) {
    current.audioContext.createMediaStreamSource(new MediaStream(microphoneTracks)).connect(destination)
  }
  return destination.stream.getAudioTracks()
}

function elapsed(current, now) {
  if (!current.startedAt) return 0
  return Math.max(0, (current.pausedAt || now) - current.startedAt - current.pausedTotal)
}

function fail(current, error) {
  const message = error ? error.message : 'unknown error'
  if (session === current) releaseSession()
  chrome.runtime.sendMessage({ type: 'recording-failed', message: `Recording stopped: ${message}` })
}

function begin(current) {
  current.timer = null
  current.recorder.start(1000)
  if (current.cameraRecorder) current.cameraRecorder.start(1000)
  current.startedAt = Date.now()
  current.ticker = setInterval(() => chrome.runtime.sendMessage({ type: 'tick' }).catch(() => {}), TICK_MILLISECONDS)
  chrome.runtime.sendMessage({ type: 'recording-started', startedAt: current.startedAt })
}

// Fresh recorders on the streams that are already open, then the countdown.
function arm(current) {
  current.chunks = []
  current.cameraChunks = []
  current.startedAt = 0
  current.pausedAt = 0
  current.pausedTotal = 0
  current.recorder = new MediaRecorder(new MediaStream([current.videoTrack, ...current.audioTracks]), {
    mimeType: current.mimeType,
    videoBitsPerSecond: current.videoBitsPerSecond,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  })
  const chunks = current.chunks
  current.recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  current.recorder.onerror = (event) => fail(current, event.error)
  current.cameraRecorder = null
  if (current.separateCameraTrack) {
    const cameraChunks = current.cameraChunks
    current.cameraRecorder = new MediaRecorder(new MediaStream([current.separateCameraTrack]), {
      mimeType: current.cameraMimeType,
      videoBitsPerSecond: CAMERA_BITS_PER_SECOND,
    })
    current.cameraRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) cameraChunks.push(event.data)
    }
    current.cameraRecorder.onerror = (event) => fail(current, event.error)
  }
  current.timer = setTimeout(() => begin(current), current.delayMilliseconds)
}

function stopRecorders(current) {
  const running = [current.recorder, current.cameraRecorder].filter((recorder) => recorder && recorder.state !== 'inactive')
  return Promise.all(
    running.map(
      (recorder) =>
        new Promise((resolve) => {
          recorder.addEventListener('stop', resolve, { once: true })
          recorder.stop()
        })
    )
  )
}

function finish(current, endedAt) {
  const blob = new Blob(current.chunks, { type: current.mimeType })
  const stamp = recordingStamp()
  const message = {
    type: 'recording-finished',
    url: URL.createObjectURL(blob),
    fileName: `recording-${stamp}.${fileExtension(current.mimeType)}`,
    details: {
      durationMilliseconds: elapsed(current, endedAt),
      sizeBytes: blob.size,
      width: current.width,
      height: current.height,
      frameRate: current.frameRate,
      mimeType: current.mimeType,
      hasMicrophone: Boolean(current.microphoneStream),
      hasCaptureAudio: current.hasCaptureAudio,
    },
  }
  if (current.cameraChunks.length > 0) {
    const cameraBlob = new Blob(current.cameraChunks, { type: current.cameraMimeType })
    const cameraSettings = current.separateCameraTrack.getSettings()
    message.camera = {
      url: URL.createObjectURL(cameraBlob),
      fileName: `recording-${stamp}-camera.${fileExtension(current.cameraMimeType)}`,
      sizeBytes: cameraBlob.size,
      width: cameraSettings.width ?? 0,
      height: cameraSettings.height ?? 0,
    }
  }
  chrome.runtime.sendMessage(message)
  if (session === current) releaseSession()
}

// outcome: 'save' keeps the take, 'discard' throws it away, 'restart' throws it away and counts in again.
async function end(current, outcome) {
  if (session !== current || current.ending) return
  current.ending = true
  clearTimeout(current.timer)
  clearInterval(current.ticker)
  current.timer = null
  current.ticker = null
  const endedAt = Date.now()
  const started = current.startedAt > 0
  await stopRecorders(current)
  current.ending = false
  if (session !== current) return
  if (outcome === 'restart') {
    arm(current)
    return
  }
  if (outcome === 'save' && started) {
    finish(current, endedAt)
    return
  }
  releaseSession()
  chrome.runtime.sendMessage({ type: 'recording-cancelled' })
}

function stop(outcome) {
  if (!session) return
  if (session.recorder) {
    end(session, outcome)
    return
  }
  releaseSession()
  chrome.runtime.sendMessage({ type: 'recording-cancelled' })
}

function pause() {
  if (!session || !session.recorder || session.recorder.state !== 'recording') return {}
  session.recorder.pause()
  if (session.cameraRecorder && session.cameraRecorder.state === 'recording') session.cameraRecorder.pause()
  session.pausedAt = Date.now()
  return { pausedAt: session.pausedAt }
}

function resume() {
  if (!session || !session.recorder || session.recorder.state !== 'paused') return {}
  session.pausedTotal += Date.now() - session.pausedAt
  session.pausedAt = 0
  session.recorder.resume()
  if (session.cameraRecorder && session.cameraRecorder.state === 'paused') session.cameraRecorder.resume()
  return { pausedTotal: session.pausedTotal }
}

function restart() {
  if (!session || !session.recorder || !session.startedAt || session.ending) return { ok: false }
  end(session, 'restart')
  return { ok: true }
}

async function start(options) {
  if (session) throw new Error('A recording is already running.')
  const current = {
    chunks: [],
    cameraChunks: [],
    timer: null,
    ticker: null,
    captureStream: null,
    cameraStream: null,
    microphoneStream: null,
    audioContext: null,
    audioTracks: [],
    videoTrack: null,
    separateCameraTrack: null,
    recorder: null,
    cameraRecorder: null,
    worker: null,
    firstFrame: null,
    outputTrack: null,
    ending: false,
    startedAt: 0,
    pausedAt: 0,
    pausedTotal: 0,
    width: 0,
    height: 0,
    frameRate: options.frameRate,
    videoBitsPerSecond: options.videoBitsPerSecond,
    delayMilliseconds: options.delayMilliseconds,
    mimeType: '',
    cameraMimeType: '',
    hasCaptureAudio: false,
  }
  session = current
  const keep = (stream) => {
    if (session === current) return stream
    stopStream(stream)
    throw new Error(CANCELLED)
  }
  if (options.source !== 'camera') current.captureStream = keep(await openCapture(options))
  if (options.camera) current.cameraStream = keep(await openCamera(options.camera.cameraId, options.camera.mode !== 'composite'))
  if (options.microphoneId !== 'none') {
    current.microphoneStream = keep(await openMicrophone(options.microphoneId, options.cleanVoice))
  }
  current.hasCaptureAudio = Boolean(current.captureStream) && current.captureStream.getAudioTracks().length > 0
  current.audioTracks = mixAudio(current, options.source === 'tab')
  const cameraTrack = current.cameraStream ? current.cameraStream.getVideoTracks()[0] : null
  let surface = options.source
  if (options.source === 'camera') {
    const cameraSettings = cameraTrack.getSettings()
    current.videoTrack = cameraTrack
    current.width = cameraSettings.width ?? 0
    current.height = cameraSettings.height ?? 0
    cameraTrack.addEventListener('ended', () => end(current, 'save'))
  } else {
    const sourceTrack = current.captureStream.getVideoTracks()[0]
    if (options.source !== 'tab') surface = sourceTrack.getSettings().displaySurface || options.source
    const composite = Boolean(options.camera) && options.camera.mode === 'composite'
    if (options.source === 'tab' && !options.backdrop) {
      current.videoTrack = sourceTrack
      current.width = options.size.width
      current.height = options.size.height
    } else {
      const cropped = options.source === 'browser' && surface === 'window'
      const fixedSize = options.source === 'tab' || cropped ? options.size : null
      current.videoTrack = compose(current, sourceTrack, composite ? cameraTrack : null, {
        crop: cropped ? options.crop : null,
        backdrop: options.backdrop,
        cameraLayout: composite ? options.camera : null,
        frameRate: options.frameRate,
        size: fixedSize,
      })
      const firstFrame = await current.firstFrame
      if (session !== current) throw new Error(CANCELLED)
      if (cropped && !isExpectedWindow(firstFrame, options.windowAspect)) throw new Error(WRONG_WINDOW_HELP)
      let size = fixedSize
      if (!size) {
        const trackSettings = sourceTrack.getSettings()
        const frame = firstFrame ?? { width: trackSettings.width || 1920, height: trackSettings.height || 1080 }
        size = fitSize(frame.width, frame.height, options.maxWidth, options.maxHeight)
        current.worker.postMessage({ type: 'size', width: size.width, height: size.height })
      }
      current.width = size.width
      current.height = size.height
    }
    sourceTrack.addEventListener('ended', () => end(current, 'save'))
  }
  if (options.camera && options.camera.mode === 'separate') {
    current.separateCameraTrack = cameraTrack
    current.cameraMimeType = pickMimeType(false)
  }
  current.mimeType = pickMimeType(current.audioTracks.length > 0)
  arm(current)
  return { surface, width: current.width, height: current.height }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return false
  if (message.type === 'start') {
    start(message).then(
      (result) => sendResponse({ ok: true, ...result }),
      (error) => {
        if (error.message !== CANCELLED) releaseSession()
        sendResponse({ error: error.message })
      }
    )
    return true
  }
  if (message.type === 'stop') {
    stop('save')
    sendResponse({ ok: true })
  }
  if (message.type === 'discard') {
    stop('discard')
    sendResponse({ ok: true })
  }
  if (message.type === 'pause') sendResponse(pause())
  if (message.type === 'resume') sendResponse(resume())
  if (message.type === 'restart') sendResponse(restart())
  if (message.type === 'crop') {
    if (session && session.worker) session.worker.postMessage({ type: 'crop', crop: message.crop })
    sendResponse({ ok: true })
  }
  return false
})
