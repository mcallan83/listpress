import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vite-plus/test'
import { renderSheet } from '../src/sheet.js'

const render = (markdown, options) => renderSheet(markdown, { filename: 'Checklist', ...options })
const frontmatter = (settings, content = '# Title') => `---\n${settings}\n---\n${content}`

test('renders an offline document with escaped metadata and a matching script hash', async () => {
  const html = await render('# A & B < C\n\nA "short" intro.', { filename: '<A&B>' })
  assert.match(html, /<title>&lt;A&amp;B&gt;<\/title>/)
  assert.match(html, /<p class=lead>A “short” intro\./)
  assert.match(html, /@page\{size:letter;margin:\.5in/)
  assert.match(html, /column-count:3/)
  assert.match(html, /img-src data:; object-src 'none'/)
  const [, script] = html.match(/<script>([\s\S]+)<\/script>/)
  const hash = createHash('sha256').update(script).digest('base64')
  assert.ok(html.includes(`script-src 'sha256-${hash}'`))
  assert.doesNotMatch(await render(''), /<h1/)
})

test('applies frontmatter layout settings and expands margin shorthand', async () => {
  for (const [margins, expected] of [
    ['0', '0'],
    ['1in', '1in'],
    ['1in 2cm', '1in 2cm'],
    ['1in 2cm 3mm', '1in 2cm 3mm'],
    ['1in 2cm 3mm 4mm', '1in 2cm 3mm 4mm'],
  ]) {
    const html = await render(
      frontmatter(`columns: 1\npaper: A4\nmargins: ${margins}\ntheme: theme3\nduplex: true`),
    )
    assert.ok(html.includes(`@page{size:A4;margin:${expected};`))
    assert.match(html, /column-count:1/)
    assert.match(html, /@page:left/)
    assert.match(html, /font-family:serif/)
    assert.match(html, /data-layout-break=column[^}]*break-before:page/)
  }
  const html = await render(frontmatter('columns: 2\ntheme: theme4\nduplex: false\nmargins: 1in 2cm 3mm 4mm'))
  assert.match(html, /column-count:2/)
  assert.match(await render(frontmatter('theme: theme2')), /font-family:serif/)
  assert.doesNotMatch(html, /@page:left/)
  assert.match(html, /data-layout-break=column[^}]*break-before:column/)
  assert.match(
    await render(frontmatter('duplex: true\nmargins: 1in 2cm 3mm 4mm')),
    /@page:left\{margin:1in 4mm 3mm 2cm/,
  )
  assert.match(await render(frontmatter('# empty')), /size:letter/)
})

test('rejects invalid frontmatter', async () => {
  for (const [settings, message] of [
    ['columns: [', /Invalid YAML frontmatter/],
    ['- columns', /must be a mapping/],
    ['columns: "2"', /integer from 1 to 3/],
    ['columns: 0', /integer from 1 to 3/],
    ['columns: 4', /integer from 1 to 3/],
    ['paper: legal', /letter, a4/],
    ['paper: 2', /letter, a4/],
    ['margins: 0 0 0 0 0', /one to four/],
    ['margins: -1in', /nonnegative lengths/],
    ['margins: 1px', /in, cm, or mm/],
    ['duplex: "false"', /true or false/],
    ['theme: theme5', /theme1, theme2, theme3, theme4/],
  ]) {
    await assert.rejects(render(frontmatter(settings)), message, settings)
  }
})

test('renders tight, loose, nested and ordered tasks with clickable labels', async () => {
  const html = await render(
    [
      '- [x] Tight **task**',
      '  - [ ] Nested',
      '- Plain',
      '',
      '## Loose',
      '',
      '- [ ] First',
      '',
      '  Detail',
      '',
      '- [x] Second',
      '',
      '## Ordered',
      '',
      'Instructions',
      '',
      ...Array.from({ length: 6 }, (_, i) => `${i + 4}. [ ] Item ${i}`),
    ].join('\n'),
  )
  const source = html.split('<main id=sheet-source>')[1].split('</main>')[0]
  assert.equal((source.match(/class=task-label/g) ?? []).length, 10)
  assert.match(source, /<input [^>]*checked[^>]*><span> Tight <strong>task/)
  assert.doesNotMatch(source, /<input[^>]*disabled/)
  assert.match(source, /<\/label>\s*<ul[^>]*><li[^>]*><label[^>]*>.*Nested/)
  assert.match(source, /<p><label[^>]*>.*First[^\n]*\s*<p>Detail/)
  assert.match(source, /<div class=task-group-start><h2>Ordered<\/h2><p>Instructions<ol start=4/)
  assert.match(source, /<ol start=7 class="[^"]*task-group-continuation/)
})

