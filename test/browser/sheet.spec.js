import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'
import { afterAll, beforeAll, expect, test } from 'vite-plus/test'

const cli = fileURLToPath(new URL('../../bin/listpress.js', import.meta.url))

let browser

beforeAll(async () => {
  browser = await chromium.launch()
}, 30_000)

afterAll(async () => {
  await browser?.close()
})

const sheetTest = test.extend({
  // Vitest reads fixture dependencies from the destructured parameter.
  // oxlint-disable-next-line no-empty-pattern
  context: async ({}, use) => {
    const context = await browser.newContext()
    context.setDefaultTimeout(5_000)
    try {
      await use(context)
    } finally {
      await context.close()
    }
  },
  page: async ({ context }, use) => {
    await use(await context.newPage())
  },
  request: async ({ context }, use) => {
    await use(context.request)
  },
  // oxlint-disable-next-line no-empty-pattern
  build: async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'listpress-browser-'))
    const input = join(dir, 'packing.md')
    const output = join(dir, 'packing.html')
    const processes = []
    try {
      await use(async (markdown, { watch = false, pdf = false, outputName, preload } = {}) => {
        await writeFile(input, markdown)
        // Exit normally on teardown so V8 can write coverage for the watch server.
        const shutdown = 'data:text/javascript,process.once("SIGTERM",()=>process.exit(0))'
        const nodeArgs = watch && process.env.NODE_V8_COVERAGE ? ['--import', shutdown] : []
        if (preload) {
          const script = `(${preload.toString()})();`
          nodeArgs.push('--import', `data:text/javascript,${encodeURIComponent(script)}`)
        }
        const args = [...nodeArgs, cli, input]
        if (watch) args.push('--watch')
        if (pdf) args.push('--pdf')
        if (outputName) args.push('--output', join(dir, outputName))
        const child = spawn(process.execPath, args)
        const closed = new Promise(resolve => child.once('close', resolve))
        processes.push({ child, closed })
        let stderr = ''
        child.stderr.setEncoding('utf8').on('data', chunk => {
          stderr += chunk
        })
        if (!watch) {
          const [code] = await once(child, 'close')
          expect(code, stderr).toBe(0)
          const builtFile = outputName ? join(dir, outputName) : pdf ? join(dir, 'packing.pdf') : output
          return { url: pathToFileURL(builtFile).href, output: builtFile }
        }

        const lines = createInterface({ input: child.stdout })
        for await (const line of lines) {
          const match = /^Live preview at (http:\/\/\S+)$/.exec(line)
          if (match) return { url: match[1], input, output, stderr: () => stderr }
        }
        throw new Error(`Watch server exited before announcing a URL. ${stderr}`)
      })
    } finally {
      for (const { child, closed } of processes) {
        child.kill()
        await closed
      }
      await rm(dir, { recursive: true, force: true })
    }
  },
})

sheetTest('exports a two-page PDF directly from Markdown', async ({ build }) => {
  const { output } = await build(
    '# Packing\n\n- [ ] Passport\n\n:::page-break:::\n\n## Page two\n\n- [x] Tickets\n',
    {
      pdf: true,
    },
  )
  const pdf = await readFile(output, 'latin1')
  expect(pdf).toMatch(/^%PDF-/)
  expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2)
})

sheetTest('exports the camping example to a custom PDF path', async ({ build }) => {
  const markdown = await readFile(new URL('../../examples/camping.md', import.meta.url), 'utf8')
  const { output } = await build(markdown, {
    pdf: true,
    outputName: 'custom checklist.pdf',
    preload: () => {
      globalThis.fetch = async () => new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })
    },
  })
  const pdf = await readFile(output, 'latin1')
  expect(pdf).toMatch(/^%PDF-/)
  expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2)
})

