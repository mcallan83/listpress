const printer = 'lucide:printer'
const iconName = /^([a-z0-9]+(?:-[a-z0-9]+)*):([a-z0-9]+(?:-[a-z0-9]+)*)$/
const iconId = name => `sheet-icon-${name}`

// Lucide Printer, ISC license, copyright (c) 2026 Lucide Icons and Contributors.
const printerArt =
  '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 9V3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v6"/><rect x="6" y="14" width="12" height="8" rx="1"/></g>'

async function loadIcon(library, name) {
  const response = await fetch(`https://api.iconify.design/${library}/${name}.svg?height=unset`, {
    signal: AbortSignal.timeout(15000),
  })
  if (response.status === 429) return null
  if (!response.ok) throw new Error(`HTTP ${response.status}.`)
  if (response.headers.get('content-type')?.split(';')[0].trim() !== 'image/svg+xml') {
    throw new Error('Expected an SVG image.')
  }
  // Keep downloaded SVG in image context, where scripts and external resources are disabled.
  const data = Buffer.from(await response.arrayBuffer()).toString('base64')
  return `<image width="24" height="24" href="data:image/svg+xml;base64,${data}"/>`
}

export function embedIcons() {
  return async (root, file) => {
    const definitions = new Map([[printer, null]])
    const cache = file.data.iconCache ?? new Map()
    const iconNodes = new Map()
    const skipped = new Set()

    function visit(node) {
      if (node.tagName === 'code' || node.tagName === 'pre' || !node.children) return
      node.children = node.children.flatMap(child => {
        if (child.type !== 'text' || !child.value.includes('{{icon:')) {
          visit(child)
          return [child]
        }

        return child.value.split(/\{\{icon:([^{}]*)\}\}/).flatMap((value, index) => {
          if (index % 2 === 0) return value ? [{ type: 'text', value }] : []

          const name = value.includes(':') ? value : `lucide:${value}`
          const parts = iconName.exec(name)
          if (!parts) throw new Error(`Invalid icon "${value}". Use {{icon:name}} or {{icon:library:name}}.`)
          if (!definitions.has(name)) definitions.set(name, parts.slice(1))
          const icon = {
            type: 'element',
            tagName: 'svg',
            properties: { className: ['sheet-icon'], width: '1em', height: '1em', ariaHidden: 'true' },
            children: [
              { type: 'element', tagName: 'use', properties: { href: `#${iconId(name)}` }, children: [] },
            ],
          }
          iconNodes.set(icon, name)
          return [icon]
        })
      })
    }

    visit(root)
    const symbols = await Promise.all(
      Array.from(definitions, async ([name, parts]) => {
        try {
          let art = printerArt
          if (parts) {
            if (!cache.has(name)) {
              cache.set(
                name,
                loadIcon(...parts)
                  .then(art => {
                    if (art === null) cache.delete(name)
                    return art
                  })
                  .catch(error => {
                    cache.delete(name)
                    throw error
                  }),
              )
            }
            art = await cache.get(name)
            if (art === null) {
              skipped.add(name)
              return ''
            }
          }
          return `<symbol id="${iconId(name)}" viewBox="0 0 24 24">${art}</symbol>`
        } catch (error) {
          throw new Error(`Could not load icon "${name}": ${error.message}`, { cause: error })
        }
      }),
    )
    if (skipped.size) {
      function removeSkippedIcons(node) {
        if (!node.children) return
        node.children = node.children.filter(child => !skipped.has(iconNodes.get(child)))
        node.children.forEach(removeSkippedIcons)
      }
      removeSkippedIcons(root)
    }
    file.data.iconSprite = `<svg id="sheet-icons" aria-hidden="true" width="0" height="0"><defs>${symbols.join('')}</defs></svg>`
  }
}

export const printIcon = `<svg aria-hidden="true" width="16" height="16"><use href="#${iconId(printer)}"></use></svg>`
