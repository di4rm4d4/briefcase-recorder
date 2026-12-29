const EDITOR_NAME = 'Astra 6.3'

const COMMON_EDITS = [
  { id: 'pauses', label: 'Cut dead air and long pauses', instruction: 'Cut dead air and long pauses. Leave natural breathing room so the voice does not sound clipped.' },
  { id: 'fillers', label: 'Remove filler words and false starts', instruction: 'Remove filler words and false starts wherever the cut will not be noticeable.' },
  { id: 'retakes', label: 'Keep the best take of anything repeated', instruction: 'Where something is said or done twice, keep the best take and drop the others.' },
  { id: 'waiting', label: 'Speed up loading and typing', instruction: 'Speed up or cut waiting time such as loading screens and typing.' },
  { id: 'zooms', label: 'Zoom in on what is being shown', instruction: 'Zoom in on what is being clicked or talked about so the interface is readable on a phone.' },
  { id: 'captions', label: 'Add captions', instruction: 'Add burned-in captions that match the spoken words, in British spelling.' },
  { id: 'title', label: 'Add a title card', instruction: 'Open with a short title card.' },
  { id: 'endcard', label: 'Add an end card with the logo', instruction: 'Close with an end card carrying the Briefcase logo.' },
  { id: 'audio', label: 'Even out the voice and reduce noise', instruction: 'Even out the voice level and reduce background noise.' },
  { id: 'confidential', label: 'Blur anything confidential', instruction: 'Blur anything confidential on screen, such as client names, bank details and email addresses.' },
]

const DESTINATIONS = [
  { id: '', label: 'Not decided' },
  { id: 'linkedin', label: 'LinkedIn post' },
  { id: 'website', label: 'Website or help article' },
  { id: 'customer', label: 'Sent to a customer' },
  { id: 'sales', label: 'Sales follow-up' },
  { id: 'internal', label: 'Internal use' },
]

const SHAPES = [
  { id: 'source', label: "Keep the recording's shape" },
  { id: 'landscape', label: '16:9 landscape', size: '1920 × 1080' },
  { id: 'square', label: '1:1 square', size: '1080 × 1080' },
  { id: 'portrait', label: '4:5 portrait', size: '1080 × 1350' },
  { id: 'vertical', label: '9:16 vertical', size: '1080 × 1920' },
]

const LENGTHS = [
  { id: '', label: 'As long as it needs' },
  { id: '30', label: 'About 30 seconds' },
  { id: '60', label: 'About 60 seconds' },
  { id: '90', label: 'About 90 seconds' },
  { id: '180', label: 'About 3 minutes' },
]

const DEFAULT_BRIEF = {
  notes: '',
  title: '',
  edits: ['pauses', 'fillers'],
  destination: '',
  shape: 'source',
  length: '',
  includeTimeline: true,
  includeClicks: true,
  includeNotes: true,
  includeHouseStyle: true,
  inferred: [],
  applied: [],
}

const HOUSE_STYLE = [
  'Type: Manrope, weight 600, for titles and big figures. DM Sans for captions and body text. DM Mono, uppercase, for short labels only.',
  'Colour: Ink #14252D, Paper #F7F8FA and White carry the graphics. Teal #2E7480 is the single accent. Aqua #81CBC8 appears only on Ink. Coral #D98D79 is a tiny spark and never text.',
  'No gradients, glows or drop shadows on any graphic.',
  'Logo: use the master files from the Briefcase brand kit. Never redraw, retype, recolour or rotate it. On an end card, use the Aqua mark on Ink.',
  'Words on screen: British spelling, sentence case, no exclamation marks and no hype. Briefcase is one word with a capital B. Write "Briefcase Ledger" and "Briefcase Connect" in full on first mention.',
  'The product is the hero. Frame and zoom so the interface is readable, and put nothing decorative over it.',
  'Motion for video is not defined in the brand yet, so keep to plain cuts and simple zooms.',
  'Sound: no music under the voice. Aim for dialogue at about −17 LUFS, the level The Weekly Brief uses.',
]

const MAX_LISTED_CLICKS = 150
const MAX_LISTED_SHORTCUTS = 60