sheetTest(
  'opens a self-contained sheet offline, paginates and prints checked tasks',
  async ({ page, context, build }) => {
    const { url } = await build(
      [
        '---',
        'columns: 2',
        'paper: A4',
        'margins: 10mm 15mm',
        '---',
        '# Packing {{icon:printer}}',
        '',
        '## Essentials',
        '',
        '- [ ] Passport',
        '- [x] Tickets',
        '',
        '<!-- :::column-break::: -->',
        '',
        '## Column two',
        '',
        '- [ ] Jacket',
        '',
        ':::page-break:::',
        '',
        '## Page two',
        '',
        '- [ ] Shoes',
      ].join('\n'),
    )
    const pageErrors = []
    page.on('pageerror', error => pageErrors.push(error.message))
    await context.setOffline(true)
    await page.addInitScript(() => {
      window.printCalls = 0
      window.print = () => {
        window.printCalls++
        window.dispatchEvent(new Event('beforeprint'))
      }
    })
    await page.clock.setFixedTime(new Date(2025, 0, 15, 12))
    await page.goto(url)
    const preview = page.locator('#sheet-pages')
    const pages = preview.locator('.pagedjs_page')
    await expect.poll(() => pages.count()).toBe(2)
    await expect.poll(() => pages.nth(0).getByRole('heading', { name: 'Column two' }).isVisible()).toBe(true)
    await expect.poll(() => pages.nth(1).getByRole('heading', { name: 'Page two' }).isVisible()).toBe(true)
    const upperRight = pages.locator('.pagedjs_margin-top-right .pagedjs_margin-content')
    expect(await upperRight.nth(0).evaluate(element => getComputedStyle(element, '::after').content)).toBe(
      '"Printed 01/15/2025"',
    )
    expect(await upperRight.nth(1).evaluate(element => getComputedStyle(element, '::after').content)).toBe(
      '"Packing"',
    )
    const lowerLeft = pages.nth(1).locator('.pagedjs_margin-bottom-left .pagedjs_margin-content')
    expect(await lowerLeft.evaluate(element => getComputedStyle(element, '::after').content)).toBe('none')
    const footer = pages.nth(1).locator('.pagedjs_margin-bottom-right .pagedjs_margin-content')
    expect(await footer.evaluate(element => getComputedStyle(element, '::after').content)).toContain(
      'counter(page) " of " counter(pages)',
    )
    const paper = await pages.nth(0).boundingBox()
    expect(paper.width).toBeCloseTo((210 / 25.4) * 96, 0)
    expect(paper.height).toBeCloseTo((297 / 25.4) * 96, 0)
    const first = await preview.getByRole('checkbox', { name: 'Passport' }).boundingBox()
    const second = await preview.getByRole('checkbox', { name: 'Jacket' }).boundingBox()
    expect(second.x).toBeGreaterThan(first.x + 100)
    await expect.poll(() => page.locator('#sheet-source').isHidden()).toBe(true)
    await expect
      .poll(() => preview.locator('svg.sheet-icon use').getAttribute('href'))
      .toBe('#sheet-icon-lucide:printer')

    await expect.poll(() => preview.getByRole('checkbox', { name: 'Tickets' }).isChecked()).toBe(true)
    await preview.getByText('Passport', { exact: true }).click()
    await expect.poll(() => preview.getByRole('checkbox', { name: 'Passport' }).isChecked()).toBe(true)
    await expect.poll(() => page.locator('#sheet-source input').first().isChecked()).toBe(true)
    const checkedLabel = preview.getByText('Passport', { exact: true })
    await expect
      .poll(() => checkedLabel.evaluate(element => getComputedStyle(element).textDecorationLine))
      .toBe('line-through')

    const print = page.getByRole('button', { name: 'Print' })
    await page.clock.setFixedTime(new Date(2025, 0, 16, 12))
    await print.click()
    expect(await page.evaluate(() => window.printCalls)).toBe(1)
    expect(await upperRight.nth(0).evaluate(element => getComputedStyle(element, '::after').content)).toBe(
      '"Printed 01/16/2025"',
    )
    await page.emulateMedia({ media: 'print' })
    await expect.poll(() => print.isHidden()).toBe(true)
    await expect.poll(() => preview.getByRole('checkbox', { name: 'Passport' }).isChecked()).toBe(true)
    const pdf = await page.pdf({ preferCSSPageSize: true })
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pageErrors).toEqual([])
  },
)

