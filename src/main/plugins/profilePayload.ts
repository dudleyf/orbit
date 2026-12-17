import { createHash } from 'node:crypto'
import connector from './connector.ts?raw'
import linearProfile from './linearProfile.ts?raw'
import profiles from './profiles.ts?raw'
import reader from '../linear/reader.ts?raw'
import parse from '../linear/parse.ts?raw'
import appServer from '../providers/codex/appServer.ts?raw'
import sites from '../sites/chatgptSites.ts?raw'
import guards from '../../shared/guards.ts?raw'
import linear from '../../shared/linear.ts?raw'
import tickets from '../../shared/tickets.ts?raw'
import urls from '../../shared/urls.ts?raw'

// The reviewer and Vite use the same source bytes. Bind both selectors and projection code,
// including the checks behind predicates like isIssueNumber and exactMatch.
const sources = {
  'src/main/plugins/linearProfile.ts': linearProfile,
  'src/main/plugins/profiles.ts': profiles,
  'src/main/plugins/connector.ts': connector,
  'src/main/linear/reader.ts': reader,
  'src/main/linear/parse.ts': parse,
  'src/main/providers/codex/appServer.ts': appServer,
  'src/main/sites/chatgptSites.ts': sites,
  'src/shared/guards.ts': guards,
  'src/shared/linear.ts': linear,
  'src/shared/tickets.ts': tickets,
  'src/shared/urls.ts': urls,
}

export const profilePayload = JSON.stringify({
  purpose: 'Orbit connector approval v1',
  permission: 'connectors.read:codex-reads',
  provider: 'codex_apps',
  connector: 'linear',
  sha256: Object.fromEntries(Object.entries(sources).map(([path, text]) =>
    [path, createHash('sha256').update(text).digest('hex')])),
}, null, 2) + '\n'
