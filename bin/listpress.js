#!/usr/bin/env node
import { readFile, stat, writeFile } from 'node:fs/promises'
import { format, parse } from 'node:path'
import { parseArgs } from 'node:util'

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      pdf: { type: 'boolean' },
      watch: { type: 'boolean', short: 'w' },
    },
  })
  if (positionals.length !== 1) {
    throw new Error(
      'Provide exactly one Markdown input file. Usage: listpress <file.md> [-o <output>] [--pdf | -w | --watch]',
    )
  }
  if (values.pdf && values.watch) throw new Error('Use either --pdf or --watch.')

  const [input] = positionals
  const { renderSheet } = await import('../src/sheet.js')
  const { dir, name } = parse(input)
  const output = values.output ?? format({ dir, name, ext: values.pdf ? '.pdf' : '.html' })
  const settings = { filename: name, inputPath: input, iconCache: values.watch ? new Map() : undefined }
  async function build() {
    const markdown = await readMarkdown(input, output)
    const html = await renderSheet(markdown, settings)
    if (values.pdf) {
      const { writePdf } = await import('../src/pdf.js')
      await writePdf(output, html)
    } else {
      await writeFile(output, html, 'utf8')
    }
    console.log(`Wrote ${output}`)
    return html
  }

  if (values.watch) {
    const { startWatch } = await import('../src/watch.js')
    await startWatch(input, build)
  } else {
    await build()
  }
}

async function readMarkdown(input, output) {
  const inputInfo = await stat(input)
  if (!inputInfo.isFile()) throw new Error('The input must be a regular file.')
  const outputInfo = await stat(output).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (outputInfo && outputInfo.dev === inputInfo.dev && outputInfo.ino === inputInfo.ino) {
    throw new Error('The output must be a different file from the input.')
  }

  return readFile(input, 'utf8')
}

main().catch(error => {
  console.error(`listpress: ${error.message}`)
  process.exitCode = 1
})
