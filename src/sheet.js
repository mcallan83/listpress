import typography from '@tailwindcss/typography'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { transform as transformJavaScript } from 'esbuild'
import { transform as transformCss } from 'lightningcss'
import { gfmTaskListItemFromMarkdown } from 'mdast-util-gfm-task-list-item'
import { gfmTaskListItem } from 'micromark-extension-gfm-task-list-item'
import rehypeStringify from 'rehype-stringify'
import remarkFrontmatter from 'remark-frontmatter'
import remarkParse from 'remark-parse'
import remarkRehype, { defaultHandlers } from 'remark-rehype'
import { compile } from 'tailwindcss'
import { unified } from 'unified'
import { parse as parseYaml } from 'yaml'
import { defaultPaper, getPaperSize } from './paper.js'
import { embedIcons, printIcon } from './icons.js'
import { bindSheet, paginateSheet } from './paged.js'

const sansSerif = 'system-ui, sans-serif'
const serif = 'serif'
const themes = new Map([
  ['theme1', { body: sansSerif }],
  ['theme2', { body: serif }],
  ['theme3', { body: sansSerif, headings: serif }],
  ['theme4', { body: serif, headings: sansSerif }],
])
const defaultMargins = ['0.5in', '0.5in', '0.5in', '0.5in']
const dateFormat = new Intl.DateTimeFormat('en-US', {
  month: '2-digit',
  day: '2-digit',
  year: 'numeric',
})

function getMargins(value) {
  const lengths = typeof value === 'string' ? value.trim().split(/\s+/) : [value]
  if (
    lengths.length > 4 ||
    !lengths.every(
      length =>
        length === 0 ||
        (typeof length === 'string' && /^(?:0|(?:\d+(?:\.\d+)?|\.\d+)(?:in|cm|mm))$/.test(length)),
    )
  ) {
    throw new Error(
      'Frontmatter margins must be one to four nonnegative lengths in in, cm, or mm. Zero can be unitless.',
    )
  }
  const [top, right = top, bottom = top, left = right] = lengths.map(String)
  return [top, right, bottom, left]
}

function taskLists() {
  const data = this.data()
  ;(data.micromarkExtensions ??= []).push(gfmTaskListItem())
  ;(data.fromMarkdownExtensions ??= []).push(gfmTaskListItemFromMarkdown())
}

function readFrontmatter() {
  return (root, file) => {
    const [frontmatter] = root.children
    if (frontmatter?.type !== 'yaml') return

    let settings
    try {
      settings = parseYaml(frontmatter.value) ?? {}
    } catch (error) {
      throw new Error(`Invalid YAML frontmatter: ${error.message}`, { cause: error })
    }
    if (typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('YAML frontmatter must be a mapping.')
    }
    if (Object.hasOwn(settings, 'columns')) {
      const { columns } = settings
      if (!Number.isInteger(columns) || columns < 1 || columns > 3) {
        throw new Error('Frontmatter columns must be an integer from 1 to 3.')
      }
      file.data.columns = columns
    }
    if (Object.hasOwn(settings, 'paper')) {
      file.data.paper = getPaperSize(settings.paper, 'Frontmatter paper')
    }
    if (Object.hasOwn(settings, 'margins')) {
      file.data.margins = getMargins(settings.margins)
    }
    if (Object.hasOwn(settings, 'duplex')) {
      if (typeof settings.duplex !== 'boolean') {
        throw new Error('Frontmatter duplex must be true or false.')
      }
      file.data.duplex = settings.duplex
    }
    if (Object.hasOwn(settings, 'theme')) {
      if (!themes.has(settings.theme)) {
        throw new Error(`Frontmatter theme must be one of ${[...themes.keys()].join(', ')}.`)
      }
      file.data.theme = settings.theme
    }
    root.children.shift()
  }
}

function renderListItem(state, node, parent) {
  const item = defaultHandlers.listItem(state, node, parent)
  if (typeof node.checked !== 'boolean') return item

  const firstElement = item.children.find(child => child.type === 'element')
  const row = firstElement.tagName === 'p' ? firstElement.children : item.children
  const checkbox = row[0]
  delete checkbox.properties.disabled

  // Tight lists flatten the first paragraph. A newline after <br> still belongs to it.
  const nextBlock =
    row === item.children
      ? row.findIndex(
          (child, index) =>
            child.type === 'text' &&
            child.value === '\n' &&
            !child.position &&
            row[index - 1]?.tagName !== 'br',
        )
      : -1
  const inline = row.splice(0, nextBlock === -1 ? row.length : nextBlock)
  row.unshift({
    type: 'element',
    tagName: 'label',
    properties: { className: ['task-label'] },
    children: [checkbox, { type: 'element', tagName: 'span', properties: {}, children: inline.slice(1) }],
  })
  return item
}

