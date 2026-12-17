import { Button, HoverTooltip, Text } from '@orbit/design-system'
import { Check, Copy } from 'lucide-react'
import { useCopy } from '../state/useCopy'

export function ResumeCommand({ command, relay }: { command: string; relay: boolean }) {
  const { copied, copy } = useCopy(command)
  const hint = relay
    ? 'Copy the command, then exit Claude and run it to share the prompt'
    : 'Copy the command to paste into your terminal'
  return (
    <>
      {' '}
      <HoverTooltip inline content={hint} focusable={false}>
        <Button hierarchy="ghost" size="xs" startIcon={copied === 'yes' ? <Check /> : <Copy />} onClick={copy}>
          Connect in Terminal
        </Button>
      </HoverTooltip>
      {copied && ' '}
      {copied === 'yes' && (
        <Text as="span" variant="body-xs" tone="tertiary" role="status">
          {relay ? 'Copied. Exit Claude and run the command to share the prompt.' : 'Copied'}
        </Text>
      )}
      {copied === 'failed' && (
        <Text as="span" variant="body-xs" tone="system-destructive" role="alert">
          Could not copy
        </Text>
      )}
    </>
  )
}
