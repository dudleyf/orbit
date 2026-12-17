import { defineConfig } from 'vitest/config'

const live = process.env.ORBIT_MOBILE_LIVE === '1'
export default defineConfig({
  test: {
    environment: 'node',
    include: [live ? 'tests/main/mobile/agent.pilot.ts' : 'tests/main/mobile/transport.pilot.ts'],
    setupFiles: live ? ['./tests/live/setup.ts'] : [],
    testTimeout: 60_000,
  },
})
