import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { link, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'vite-plus/test'

const cli = fileURLToPath(new URL('../bin/listpress.js', import.meta.url))
const run = promisify(execFile)
const runCli = (...args) => run(process.execPath, [cli, ...args])

async function fixture(onTestFinished) {
  const dir = await mkdtemp(join(tmpdir(), 'listpress-cli-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, 'packing.md')
  await writeFile(input, '# Packing\n\n- [ ] Passport\n')
  return { dir, input }
}

test('writes the default and explicitly requested output files', async ({ onTestFinished }) => {
  const { dir, input } = await fixture(onTestFinished)
  for (const [output, args] of [
    [join(dir, 'packing.html'), []],
    [join(dir, 'custom.html'), ['-o', join(dir, 'custom.html')]],
    [join(dir, 'long.html'), ['--output', join(dir, 'long.html')]],
  ]) {
    const { stdout, stderr } = await runCli(input, ...args)
    assert.equal(stderr, '')
    assert.equal(stdout.trim(), `Wrote ${output}`)
    const html = await readFile(output, 'utf8')
    assert.match(html, /<title>packing<\/title>/)
    assert.match(html, /<h1>Packing<\/h1>/)
    assert.match(html, /type=checkbox/)
  }
})

test('reports argument and file errors without overwriting the input', async ({ onTestFinished }) => {
  const { dir, input } = await fixture(onTestFinished)
  const alias = join(dir, 'alias.html')
  const original = await readFile(input, 'utf8')
  await link(input, alias)

  for (const [args, error] of [
    [[], /Provide exactly one Markdown input file/],
    [[input, input], /Provide exactly one Markdown input file/],
    [[input, '--unknown'], /Unknown option/],
    [[input, '--pdf', '--watch'], /Use either --pdf or --watch/],
    [[input, '--pdf', '-w'], /Use either --pdf or --watch/],
    [[dir], /input must be a regular file/],
    [[join(dir, 'missing.md')], /ENOENT/],
    [[input, '-o', input], /output must be a different file/],
    [[input, '-o', alias], /output must be a different file/],
    [[input, '--pdf', '-o', input], /output must be a different file/],
    [[input, '-o', dir], /EISDIR/],
    [[input, '-o', join(input, 'out.html')], /ENOTDIR/],
    [[join(dir, 'missing.md'), '--watch'], /ENOENT/],
    [[join(dir, 'missing.md'), '-w'], /ENOENT/],
  ]) {
    await assert.rejects(runCli(...args), failure => {
      assert.equal(failure.code, 1)
      assert.match(failure.stderr, error)
      return true
    })
  }
  assert.equal(await readFile(input, 'utf8'), original)
})
