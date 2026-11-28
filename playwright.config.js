import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './test/browser',
  use: {
    browserName: 'chromium',
    launchOptions: {
      executablePath: process.env.LISTPRESS_CHROMIUM_PATH,
    },
  },
})