function plainText(node) {
  if (node.type === 'text') return node.value
  if (node.tagName === 'img') return node.properties.alt ?? ''
  if (node.tagName === 'br') return ' '
  return (node.children ?? []).map(plainText).join('')
}

function keepTaskGroupStartsTogether() {
  return root => {
    const input = root.children.filter(node => node.type !== 'text' || node.value.trim())
    const blocks = []
    for (let index = 0; index < input.length; index++) {
      const block = input[index]
      if (!/^h[2-6]$/.test(block.tagName)) {
        blocks.push(block)
        continue
      }
      let listIndex = index + 1
      while (input[listIndex]?.tagName === 'p') listIndex++
      const list = input[listIndex]
      if (!['ul', 'ol'].includes(list?.tagName)) {
        blocks.push(block)
        continue
      }

      const items = list.children.filter(child => child.tagName === 'li')
      const tasks = items.filter(item => item.properties.className?.includes('task-list-item'))
      if (!tasks.length) {
        blocks.push(block)
        continue
      }

      const start = input.slice(index, listIndex)
      const firstItemsCount = tasks.length > 5 ? items.indexOf(tasks[2]) + 1 : items.length
      const lead = {
        type: 'element',
        tagName: 'div',
        properties: { className: ['task-group-start'] },
        children: [...start, { ...list, children: items.slice(0, firstItemsCount) }],
      }
      const remainingItems = items.slice(firstItemsCount)
      blocks.push(lead)
      if (remainingItems.length) {
        const properties = {
          ...list.properties,
          className: [...(list.properties.className ?? []), 'task-group-continuation'],
        }
        if (list.tagName === 'ol') properties.start = (properties.start ?? 1) + firstItemsCount
        blocks.push({ ...list, properties, children: remainingItems })
      }
      index = listIndex
    }
    root.children = blocks
  }
}

