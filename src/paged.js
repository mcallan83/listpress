export function bindSheet() {
  const source = document.getElementById('sheet-source')
  const preview = document.getElementById('sheet-pages')
  const tasks = source.querySelectorAll('.task-label > input')
  const printButton = document.getElementById('sheet-print')
  printButton.addEventListener('click', () => window.print())

  function updatePrintDate() {
    const date = new Intl.DateTimeFormat('en-US', {
      month: '2-digit',
      day: '2-digit',
      year: 'numeric',
    }).format(new Date())
    document.documentElement.style.setProperty('--sheet-printed-date', `" · Printed ${date}"`)
  }

  updatePrintDate()
  window.onbeforeprint = updatePrintDate

  for (const [index, task] of tasks.entries()) task.dataset.taskIndex = index
  preview?.addEventListener('change', event => {
    if (event.target.matches('.task-label > input[data-task-index]')) {
      tasks[Number(event.target.dataset.taskIndex)].checked = event.target.checked
    }
  })
  return tasks
}

// Serialized into the generated sheet so it can be opened directly from disk.
export function paginateSheet(bindSheet) {
  const source = document.getElementById('sheet-source')
  const preview = document.getElementById('sheet-pages')
  const pageStyles = document.getElementById('sheet-page-style')
  const article = source.firstElementChild
  const printButton = document.getElementById('sheet-print')
  const tasks = bindSheet()

  async function renderPreview() {
    const content = document.createDocumentFragment()
    content.append(article.cloneNode(true))

    try {
      const flow = await new window.PagedModule.Previewer().preview(
        content,
        [{ [document.baseURI]: pageStyles.textContent }],
        preview,
      )
      if (flow.total < 1) throw new Error('No pages were generated.')
      for (const task of preview.querySelectorAll('.task-label > input[data-task-index]')) {
        task.checked = tasks[Number(task.dataset.taskIndex)].checked
      }
      source.hidden = true
      preview.classList.add('ready')
      // Paged.js already rendered the margin boxes into the preview pages.
      pageStyles.remove()
    } catch (error) {
      preview.remove()
      for (const style of document.querySelectorAll('style[data-pagedjs-inserted-styles]')) {
        style.remove()
      }
      console.warn('Paged.js preview unavailable. Using browser printing.', error)
    } finally {
      printButton.disabled = false
    }
  }

  window.sheetPagination = renderPreview()
}
