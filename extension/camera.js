const video = document.getElementById('video')
const message = document.getElementById('message')
let stream = null

function videoConstraints(cameraId) {
  return {
    deviceId: cameraId ? { exact: cameraId } : undefined,
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30 },
  }
}

async function requestCamera(cameraId) {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: videoConstraints(cameraId) })
  } catch (error) {
    if (!cameraId || error.name !== 'OverconstrainedError') throw error
    return navigator.mediaDevices.getUserMedia({ video: videoConstraints('') })
  }
}

async function openCamera() {
  const { cameraId } = await chrome.storage.local.get({ cameraId: '' })
  if (stream) stream.getTracks().forEach((track) => track.stop())
  stream = null
  try {
    stream = await requestCamera(cameraId)
    video.srcObject = stream
    message.hidden = true
  } catch (error) {
    video.srcObject = null
    message.textContent = 'Camera blocked. Open the recorder popup to allow it.'
    message.hidden = false
  }
}

async function applyMirror() {
  const { mirror } = await chrome.storage.local.get({ mirror: true })
  video.classList.toggle('mirrored', mirror)
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  if (changes.cameraId) openCamera()
  if (changes.mirror) applyMirror()
})

applyMirror()
openCamera()