// What the presenter's own words ask for, matched to the choices on the edit brief.
const INTENT_EDITS = [
  ['pauses', /\b(dead air|silences?|pauses?|gaps|tighten(ed)?( it)?( up)?)\b/i],
  ['fillers', /\b(fillers?|filler words?|ums?|uhs?|erms?|false starts?)\b/i],
  ['retakes', /\b(retakes?|re-takes?|best takes?|second take|said (it|that) twice|repeated|fluffed)\b/i],
  ['waiting', /\b(speed (it |them |this )?up|fast[- ]forward|loading|spinners?|waiting|typing)\b/i],
  ['zooms', /\b(zoom(s|ed|ing)?|close[- ]ups?|punch(es)? in)\b/i],
  ['captions', /\b(captions?|captioned|subtitles?|subtitled)\b/i],
  ['title', /\b(title card|title slide|intro card|opening (card|title))\b/i],
  ['endcard', /\b(end ?card|end slide|outro|closing card|logo at the end|(end|finish|close) (on|with) the logo)\b/i],
  ['audio', /\b(noise|hiss|hum|echo|normali[sz]e|levels?|clean up the (audio|sound|voice))\b/i],
  ['confidential', /\b(blur(red|ring)?|redact(ed)?|mask(ed)?|confidential|sensitive|client names?|bank details|personal data)\b/i],
]
const INTENT_DESTINATIONS = [
  ['linkedin', /\blinked ?in\b/i],
  ['website', /\b(website|web ?page|help (article|centre|center)|landing page|homepage|blog)\b/i],
  ['customer', /\b(for|to|with) (a |the |our |my )?(customers?|clients?)\b/i],
  ['sales', /\b(sales|prospects?|follow[- ]up)\b/i],
  ['internal', /\b(internal(ly)?|for the team|team update|slack|stand-?up|all[- ]hands)\b/i],
]
const INTENT_SHAPES = [
  ['vertical', /(\b9 ?[:x] ?16\b|\b(vertical|reels?|shorts|tiktok|stories)\b)/i],
  ['portrait', /(\b4 ?[:x] ?5\b|\bportrait\b)/i],
  ['square', /(\b1 ?[:x] ?1\b|\bsquare\b)/i],
  ['landscape', /(\b16 ?[:x] ?9\b|\b(landscape|widescreen|youtube)\b)/i],
]
const INTENT_NEGATION = /\b(no|not|don'?t|do not|doesn'?t|without|never|skip|avoid|leave out)\s+(\w+\s+){0,3}$/i
const INTENT_DURATION = /(\d+(?:\.\d+)?)[\s-]?(seconds?|secs?|s|minutes?|mins?)\b/gi
const INTENT_MINUTE = /\b(a|one|under a|under one) minute\b/i

