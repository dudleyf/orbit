// Compile-only example. Session Shortcut itself has no connector permissions.
async function publishDocument(api: OrbitPluginApi, connection: OrbitProjectConnection, ref: string, document: {
  key: string; url: string; status?: string
}) {
  if (!api.extensions) return
  const { key, url, status } = document
  const label = { ref, text: key }
  await api.extensions.setLabels([connection.capabilities?.includes('home.sessionReferences')
    ? { ...label, reference: { key, url, status, collapseLeadingKey: true } }
    : label])
}