sheetTest(
  'renders a downloaded icon from the embedded sprite while offline',
  async ({ page, context, build }) => {
    const { url } = await build('# Packing\n\n- [ ] {{icon:mdi:star}} Passport', {
      preload: () => {
        globalThis.fetch = async url => {
          if (url !== 'https://api.iconify.design/mdi/star.svg?height=unset') {
            throw new Error(`Unexpected fetch: ${url}`)
          }
          const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="#ff00ff"/></svg>'
          return new Response(svg, { headers: { 'content-type': 'image/svg+xml' } })
        }
      },
    })
    await context.setOffline(true)
    await page.goto(url)
    const icon = page.locator('#sheet-pages.ready .task-label svg.sheet-icon')
    await expect.poll(() => icon.isVisible()).toBe(true)
    await expect.poll(() => icon.locator('use').getAttribute('href')).toBe('#sheet-icon-mdi:star')

    // Sample the center pixel to avoid antialiasing at the screenshot edges.
    const screenshot = await icon.screenshot()
    const pixel = await page.evaluate(async png => {
      const image = new Image()
      image.src = `data:image/png;base64,${png}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const drawing = canvas.getContext('2d')
      drawing.drawImage(image, 0, 0)
      const x = Math.floor(canvas.width / 2)
      const y = Math.floor(canvas.height / 2)
      return [...drawing.getImageData(x, y, 1, 1).data]
    }, screenshot.toString('base64'))
    expect(pixel).toEqual([255, 0, 255, 255])
  },
)

for (const columns of [1, 2]) {
  sheetTest(
    `moves an explicit column break past the last column with ${columns} column(s)`,
    async ({ page, build }) => {
      const { url } = await build(
        [
          '---',
          `columns: ${columns}`,
          'duplex: true',
          'margins: 0.5in 0.75in 0.5in 0.25in',
          '---',
          '## First column',
          '',
          '- [ ] First task',
          '',
          ...(columns === 2
            ? [':::column-break:::', '', '## Second column', '', '- [ ] Second task', '']
            : []),
          '<!-- :::column-break::: -->',
          '',
          '## Next page',
          '',
          '- [ ] Next task',
          '',
          ':::page-break:::',
          '',
          '## Final page',
          '',
          '- [ ] Final task',
        ].join('\n'),
      )
      await page.goto(url)
      const pages = page.locator('#sheet-pages.ready .pagedjs_page')
      await expect.poll(() => pages.count()).toBe(3)
      const firstHeading = pages.nth(0).getByRole('heading', {
        name: columns === 1 ? 'First column' : 'Second column',
      })
      await expect.poll(() => firstHeading.isVisible()).toBe(true)
      await expect.poll(() => pages.nth(1).getByRole('heading', { name: 'Next page' }).isVisible()).toBe(true)
      await expect
        .poll(() => pages.nth(2).getByRole('heading', { name: 'Final page' }).isVisible())
        .toBe(true)

      const leftMargins = await pages.evaluateAll(elements =>
        elements.map(
          element =>
            element.querySelector('.pagedjs_area').getBoundingClientRect().left -
            element.getBoundingClientRect().left,
        ),
      )
      expect(leftMargins.map(Math.round)).toEqual([24, 72, 24])
    },
  )
}

sheetTest(
  'keeps both sides of a Markdown hard break in the clickable task label',
  async ({ page, build }) => {
    const { url } = await build(
      [
        '## Packing',
        '',
        '- [ ] Pack the passport  ',
        '  Check its expiration date',
        '  - [ ] Pack a spare copy',
        '- [ ] Pack tickets\\',
        '  Confirm the date',
      ].join('\n'),
    )
    await page.goto(url)
    const preview = page.locator('#sheet-pages.ready')
    for (const [name, secondLine] of [
      ['Pack the passport Check its expiration date', 'Check its expiration date'],
      ['Pack tickets Confirm the date', 'Confirm the date'],
    ]) {
      const task = preview.getByRole('checkbox', { name })
      await expect.poll(() => task.isChecked()).toBe(false)
      const label = preview.locator('.task-label').filter({ has: page.getByRole('checkbox', { name }) })
      await expect.poll(() => label.locator('span br').count()).toBe(1)
      const box = await task.boundingBox()
      const text = await label.locator('span').boundingBox()
      expect(box.y + box.height / 2).toBeCloseTo(text.y + text.height / 2, 1)
      await label.locator('span').click()
      await expect.poll(() => task.isChecked()).toBe(true)
      await expect.poll(() => label.locator('span').textContent()).toContain(secondLine)
    }
    await expect
      .poll(() => preview.getByRole('checkbox', { name: 'Pack a spare copy' }).isChecked())
      .toBe(false)
  },
)

sheetTest('keeps a sheet usable when pagination fails', async ({ page, build }) => {
  const { url } = await build('# Fallback\n\n- [ ] Still available')
  await page.addInitScript(() => {
    Object.defineProperty(window, 'PagedModule', {
      get: () => ({
        Previewer: class {
          async preview() {
            document.head
              .append(
                Object.assign(document.createElement('style'), {
                  textContent: 'body { color: red; }',
                }),
              )
              .setAttribute('data-pagedjs-inserted-styles', '')
            return { total: 0 }
          }
        },
      }),
      set() {},
    })
  })
  await page.goto(url)
  await expect.poll(() => page.getByRole('button', { name: 'Print' }).isEnabled()).toBe(true)
  await expect.poll(() => page.locator('#sheet-pages').count()).toBe(0)
  await expect.poll(() => page.locator('style[data-pagedjs-inserted-styles]').count()).toBe(0)
  await expect.poll(() => page.locator('#sheet-page-style').count()).toBe(1)
  const task = page.getByRole('checkbox', { name: 'Still available' })
  await task.check()
  await expect.poll(() => task.isChecked()).toBe(true)
})

sheetTest('reuses downloaded icons and retries rate-limited icons in watch mode', async ({ build }) => {
  const { input, output } = await build('# Original {{icon:tent}}', {
    watch: true,
    preload: () => {
      const requested = new Set()
      globalThis.fetch = async url => {
        const seen = requested.has(url)
        requested.add(url)
        const rateLimited = url.includes('/shirt.svg') ? !seen : seen
        if (rateLimited) return new Response(null, { status: 429 })
        return new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', {
          headers: { 'content-type': 'image/svg+xml' },
        })
      }
    },
  })

  await writeFile(input, '# Updated {{icon:tent}}')
  await expect.poll(() => readFile(output, 'utf8')).toContain('<h1>Updated')

  await writeFile(input, '# Rate limited {{icon:tent}} {{icon:shirt}}')
  await expect.poll(() => readFile(output, 'utf8')).toContain('<h1>Rate limited')
  const rateLimitedHtml = await readFile(output, 'utf8')
  expect(rateLimitedHtml).toContain('id="sheet-icon-lucide:tent"')
  expect(rateLimitedHtml).not.toContain('sheet-icon-lucide:shirt')

  await writeFile(input, '# Recovered {{icon:shirt}}')
  await expect.poll(() => readFile(output, 'utf8')).toContain('<h1>Recovered')
  const html = await readFile(output, 'utf8')
  expect(html).toContain('id="sheet-icon-lucide:shirt"')
  expect(html).not.toContain('id="sheet-icon-lucide:tent"')
})

sheetTest(
  'updates the watch preview in place and recovers after an invalid edit',
  async ({ page, request, build }) => {
    const { url, input, output, stderr } = await build('# Original\n\n- [ ] Old task', { watch: true })
    const pageErrors = []
    const warnings = []
    page.on('pageerror', error => pageErrors.push(error.message))
    page.on('console', message => {
      if (message.type() === 'warning') warnings.push(message.text())
    })
    await page.goto(url)
    const preview = page.locator('#sheet-pages.ready')
    await expect.poll(() => preview.getByRole('heading', { name: 'Original' }).isVisible()).toBe(true)
    await page.evaluate(() => {
      window.previewSession = 'original'
    })
    expect((await request.get(new URL('/unknown', url).href)).status()).toBe(404)
    expect((await request.get(url, { headers: { Host: 'localhost' } })).status()).toBe(403)
    expect((await request.get(new URL('/sheet', url).href)).headers()['cache-control']).toBe('no-store')

    await writeFile(input, '---\ncolumns: 0\n---\n# Invalid')
    await expect.poll(stderr).toContain('Frontmatter columns')
    await expect.poll(() => preview.getByRole('heading', { name: 'Original' }).isVisible()).toBe(true)
    expect(await readFile(output, 'utf8')).toContain('<h1>Original</h1>')

    // Simulate an iframe response without the pagination script.
    await page.route(
      new URL('/sheet', url).href,
      route =>
        route.fulfill({
          contentType: 'text/html',
          body: '<h1>Incomplete response</h1>',
        }),
      { times: 1 },
    )
    await writeFile(input, '# Interrupted update')
    await expect.poll(() => warnings.join(' ')).toContain('Could not update the live preview')
    await expect.poll(() => preview.getByRole('heading', { name: 'Original' }).isVisible()).toBe(true)

    await writeFile(input, '# Updated\n\n- [x] New task')
    await expect.poll(() => preview.getByRole('heading', { name: 'Updated' }).isVisible()).toBe(true)
    await expect.poll(() => preview.getByRole('heading', { name: 'Original' }).count()).toBe(0)
    expect(await page.evaluate(() => window.previewSession)).toBe('original')
    const task = preview.getByRole('checkbox', { name: 'New task' })
    await expect.poll(() => task.isChecked()).toBe(true)
    await task.uncheck()
    await expect.poll(() => page.locator('#sheet-source input').isChecked()).toBe(false)
    await expect.poll(() => page.locator('iframe').count()).toBe(0)
    expect(await readFile(output, 'utf8')).toContain('<h1>Updated</h1>')
    expect(pageErrors).toEqual([])
  },
)

sheetTest(
  'skips an outdated watch preview when a newer revision arrives during loading',
  async ({ page, request, build }) => {
    const { url, input } = await build('# Original', { watch: true })
    const sheetUrl = new URL('/sheet', url).href
    await page.addInitScript(() => {
      window.previewRevisions = []
      const NativeEventSource = window.EventSource
      window.EventSource = class extends NativeEventSource {
        constructor(...args) {
          super(...args)
          this.addEventListener('message', event => window.previewRevisions.push(event.data))
        }
      }
    })
    await page.goto(url)
    const preview = page.locator('#sheet-pages.ready')
    await expect.poll(() => preview.getByRole('heading', { name: 'Original' }).isVisible()).toBe(true)
    await page.evaluate(() => {
      window.previewHeadings = []
      new MutationObserver(() => {
        const heading = document.querySelector('#sheet-pages.ready h1')
        if (heading) window.previewHeadings.push(heading.textContent)
      }).observe(document.body, { childList: true })
    })

    // Hold the intermediate iframe response until the browser receives the latest revision.
    let captureRoute
    const intercepted = new Promise(resolve => {
      captureRoute = resolve
    })
    await page.route(
      sheetUrl,
      route => {
        captureRoute(route)
      },
      { times: 1 },
    )
    await writeFile(input, '# Intermediate')
    const route = await intercepted
    const intermediate = await request.get(sheetUrl)
    expect(await intermediate.text()).toContain('<h1>Intermediate</h1>')
    await writeFile(input, '# Latest')
    await page.waitForFunction(() => window.previewRevisions.includes('3'))
    await route.fulfill({ response: intermediate })

    await expect.poll(() => preview.getByRole('heading', { name: 'Latest' }).isVisible()).toBe(true)
    expect(await page.evaluate(() => window.previewHeadings)).not.toContain('Intermediate')
    await expect.poll(() => page.locator('iframe').count()).toBe(0)
  },
)

const multilineTask = 'Review every item in the checklist before packing the bag. '.repeat(10).trim()

for (const { columns, startColumn, boundary } of [
  { columns: 1, startColumn: 1, boundary: 'single-column page' },
  { columns: 2, startColumn: 1, boundary: 'column' },
  { columns: 2, startColumn: 2, boundary: 'two-column page' },
]) {
  const first = { page: 1, column: startColumn }
  const next = startColumn === columns ? { page: 2, column: 1 } : { page: 1, column: 2 }

  for (const { name, earlier, group, together, continuation, sameList, multiline } of [
    {
      name: 'a long group heading, instructions and the first three tasks',
      earlier: 38,
      group: ['## Group', '', 'Read these instructions first.', '', ...taskRows('Group', 50)],
      together: ['Group', 'Read these instructions first.', 'Group 1', 'Group 2', 'Group 3'],
      continuation: 'Group 50',
    },
    {
      name: 'a short group heading and all its tasks',
      earlier: 41,
      group: ['## Group', '', ...taskRows('Group', 4)],
      together: ['Group', 'Group 1', 'Group 2', 'Group 3', 'Group 4'],
    },
    {
      // Both of the last two rows avoid a break before them, keeping a run of three.
      name: 'the final three tasks in a list',
      earlier: 42,
      group: taskRows('Ending task', 3),
      together: ['Ending task 1', 'Ending task 2', 'Ending task 3'],
      sameList: true,
    },
    {
      name: 'a multiline task',
      earlier: 42,
      group: [`- [ ] ${multilineTask}`, ...taskRows('Following task', 4)],
      together: [multilineTask],
      sameList: true,
      multiline: true,
    },
  ]) {
    sheetTest(`keeps ${name} together at a ${boundary} boundary`, async ({ page, build }) => {
      const { url } = await build(
        [
          '---',
          `columns: ${columns}`,
          '---',
          ...(startColumn === 2 ? ['First column', '', ':::column-break:::', ''] : []),
          '## Earlier tasks',
          '',
          ...taskRows('Earlier', earlier),
          ...(sameList ? [] : ['']),
          ...group,
        ].join('\n'),
      )
      await page.goto(url)
      const preview = page.locator('#sheet-pages')
      await expect.poll(() => preview.getAttribute('class')).toBe('ready')
      const placements = await preview.evaluate((root, columns) => {
        return [...root.querySelectorAll('h2, .task-group-start > p, .task-label')].map(element => {
          const sheet = element.closest('.pagedjs_page')
          const article = element.closest('article')
          const box = (element.querySelector('input') ?? element).getBoundingClientRect()
          const style = getComputedStyle(article)
          const gap = parseFloat(style.columnGap)
          const width = (article.getBoundingClientRect().width + gap) / columns
          const column = 1 + Math.floor((box.left - article.getBoundingClientRect().left + 1) / width)
          const text = element.innerText.trim().replace(/\s+/g, ' ')
          return [text, { page: Number(sheet.dataset.pageNumber), column }]
        })
      }, columns)
      const locations = new Map(placements)
      expect(locations.size).toBe(placements.length)
      expect(placements.map(([text]) => text).filter(text => text.startsWith('Earlier '))).toEqual([
        'Earlier tasks',
        ...Array.from({ length: earlier }, (_, index) => `Earlier ${index + 1}`),
      ])
      expect(locations.get(`Earlier ${earlier}`)).toEqual(first)
      for (const text of together) {
        expect(locations.get(text), text).toEqual(next)
      }
      if (continuation) {
        expect(locations.get(continuation)).not.toEqual(next)
        expect(placements.filter(([text]) => /^Group \d+$/.test(text)).map(([text]) => text)).toEqual(
          Array.from({ length: 50 }, (_, index) => `Group ${index + 1}`),
        )
      }
      if (multiline) {
        const taskText = preview.getByText(multilineTask, { exact: true })
        const lines = await taskText.evaluate(span => {
          const range = document.createRange()
          range.selectNodeContents(span)
          return [...range.getClientRects()].map(({ top, left }) => ({ top, left }))
        })
        expect(lines.length).toBeGreaterThanOrEqual(4)
        expect(lines.map(line => line.left)).toEqual(Array(lines.length).fill(lines[0].left))
        for (let index = 1; index < lines.length; index++) {
          expect(lines[index].top - lines[index - 1].top).toBeGreaterThan(0)
          expect(lines[index].top - lines[index - 1].top).toBeLessThan(30)
        }
      }
    })
  }
}

function taskRows(name, count) {
  return Array.from({ length: count }, (_, index) => `- [ ] ${name} ${index + 1}`)
}