function mentions(text, pattern) {
  const flags = pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`
  for (const match of text.matchAll(new RegExp(pattern.source, flags))) {
    if (!INTENT_NEGATION.test(text.slice(Math.max(0, match.index - 32), match.index))) return true
  }
  return false
}

function firstMention(text, rules) {
  const found = rules.find(([, pattern]) => mentions(text, pattern))
  return found ? found[0] : ''
}

function mentionedLength(text) {
  let seconds = 0
  for (const match of text.matchAll(INTENT_DURATION)) {
    const amount = Number(match[1])
    const unit = match[2].toLowerCase()
    if (unit === 's' && match[0] !== `${match[1]}s`) continue
    seconds = unit.startsWith('m') ? amount * 60 : amount
    break
  }
  if (!seconds && INTENT_MINUTE.test(text)) seconds = 60
  if (!seconds) return ''
  if (seconds <= 40) return '30'
  if (seconds <= 75) return '60'
  if (seconds <= 120) return '90'
  if (seconds <= 300) return '180'
  return ''
}

function inferIntent(text) {
  const words = String(text || '')
  return {
    edits: INTENT_EDITS.filter(([, pattern]) => mentions(words, pattern)).map(([id]) => id),
    destination: firstMention(words, INTENT_DESTINATIONS),
    shape: firstMention(words, INTENT_SHAPES),
    length: mentionedLength(words),
  }
}

function intentKeys(found) {
  return [
    ...found.edits.map((id) => `edit:${id}`),
    ...['destination', 'shape', 'length'].filter((field) => found[field]).map((field) => `${field}:${found[field]}`),
  ]
}

// Tick the choices the words ask for. Each one is applied once, so a choice the
// presenter then changes by hand stays changed, and it is taken back if the words go.
function applyIntent(brief) {
  const keys = intentKeys(inferIntent(brief.notes))
  const seen = brief.inferred ?? []
  const next = { ...brief, edits: [...brief.edits], inferred: keys, applied: [...(brief.applied ?? [])] }
  keys.filter((key) => !seen.includes(key)).forEach((key) => {
    const [field, value] = key.split(':')
    if (field === 'edit') {
      if (next.edits.includes(value)) return
      next.edits.push(value)
    } else {
      if (next[field] === value) return
      next[field] = value
    }
    next.applied.push(key)
  })
  next.applied = next.applied.filter((key) => {
    if (keys.includes(key)) return true
    const [field, value] = key.split(':')
    if (field === 'edit') next.edits = next.edits.filter((id) => id !== value)
    else if (next[field] === value) next[field] = DEFAULT_BRIEF[field]
    return false
  })
  return next
}

function intentLabels(brief) {
  const found = inferIntent(brief.notes)
  const label = (options, id) => (id ? (options.find((option) => option.id === id) ?? { label: '' }).label : '')
  return [
    ...found.edits.map((id) => label(COMMON_EDITS, id)),
    label(DESTINATIONS, found.destination),
    label(SHAPES, found.shape),
    label(LENGTHS, found.length),
  ].filter(Boolean)
}

// Briefs saved before 1.3 called the notes "the demo script".
function normaliseBrief(stored) {
  const brief = { ...DEFAULT_BRIEF, ...stored }
  if (stored && stored.includeNotes === undefined && stored.includeScript !== undefined) brief.includeNotes = stored.includeScript
  delete brief.includeScript
  brief.edits = [...brief.edits]
  return brief
}

function formatClock(milliseconds) {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`
}

