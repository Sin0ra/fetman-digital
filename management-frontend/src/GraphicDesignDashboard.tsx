import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import fetmanLogo from '../../fetman digital 2023 black.png'
import Dialog, { type DialogVariant } from './Dialog'
import PasswordChange from './PasswordChange'

type Asset = {
  id: number
  task_id: number | null
  original_name: string
  media_type: string
  byte_size: number
  previewUrl?: string
}

type DesignContent = {
  id: number
  type: 'banner' | 'portfolio' | 'visual'
  title: string
  description: string
  alt_text: string
  asset_id: number | null
  category: string
  tags: string[] | string
  display_order: number
  publication_status: 'draft' | 'published'
  source_key: string | null
  legacy_image_url: string | null
}

type ContentForm = {
  type: DesignContent['type']
  title: string
  description: string
  altText: string
  assetId: string
  category: string
  tags: string
  displayOrder: string
}

type DialogState = {
  variant: DialogVariant
  title: string
  description: string
  confirmLabel?: string
  onConfirm?: () => void | Promise<void>
}

type DashboardSection = 'portfolio' | 'settings'

const navigation: { id: DashboardSection; label: string; icon: string }[] = [
  { id: 'portfolio', label: 'Portfolio', icon: 'P' },
  { id: 'settings', label: 'Settings', icon: 'S' },
]
const emptyContentForm: ContentForm = {
  type: 'portfolio',
  title: '',
  description: '',
  altText: '',
  assetId: '',
  category: 'logo',
  tags: '',
  displayOrder: '0',
}

async function requestJson(path: string, init?: RequestInit) {
  return fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
}

async function responseData<T>(response: Response): Promise<T> {
  const result = (await response.json().catch(() => ({}))) as {
    error?: string
  }
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.')
  return result as T
}

class SessionExpiredError extends Error {}

async function responseDataForSession<T>(
  response: Response,
  onSessionExpired: () => void,
): Promise<T> {
  if (response.status === 401) {
    onSessionExpired()
    throw new SessionExpiredError()
  }
  return responseData<T>(response)
}

