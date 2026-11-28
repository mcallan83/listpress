# ListPress

Turn a Markdown checklist into a polished, print-ready HTML sheet. ListPress supports Letter and A4 paper, configurable margins and column counts, duplex binding, typographic themes, SVG icons, and forced column or page breaks. Live preview rebuilds the rendered checklist as you edit the Markdown.

ListPress embeds the stylesheet, scripts, and icons in the generated HTML, so you can open it and print or save it as a PDF offline.

## Example

![Two pages of a camping checklist rendered by ListPress, shown side by side](examples/camping-preview.png)

[View the example Markdown](examples/camping.md).

## Quick start

Create a Markdown checklist, then run:

```sh
npx listpress your-checklist.md
```

ListPress writes `your-checklist.html` next to the Markdown file. Open the HTML in a browser and use the browser's print dialog to print it or save it as a PDF.

For a two-page example, try:

```sh
npx listpress examples/camping.md
```

## Command-line options

| Option | Description |
| --- | --- |
| `-o, --output <file>` | Write to a specific HTML file. The output directory must already exist. |
| `-w, --watch` | Rebuild the HTML and start a local live-preview server whenever the Markdown changes. |

Use `--output` to choose a filename or location:

```sh
npx listpress your-checklist.md --output exports/your-checklist.html
```

Use `--watch` while editing:

```sh
npx listpress your-checklist.md --watch
```

Open the preview URL printed by ListPress. Press <kbd>Ctrl</kbd>+<kbd>C</kbd> to stop watching.

## Document settings

Add YAML frontmatter to keep layout settings with a checklist.

```yaml
---
columns: 2
paper: letter
margins: 0.5in
theme: theme1
duplex: false
---
```

| Setting | Values | Default |
| --- | --- | --- |
| `columns` | Unquoted integer from `1` to `3` | `3` |
| `paper` | `letter` or `a4` | `letter` |
| `margins` | One to four nonnegative lengths in `in`, `cm`, or `mm`. Zero can be unitless. | `0.5in` on all sides |
| `duplex` | `true` or `false`; swaps left and right margins on left-facing pages | `false` |
| `theme` | `theme1`, `theme2`, `theme3`, or `theme4` | `theme1` |

Margins use the same shorthand order as CSS:

- One value applies to all sides.
- Two values set top/bottom and left/right.
- Three values set top, left/right, and bottom.
- Four values set top, right, bottom, and left.

For example, `margins: 12mm 12mm 12mm 20mm` reserves a 20 mm left binding margin.

When `duplex: true`, ListPress moves that margin to the right on left-facing pages. In the print dialog, enable two-sided printing and choose to flip on the long edge.

### Themes

| Theme | Heading font | Body font |
| --- | --- | --- |
| `theme1` | System sans-serif | System sans-serif |
| `theme2` | System serif | System serif |
| `theme3` | System serif | System sans-serif |
| `theme4` | System sans-serif | System serif |

Themes use local system fonts, so the generated HTML remains usable offline.

## Write and lay out a checklist

- Use `#` for the sheet title.
- Use `##` for section headings within the columns.
- Use `- [ ]` for an unchecked item and `- [x]` for a checked item.
- Ordered and nested task lists are supported.
- Put `:::column-break:::` or `:::page-break:::` on a line of its own with a blank line on each side to force a break. A column break advances to a new page when no columns remain.

Wrap a break marker in an HTML comment to keep ordinary Markdown previews clean:

```markdown
<!-- :::column-break::: -->
```

Add an icon with `{{icon:name}}` for a Lucide icon or `{{icon:library:name}}` for another icon set in the [Iconify Catalog](https://icon-sets.iconify.design/).

```markdown
## {{icon:shirt}} Clothing

- [ ] {{icon:mdi:alert-circle-outline}} Rain jacket
```

Icons are downloaded while building the HTML and embedded for offline use.

## Printing

- For the best result, disable headers and footers in the browser print dialog.
- ListPress controls page margins with the `margins` frontmatter setting. Set the browser print margins to default or minimum to avoid adding extra space.

## Development

ListPress requires Node.js 20 or newer.

```sh
pnpm install
pnpm exec playwright install chromium
pnpm test
```

Run `pnpm test:node` for Markdown rendering, embedded assets, and CLI behavior. Run `pnpm test:browser` for browser layout, offline HTML, checkbox interaction, printing, pagination fallback, and live preview.

Set `LISTPRESS_CHROMIUM_PATH` to use an existing Chromium executable instead of Playwright's browser.

Run `pnpm test:coverage` to test both suites and report Node.js coverage for the CLI and watch server.

Linting and formatting use Vite+, so Node.js 24.11 or newer is required for those commands:

```sh
pnpm lint
pnpm format:check
pnpm format
```