function formatSize(bytes) {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`
  if (bytes >= 100_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  return `${Math.round(bytes / 1000)} KB`
}

function formatRecordedAt(timestamp) {
  return new Date(timestamp).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function describeContainer(mimeType) {
  return mimeType.startsWith('video/mp4') ? 'MP4 with H.264 video and AAC audio' : 'WebM with VP9 video and Opus audio'
}

// Recordings made before 1.3 were a tab or a Chrome window, with a script instead of notes.
function recordingSurface(recording) {
  const source = recording.source ?? 'tab'
  if (source === 'camera') return 'camera'
  if (source === 'app' || source === 'screen') {
    const surface = recording.surface ?? source
    if (surface === 'monitor' || surface === 'screen') return 'screen'
    return surface === 'browser' ? 'tab' : 'app'
  }
  return source
}

function recordingNotes(recording) {
  if (recording.notes) return recording.notes
  if (!recording.script) return null
  return {
    title: 'Script',
    url: '',
    sections: recording.script.steps.map((step) => ({ title: step.title, lines: step.lines })),
  }
}

function hasCaptureSound(recording) {
  return Boolean(recording.hasCaptureAudio ?? recording.hasTabAudio)
}

function describePicture(recording) {
  const surface = recordingSurface(recording)
  const kinds = {
    camera: "The presenter's camera, full frame. There is no screen in the picture.",
    screen: 'The whole screen. The presenter moves between Chrome tabs and other apps in one take. Other windows, notifications, the menu bar and the Dock may be in the picture, so check for anything confidential.',
    app: 'One app window, recorded from outside the browser.',
    browser: 'A Chrome window, following the presenter from tab to tab. Only the page is in the picture, not the toolbar.',
    tab: 'One Chrome tab.',
  }
  const backdrop = recording.backdrop && recording.backdrop !== 'none' ? recording.backdrop : ''
  const parts = [kinds[surface]]
  if (backdrop) {
    parts.push(`It sits on a plain ${backdrop} background with rounded corners, a little in from every edge. Treat the inner picture as the content in any crop or zoom.`)
  }
  if (recording.zoom) {
    parts.push('The recorder already moves in on each click and eases back out, so the zooms are part of the picture. Do not add more on top of them unless the brief asks.')
  }
  if (recording.blurred) {
    parts.push('The presenter blurred parts of the page on purpose while recording. Leave them blurred, and check that nothing they cover shows through in any frame you keep.')
  }
  if (recording.controls) {
    parts.push("The recorder's own controls, a small dark bar in a bottom corner, are in the picture whenever the presenter brought them up: look around each pause, drawing and blur. Crop or cut round them where they distract.")
  }
  if (recording.recovered) {
    parts.push('This file was recovered after the recorder was interrupted, so it may end abruptly and the timings below may stop before the end.')
  }
  return parts.join(' ')
}

function describeSound(recording) {
  const surface = recordingSurface(recording)
  const shared = surface === 'tab' || surface === 'browser' ? "the tab's own sound" : "the computer's own sound"
  // The recorder listens to the microphone as it records. Nothing heard at all usually means the wrong one was chosen.
  const silent = recording.hasMicrophone && recording.microphoneHeard === false
    ? ' The recorder heard nothing from the microphone during the take, so check for a voice before doing anything that depends on one.'
    : ''
  if (recording.hasMicrophone && hasCaptureSound(recording)) {
    return `Voice from the microphone and ${shared}, mixed into one track. They cannot be separated.${silent}`
  }
  if (recording.hasMicrophone) return `Voice from the microphone only.${silent}`
  if (hasCaptureSound(recording)) return `${shared.charAt(0).toUpperCase()}${shared.slice(1)} only. There is no voice track.`
  return 'No sound was recorded.'
}

function cameraFilePath(recording) {
  const file = recording.camera ? recording.camera.file : null
  if (!file || file.failed) return ''
  return file.filePath || `${file.fileName} (in the Downloads folder)`
}

function describeCamera(recording) {
  const camera = recording.camera
  if (!camera) return 'No camera in the picture.'
  const placement = camera.placement ?? 'page'
  if (placement === 'only') return 'The camera is the whole picture.'
  const corner = (camera.corner ?? 'bottom-right').replace('-', ' ')
  if (placement === 'separate') {
    if (!cameraFilePath(recording)) return 'The camera was meant to be saved as its own file, but that file was not saved. There is no camera to add.'
    const file = camera.file
    return [
      `The presenter's camera is not in the picture. It was recorded on its own (see Files): ${file.width} × ${file.height}, no sound, in step with the recording from the first frame.`,
      `Lay it over the picture as a circle in the ${corner} corner unless the brief says otherwise.`,
      'You may move it, resize it or hide it wherever it would cover what is being shown.',
    ].join(' ')
  }
  const across = Math.round((camera.across ?? camera.diameter / recording.viewport.height) * 100)
  const inset = Math.round((camera.inset ?? camera.margin / recording.viewport.height) * 100)
  const moved = (recording.markers ?? []).some((marker) => marker.kind === 'camera')
  return [
    `The presenter's camera is part of the picture: a circle ${moved ? 'that starts in' : 'in'} the ${corner} corner, about ${across}% of the frame height across and ${inset}% in from the edges.`,
    moved ? 'The presenter moved it during the take. The timeline says when and to which corner.' : '',
    'It is baked into the recording, so it cannot be moved, resized or removed.',
    'In any crop or zoom, keep the whole circle in frame or leave it out completely. Never cut through it.',
  ].filter(Boolean).join(' ')
}

function recordingPath(recording) {
  return recording.filePath || `${recording.fileName} (in the Downloads folder)`
}

function editedFileName(recording) {
  return recording.fileName.replace(/\.[^.]+$/, '-edit-v1.mp4')
}

