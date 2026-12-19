export const OPEN_REVIEW = [
  'The original repros now pass. Four additional findings remain open:',
  '',
  '- **[P2] Keep the selected filter on refresh.** Reloading the list resets the selection in [filters.ts](src/filters.ts#L42).',
  '- **[P2] Save the last page.** Closing the list discards the current page in [pages.ts](src/pages.ts#L19).',
  '- **[P3] Include empty groups.** The summary hides them in [groups.ts](src/groups.ts#L37).',
  '- **[P3] Update the clear button label.** It still says Reset in [labels.ts](src/labels.ts#L12).',
  '',
  'All 24 existing tests pass.',
].join('\n')

export const RESOLVED_REVIEW = 'Fixed all four findings: kept the filter on refresh, saved the last page, included empty groups, and updated the label. The new regression tests pass.'
