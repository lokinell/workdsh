import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.spec.ts'],
    // Spawn-heavy packaging/profile tests wait on child processes and NTFS or
    // Defender scans; the default 5s budget is not a correctness signal.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Several tests spawn real process trees and package managers. Running
    // files serially keeps their real-time assertions deterministic.
    fileParallelism: false,
    globalSetup: process.platform === 'win32' ? ['../../scripts/prepare-test-electron.mjs'] : [],
    // This patched host package is exercised with a mocked node:fs/promises.
    // Keep it in Vitest's module graph so the builtin mock reaches its imports.
    server: {
      deps: {
        inline: ['@deepseek-ai/dsh-host-directory-picker-browse'],
      },
    },
    // Profile integration tests create a full package-junction closure; higher
    // Windows file concurrency makes their latency depend on NTFS/Defender load.
    maxWorkers: process.platform === 'win32' ? 2 : undefined,
  },
})
