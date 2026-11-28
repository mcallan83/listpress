import { defineConfig } from 'vite-plus'

export default defineConfig({
  lint: {},
  fmt: {
    arrowParens: 'avoid',
    singleQuote: true,
    semi: false,
    trailingComma: 'all',
    printWidth: 110,
  },
})
