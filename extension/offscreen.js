const AUDIO_BITS_PER_SECOND = 160_000
const CAMERA_BITS_PER_SECOND = 4_000_000
const FIRST_FRAME_WAIT = 3000
const TICK_MILLISECONDS = 1000
// Chrome only hands over MP4 data at a keyframe, so this is also how much a crash can lose.
const KEYFRAME_MILLISECONDS = 2000
const WINDOW_SHAPE_TOLERANCE = 0.05
const SCREEN_MATCH = 0.98
const SINK_OPEN_WAIT = 3000
const MICROPHONE_CHECK_MILLISECONDS = 200
const MICROPHONE_HEARD = 0.02
const MICROPHONE_QUIET_AFTER = 10_000
const POSTER_AFTER = 1500
const POSTER_WAIT = 1200
const POSTER_WIDTH = 480
const INSPECT_WAIT = 5000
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
let requestCount = 0

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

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

function recordingStamp(time) {
  const now = new Date(time)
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

function ask(worker, message) {
  return new Promise((resolve, reject) => {
    requestCount += 1
    const id = requestCount
    const onMessage = ({ data }) => {
      if (data.id !== id) return
      worker.removeEventListener('message', onMessage)
      if (data.error) reject(new Error(data.error))
      else resolve(data)
    }
    worker.addEventListener('message', onMessage)
    worker.postMessage({ ...message, id })
  })
}

async function takeFile(name) {
  const root = await navigator.storage.getDirectory()
  return (await root.getFileHandle(name)).getFile()
}

async function removeTake(name) {
  const root = await navigator.storage.getDirectory()
  await root.removeEntry(name).catch(() => {})
}

function memorySink(mimeType) {
  let chunks = []
  return {
    name: '',
    write: (blob) => chunks.push(blob),
    reset: async () => {
      chunks = []
    },
    finish: async () => new Blob(chunks, { type: mimeType }),
    discard: async () => {
      chunks = []
    },
  }
}

// Where a take is written while it is recorded: a file in the extension's own store, or
// memory if that store cannot be opened.
async function openSink(name, mimeType, onError) {
  let worker = null
  try {
    worker = new Worker('sink.js')
    await Promise.race([
      ask(worker, { type: 'open', name }),
      wait(SINK_OPEN_WAIT).then(() => Promise.reject(new Error('The file store did not open.'))),
    ])
  } catch (error) {
    if (worker) worker.terminate()
    return memorySink(mimeType)
  }
  let broken = false
  return {
    name,
    write(blob) {
      ask(worker, { type: 'write', blob }).catch((error) => {
        if (broken) return
        broken = true
        onError(error)
      })
    },
    reset: () => ask(worker, { type: 'reset' }),
    async finish() {
      await ask(worker, { type: 'close' })
      worker.terminate()
      return takeFile(name)
    },
    async discard() {
      await ask(worker, { type: 'close' }).catch(() => {})
      worker.terminate()
      await removeTake(name)
    },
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

// A shared window arrives in the screen's own pixels. A picture larger than the part of it
// being recorded would only be an enlargement: a bigger file with no more detail.
function capToScreen(size, frame, crop) {
  const shown = { width: frame.width * (crop ? crop.width : 1), height: frame.height * (crop ? crop.height : 1) }
  if (Math.min(shown.width / size.width, shown.height / size.height) >= SCREEN_MATCH) return size
  // Video sizes are even. An odd one loses its last row or column, not its sharpness.
  const even = (length) => Math.max(2, Math.floor(Math.round(length) / 2) * 2)
  return { width: even(shown.width), height: even(shown.height) }
}

function isExpectedWindow(frame, windowAspect) {
  if (!frame || !windowAspect) return true
  return Math.abs(frame.width / frame.height / windowAspect - 1) <= WINDOW_SHAPE_TOLERANCE
}

function clearTimers(current) {
  clearTimeout(current.timer)
  clearTimeout(current.posterTimer)
  clearInterval(current.ticker)
  clearInterval(current.microphoneWatch)
  current.timer = null
  current.posterTimer = null
  current.ticker = null
  current.microphoneWatch = null
}

// discard: also throw away whatever has been written for this take.
function releaseSession(discard) {
  if (!session) return
  clearTimers(session)
  if (session.worker) session.worker.postMessage({ type: 'stop' })
  if (session.outputTrack) session.outputTrack.stop()
  stopStream(session.captureStream)
  stopStream(session.cameraStream)
  stopStream(session.microphoneStream)
  if (session.audioContext) session.audioContext.close().catch(() => {})
  if (discard) {
    if (session.sink) session.sink.discard().catch(() => {})
    if (session.cameraSink) session.cameraSink.discard().catch(() => {})
  }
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
    const microphone = current.audioContext.createMediaStreamSource(new MediaStream(microphoneTracks))
    current.microphoneGain = current.audioContext.createGain()
    current.analyser = current.audioContext.createAnalyser()
    current.analyser.fftSize = 8192
    microphone.connect(current.analyser)
    microphone.connect(current.microphoneGain)
    current.microphoneGain.connect(destination)
  }
  return destination.stream.getAudioTracks()
}

// A wrong or muted microphone is the commonest way to lose a take. If nothing has been
// heard ten seconds in, the presenter is told while there is still time to fix it.
function watchMicrophone(current) {
  if (!current.analyser) return
  const samples = new Float32Array(current.analyser.fftSize)
  current.microphoneWatch = setInterval(() => {
    current.analyser.getFloatTimeDomainData(samples)
    let peak = 0
    for (let index = 0; index < samples.length; index += 1) peak = Math.max(peak, Math.abs(samples[index]))
    if (peak >= MICROPHONE_HEARD && !current.muted) current.microphoneHeard = true
    const quiet = !current.microphoneHeard && !current.muted && elapsed(current, Date.now()) >= MICROPHONE_QUIET_AFTER
    if (quiet === current.microphoneQuiet) return
    current.microphoneQuiet = quiet
    chrome.runtime.sendMessage({ type: 'microphone-quiet', quiet }).catch(() => {})
  }, MICROPHONE_CHECK_MILLISECONDS)
}

function setMuted(muted) {
  if (!session || !session.microphoneGain) return {}
  session.muted = Boolean(muted)
  session.microphoneGain.gain.value = session.muted ? 0 : 1
  return { muted: session.muted }
}

function dataUrl(blob) {
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => resolve('')
    reader.readAsDataURL(blob)
  })
}

