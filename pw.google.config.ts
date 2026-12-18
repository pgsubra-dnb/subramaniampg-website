import { defineConfig } from '@playwright/test'
export default defineConfig({ testDir: './e2e', testMatch: /google-sign-in\.spec\.ts/, workers: 1, timeout: 60000, reporter: [['list']] })
