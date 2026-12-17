/** Selects the runner's approval steps after the executable argument. */
export function trustMode(args: readonly string[]): 'local' | 'signed' {
  const [mode, first, second] = args
  if (mode === '--fixtures') {
    if (args.length === 1) return 'signed'
    if (args.length === 2 && first === '--local-trust') return 'local'
  }
  if ((mode === '--public' || mode === '--private') && args.length === 3 &&
      first && second && !first.startsWith('--') && !second.startsWith('--') && first !== second) {
    return 'signed'
  }
  throw new Error('Use --binary <Orbit executable> --fixtures [--local-trust] or (--public | --private) <v1 URL> <v2 URL>')
}
