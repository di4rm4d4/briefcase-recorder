// Writes a take to the extension's own file store while it is being recorded. Each piece
// goes straight to disk, so a long recording does not sit in memory and a crash leaves a
// file that can still be saved.

let handle = null
let size = 0
let tail = Promise.resolve()

async function run(data) {
  if (data.type === 'open') {
    const root = await navigator.storage.getDirectory()
    const file = await root.getFileHandle(data.name, { create: true })
    handle = await file.createSyncAccessHandle()
    handle.truncate(0)
    size = 0
  }
  if (data.type === 'write') {
    size += handle.write(new Uint8Array(await data.blob.arrayBuffer()), { at: size })
    handle.flush()
  }
  if (data.type === 'reset') {
    handle.truncate(0)
    handle.flush()
    size = 0
  }
  if (data.type === 'close' && handle) {
    handle.flush()
    handle.close()
    handle = null
  }
  return { size }
}

onmessage = ({ data }) => {
  tail = tail
    .then(() => run(data))
    .then(
      (result) => postMessage({ id: data.id, ...result }),
      (error) => postMessage({ id: data.id, error: (error && error.message) || String(error) })
    )
}