async function mutate<T>(
  path: string,
  method: string,
  body: unknown,
  onSessionExpired: () => void,
): Promise<T> {
  const tokenResponse = await requestJson('/api/auth/csrf')
  const { csrfToken } = await responseDataForSession<{ csrfToken: string }>(tokenResponse, onSessionExpired)
  const response = await requestJson(path, {
    method,
    headers: { 'X-CSRF-Token': csrfToken },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (response.status === 204) return undefined as T
  return responseDataForSession<T>(response, onSessionExpired)
}

function GraphicDesignDashboard({
  email,
  onLogout,
  onSessionExpired,
  loggingOut,
  logoutError,
}: {
  email: string
  onLogout: () => void
  onSessionExpired: () => void
  loggingOut: boolean
  logoutError: string
}) {
  const [activeSection, setActiveSection] = useState<DashboardSection>('portfolio')
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false)
  const [content, setContent] = useState<DesignContent[]>([])
  const [contentSearch, setContentSearch] = useState('')
  const [contentFilter, setContentFilter] = useState<'all' | 'published' | 'draft'>('all')
  const [contentCategory, setContentCategory] = useState('all')
  const [editingContentId, setEditingContentId] = useState<number | null>(null)
  const [contentFormOpen, setContentFormOpen] = useState(false)
  const [contentForm, setContentForm] = useState<ContentForm>(emptyContentForm)
  const [busy, setBusy] = useState(false)
  const [loadingWorkspace, setLoadingWorkspace] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [dialog, setDialog] = useState<DialogState | null>(null)
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null)
  const navigationRef = useRef<HTMLElement>(null)
  const sessionExpiredRef = useRef(false)
  const onSessionExpiredRef = useRef(onSessionExpired)
  onSessionExpiredRef.current = onSessionExpired

  const expireSession = useCallback(() => {
    if (sessionExpiredRef.current) return
    sessionExpiredRef.current = true
    onSessionExpiredRef.current()
  }, [])

  function createNewProject() {
    setActiveSection('portfolio')
    setEditingContentId(null)
    setContentForm(emptyContentForm)
    setContentFormOpen(true)
  }

  function navigateTo(section: DashboardSection) {
    setActiveSection(section)
    closeMobileNavigation()
    setError('')
    setNotice('')
  }

  function closeMobileNavigation() {
    setMobileNavigationOpen(false)
    mobileMenuButtonRef.current?.focus()
  }

  useEffect(() => {
    if (!mobileNavigationOpen) return
    navigationRef.current?.querySelector<HTMLButtonElement>('.sidebar-nav button:not(:disabled)')?.focus()
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') closeMobileNavigation()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [mobileNavigationOpen])

  const refreshWorkspace = useCallback(async () => {
    setLoadingWorkspace(true)
    try {
      const contentResponse = await requestJson('/api/graphic-design/content')
      const contentResult = await responseDataForSession<{ content: DesignContent[] }>(
        contentResponse,
        expireSession,
      )
      setContent(contentResult.content)
    } finally {
      setLoadingWorkspace(false)
    }
  }, [expireSession])

  async function uploadProjectImage(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('Choose a JPEG, PNG, or WebP image.')
      input.value = ''
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Image uploads are limited to 5 MB.')
      input.value = ''
      return
    }

    await runAction(async () => {
      const tokenResponse = await requestJson('/api/auth/csrf')
      const { csrfToken } = await responseDataForSession<{ csrfToken: string }>(
        tokenResponse,
        expireSession,
      )
      const response = await requestJson('/api/graphic-design/assets', {
        method: 'POST',
        headers: {
          'Content-Type': file.type,
          'X-CSRF-Token': csrfToken,
          'X-File-Name': file.name,
        },
        body: file,
      })
      const { asset } = await responseDataForSession<{ asset: Asset }>(
        response,
        expireSession,
      )
      setContentForm((current) => ({ ...current, assetId: String(asset.id) }))
    }, 'Image uploaded and attached to this project.')

    input.value = ''
  }

  useEffect(() => {
    let cancelled = false
    async function loadWorkspace() {
      try {
        await refreshWorkspace()
      } catch (reason) {
        if (!cancelled && !(reason instanceof SessionExpiredError)) {
          setError(reason instanceof Error ? reason.message : 'Unable to load the workspace.')
        }
      }
    }
    void loadWorkspace()
    return () => {
      cancelled = true
    }
  }, [refreshWorkspace])

  async function runAction(action: () => Promise<void>, successMessage?: string) {
    if (sessionExpiredRef.current) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
      if (successMessage) setNotice(successMessage)
    } catch (reason) {
      if (!(reason instanceof SessionExpiredError)) {
        setError(reason instanceof Error ? reason.message : 'The request could not be completed.')
      }
    } finally {
      setBusy(false)
    }
  }

  async function saveContent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const tags = contentForm.tags.split(',').map((tag) => tag.trim()).filter(Boolean)
    const displayOrder = Number(contentForm.displayOrder)
    if (tags.length > 12) {
      setError('Use no more than 12 tags.')
      return
    }
    if (!Number.isInteger(displayOrder) || displayOrder < 0 || displayOrder > 100000) {
      setError('Display order must be a whole number between 0 and 100000.')
      return
    }
    await runAction(async () => {
      const body = {
        type: contentForm.type,
        title: contentForm.title,
        description: contentForm.description,
        altText: contentForm.altText,
        category: contentForm.category,
        tags,
        displayOrder,
        ...(editingContentId
          ? contentForm.assetId
            ? { assetId: contentForm.assetId }
            : {}
          : { assetId: contentForm.assetId || null }),
      }
      if (editingContentId) {
        await mutate(`/api/graphic-design/content/${editingContentId}`, 'PATCH', body, expireSession)
      } else {
        await mutate('/api/graphic-design/content', 'POST', body, expireSession)
      }
      setEditingContentId(null)
      setContentForm(emptyContentForm)
      setContentFormOpen(false)
      await refreshWorkspace()
    }, editingContentId ? 'Content updated and version saved.' : 'Draft created.')
  }

  function editContent(item: DesignContent) {
    setActiveSection('portfolio')
    setContentFormOpen(true)
    setEditingContentId(item.id)
    setContentForm({
      type: item.type,
      title: item.title,
      description: item.description,
      altText: item.alt_text,
      assetId: item.asset_id ? String(item.asset_id) : '',
      category: item.category || 'logo',
      tags: (Array.isArray(item.tags) ? item.tags : []).join(', '),
      displayOrder: String(item.display_order ?? 0),
    })
  }

  function changePublication(item: DesignContent) {
    const publishing = item.publication_status !== 'published'
    setDialog({
      variant: 'confirm',
      title: publishing ? 'Publish this content?' : 'Unpublish this content?',
      description: publishing
        ? `Publish “${item.title}” to the public website?`
        : `Remove “${item.title}” from the public website? Its saved content and revision history will remain.`,
      confirmLabel: publishing ? 'Publish content' : 'Unpublish content',
      onConfirm: () => void performPublicationChange(item),
    })
  }

  async function performPublicationChange(item: DesignContent) {
    await runAction(async () => {
      const action = item.publication_status === 'published' ? 'unpublish' : 'publish'
      await mutate(`/api/graphic-design/content/${item.id}/${action}`, 'POST', undefined, expireSession)
      await refreshWorkspace()
      setDialog(null)
    }, item.publication_status === 'published' ? 'Content unpublished.' : 'Content published to the public website.')
  }

  async function removeContent(item: DesignContent) {
    setDialog({
      variant: 'destructive',
      title: 'Remove this draft?',
      description: `Remove “${item.title}”? Its version history will be retained.`,
      confirmLabel: 'Remove draft',
      onConfirm: () => void performRemoveContent(item),
    })
  }

  async function performRemoveContent(item: DesignContent) {
    if (sessionExpiredRef.current) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await mutate(`/api/graphic-design/content/${item.id}`, 'DELETE', { confirm: true }, expireSession)
      await refreshWorkspace()
      setDialog({
        variant: 'success',
        title: 'Draft removed',
        description: 'The draft was removed. Its version history is retained.',
      })
    } catch (reason) {
      if (!(reason instanceof SessionExpiredError)) {
        setDialog({
          variant: 'error',
          title: 'Draft not removed',
          description: reason instanceof Error ? reason.message : 'Unable to remove this draft.',
        })
      }
    } finally {
      setBusy(false)
    }
  }

  const publishedCount = content.filter((item) => item.publication_status === 'published').length
  const draftCount = content.length - publishedCount
  const filteredContent = content.filter((item) => {
    const matchesFilter = contentFilter === 'all' || item.publication_status === contentFilter
    const matchesCategory = contentCategory === 'all' || item.category === contentCategory
    const query = contentSearch.trim().toLowerCase()
    const itemTags = Array.isArray(item.tags) ? item.tags : []
    const matchesSearch = !query || [item.title, item.description, item.category, ...itemTags]
      .join(' ')
      .toLowerCase()
      .includes(query)
    return matchesFilter && matchesCategory && matchesSearch
  })
  const editingItem = content.find((item) => item.id === editingContentId)
  const pageDetails: Record<DashboardSection, { title: string; description: string }> = {
    portfolio: {
      title: 'Portfolio',
      description: 'Create, refine and publish approved design work to the public website.',
    },
    settings: {
      title: 'Settings',
      description: 'Manage your account security and profile.',
    },
  }

  return (
    <div className="portal-layout">
      <aside id="graphic-design-navigation" ref={navigationRef} className={`portal-sidebar${mobileNavigationOpen ? ' portal-sidebar-open' : ''}`} aria-label="Management navigation">
        <a className="brand portal-brand" href="/graphic-design" onClick={(event) => { event.preventDefault(); navigateTo('portfolio') }}>
          <img className="brand-logo" src={fetmanLogo} alt="" />
          <span><strong>Fetman Digital</strong><span className="brand-caption">Management platform</span></span>
        </a>
        <p className="sidebar-label">WORKSPACE</p>
        <nav className="sidebar-nav" aria-label="Workspace sections">
          {navigation.map((item) => (
            <button
              className={`sidebar-link${activeSection === item.id ? ' sidebar-link-active' : ''}`}
              type="button"
              key={item.id}
              aria-current={activeSection === item.id ? 'page' : undefined}
              onClick={() => navigateTo(item.id)}
            >
              <span className="sidebar-icon" aria-hidden="true">{item.icon}</span>{item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-account">
          <span className="account-avatar" aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span>
          <span className="sidebar-account-copy"><strong>{email}</strong><span>Graphic Design</span></span>
        </div>
      </aside>

      {mobileNavigationOpen && <button className="sidebar-backdrop" type="button" aria-label="Close navigation" onClick={closeMobileNavigation} />}

      <div className="portal-main">
        <header className="portal-topbar">
          <button
            className="mobile-menu-button"
            type="button"
            ref={mobileMenuButtonRef}
            aria-label={mobileNavigationOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-controls="graphic-design-navigation"
            aria-expanded={mobileNavigationOpen}
            onClick={() => mobileNavigationOpen ? closeMobileNavigation() : setMobileNavigationOpen(true)}
          >
            <span aria-hidden="true">{mobileNavigationOpen ? '×' : '☰'}</span>
          </button>
          <div className="topbar-context"><span className="topbar-kicker">Graphic Design workspace</span><strong>{pageDetails[activeSection].title}</strong></div>
          <div className="portal-topbar-actions">
            <span className="topbar-user">{email}</span>
            <button className="button button-secondary logout-button" onClick={onLogout} disabled={loggingOut}>
              {loggingOut ? 'Signing out…' : 'Log out'}
            </button>
          </div>
        </header>

        <main className="dashboard-content portal-content">
          <header className="page-heading">
            <div>
              <p className="eyebrow">Graphic Design</p>
              <h1>{pageDetails[activeSection].title}</h1>
              <p className="dashboard-intro">{pageDetails[activeSection].description}</p>
            </div>
            {activeSection === 'portfolio' && (
              <button className="button button-primary new-project-button" type="button" onClick={createNewProject}>
                <span aria-hidden="true">+</span> New Project
              </button>
            )}
          </header>
          {error && <p className="form-error" role="alert">{error}</p>}
          {loadingWorkspace && <p role="status">Loading your design workspace…</p>}
          {notice && <p className="success-message" role="status">{notice}</p>}
          {logoutError && <p className="form-error" role="alert">{logoutError}</p>}

          {activeSection === 'portfolio' && (
            <section aria-label="Portfolio projects">
              <div className="portfolio-toolbar">
                <label>Search projects<input type="search" value={contentSearch} onChange={(event) => setContentSearch(event.target.value)} placeholder="Search titles, descriptions or tags" /></label>
                <label>Publication status<select value={contentFilter} onChange={(event) => setContentFilter(event.target.value as typeof contentFilter)}>
                  <option value="all">All statuses ({content.length})</option>
                  <option value="published">Published ({publishedCount})</option>
                  <option value="draft">Draft / unpublished ({draftCount})</option>
                </select></label>
                <label>Category<select value={contentCategory} onChange={(event) => setContentCategory(event.target.value)}>
                  <option value="all">All categories</option><option value="logo">Logo design</option><option value="branding">Branding</option><option value="print">Print</option>
                </select></label>
              </div>
              {contentFormOpen && (
                <form className="workspace-form content-form project-editor" onSubmit={saveContent}>
                  <div className="editor-heading"><div><p className="eyebrow">{editingContentId ? 'Update project details' : 'New portfolio entry'}</p><h2>{editingContentId ? 'Edit project' : 'Create a project draft'}</h2></div><button className="icon-close-button" type="button" aria-label="Close project form" onClick={() => { setContentFormOpen(false); setEditingContentId(null); setContentForm(emptyContentForm) }}>×</button></div>
                  <label>Project title<input required maxLength={160} value={contentForm.title} onChange={(event) => setContentForm((current) => ({ ...current, title: event.target.value }))} /></label>
                  <label>Description<textarea rows={3} maxLength={5000} value={contentForm.description} onChange={(event) => setContentForm((current) => ({ ...current, description: event.target.value }))} /></label>
                  <label>Image alt text<input maxLength={250} value={contentForm.altText} onChange={(event) => setContentForm((current) => ({ ...current, altText: event.target.value }))} /></label>
                  <div className="editor-fields">
                    <label>Category<select value={contentForm.category} onChange={(event) => setContentForm((current) => ({ ...current, category: event.target.value }))}><option value="logo">Logo design</option><option value="branding">Branding</option><option value="print">Print</option></select></label>
                    <label>Display order<input type="number" min={0} max={100000} required value={contentForm.displayOrder} onChange={(event) => setContentForm((current) => ({ ...current, displayOrder: event.target.value }))} /></label>
                  </div>
                  <label>Tags, separated by commas<input maxLength={500} value={contentForm.tags} onChange={(event) => setContentForm((current) => ({ ...current, tags: event.target.value }))} /></label>
                  <label>Project image
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={busy}
                      onChange={(event) => void uploadProjectImage(event)}
                    />
                    <span className="field-hint">JPEG, PNG or WebP · Maximum 5 MB</span>
                  </label>
                  {contentForm.assetId ? (
                    <img
                      className="content-thumbnail editor-thumbnail"
                      src={`/api/graphic-design/assets/${contentForm.assetId}/preview`}
                      alt="Project image preview"
                    />
                  ) : editingItem?.legacy_image_url ? (
                    <img
                      className="content-thumbnail editor-thumbnail"
                      src={new URL(editingItem.legacy_image_url, 'https://fetmandigital.com/').href}
                      alt={editingItem.alt_text || editingItem.title}
                    />
                  ) : (
                    <p className="field-hint">Upload an image to attach it to this project.</p>
                  )}
                  <div className="form-actions"><button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Saving…' : editingContentId ? 'Save changes' : 'Save draft'}</button><button className="button button-secondary" type="button" disabled={busy} onClick={() => { setContentFormOpen(false); setEditingContentId(null); setContentForm(emptyContentForm) }}>Cancel</button></div>
                </form>
              )}
              {!loadingWorkspace && filteredContent.length === 0 && <p className="empty-state portfolio-empty">{content.length === 0 ? 'No portfolio projects yet. Create a project draft to get started.' : 'No projects match these search and filter options.'}</p>}
              <div className="portfolio-card-grid">
                {filteredContent.map((item) => (
                  <article className="portfolio-card" key={item.id}>
                    <div className="portfolio-card-image">
                      {item.asset_id ? <img src={`/api/graphic-design/assets/${item.asset_id}/preview`} alt={item.alt_text || item.title} loading="lazy" /> : item.legacy_image_url ? <img src={new URL(item.legacy_image_url, 'https://fetmandigital.com/').href} alt={item.alt_text || item.title} loading="lazy" /> : <div className="portfolio-image-placeholder" aria-label="No project image"><span aria-hidden="true">FD</span></div>}
                      <span className={`publication-badge${item.publication_status === 'published' ? ' publication-badge-live' : ''}`}>{item.publication_status === 'published' ? 'Published' : 'Draft / unpublished'}</span>
                    </div>
                    <div className="portfolio-card-body">
                      <div className="portfolio-card-meta"><span>{item.category || 'Uncategorised'}</span><span>Order {item.display_order}</span></div>
                      <h2>{item.title}</h2>
                      <p>{item.description || 'No description provided.'}</p>
                      {Array.isArray(item.tags) && item.tags.length > 0 && <ul className="portfolio-tag-list" aria-label="Project tags">{item.tags.map((tag) => <li key={tag}>{tag}</li>)}</ul>}
                      <div className="portfolio-card-actions">
                        <a className="button button-secondary" href={`/api/graphic-design/content/${item.id}/preview`} target="_blank" rel="noreferrer">Preview</a>
                        <button className="button button-secondary" type="button" disabled={busy} onClick={() => editContent(item)}>Edit</button>
                        <button className="button button-primary" type="button" disabled={busy} onClick={() => void changePublication(item)}>{item.publication_status === 'published' ? 'Unpublish' : 'Publish'}</button>
                        {item.publication_status !== 'published' && <button className="button button-danger" type="button" disabled={busy} onClick={() => void removeContent(item)}>Remove draft</button>}
                        {item.publication_status === 'published' && <span className="published-retention-note">Unpublish before removing</span>}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}

          {activeSection === 'settings' && (
            <section className="settings-grid" aria-label="Account settings">
              <article className="settings-card">
                <p className="eyebrow">Account</p><h2>Profile</h2>
                <dl className="account-details"><div><dt>Email address</dt><dd>{email}</dd></div><div><dt>Workspace role</dt><dd>Graphic Design</dd></div><div><dt>Portal access</dt><dd>Portfolio content and project publishing</dd></div></dl>
              </article>
              <article className="settings-card">
                <p className="eyebrow">Security</p><h2>Password</h2>
                <p className="settings-description">Change your password securely. Existing sessions on other devices will be signed out after a successful change.</p>
                <PasswordChange />
              </article>
            </section>
          )}
        </main>
        <footer className="portal-footer">Fetman Digital <span aria-hidden="true">·</span> Internal tools</footer>
      </div>
      <Dialog
        open={dialog !== null}
        variant={dialog?.variant ?? 'info'}
        title={dialog?.title ?? ''}
        description={dialog?.description ?? ''}
        confirmLabel={dialog?.confirmLabel}
        busy={busy}
        onConfirm={dialog?.onConfirm}
        onCancel={() => setDialog(null)}
      />
    </div>
  )
}

export default GraphicDesignDashboard
