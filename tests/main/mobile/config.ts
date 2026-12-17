import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: { environment: 'node', include: ['tests/main/mobile/transport.pilot.ts'], testTimeout: 60_000 },
})
