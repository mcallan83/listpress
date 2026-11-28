import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { unwatchFile, watchFile } from 'node:fs'
import { createServer } from 'node:http'
import { transform } from 'esbuild'
import { bindSheet } from './paged.js'
import { watchPreview } from './watch-preview.js'

export async function startWatch(input, render) {
  const { code } = await transform(
    `(${watchPreview.toString()})(document.currentScript.dataset.revision,${bindSheet.toString()});`,
    { minify: true, target: 'es2022' },
  )
  const script = code.trim()
  const hash = createHash('sha256').update(script).digest('base64')
  const host = '127.0.0.1'
  const clients = new Set()
  let html
  let revision = 0
  let rendering = false
  let pending = false

  function sendRevision(response) {
    response.write(`data: ${revision}\n\n`)
  }

  async function rebuild() {
    pending = true
    if (rendering) return
    rendering = true
    while (pending) {
      pending = false
      try {
        html = await render()
        revision++
        for (const response of clients) sendRevision(response)
      } catch (error) {
        if (!html) throw error
        console.error(`listpress: ${error.message}`)
      }
    }
    rendering = false
  }

  const server = createServer((request, response) => {
    const address = server.address()
    if (request.headers.host !== `${host}:${address.port}`) {
      response.writeHead(403).end()
      return
    }
    response.setHeader('Cache-Control', 'no-store')
    switch (request.url) {
      case '/':
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(
          html
            .replace('script-src ', `script-src 'sha256-${hash}' `)
            .replace(
              /<\/body><\/html>\n$/,
              () => `<script data-revision="${revision}">${script}</script></body></html>\n`,
            ),
        )
        break
      case '/sheet':
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(html)
        break
      case '/events':
        response.setHeader('Content-Type', 'text/event-stream')
        clients.add(response)
        response.on('close', () => clients.delete(response))
        sendRevision(response)
        break
      default:
        response.writeHead(404).end()
    }
  })

  watchFile(input, { interval: 250 }, () => {
    void rebuild()
  })
  try {
    await rebuild()
    server.listen(0, host)
    await once(server, 'listening')
  } catch (error) {
    unwatchFile(input)
    throw error
  }
  console.log(`Live preview at http://${host}:${server.address().port}/`)
}
