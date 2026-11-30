import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

async function launchChromium() {
  try {
    return await chromium.launch()
  } catch (error) {
    // Playwright resolves the correct headless executable for its version and platform.
    if (!error.message.includes("Executable doesn't exist at ")) throw error
  }

  console.error('Downloading Playwright Chromium for PDF export…')
  const cli = fileURLToPath(new URL('cli.js', import.meta.resolve('playwright/package.json')))
  const installer = spawn(process.execPath, [cli, 'install', 'chromium', '--only-shell'], {
    stdio: 'inherit',
    windowsHide: true,
  })
  const [code, signal] = await once(installer, 'exit')
  if (code !== 0) throw new Error(`Playwright Chromium installation failed (${signal ?? `exit ${code}`}).`)
  return chromium.launch()
}

export async function writePdf(output, html) {
  const dir = await mkdtemp(join(tmpdir(), 'listpress-pdf-'))
  try {
    const input = join(dir, 'sheet.html')
    await writeFile(input, html, 'utf8')
    const browser = await launchChromium()
    try {
      const page = await browser.newPage()
      await page.goto(pathToFileURL(input).href)
      await page.evaluate('window.sheetPagination')
      const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
      await writeFile(output, pdf)
    } finally {
      await browser.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
