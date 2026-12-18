// The Notion connector. It reads pages from the user's Notion workspace with their own
// integration secret, and turns a page into notes: [{ title, lines: [{ kind, text, depth }] }].
// Every heading starts a new section. A line that starts with "Do:" is a cue for something to
// click rather than something to say.

const NOTION_API = 'https://api.notion.com/v1'
const NOTION_VERSION = '2022-06-28'
const MAX_BLOCK_REQUESTS = 60
const MAX_BLOCK_DEPTH = 3
const BLOCK_BATCH = 3
const DO_PREFIX = /^\s*do:\s*/i
const HEADINGS = ['heading_1', 'heading_2', 'heading_3']
const WRAPPERS = ['column_list', 'column', 'synced_block', 'table']
const LINE_KINDS = {
  paragraph: 'text',
  bulleted_list_item: 'bullet',
  numbered_list_item: 'number',
  toggle: 'bullet',
  to_do: 'todo',
  quote: 'quote',
  callout: 'callout',
  code: 'code',
  equation: 'code',
  table_row: 'text',
}

class NotionError extends Error {
  constructor(message, status) {
    super(message)
    this.status = status
  }
}

async function notionRequest(token, path, body) {
  let response = null
  try {
    response = await fetch(`${NOTION_API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_VERSION,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (error) {
    throw new NotionError('Notion could not be reached. Check your connection and try again.', 0)
  }
  const result = await response.json().catch(() => ({}))
  if (response.ok) return result
  if (response.status === 401) throw new NotionError('Notion did not accept that secret. Copy it again from your integration.', 401)
  if (response.status === 403 || response.status === 404) {
    throw new NotionError('Notion cannot see that page. On the page, open ••• → Connections and add your integration.', response.status)
  }
  if (response.status === 429) throw new NotionError('Notion is busy. Try again in a moment.', 429)
  throw new NotionError(result.message || `Notion returned ${response.status}.`, response.status)
}

function plainText(richText) {
  return Array.isArray(richText) ? richText.map((part) => part.plain_text ?? '').join('') : ''
}

function pageSummary(page) {
  const titleProperty = Object.values(page.properties ?? {}).find((property) => property.type === 'title')
  return {
    id: page.id.replace(/-/g, ''),
    title: plainText(titleProperty ? titleProperty.title : []).trim() || 'Untitled',
    url: page.url ?? '',
    icon: page.icon && page.icon.type === 'emoji' ? page.icon.emoji : '',
    editedAt: page.last_edited_time ?? '',
  }
}

// A page link, a page ID with dashes or a bare 32-character ID.
function pageIdFrom(value) {
  const text = String(value).trim()
  const peek = text.match(/[?&]p=([0-9a-f]{32})/i)
  if (peek) return peek[1].toLowerCase()
  const path = text.split(/[?#]/)[0].replace(/\/+$/, '')
  const tail = path.slice(path.lastIndexOf('/') + 1).replace(/-/g, '')
  const match = tail.match(/[0-9a-f]{32}$/i)
  return match ? match[0].toLowerCase() : ''
}

async function notionWorkspace(token) {
  const me = await notionRequest(token, '/users/me')
  return (me.bot && me.bot.workspace_name) || me.name || 'Notion'
}

async function notionSearch(token, query) {
  const result = await notionRequest(token, '/search', {
    query,
    filter: { property: 'object', value: 'page' },
    sort: { direction: 'descending', timestamp: 'last_edited_time' },
    page_size: 25,
  })
  return result.results.filter((page) => page.object === 'page' && !page.archived && !page.in_trash).map(pageSummary)
}

async function notionPage(token, pageId) {
  return pageSummary(await notionRequest(token, `/pages/${pageId}`))
}

async function notionBlocks(token, blockId, budget = { requests: MAX_BLOCK_REQUESTS }, depth = 0) {
  const blocks = []
  let cursor = ''
  do {
    if (budget.requests <= 0) break
    budget.requests -= 1
    const start = cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''
    const result = await notionRequest(token, `/blocks/${blockId}/children?page_size=100${start}`)
    blocks.push(...result.results)
    cursor = result.has_more ? result.next_cursor : ''
  } while (cursor)
  if (depth >= MAX_BLOCK_DEPTH) return blocks
  const parents = blocks.filter((block) => block.has_children && block.type !== 'child_page' && block.type !== 'child_database')
  for (let position = 0; position < parents.length; position += BLOCK_BATCH) {
    await Promise.all(
      parents.slice(position, position + BLOCK_BATCH).map(async (block) => {
        if (budget.requests > 0) block.children = await notionBlocks(token, block.id, budget, depth + 1)
      })
    )
  }
  return blocks
}

function blockText(block) {
  const value = block[block.type]
  if (!value) return ''
  if (block.type === 'table_row') return (value.cells ?? []).map(plainText).filter(Boolean).join(' · ')
  if (block.type === 'equation') return value.expression ?? ''
  return plainText(value.rich_text).replace(/\s+/g, ' ').trim()
}

function lineFromBlock(block, depth) {
  const text = blockText(block)
  if (!text) return null
  if (HEADINGS.includes(block.type)) return { kind: 'heading', text, depth }
  const kind = LINE_KINDS[block.type]
  if (!kind) return null
  if (['text', 'bullet', 'number'].includes(kind) && DO_PREFIX.test(text)) return { kind: 'do', text: text.replace(DO_PREFIX, ''), depth }
  const line = { kind, text, depth }
  if (kind === 'todo') line.checked = Boolean(block.to_do && block.to_do.checked)
  return line
}

function notesFromBlocks(blocks, title) {
  const sections = []
  const lastSection = () => {
    if (sections.length === 0) sections.push({ title: title || 'Notes', lines: [] })
    return sections[sections.length - 1]
  }
  const walk = (list, depth) => {
    list.forEach((block) => {
      if (depth === 0 && HEADINGS.includes(block.type)) {
        const heading = blockText(block)
        if (heading) sections.push({ title: heading, lines: [] })
        if (block.children) walk(block.children, 0)
        return
      }
      const line = lineFromBlock(block, depth)
      if (line) lastSection().lines.push(line)
      if (block.children) walk(block.children, line && !WRAPPERS.includes(block.type) ? depth + 1 : depth)
    })
  }
  walk(blocks, 0)
  return sections
}

if (typeof module !== 'undefined') module.exports = { notesFromBlocks, pageSummary, pageIdFrom }