test('handles typography and standalone layout markers', async () => {
  const html = await render(
    [
      ':::page-break:::',
      '',
      '# "Title" ![Alt](data:image/png;base64,AA)  ',
      'continued',
      '',
      `"A **word**" and '90s isn't \`"code"\`.`,
      '',
      '## Ordinary',
      '',
      '- Plain',
      '',
      ':::column-break:::',
      '',
      '<!-- :::page-break::: -->',
      '',
      ':::column-break:::',
      '',
      '## New page',
      '',
      '<!-- :::column-break::: -->',
      '',
      'Next column',
      '',
      ':::page-break:::',
    ].join('\n'),
  )
  const source = html.split('<main id=sheet-source>')[1].split('</main>')[0]
  assert.match(source, /“A <strong>word<\/strong>” and ’90s isn’t <code>"code"<\/code>/)
  assert.match(source, /<h2 data-layout-break=page>New page/)
  assert.match(source, /<p data-layout-break=column>Next column/)
  assert.doesNotMatch(source, /data-layout-marker|:::|task-group-start/)
})

test('embeds local and remote images and deduplicates icon requests', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'listpress-assets-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'figure.SVG'), '<svg/>')
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    assert.ok(
      [
        'https://example.test/picture',
        'https://example.test/known.png',
        'https://api.iconify.design/mdi/star.svg?height=unset',
      ].includes(String(url)),
    )
    return new Response('<svg/>', {
      headers: {
        'content-type': String(url).endsWith('.png')
          ? 'application/octet-stream'
          : 'image/svg+xml; charset=utf-8',
      },
    })
  })
  onTestFinished(() => fetch.mockRestore())
  const html = await render(
    [
      '![Local](figure.SVG#fragment) ![Repeat](figure.SVG#fragment)',
      '![Remote](//example.test/picture) ![Known](https://example.test/known.png)',
      '{{icon:mdi:star}} {{icon:mdi:star}} {{icon:printer}} `{{icon:skip}}`',
    ].join('\n\n'),
    { inputPath: join(dir, 'input.md') },
  )
  assert.equal(fetch.mock.calls.length, 3)
  assert.equal((html.match(/data:image\/svg\+xml;base64,PHN2Zy8\+#fragment/g) ?? []).length, 2)
  assert.match(html, /data:image\/png;base64,PHN2Zy8\+/)
  assert.equal((html.match(/id="sheet-icon-mdi:star"/g) ?? []).length, 1)
  assert.equal((html.match(/href=#sheet-icon-mdi:star/g) ?? []).length, 2)
  assert.match(html, /<code>\{\{icon:skip\}\}<\/code>/)
})

test('retries a failed icon request when a render shares the cache', async ({ onTestFinished }) => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }))
  onTestFinished(() => fetch.mockRestore())
  const settings = { iconCache: new Map() }
  const markdown = '# Packing {{icon:tent}}'

  await assert.rejects(render(markdown, settings), /"lucide:tent": HTTP 503/)
  assert.match(await render(markdown, settings), /href=#sheet-icon-lucide:tent/)
  assert.equal(fetch.mock.calls.length, 2)
})

test('reports invalid assets with the original reference', async ({ onTestFinished }) => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (String(url).includes('missing')) return new Response('', { status: 404 })
    return new Response('wrong type', { headers: { 'content-type': 'text/plain' } })
  })
  onTestFinished(() => fetch.mockRestore())
  for (const [input, message] of [
    ['![Asset](image.txt)', /"image.txt": Unsupported image file type/],
    ['![Asset](missing.png)', /"missing.png": ENOENT/],
    ['![Asset](ftp://example.test/image.png)', /Unsupported image URL scheme ftp:/],
    ['![Asset](https://example.test/missing.png)', /HTTP 404/],
    ['![Asset](https://example.test/unknown)', /Unsupported image content type/],
    ['{{icon:Invalid}}', /Invalid icon "Invalid"/],
    ['{{icon:missing}}', /"lucide:missing": HTTP 404/],
    ['{{icon:wrong}}', /"lucide:wrong": Expected an SVG image/],
  ]) {
    await assert.rejects(render(input), message, input)
  }
})