// A small still for the recordings page.
async function posterFrom(image, width, height) {
  const scale = Math.min(1, POSTER_WIDTH / width)
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
  return dataUrl(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.72 }))
}

async function capturePoster(track) {
  try {
    const bitmap = await Promise.race([
      new ImageCapture(track).grabFrame(),
      wait(POSTER_WAIT).then(() => Promise.reject(new Error('No frame arrived.'))),
    ])
    const poster = await posterFrom(bitmap, bitmap.width, bitmap.height)
    bitmap.close()
    return poster
  } catch (error) {
    return ''
  }
}

function elapsed(current, now) {
  if (!current.startedAt) return 0
  return Math.max(0, (current.pausedAt || now) - current.startedAt - current.pausedTotal)
}

// A take that has started is worth keeping: save what there is and say why it stopped.
function fail(current, error) {
  const message = `Recording stopped: ${error ? error.message : 'unknown error'}`
  if (session === current && current.startedAt > 0 && !current.ending) {
    current.warning = message
    end(current, 'save')
    return
  }
  if (session === current) releaseSession(true)
  chrome.runtime.sendMessage({ type: 'recording-failed', message })
}

function takeNames(current) {
  return { name: current.sink.name, cameraName: current.cameraSink ? current.cameraSink.name : '' }
}

