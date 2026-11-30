import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { test, vi } from 'vite-plus/test'
import { writePdf } from '../src/pdf.js'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))
vi.mock('playwright', () => ({ chromium: { launch: vi.fn() } }))

test.for([0, 1])('handles Chromium installer exit code %i', async (exitCode, { onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'listpress-pdf-test-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const notice = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => {
    notice.mockRestore()
    spawn.mockReset()
    chromium.launch.mockReset()
  })

  const output = join(dir, 'sheet.pdf')
  const html = '<h1>Packing</h1>'
  const pdf = Buffer.from('%PDF-test')
  let temporaryInput
  const close = vi.fn()
  const page = {
    async goto(url) {
      temporaryInput = fileURLToPath(url)
      assert.equal(await readFile(temporaryInput, 'utf8'), html)
    },
    evaluate: vi.fn(),
    pdf: vi.fn().mockResolvedValue(pdf),
  }
  chromium.launch
    .mockRejectedValueOnce(new Error("Executable doesn't exist at /chromium"))
    .mockResolvedValueOnce({ newPage: async () => page, close })
  spawn.mockImplementation(() => {
    const installer = new EventEmitter()
    queueMicrotask(() => installer.emit('exit', exitCode, null))
    return installer
  })

  if (exitCode === 0) {
    await writePdf(output, html)
    assert.deepEqual(await readFile(output), pdf)
    assert.equal(chromium.launch.mock.calls.length, 2)
    assert.deepEqual(page.evaluate.mock.calls, [['window.sheetPagination']])
    assert.deepEqual(page.pdf.mock.calls, [[{ preferCSSPageSize: true, printBackground: true }]])
    assert.equal(close.mock.calls.length, 1)
    await assert.rejects(readFile(temporaryInput), { code: 'ENOENT' })
  } else {
    await assert.rejects(writePdf(output, html), /Chromium installation failed \(exit 1\)/)
    assert.equal(chromium.launch.mock.calls.length, 1)
    await assert.rejects(readFile(output), { code: 'ENOENT' })
  }
  assert.deepEqual(spawn.mock.calls, [
    [
      process.execPath,
      [
        fileURLToPath(new URL('cli.js', import.meta.resolve('playwright/package.json'))),
        'install',
        'chromium',
        '--only-shell',
      ],
      { stdio: 'inherit', windowsHide: true },
    ],
  ])
  assert.match(notice.mock.calls[0][0], /Downloading Playwright Chromium/)
})

test('closes Chromium and removes temporary HTML when PDF generation fails', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'listpress-pdf-test-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  onTestFinished(() => chromium.launch.mockReset())

  let temporaryInput
  const close = vi.fn()
  const page = {
    async goto(url) {
      temporaryInput = fileURLToPath(url)
    },
    evaluate: vi.fn(),
    pdf: vi.fn().mockRejectedValue(new Error('PDF generation failed')),
  }
  chromium.launch.mockResolvedValueOnce({ newPage: async () => page, close })

  const output = join(dir, 'sheet.pdf')
  await assert.rejects(writePdf(output, '<h1>Packing</h1>'), /PDF generation failed/)
  assert.equal(close.mock.calls.length, 1)
  await assert.rejects(readFile(temporaryInput), { code: 'ENOENT' })
  await assert.rejects(readFile(output), { code: 'ENOENT' })
})
