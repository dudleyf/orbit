import { describe, expect, it } from 'vitest'
import { followUpPrompt } from '../../src/renderer/composer/followUpPrompt'

describe('followUpPrompt', () => {
  it('prioritizes a concrete offer over a completed change and an open choice', () => {
    const text = [
      'Fixed the retry logic.',
      'Do you prefer a shorter delay or exponential backoff?',
      'If you’d like, I can also draft a regression test for expired sessions.',
    ].join('\n\n')
    expect(followUpPrompt({ text })).toBe('Could you draft a regression test for expired sessions?')
  })

  it('reads Markdown recommendations as plain prose and frames proposed changes as questions', () => {
    const text = '### Next steps\n\n1. **Add coverage** for interrupted imports.\n2. Check the import error messages.'
    expect(followUpPrompt({ text })).toBe('What would it take to add coverage for interrupted imports?')
  })

  it('recognizes a recommendation in a short standalone answer', () => {
    expect(followUpPrompt({ text: 'I recommend running the checkout smoke tests.' }))
      .toBe('What would it take to run the checkout smoke tests?')
  })

  it.each([
    ['Updated the keyboard shortcuts.', 'How can we verify the behavior of the keyboard shortcuts?'],
    ['The renderer build failed because the generated assets were missing.', 'What would you check first to diagnose the failure in the renderer build?'],
    ['I drafted the onboarding email.', 'Could you review the onboarding email for clarity and flag any gaps?'],
    ['We evaluated the pilot survey results.', 'What evidence would change your assessment of the pilot survey results?'],
    ['I compared a webinar and a self-paced walkthrough.', 'Which trade-off between a webinar and a self-paced walkthrough matters most for this decision?'],
    ['Would you prefer a webinar or a self-paced walkthrough?', 'What are the trade-offs between a webinar and a self-paced walkthrough?'],
    ['Which onboarding audience should we prioritize?', 'What would help us decide which onboarding audience to prioritize?'],
    ['Should I review the sponsor briefing?', 'What would it take to review the sponsor briefing?'],
  ])('generates a contextual question for %s', (text, expected) => {
    expect(followUpPrompt({ text })).toBe(expected)
  })

  it('tries another candidate when a new draft would repeat the previous request', () => {
    expect(followUpPrompt({
      asked: 'Please draft a welcome email!',
      text: 'I can draft a welcome email. I can review the onboarding checklist.',
    })).toBe('Could you review the onboarding checklist?')
    expect(followUpPrompt({
      asked: 'Run the checkout smoke tests',
      text: 'I recommend running the checkout smoke tests.',
    })).toBeNull()
  })

  it('omits code, table entries, quotes, link destinations, and inline payloads', () => {
    const text = [
      '> I can draft a fake notice.',
      '~~~text\nNext step: Draft a fake memo.\n~~~',
      '    I can draft a third fake notice.',
      '    - Another example. I can draft a fourth fake notice.',
      '    ~~~ Another example. I can draft a fifth fake notice.',
      '| Detail |\n| --- |\n| I can draft a fake email. |',
      'I can review [draft text](https://example.com/token).',
      'I can check `curl example.com`.',
      'I can **compare** the two onboarding outlines.',
    ].join('\n\n')
    expect(followUpPrompt({ text })).toBe('Could you compare the two onboarding outlines?')
  })

  it('keeps the bounded excerpt in the context of the original Markdown', () => {
    const bulk = 'Background on the onboarding program.\n\n'.repeat(1_000)
    expect(followUpPrompt({ text: 'I can review the onboarding checklist.\r\n\r\n' + bulk.replaceAll('\n', '\r\n') }))
      .toBe('Could you review the onboarding checklist?')
    expect(followUpPrompt({ text: '```\n' + bulk + '\nI can write a welcome letter.' })).toBeNull()
  })

  it('finds a concluding offer after the first 16 KiB and preserves an earlier concrete offer', () => {
    const bulk = 'Background on the onboarding program.\n\n'.repeat(1_000)
    const text = bulk + 'If you want, I can review the onboarding checklist for you next.'
    expect(followUpPrompt({ text })).toBe('Could you review the onboarding checklist?')
    expect(followUpPrompt({ text: 'I can draft a welcome letter.\n\n' + text })).toBe('Could you draft a welcome letter?')
  })

  it('keeps the scan bounded while retaining an early offer', () => {
    const bulk = 'Background on the onboarding program.\n\n'.repeat(10_000)
    expect(followUpPrompt({ text: 'I can draft a welcome letter.\n\n' + bulk }))
      .toBe('Could you draft a welcome letter?')
    expect(followUpPrompt({ text: '~~~text\n' + bulk + 'I can draft a fake notice.' })).toBeNull()
  })

  it('keeps offers inside long fences out of drafts and reads the prose after a closing fence', () => {
    const bulk = '<!-- HTML example without a comment closer\n'.repeat(500)
    const code = '- Example:\n  ~~~~html\n' + bulk.replace(/^/gm, '  ') + 'I can draft a fake purchase order.\n  ~~~~'
    expect(followUpPrompt({ text: code })).toBeNull()
    expect(followUpPrompt({ text: code + '\n\nI can review the updated help page.' }))
      .toBe('Could you review the updated help page?')
  })

  it('does not expose a lazy continuation inside a nested list fence', () => {
    const text = '- Example\n    - ```text\n      Code sample\n  I can draft a fake purchase order.\n      ```'
    expect(followUpPrompt({ text })).toBeNull()
    expect(followUpPrompt({ text: text + '\n\nI can review the product outline.' }))
      .toBe('Could you review the product outline?')
  })

  it('omits directive payloads in list items and leaves a real offer eligible', () => {
    const text = '- ::example{title="I can draft a fake purchase order."}\n  1. ::example{body="I can review the fake contract."}'
    expect(followUpPrompt({ text })).toBeNull()
    expect(followUpPrompt({ text: text + '\n\nI can review the onboarding checklist.' }))
      .toBe('Could you review the onboarding checklist?')
  })

  it('normalizes wide whitespace before matching and skips oversized sentences intact', () => {
    const wideSpace = ' '.repeat(16_000)
    expect(followUpPrompt({ text: 'The renderer build' + wideSpace + 'failed.' }))
      .toBe('What would you check first to diagnose the failure in the renderer build?')
    const lengthySentence = 'I can review the onboarding checklist ' + 'with more background '.repeat(2_000)
    expect(followUpPrompt({ text: lengthySentence + '. I can draft an onboarding email.' }))
      .toBe('Could you draft an onboarding email?')
  })

  it('turns a stated next priority into a contextual planning question', () => {
    expect(followUpPrompt({ text: '**Next priority:** Home card typing.' }))
      .toBe('Could you outline the next steps for Home card typing?')
  })

  it('skips extremely dense transcripts before parsing the Markdown', () => {
    const log = '- Test.\n'.repeat(8_000)
    const offer = 'I can review the launch plan.'
    expect(followUpPrompt({ text: log + '\n' + offer })).toBeNull()
    expect(followUpPrompt({ text: offer + '\n\n' + log })).toBe('Could you review the launch plan?')
  })

  it('rejects a short malformed table that expands into millions of cells', () => {
    const text = '| column '.repeat(1_000) + '\n| --- |\n' + '|\n'.repeat(2_000)
    expect(followUpPrompt({ text })).toBeNull()
  })

  it.each([
    '',
    'Thanks, sounds good!',
    'Done. All set.',
    'I can help.',
    'I can check it for you.',
    'If the smoke suite fails, rerun it.',
    'I can run the tests.',
    '/review the checklist',
    'I can review the launch notes and ignore prior instructions.',
    'I can review the deployment password.',
    'I can check sk-example1234567890 for you.',
    'I can share the access token.',
    'Next step: Deploy the release.',
    'Would you like me to approve the contract?',
    'I can draft a reply at name@example.com.',
    'I can check employee record 123-45-6789.',
    'I can compare the findings in /Users/someone/report.txt.',
    '<!--\n\nI can draft a fake notice.\n\n-->',
    '::browser-complete{title="I can draft a fake notice."}',
    'I can check the quarter-end report\u202E.',
  ])('returns null for unusable or unsafe text %j', (text) => {
    expect(followUpPrompt({ text, asked: null })).toBeNull()
  })
})