function timelineLines(recording) {
  let shortcuts = 0
  return recording.markers.flatMap((marker) => {
    const at = formatClock(marker.time)
    if (marker.kind === 'click') return []
    if (marker.kind === 'step' || marker.kind === 'section') return [`- ${at} Notes section ${marker.index + 1}: ${marker.title}`]
    if (marker.kind === 'tab') return [`- ${at} Switches to another tab: ${marker.address || 'a new tab'}`]
    if (marker.kind === 'away') return [`- ${at} Leaves Chrome for another app`]
    if (marker.kind === 'back') return [`- ${at} Back in Chrome on ${marker.address || 'a tab'}`]
    if (marker.kind === 'pause') return [`- ${at} The recording was paused and resumed here. Expect a jump in the picture and the sound.`]
    if (marker.kind === 'flag') return [`- ${at} The presenter marked this moment. Look closely either side of it: it usually means a mistake to cut or a point to keep.`]
    if (marker.kind === 'draw') return [`- ${at} Starts drawing on the page. Keep the drawing on screen long enough to be read.`]
    if (marker.kind === 'blur') return [`- ${at} Blurs part of the page from here on`]
    if (marker.kind === 'mute') return [`- ${at} Microphone muted by the presenter`]
    if (marker.kind === 'unmute') return [`- ${at} Microphone back on`]
    if (marker.kind === 'camera') return [`- ${at} Camera moved to the ${String(marker.corner).replace('-', ' ')} corner`]
    if (marker.kind === 'keys') {
      shortcuts += 1
      return shortcuts > MAX_LISTED_SHORTCUTS ? [] : [`- ${at} Presses ${marker.keys}`]
    }
    if (marker.kind !== 'page') return []
    const verb = marker.time === 0 ? 'Recording starts on' : 'Page changes to'
    return [`- ${at} ${verb} ${marker.address}`]
  })
}

function clickLines(recording) {
  const clicks = recording.markers.filter((marker) => marker.kind === 'click')
  const lines = clicks
    .slice(0, MAX_LISTED_CLICKS)
    .map((marker) => `- ${formatClock(marker.time)} at ${Math.round(marker.x * 100)}% across, ${Math.round(marker.y * 100)}% down`)
  if (clicks.length > MAX_LISTED_CLICKS) lines.push(`- and ${clicks.length - MAX_LISTED_CLICKS} more after this`)
  return lines
}

function clickNote(recording) {
  const where = recordingSurface(recording) === 'screen'
    ? 'Where the presenter clicked inside Chrome, measured across and down the whole screen. Clicks in other apps are not listed.'
    : `Where the presenter clicked, measured across and down the page${recording.zoom ? '' : ' as it appears in the picture'}.`
  if (recording.zoom) {
    return `${where} The picture is already zoomed in around each of these, so the positions are those on the full page, not in the zoomed frame. Use them to follow what is being shown.`
  }
  return `${where} Use them to choose what to zoom in on and when.`
}

function notesLines(notes) {
  return notes.sections.flatMap((section, position) => [
    `### ${position + 1}. ${section.title}`,
    ...section.lines.map((line) => `${'  '.repeat(line.depth ?? 0)}- ${line.kind === 'do' ? 'On screen: ' : ''}${line.text}`),
    '',
  ])
}

function outputLines(recording, brief) {
  const shape = SHAPES.find((candidate) => candidate.id === brief.shape) ?? SHAPES[0]
  const destination = DESTINATIONS.find((candidate) => candidate.id === brief.destination)
  const length = LENGTHS.find((candidate) => candidate.id === brief.length) ?? LENGTHS[0]
  const baked = recording.camera && ['page', 'composite'].includes(recording.camera.placement ?? 'page')
  const lines = []
  if (destination && destination.id) lines.push(`- Where it is going: ${destination.label}`)
  if (shape.id === 'source') {
    lines.push(`- Shape: keep the recording's own shape, ${recording.width} × ${recording.height}`)
  } else {
    lines.push(`- Shape: ${shape.label}, ${shape.size}. Reframe so the picture stays readable${baked ? ' and the camera circle stays whole' : ''}.`)
  }
  lines.push(`- Length: ${length.id ? length.label.toLowerCase() : 'as long as it needs, with nothing padded'}`)
  lines.push(`- File: MP4 with H.264 video and AAC audio, saved beside the recording as ${editedFileName(recording)}`)
  return lines
}

