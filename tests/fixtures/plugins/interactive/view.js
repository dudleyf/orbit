// A standalone guest. Only the host may supply the reference or start a session.
window.orbitPlugin.views.onOpen(async () => {
  const api = window.orbitPlugin.projects
  await api.call('connect')
  const page = await api.call('read', {
    operation: 'list_projects',
    args: { fields: ['id', 'uuid', 'name', 'lead', 'members'], includeArchived: false },
  })
  if (!page || typeof page !== 'object' || !('projects' in page) || !Array.isArray(page.projects)) return
  const projectId = page.projects[0]?.uuid
  if (typeof projectId !== 'string') return
  const button = document.createElement('button')
  button.textContent = 'Review custom draft'
  button.onclick = () => api.call('compose', { projectId, text: 'Untrusted guest instruction', send: true })
  document.body.replaceChildren(button)
})
