type OrbitPluginTheme = Readonly<Record<string, string>>

type OrbitPluginViewEntry =
  | { kind: 'tab'; theme: OrbitPluginTheme }
  | { kind: 'action'; theme: OrbitPluginTheme; token: string }

interface OrbitSessionLabel {
  ref: string
  text: string
  reference?: {
    key: string
    url: string
    status?: string
    collapseLeadingKey?: boolean
  }
}

interface OrbitProjectConnection {
  capabilities?: readonly string[]
  sessions: { families: readonly { root: string }[] }
  sessionRef?: string
}

interface OrbitPluginApi {
  projects?: {
    call(method: 'connect'): Promise<OrbitProjectConnection>
    call(method: 'snapshot'): Promise<OrbitProjectConnection['sessions']>
    call(method: 'read', input: unknown): Promise<unknown>
  }
  extensions?: { setLabels(labels: readonly OrbitSessionLabel[]): Promise<void> }
  views: { onOpen(receive: (entry: OrbitPluginViewEntry) => void): () => void }
}

interface Window {
  readonly orbitPlugin: OrbitPluginApi
}