function smartQuotes() {
  function visit(node) {
    if (node.type !== 'paragraph' && node.type !== 'heading') {
      for (const child of node.children ?? []) visit(child)
      return
    }

    const fragments = []
    function collect(inline) {
      if (inline.type === 'text') fragments.push({ node: inline, value: inline.value })
      else if (inline.children) inline.children.forEach(collect)
      else fragments.push({ value: inline.type === 'break' ? ' ' : '\ufffc' })
    }
    node.children.forEach(collect)

    const text = fragments.map(fragment => fragment.value).join('')
    if (!/["']/.test(text)) return
    let offset = 0
    for (const { node: textNode, value } of fragments) {
      if (textNode) {
        textNode.value = value.replace(/["']/g, (quote, index) => {
          const position = offset + index
          const previous = text[position - 1] ?? ' '
          const next = text[position + 1] ?? ' '
          const opens =
            (/[\s([{—–“‘]/u.test(previous) && /\S/u.test(next)) ||
            (quote === "'" && previous === '"' && /[^\s"]/u.test(next))
          if (quote === '"') return opens ? '“' : '”'
          if (/^\d{2}s\b/u.test(text.slice(position + 1, position + 5))) return '’'
          return opens ? '‘' : '’'
        })
      }
      offset += value.length
    }
  }

  return visit
}

function prepareMainHeading() {
  return (root, file) => {
    const heading = root.children.find(node => node.tagName === 'h1')
    file.data.mainHeading = heading ? plainText(heading).replace(/\s+/g, ' ').trim() : ''

    const [first, second] = root.children.filter(node => node.type === 'element')
    if (first?.tagName === 'h1' && second?.tagName === 'p') {
      second.properties.className = ['lead']
    }
  }
}

function markLayoutBreaks() {
  return root => {
    for (const [index, node] of root.children.entries()) {
      const isPlainParagraph =
        node.type === 'paragraph' && node.children.length === 1 && node.children[0].type === 'text'
      const marker =
        node.type === 'html'
          ? /^<!--[ \t]*:::(column|page)-break:::[ \t]*-->$/.exec(node.value.trim())
          : isPlainParagraph && /^:::(column|page)-break:::$/.exec(node.children[0].value.trim())
      if (!marker) continue
      root.children[index] = {
        type: 'paragraph',
        children: [],
        data: { hName: 'div', hProperties: { dataLayoutMarker: marker[1] } },
      }
    }
  }
}

function applyLayoutBreaks() {
  return root => {
    const blocks = []
    let pending
    for (const node of root.children) {
      const marker = node.properties?.dataLayoutMarker
      if (marker) {
        if (pending !== 'page') pending = marker
        continue
      }
      if (pending && node.type === 'element' && blocks.length) {
        node.properties.dataLayoutBreak = pending
      }
      pending = undefined
      blocks.push(node)
    }
    root.children = blocks
  }
}

const imageTypes = new Map([
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
])

function embedImages() {
  return async (root, file) => {
    const base = pathToFileURL(file.path ?? process.cwd() + '/')
    const images = new Map()

    async function embed(src) {
      const url = new URL(src.startsWith('//') ? 'https:' + src : src, base)
      const extensionType = imageTypes.get(extname(url.pathname).toLowerCase())
      let type = extensionType
      let bytes

      if (url.protocol === 'file:') {
        if (!type) throw new Error('Unsupported image file type.')
        bytes = await readFile(url)
      } else if (['http:', 'https:'].includes(url.protocol)) {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
        if (!response.ok) throw new Error(`HTTP ${response.status}.`)
        const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
        if (/^image\/[a-z0-9.+-]+$/.test(contentType ?? '')) type = contentType
        if (!type) throw new Error('Unsupported image content type.')
        bytes = Buffer.from(await response.arrayBuffer())
      } else {
        throw new Error(`Unsupported image URL scheme ${url.protocol}`)
      }
      return `data:${type};base64,${bytes.toString('base64')}${url.hash}`
    }

    function visit(node) {
      const src = node.tagName === 'img' && node.properties.src
      if (src && !/^data:/i.test(src)) {
        if (!images.has(src)) images.set(src, [])
        images.get(src).push(node)
      }
      for (const child of node.children ?? []) visit(child)
    }

    visit(root)
    const entries = [...images]
    for (let index = 0; index < entries.length; index += 8) {
      const results = await Promise.allSettled(
        entries.slice(index, index + 8).map(async ([src, nodes]) => {
          try {
            const encoded = await embed(src)
            for (const node of nodes) node.properties.src = encoded
          } catch (error) {
            throw new Error(`Could not embed image "${src}": ${error.message}`, { cause: error })
          }
        }),
      )
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    }
  }
}

function stripListWhitespace() {
  function visit(node) {
    if (node.tagName === 'ul' || node.tagName === 'ol') {
      node.children = node.children.filter(child => child.type !== 'text' || child.value.trim())
    }
    for (const child of node.children ?? []) visit(child)
  }
  return visit
}

const markdownProcessor = unified()
  .use(remarkParse)
  .use(remarkFrontmatter)
  .use(readFrontmatter)
  .use(taskLists)
  .use(smartQuotes)
  .use(markLayoutBreaks)
  .use(remarkRehype, { handlers: { listItem: renderListItem } })
  .use(embedIcons)
  .use(prepareMainHeading)
  .use(embedImages)
  .use(keepTaskGroupStartsTogether)
  .use(applyLayoutBreaks)
  .use(stripListWhitespace)
  .use(rehypeStringify, {
    collapseEmptyAttributes: true,
    omitOptionalTags: true,
    preferUnquoted: true,
    quoteSmart: true,
  })

const typographyStyles = compile(
  '@plugin "@tailwindcss/typography"; @layer typography { @tailwind utilities; }',
  { loadModule: async (_id, base) => ({ module: typography, base }) },
).then(({ build }) => build(['prose', 'prose-sm', 'prose-neutral']).replace(/^\/\*![\s\S]*?\*\//, ''))

async function readPreviewScript() {
  const packageEntry = import.meta.resolve('pagedjs')
  const bundle = await readFile(new URL('../dist/paged.min.js', packageEntry), 'utf8')
  const preview = await transformJavaScript(
    `${bundle}\n;(${paginateSheet.toString()})(${bindSheet.toString()});`,
    {
      legalComments: 'none',
      minify: true,
      target: 'es2022',
    },
  )
  const script = preview.code.trim()
  return { script, hash: createHash('sha256').update(script).digest('base64') }
}

let previewBundle

function minifyCss(filename, css) {
  return transformCss({ filename, code: Buffer.from(css), minify: true }).code.toString()
}

// Keep the last layout so watch rebuilds can reuse CSS without retaining every margin combination.
let cachedSheetStyles

function getSheetStyles(styles, columns, theme, paper, margins) {
  const marginCss = margins.join(' ')
  const key = `${columns}:${theme}:${paper.pageSize}:${marginCss}`
  if (cachedSheetStyles?.key === key) return cachedSheetStyles.css

  const { body: fontFamily, headings: headingFont } = themes.get(theme)
  const { width: pageWidth, height: pageHeight } = paper
  const [top, , bottom] = margins
  const css = minifyCss(
    'sheet.css',
    `
${styles}

  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: ${fontFamily};
  }
  #sheet-icons { position: absolute; }
  .sheet-icon { vertical-align: -0.125em; }
  .prose {
    max-width: none;
    column-count: ${columns};
    column-fill: auto;
    column-gap: 0.3in;
    overflow-wrap: anywhere;
    font-size: 0.75rem;
    line-height: 1.45;
  }
  ${columns > 1 ? '[data-layout-break="column"] { break-before: column; }' : ''}
  .prose > [data-layout-break] { margin-block-start: 0; }
  h1, h2, h3, h4, h5, h6 {
    ${headingFont ? `font-family: ${headingFont};` : ''}
    break-inside: avoid;
    break-after: avoid;
  }
  h1,
  .prose > h1:first-child + p {
    column-span: all;
  }
  .prose > h1:first-child:has(+ p.lead) {
    margin-block-end: 0.35em;
  }
  .prose > h1:first-child + p.lead {
    margin-block-end: 0.22in;
  }
  :is(.prose, .task-group-start) > p:not(.lead) {
    color: #4a4a4a;
    font-size: 0.9em;
    font-style: italic;
    font-weight: 600;
    line-height: 1.5;
    margin-block-end: 0.75em;
  }
  .prose .task-group-start > p {
    background: #eef2f6;
    border-radius: 3px;
    font-weight: 500;
    padding: 0.45em 0.65em;
    print-color-adjust: exact;
  }
  .prose > h1 + *,
  .prose > h1 + :is(ul, ol) > li:first-child,
  .prose > h1:first-child + p + *,
  .prose > h1:first-child + p + :is(ul, ol) > li:first-child {
    margin-block-start: 0;
  }
  .task-group-start > :first-child {
    margin-block-start: 0;
  }
  .prose > :not(h1, h1:first-child + p):has(+ .task-group-start) {
    margin-block-end: 1.65em;
  }
  .task-group-start:has(+ .task-group-continuation) > :last-child,
  .task-group-start:has(+ .task-group-continuation) > :last-child > li:last-child {
    margin-block-end: 0;
  }
  .prose > .task-group-continuation { margin-block-start: 0; }
  li:not(:has(ul, ol)) { break-inside: avoid; }
  .prose :is(ul, ol):has(> .task-list-item) > li:nth-last-child(-n+2):not(:first-child) {
    break-before: avoid;
  }
  :is(.prose, .task-group-start) > :is(ul, ol):is(:has(> li.task-list-item), .task-group-continuation) {
    padding-inline-start: 0;
  }
  :is(.prose, .task-group-start) > :is(ul, ol):is(:has(> li.task-list-item), .task-group-continuation) > li:not(.task-list-item) {
    margin-inline-start: 1.5714286em;
  }
  .prose li.task-list-item { list-style: none; padding-inline-start: 0; }
  .task-label {
    display: grid;
    grid-template-columns: 1em minmax(0, 1fr);
    align-items: start;
    gap: 0.55em;
    cursor: pointer;
  }
  .task-label > input {
    accent-color: #444;
    width: 1em;
    height: 1em;
    margin: 0.34em 0 0;
    font: inherit;
    cursor: inherit;
  }
  .task-label > input:checked + span { text-decoration: line-through; }
  .task-label > input:focus-visible {
    outline: 2px solid currentColor;
    outline-offset: 2px;
  }
  pre { white-space: pre-wrap; }
  img { max-width: 100%; height: auto; }
  #sheet-pages:not(.ready) { visibility: hidden; }

  @media screen {
    body { background: #eee; padding: 1rem; }
    .sheet-actions {
      position: fixed;
      inset-inline-end: 1rem;
      inset-block-end: 1rem;
      z-index: 1;
    }
    #sheet-print {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 2.5rem;
      height: 2.5rem;
      padding: 0;
      border: 1px solid #bbb;
      border-radius: 0.3rem;
      background: #fff;
      box-shadow: 0 1px 4px #0002;
      color: #222;
      font: inherit;
      cursor: pointer;
    }
    #sheet-print:disabled {
      opacity: 0.5;
      cursor: default;
    }
    #sheet-source {
      max-width: ${pageWidth};
      margin-inline: auto;
      padding: ${marginCss};
      background: white;
    }
    #sheet-source > .prose {
      height: calc(${pageHeight} - ${top === '0' ? '0in' : top} - ${bottom === '0' ? '0in' : bottom});
      overflow-x: auto;
    }
    #sheet-pages .pagedjs_page {
      background: white;
      margin: 0 auto 1rem;
      box-shadow: 0 1px 6px #0002;
    }
  }
  @media screen and (max-width: 600px) {
    #sheet-source { padding: 1rem; }
    #sheet-source > .prose {
      height: auto;
      overflow: visible;
    }
  }
  @media print {
    .sheet-actions, #sheet-pages:not(.ready) { display: none; }
  }
`,
  )
  cachedSheetStyles = { key, css }
  return css
}

export async function renderSheet(markdown, { filename, inputPath }) {
  const [content, styles, { script: previewScript, hash: previewScriptHash }] = await Promise.all([
    markdownProcessor.process({ value: markdown, path: inputPath }),
    typographyStyles,
    (previewBundle ??= readPreviewScript().catch(error => {
      previewBundle = undefined
      throw error
    })),
  ])
  const columns = content.data.columns ?? 3
  const theme = content.data.theme ?? 'theme1'
  const { body: fontFamily } = themes.get(theme)
  const compiledDate = dateFormat.format(new Date())
  const title = filename.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const footerTitle = content.data.mainHeading.replace(
    /[<"\\]/g,
    character => '\\' + character.codePointAt(0).toString(16) + ' ',
  )
  const paper = content.data.paper ?? getPaperSize(defaultPaper, 'Frontmatter paper')
  const margins = content.data.margins ?? defaultMargins
  const [top, right, bottom, left] = margins
  const marginCss = margins.join(' ')

  const pageStyles = minifyCss(
    'page.css',
    `
  @page {
    size: ${paper.pageSize};
    margin: ${marginCss};
    @bottom-left {
      content: "${footerTitle}";
      padding-bottom: 0.16in;
      font: 8pt ${fontFamily};
      color: #555;
      overflow-wrap: anywhere;
    }
    @bottom-right {
      content: counter(page) " of " counter(pages);
      padding-bottom: 0.16in;
      font: 8pt ${fontFamily};
      color: #555;
    }
  }
  ${content.data.duplex ? `@page :left { margin: ${top} ${left} ${bottom} ${right}; }` : ''}
  @page :first {
    @top-right {
      content: "Updated ${compiledDate}" var(--sheet-printed-date, "");
      padding-top: 0.16in;
      font: 8pt ${fontFamily};
      color: #555;
    }
    @bottom-left { content: none; }
  }
  .task-group-start, .prose p { break-inside: avoid; }
  [data-layout-break="page"]${columns === 1 ? ', [data-layout-break="column"]' : ''} { break-before: page; }
`,
  ).replaceAll('<', '\\3c ')
  const sheetStyles = getSheetStyles(styles, columns, theme, paper, margins)

  return [
    '<!doctype html><html lang=en><head>',
    '<meta charset=utf-8>',
    '<meta name=viewport content="width=device-width,initial-scale=1">',
    `<meta http-equiv=Content-Security-Policy content="script-src 'sha256-${previewScriptHash}'; img-src data:; object-src 'none'">`,
    `<title>${title}</title><style id=sheet-page-style>${pageStyles}</style><style>${sheetStyles}</style>`,
    '</head><body>',
    content.data.iconSprite,
    `<div class=sheet-actions><button id=sheet-print type=button aria-label=Print disabled>${printIcon}</button></div>`,
    '<main id=sheet-source><article class="prose prose-sm prose-neutral">',
    String(content),
    '</article></main><div id=sheet-pages role=region aria-label="Paginated checklist"></div>',
    `<script>${previewScript}</script></body></html>\n`,
  ].join('')
}
