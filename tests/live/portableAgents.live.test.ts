import { describe, expect, it } from 'vitest'
import { REVIEWER } from '../../src/shared/portableAgents'
import { createHousekeeper } from '../../src/main/housekeeping'
import { generateReviewer, testReviewer } from '../../src/main/reviewer'

describe.skipIf(process.env.ORBIT_LIVE !== '1')('PR reviewer, synthetic data only, tools disabled', () => {
  for (const provider of ['codex', 'claude'] as const) {
    it(provider + ' drafts a reviewer and evaluates the same two examples', async () => {
      const hk = createHousekeeper(provider)!
      try {
        const d = await generateReviewer(
          hk,
          'When a GitHub pull request opens, check whether expired links can create a session. Keep the report private in run history.',
        )
        expect(d.on).toEqual(REVIEWER.on)
        expect(d.examples.length).toBeGreaterThan(0)
        const results = await testReviewer(hk, REVIEWER)
        expect(results.map((r) => r.actual)).toEqual(REVIEWER.examples.map((e) => e.expect))
      } finally {
        await hk.dispose?.()
      }
    })
  }
})
