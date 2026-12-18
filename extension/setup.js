const allow = document.getElementById('allow')
const result = document.getElementById('result')

async function requestAccess() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true })
    stream.getTracks().forEach((track) => track.stop())
    result.textContent = 'All set. You can close this tab.'
    allow.hidden = true
  } catch (error) {
    result.textContent =
      'Access was not allowed. Click the camera icon at the right of the address bar, choose "Always allow", then press the button again.'
  }
}

allow.addEventListener('click', requestAccess)