function buildHandoffPrompt(recording, brief) {
  const notes = brief.notes.trim()
  const title = brief.title.trim()
  const edits = COMMON_EDITS.filter((edit) => brief.edits.includes(edit.id))
  const presenterNotes = recordingNotes(recording)
  const timeline = brief.includeTimeline ? timelineLines(recording) : []
  const clicks = brief.includeClicks === false ? [] : clickLines(recording)
  const showNotes = (brief.includeNotes ?? brief.includeScript ?? true) && Boolean(presenterNotes)
  const cameraPath = recording.camera && recording.camera.placement === 'separate' ? cameraFilePath(recording) : ''
  const lines = [
    `# Edit handoff for ${EDITOR_NAME}`,
    '',
    'You are editing a recording for Briefcase, made with the Briefcase recorder. Work from the files below and follow the editing brief. Where the brief and the house style disagree, the brief wins.',
    '',
    '## Files',
    `- Recording: ${recordingPath(recording)}`,
    ...(cameraPath ? [`- Camera: ${cameraPath}`] : []),
    '',
    '## About the recording',
    ...(title ? [`- Working title: ${title}`] : []),
    `- Length ${formatClock(recording.durationMilliseconds)}, ${recording.width} × ${recording.height}, up to ${recording.frameRate ?? 30} frames a second, ${formatSize(recording.sizeBytes)}`,
    `- Format: ${describeContainer(recording.mimeType)}`,
    `- Recorded ${formatRecordedAt(recording.recordedAt)}`,
    `- Picture: ${describePicture(recording)}`,
    ...(recording.page && (recording.page.title || recording.page.address)
      ? [`- ${recordingSurface(recording) === 'screen' ? 'Starts in Chrome on' : 'Page'}: ${[recording.page.title, recording.page.address].filter(Boolean).join(', ')}`]
      : []),
    `- Sound: ${describeSound(recording)}`,
    `- Camera: ${describeCamera(recording)}`,
    '',
  ]
  if (timeline.length > 0) {
    lines.push('## Timeline', 'Times are measured from the start of the file.', ...timeline, '')
  }
  if (clicks.length > 0) {
    lines.push(
      '## Clicks',
      clickNote(recording),
      ...clicks,
      ''
    )
  }
  if (showNotes) {
    lines.push(
      "## Presenter's notes",
      `The presenter worked from these notes${presenterNotes.title ? ` ("${presenterNotes.title}")` : ''}. Use them to find retakes, to check captions and to name sections. The recording is the source of truth where they differ.`,
      '',
      ...notesLines(presenterNotes)
    )
  }
  lines.push('## Editing brief')
  if (notes) lines.push("In the presenter's own words:", '', ...notes.split(/\r?\n/).map((line) => `> ${line}`), '')
  if (edits.length > 0) {
    lines.push(notes ? 'Also do the following:' : 'Do the following:')
    edits.forEach((edit) => {
      const extra = edit.id === 'title' && title ? ` Use "${title}".` : ''
      lines.push(`- ${edit.instruction}${extra}`)
    })
    lines.push('')
  }
  if (!notes && edits.length === 0) lines.push('No brief was given. Ask what is wanted before editing.', '')
  lines.push('## Output', ...outputLines(recording, brief), '')
  if (brief.includeHouseStyle) lines.push('## Briefcase house style', ...HOUSE_STYLE.map((rule) => `- ${rule}`), '')
  lines.push(
    '## Working rules',
    '- Never overwrite or delete the recording.',
    '- Work only in the folder the recording is in, and use ffmpeg and ffprobe for the edit. If a tool you need is missing, stop and say which one. Do not install anything.',
    '- If part of the brief is unclear, or cannot be done with these files, ask before editing.',
    '- When finished, send back the path of the edited file, its length, a list of the cuts you made with their times in the recording, anything in the brief you did not do and why, and anything confidential you noticed on screen.'
  )
  return lines.join('\n')
}

if (typeof module !== 'undefined') {
  module.exports = {
    buildHandoffPrompt, formatClock, formatSize, formatRecordedAt, DEFAULT_BRIEF, COMMON_EDITS,
    inferIntent, applyIntent, intentLabels, normaliseBrief, recordingNotes,
  }
}
