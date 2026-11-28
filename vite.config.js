import { defineConfig } from 'vite-plus'

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'node', include: ['test/*.test.js'] } },
      {
        test: {
          name: 'browser',
          include: ['test/browser/**/*.spec.js'],
          testTimeout: 30_000,
          expect: { poll: { timeout: 5_000 } },
        },
      },
    ],
  },
  lint: {},
  fmt: {
    arrowParens: 'avoid',
    singleQuote: true,
    semi: false,
    trailingComma: 'all',
    printWidth: 110,
  },
})
