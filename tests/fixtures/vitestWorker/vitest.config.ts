import { defineConfig } from 'vitest/config'
import orbit from '../../../vitest.config'

export default defineConfig({
  ...orbit,
  test: {
    ...orbit.test,
    projects: [{ extends: true, test: { include: ['tests/fixtures/vitestWorker/worker.fixture.ts'] } }],
  },
})