function begin(current) {
  current.timer = null
  current.recorder.start(1000)
  if (current.cameraRecorder) current.cameraRecorder.start(1000)
  current.startedAt = Date.now()
  current.ticker = setInterval(() => chrome.runtime.sendMessage({ type: 'tick' }).catch(() => {}), TICK_MILLISECONDS)
  current.posterTimer = setTimeout(async () => {
    const poster = await capturePoster(current.videoTrack)
    if (session === current && poster) current.poster = poster
  }, POSTER_AFTER)
  watchMicrophone(current)
  chrome.runtime.sendMessage({ type: 'recording-started', startedAt: current.startedAt, take: takeNames(current) })
}

// Fresh recorders on the streams that are already open, then the countdown.
function arm(current) {
  current.startedAt = 0
  current.pausedAt = 0
  current.pausedTotal = 0
  current.poster = ''
  current.microphoneHeard = false
  current.microphoneQuiet = false
  current.recorder = new MediaRecorder(new MediaStream([current.videoTrack, ...current.audioTracks]), {
    mimeType: current.mimeType,
    videoBitsPerSecond: current.videoBitsPerSecond,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    videoKeyFrameIntervalDuration: KEYFRAME_MILLISECONDS,
  })
  current.recorder.ondataavailable = (event) => {
    if (event.data.size > 0) current.sink.write(event.data)
  }
  current.recorder.onerror = (event) => fail(current, event.error)
  current.cameraRecorder = null
  if (current.separateCameraTrack) {
    current.cameraRecorder = new MediaRecorder(new MediaStream([current.separateCameraTrack]), {
      mimeType: current.cameraMimeType,
      videoBitsPerSecond: CAMERA_BITS_PER_SECOND,
      videoKeyFrameIntervalDuration: KEYFRAME_MILLISECONDS,
    })
    current.cameraRecorder.ondataavailable = (event) => {
      if (event.data.size > 0) current.cameraSink.write(event.data)
    }
    current.cameraRecorder.onerror = (event) => fail(current, event.error)
  }
  current.beginsAt = Date.now() + current.delayMilliseconds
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

async function finish(current, endedAt) {
  if (!current.poster) current.poster = await capturePoster(current.videoTrack)
  const file = await current.sink.finish()
  const stamp = recordingStamp(current.startedAt)
  const message = {
    type: 'recording-finished',
    url: URL.createObjectURL(file),
    fileName: `recording-${stamp}.${fileExtension(current.mimeType)}`,
    poster: current.poster,
    warning: current.warning,
    details: {
      durationMilliseconds: elapsed(current, endedAt),
      sizeBytes: file.size,
      width: current.width,
      height: current.height,
      frameRate: current.frameRate,
      mimeType: current.mimeType,
      hasMicrophone: Boolean(current.microphoneStream),
      microphoneHeard: current.microphoneStream ? current.microphoneHeard : null,
      hasCaptureAudio: current.hasCaptureAudio,
    },
  }
  if (current.cameraSink) {
    const cameraFile = await current.cameraSink.finish()
    const cameraSettings = current.separateCameraTrack.getSettings()
    if (cameraFile.size > 0) {
      message.camera = {
        url: URL.createObjectURL(cameraFile),
        fileName: `recording-${stamp}-camera.${fileExtension(current.cameraMimeType)}`,
        sizeBytes: cameraFile.size,
        width: cameraSettings.width ?? 0,
        height: cameraSettings.height ?? 0,
      }
    }
  }
  chrome.runtime.sendMessage(message)
  if (session === current) releaseSession(false)
}

// outcome: 'save' keeps the take, 'discard' throws it away, 'restart' throws it away and counts in again.
async function end(current, outcome) {
  if (session !== current || current.ending) return
  current.ending = true
  clearTimers(current)
  const endedAt = Date.now()
  const started = current.startedAt > 0
  await stopRecorders(current)
  if (session !== current) return
  if (outcome === 'restart') {
    await current.sink.reset().catch(() => {})
    if (current.cameraSink) await current.cameraSink.reset().catch(() => {})
    current.ending = false
    arm(current)
    return
  }
  if (outcome === 'save' && started) {
    try {
      await finish(current, endedAt)
    } catch (error) {
      if (session === current) releaseSession(false)
      chrome.runtime.sendMessage({ type: 'recording-failed', message: `The recording could not be saved: ${error.message}`, kept: true })
    }
    return
  }
  releaseSession(true)
  chrome.runtime.sendMessage({ type: 'recording-cancelled' })
}

function stop(outcome) {
  if (!session) return
  if (session.recorder) {
    end(session, outcome)
    return
  }
  releaseSession(true)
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

async function restart() {
  if (!session || !session.recorder || !session.startedAt || session.ending) return { ok: false }
  const current = session
  await end(current, 'restart')
  if (session !== current) return { ok: false }
  return { ok: true, beginsAt: current.beginsAt }
}

async function start(options) {
  if (session) throw new Error('A recording is already running.')
  const current = {
    timer: null,
    ticker: null,
    posterTimer: null,
    microphoneWatch: null,
    captureStream: null,
    cameraStream: null,
    microphoneStream: null,
    audioContext: null,
    microphoneGain: null,
    analyser: null,
    audioTracks: [],
    videoTrack: null,
    separateCameraTrack: null,
    recorder: null,
    cameraRecorder: null,
    sink: null,
    cameraSink: null,
    worker: null,
    firstFrame: null,
    outputTrack: null,
    ending: false,
    muted: false,
    microphoneHeard: false,
    microphoneQuiet: false,
    warning: '',
    poster: '',
    startedAt: 0,
    beginsAt: 0,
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
    if (options.source === 'tab' && !options.backdrop && !composite && !options.zoom) {
      current.videoTrack = sourceTrack
      current.width = options.size.width
      current.height = options.size.height
    } else {
      const cropped = options.source === 'browser' && surface === 'window'
      // Chrome draws a captured tab afresh at the size asked for, so a tab keeps its size.
      const fixedSize = options.source === 'tab' ? options.size : null
      current.videoTrack = compose(current, sourceTrack, composite ? cameraTrack : null, {
        crop: cropped ? options.crop : null,
        backdrop: options.backdrop,
        cameraLayout: composite ? options.camera : null,
        frameRate: options.frameRate,
        zoom: options.zoom,
        size: fixedSize,
      })
      const firstFrame = await current.firstFrame
      if (session !== current) throw new Error(CANCELLED)
      if (cropped && !isExpectedWindow(firstFrame, options.windowAspect)) throw new Error(WRONG_WINDOW_HELP)
      let size = fixedSize
      if (!size) {
        if (cropped) {
          size = firstFrame ? capToScreen(options.size, firstFrame, options.crop) : options.size
        } else {
          const trackSettings = sourceTrack.getSettings()
          const frame = firstFrame ?? { width: trackSettings.width || 1920, height: trackSettings.height || 1080 }
          size = fitSize(frame.width, frame.height, options.maxWidth, options.maxHeight)
        }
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
  const stamp = Date.now()
  const onWriteError = () => fail(current, new Error('it could not be written to disk. Check how much space is free.'))
  current.sink = await openSink(`take-${stamp}.${fileExtension(current.mimeType)}`, current.mimeType, onWriteError)
  if (current.separateCameraTrack) {
    current.cameraSink = await openSink(`take-${stamp}-camera.${fileExtension(current.cameraMimeType)}`, current.cameraMimeType, onWriteError)
  }
  if (session !== current) {
    current.sink.discard().catch(() => {})
    if (current.cameraSink) current.cameraSink.discard().catch(() => {})
    throw new Error(CANCELLED)
  }
  arm(current)
  return {
    surface,
    width: current.width,
    height: current.height,
    beginsAt: current.beginsAt,
    hasMicrophone: Boolean(current.microphoneStream),
    hasCaptureAudio: current.hasCaptureAudio,
  }
}

// Read what can be known about a saved file by playing it: how long it is, its size on
// screen and a still from near the start.
function inspectFile(file) {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    const url = URL.createObjectURL(file)
    const found = { durationMilliseconds: 0, width: 0, height: 0, poster: '' }
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
      resolve(found)
    }
    const timer = setTimeout(done, INSPECT_WAIT)
    const still = async () => {
      found.poster = await posterFrom(video, video.videoWidth, video.videoHeight).catch(() => '')
      done()
    }
    const measured = () => {
      found.durationMilliseconds = Math.round(video.duration * 1000)
      video.onseeked = still
      video.currentTime = Math.min(1.5, video.duration / 2)
    }
    video.muted = true
    video.preload = 'auto'
    video.onerror = done
    video.onloadedmetadata = () => {
      found.width = video.videoWidth
      found.height = video.videoHeight
      if (Number.isFinite(video.duration)) {
        measured()
        return
      }
      // A file that was never closed has no length written in it. Seeking far past the end
      // makes the player work it out.
      video.ondurationchange = () => {
        if (!Number.isFinite(video.duration)) return
        video.ondurationchange = null
        measured()
      }
      video.currentTime = Number.MAX_SAFE_INTEGER
    }
    video.src = url
  })
}

// Save a take that was written to disk but never reached the Downloads folder.
async function recover(take) {
  let file = null
  try {
    file = await takeFile(take.name)
  } catch (error) {
    return { missing: true }
  }
  if (file.size === 0) return { missing: true }
  const extension = take.name.endsWith('.webm') ? 'webm' : 'mp4'
  const found = await inspectFile(file)
  const stamp = recordingStamp(take.startedAt)
  const message = {
    url: URL.createObjectURL(file),
    fileName: `recording-${stamp}-recovered.${extension}`,
    poster: found.poster,
    details: {
      durationMilliseconds: found.durationMilliseconds,
      sizeBytes: file.size,
      width: found.width,
      height: found.height,
      mimeType: extension === 'mp4' ? 'video/mp4' : 'video/webm',
    },
  }
  if (take.cameraName) {
    const cameraFile = await takeFile(take.cameraName).catch(() => null)
    if (cameraFile && cameraFile.size > 0) {
      const camera = await inspectFile(cameraFile)
      message.camera = {
        url: URL.createObjectURL(cameraFile),
        fileName: `recording-${stamp}-recovered-camera.${take.cameraName.endsWith('.webm') ? 'webm' : 'mp4'}`,
        sizeBytes: cameraFile.size,
        width: camera.width,
        height: camera.height,
      }
    }
  }
  return message
}

function toWorker(message) {
  if (session && session.worker) session.worker.postMessage(message)
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return false
  if (message.type === 'start') {
    start(message).then(
      (result) => sendResponse({ ok: true, ...result }),
      (error) => {
        if (error.message !== CANCELLED) releaseSession(true)
        sendResponse({ error: error.message })
      }
    )
    return true
  }
  if (message.type === 'restart') {
    restart().then(sendResponse, () => sendResponse({ ok: false }))
    return true
  }
  if (message.type === 'recover') {
    recover(message.take).then(sendResponse, (error) => sendResponse({ error: error.message }))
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
  if (message.type === 'mute') sendResponse(setMuted(message.muted))
  if (message.type === 'busy') sendResponse({ busy: Boolean(session) })
  if (message.type === 'crop') {
    toWorker({ type: 'crop', crop: message.crop })
    sendResponse({ ok: true })
  }
  if (message.type === 'camera-layout') {
    toWorker({ type: 'camera-layout', cameraLayout: message.cameraLayout })
    sendResponse({ ok: true })
  }
  if (message.type === 'focus') {
    toWorker({ type: 'focus', x: message.x, y: message.y })
    sendResponse({ ok: true })
  }
  if (message.type === 'activity') {
    toWorker({ type: 'activity' })
    sendResponse({ ok: true })
  }
  return false
})
