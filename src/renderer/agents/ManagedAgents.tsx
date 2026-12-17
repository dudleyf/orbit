import { useEffect, useState } from 'react'
import { Button, Input, Text, Textarea } from '@orbit/design-system'
import { FileUp, Plus, GitPullRequest, ArrowUpRight, Orbit } from 'lucide-react'
import {
  HOSTS,
  MANAGED_AGENTS_LABEL,
  REVIEWER,
  hostChecks,
  unsupportedRequirements,
  setupText,
  parseAgentDefinition,
  type AgentDefinition,
  type AgentDraft,
  type DraftList,
  type PortableBridge,
  type TestResult,
} from '../../shared/portableAgents'
import { errorMessage } from '../../shared/errors'
import type { OrbitBridge } from '../../shared/types'
import { ColumnHead } from '../board/status'
import { useAction } from '../state/useAction'
import styles from './ManagedAgents.module.css'

type Editing = { definition: AgentDefinition; current?: AgentDraft }
type Panel = 'edit' | 'history' | 'export' | 'remove' | 'hosts'

export function ManagedAgents({ api, onChange }: { api: PortableBridge; onChange: OrbitBridge['onChange'] }) {
  const [list, setList] = useState<DraftList>({ drafts: [], problems: [], model: null })
  const [editing, setEditing] = useState<Editing | null>(null)
  const [creating, setCreating] = useState(false)
  const [request, setRequest] = useState('')
  const { busy, error, run } = useAction()
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const n = ++generation
      void api.list().then(
        (result) => {
          if (n === generation) setList(result)
        },
        (e) => {
          if (n === generation) setList((prev) => ({ ...prev, problems: [errorMessage(e)] }))
        },
      )
    }
    const off = onChange((event) => {
      if (event.kind === 'portable' || event.kind === 'settings') refresh()
    })
    refresh()
    return () => {
      generation++
      off()
    }
  }, [api, onChange])
  const edit = (definition: AgentDefinition, current?: AgentDraft) => {
    setEditing({ definition, current })
    setCreating(false)
    setRequest('')
  }
  const model = list.model
  return (
    <section aria-label={MANAGED_AGENTS_LABEL} className={styles.section}>
      <ColumnHead
        icon={<Orbit size={14} aria-hidden />}
        label={MANAGED_AGENTS_LABEL}
        count={list.drafts.length}
        action={!editing && !creating && (
          <span className={styles.actions}>
            <Button hierarchy="secondary" size="xs" startIcon={<Plus />} disabled={busy} onClick={() => setCreating(true)}>
              New agent
            </Button>
            <Button
              hierarchy="ghost"
              size="xs"
              startIcon={<FileUp />}
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const d = await api.importFile()
                  if (d) edit(d)
                })
              }
            >
              Import
            </Button>
          </span>
        )}
      />
      {list.problems.map((p) => (
        <Text variant="body-sm" role="alert" tone="system-destructive" key={p}>
          {p}
        </Text>
      ))}
      {!editing && error && (
        <Text variant="body-sm" role="alert" tone="system-destructive">
          {error}
        </Text>
      )}
      {creating ? (
        <div className={styles.editor}>
          <label>
            What should I review when a GitHub pull request opens?
            <Textarea
              autoFocus
              rows={3}
              disabled={busy}
              maxLength={4000}
              placeholder="Check whether expired login links can still start a session."
              value={request}
              onChange={(e) => setRequest(e.target.value)}
            />
          </label>
          <span>
            {model
              ? 'Drafting sends this request to ' + model + ' and uses your plan.'
              : 'Model drafting is off. Write your own instructions or use the example.'}
          </span>
          <div className={styles.actions}>
            {model && (
              <Button
                size="xs"
                disabled={busy || !request.trim()}
                onClick={() => void run(async () => edit(await api.generate(request, model)))}
              >
                {busy ? 'Drafting…' : 'Draft with AI'}
              </Button>
            )}
            <Button
              size="xs"
              hierarchy="secondary"
              disabled={busy}
              onClick={() => edit({ ...REVIEWER, name: '', instructions: request, examples: [] })}
            >
              Write manually
            </Button>
            <Button size="xs" hierarchy="secondary" disabled={busy} onClick={() => edit(REVIEWER)}>
              Use example
            </Button>
            <Button size="xs" hierarchy="ghost" disabled={busy} onClick={() => setCreating(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : editing ? (
        <DraftEditor api={api} model={model} editing={editing} close={() => setEditing(null)} />
      ) : (
        list.drafts.map((d) => (
          <button type="button" key={d.id} className={styles.item} onClick={() => edit(d.definition, d)}>
            <GitPullRequest size={15} aria-hidden />
            <strong>{d.definition.name}</strong>
            <span>{d.definition.on[0].event === REVIEWER.on[0].event ? 'On PR open' : d.definition.on[0].event}</span>
            <span>Local draft · r{d.revision}</span>
          </button>
        ))
      )}
    </section>
  )
}

function DraftEditor({
  api,
  model,
  editing,
  close,
}: {
  api: PortableBridge
  model: string | null
  editing: Editing
  close: () => void
}) {
  const [d, set] = useState(editing.definition)
  const [panel, show] = useState<Panel>('edit')
  const [history, setHistory] = useState<AgentDraft[]>([])
  const [preview, setPreview] = useState<{ model: string; results: TestResult[] } | null>(null)
  const results = preview?.model === model ? preview.results : []
  const [discard, setDiscard] = useState(false)
  const { busy, error, run } = useAction()
  const current = editing.current
  const previous = current && { id: current.id, revision: current.revision }
  const supported = !unsupportedRequirements(d).length
  const changed = !current || JSON.stringify(d) !== JSON.stringify(editing.definition)
  function update(next: AgentDefinition) {
    set(next)
    setPreview(null)
    setDiscard(false)
  }
  const updateExample = (i: number, input: string) =>
    update({ ...d, examples: d.examples.map((e, j) => (i === j ? { ...e, input } : e)) })
  const ready = d.name.trim() && d.instructions.trim() && d.examples.every((e) => e.input.trim())
  return (
    <fieldset className={styles.editor} disabled={busy}>
      {panel === 'edit' ? (
        <>
          <span>
            {current ? 'Revision ' + current.revision + ' · ' : ''}Local draft · Requests a private report and no external writes
          </span>
          <label>
            Name
            <Input value={d.name} maxLength={100} onChange={(e) => update({ ...d, name: e.target.value })} />
          </label>
          <div>
            When <strong>{d.on[0].event === REVIEWER.on[0].event ? 'a GitHub pull request opens' : d.on[0].event}</strong> ·{' '}
            {d.continuity === 'independent' ? 'Independent runs' : 'Requires persistent memory'}
          </div>
          <label>
            Instructions
            <Textarea
              rows={4}
              value={d.instructions}
              maxLength={12000}
              onChange={(e) => update({ ...d, instructions: e.target.value })}
            />
          </label>
          <div className={styles.actions}>
            <strong>Examples</strong>
            {['flag', 'no_finding'].map((expect) => (
              <Button
                key={expect}
                hierarchy="ghost"
                size="xs"
                disabled={d.examples.length >= 8}
                onClick={() => update({ ...d, examples: [...d.examples, { input: '', expect }] })}
              >
                {expect === 'flag' ? '+ Flag' : '+ No finding'}
              </Button>
            ))}
          </div>
          {d.examples.map(({ input, expect }, i) => (
            <div key={i}>
              <div className={styles.example}>
                <span>{expect === 'no_finding' ? 'No finding' : expect === 'flag' ? 'Flag' : expect}</span>
                <Textarea
                  rows={input.includes('\n') ? 5 : 2}
                  aria-label={'Example ' + (i + 1)}
                  value={input}
                  maxLength={3000}
                  onChange={(e) => updateExample(i, e.target.value)}
                />
                <Button hierarchy="ghost" size="xs" onClick={() => update({ ...d, examples: d.examples.filter((_, j) => i !== j) })}>
                  Remove
                </Button>
              </div>
              {results[i] && (
                <div className={styles.result}>
                  {results[i].actual === expect ? 'Matched' : 'Mismatch'} · {results[i].actual} — {results[i].reason}
                </div>
              )}
            </div>
          ))}
          {model && d.examples.length > 0 && supported && (
            <div className={styles.actions}>
              <Button
                size="xs"
                hierarchy="secondary"
                disabled={!ready}
                onClick={() =>
                  void run(async () => {
                    setPreview(null)
                    setPreview({ model, results: await api.preview(d, model) })
                  })
                }
              >
                Test examples
              </Button>
              <span>
                Review the text for private details. Testing sends instructions and example inputs to {model} and uses your plan.
              </span>
            </div>
          )}
          <div className={styles.actions}>
            <Button
              size="xs"
              disabled={!ready || (!!current && !changed)}
              onClick={() =>
                void run(async () => {
                  await api.save(d, previous)
                  close()
                })
              }
            >
              Save draft
            </Button>
            <Button
              size="xs"
              hierarchy="secondary"
              disabled={!ready}
              onClick={() =>
                void run(async () => {
                  parseAgentDefinition(d)
                  show('hosts')
                })
              }
            >
              Compare hosts
            </Button>
            <Button size="xs" hierarchy="ghost" disabled={!ready} onClick={() => show('export')}>
              Export
            </Button>
            {current && (
              <>
                <Button
                  size="xs"
                  hierarchy="ghost"
                  onClick={() =>
                    void run(async () => {
                      setHistory(await api.history(current.id))
                      show('history')
                    })
                  }
                >
                  History
                </Button>
                <Button
                  size="xs"
                  hierarchy="ghost"
                  disabled={!ready}
                  onClick={() =>
                    void run(async () => {
                      await api.save({ ...d, name: d.name.slice(0, 93) + ' (copy)' })
                      close()
                    })
                  }
                >
                  Duplicate
                </Button>
                <Button size="xs" hierarchy="ghost" onClick={() => show('remove')}>
                  Forget…
                </Button>
              </>
            )}
            <Button size="xs" hierarchy="ghost" onClick={() => (changed && !discard ? setDiscard(true) : close())}>
              {discard ? 'Discard changes' : changed ? 'Cancel' : 'Close'}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className={styles.actions}>
            <Button hierarchy="secondary" size="xs" onClick={() => show('edit')}>
              Back to draft
            </Button>
            <strong>{d.name}</strong>
          </div>
          {panel === 'hosts' && <HostComparison api={api} d={d} run={run} />}
          {panel === 'export' && (
            <>
              <span>
                Review the text for private details before sharing. Teammates import their own draft. No account, subscription or
                revision history is included.
              </span>
              <pre>{JSON.stringify(d, null, 2)}</pre>
              <Button
                size="xs"
                onClick={() =>
                  void run(async () => {
                    if (await api.exportFile(d)) show('edit')
                  })
                }
              >
                Save JSON file
              </Button>
            </>
          )}
          {panel === 'history' &&
            history.map((h) => (
              <details key={h.revision}>
                <summary>
                  Revision {h.revision} · {new Date(h.updatedAt).toLocaleString()}
                </summary>
                <pre>{JSON.stringify(h.definition, null, 2)}</pre>
                <Button
                  size="xs"
                  hierarchy="secondary"
                  onClick={() => {
                    update(h.definition)
                    show('edit')
                  }}
                >
                  Use in editor
                </Button>
              </details>
            ))}
          {panel === 'remove' && previous && (
            <>
              <span>
                Forget all local revisions? Older versions remain on this Mac until you do. Anything created at a provider may still be
                running.
              </span>
              <Button
                size="xs"
                hierarchy="destructive"
                onClick={() =>
                  void run(async () => {
                    await api.remove(previous)
                    close()
                  })
                }
              >
                Forget on this Mac
              </Button>
            </>
          )}
        </>
      )}
      {busy && <span role="status">Working…</span>}
      {error && (
        <Text variant="body-sm" tone="system-destructive" role="alert">
          {error}
        </Text>
      )}
    </fieldset>
  )
}

function HostComparison({ api, d, run }: { api: PortableBridge; d: AgentDefinition; run: ReturnType<typeof useAction>['run'] }) {
  const [repo, setRepo] = useState('')
  const [copied, setCopied] = useState(false)
  const validRepo = /^[\w-]+\/[\w.-]+$/.test(repo) && !/\/\.{1,2}$/.test(repo)
  const supported = !unsupportedRequirements(d).length
  const text = validRepo && supported ? setupText(d, repo) : ''
  return (
    <>
      <strong>{supported ? 'Needs verification' : 'Unsupported requirements'} · No subscription created</strong>
      <div>These are setup instructions. Orbit has not checked your provider accounts.</div>
      <div>
        Required access ·{' '}
        {supported
          ? 'Read the pull request, diff and repository at the reviewed commit.'
          : Object.entries(d.requires)
              .map(([k, v]) => k + ' — ' + v.join(', '))
              .join(' · ')}
      </div>
      {(Object.keys(HOSTS) as Array<keyof typeof HOSTS>).map((host) => (
        <div className={styles.host} key={host}>
          <strong>{HOSTS[host]}</strong>
          {hostChecks(d, host).map((issue) => (
            <div key={issue}>{issue}</div>
          ))}
          <Button hierarchy="secondary" size="xs" endIcon={<ArrowUpRight />} onClick={() => void run(() => api.openHost(host))}>
            Open {HOSTS[host]}
          </Button>
        </div>
      ))}
      {supported ? (
        <>
          <label>
            GitHub repository
            <Input
              value={repo}
              placeholder="owner/repository"
              maxLength={150}
              onChange={(e) => {
                setRepo(e.target.value)
                setCopied(false)
              }}
            />
          </label>
          <div>
            Each new PR can use your plan. Instructions alone cannot restrict permissions. Verify the account, PR-open filter,
            read-only access, private results and usage limits before enabling in the provider. Orbit cannot confirm or stop a manually
            created subscription.
          </div>
          {validRepo && (
            <>
              <strong>Review before copying. Remove any requests to post, change data or remember prior runs.</strong>
              <pre>{text}</pre>
              <Button
                size="xs"
                onClick={() =>
                  void run(async () => {
                    await navigator.clipboard.writeText(text)
                    setCopied(true)
                  })
                }
              >
                {copied ? 'Copied' : 'Copy instructions'}
              </Button>
            </>
          )}
        </>
      ) : (
        <strong>Keep as a local draft</strong>
      )}
    </>
  )
}
