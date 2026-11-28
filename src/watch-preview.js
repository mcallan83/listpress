// Serialized into the watch server's preview page.
export function watchPreview(revision, bindSheet) {
  let latestRevision = revision
  let updating = false

  async function update() {
    if (updating || revision === latestRevision) return
    updating = true
    await window.sheetPagination

    while (revision !== latestRevision) {
      revision = latestRevision
      const frame = document.createElement('iframe')
      frame.setAttribute('aria-hidden', 'true')
      frame.tabIndex = -1
      Object.assign(frame.style, {
        position: 'fixed',
        inset: '0',
        width: '100%',
        height: '100%',
        visibility: 'hidden',
        border: '0',
      })
      try {
        await new Promise(resolve => {
          frame.addEventListener('load', resolve, { once: true })
          frame.src = '/sheet'
          document.body.append(frame)
        })
        const nextWindow = frame.contentWindow
        if (!nextWindow?.sheetPagination) throw new Error('The updated sheet did not load.')
        await nextWindow.sheetPagination
        if (revision !== latestRevision) continue

        const next = nextWindow.document
        const styles = Array.from(next.head.querySelectorAll('style'), style => {
          const copy = style.cloneNode(true)
          // Paged.js also inserts rules through the CSSOM into an empty style element.
          if (!copy.textContent && style.sheet) {
            copy.textContent = Array.from(style.sheet.cssRules, rule => rule.cssText).join('\n')
          }
          return copy
        })
        const content = Array.from(
          next.body.querySelectorAll(
            ':scope > #sheet-icons, :scope > .sheet-actions, :scope > #sheet-source, :scope > #sheet-pages',
          ),
          element => element.cloneNode(true),
        )
        const { scrollX, scrollY } = window
        for (const style of document.head.querySelectorAll('style')) style.remove()
        document.head.append(...styles)
        document.title = next.title
        document.body.replaceChildren(...content)
        bindSheet()
        window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' })
      } catch (error) {
        console.warn('Could not update the live preview.', error)
      } finally {
        frame.remove()
      }
    }
    updating = false
  }

  const events = new EventSource('/events')
  events.onmessage = event => {
    latestRevision = event.data
    void update()
  }
}
