import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { Select } from './select';
import { Modal } from './ui';
import { date } from './format';
import { queryPeople, queryPersonOrganizations, type PersonOrganization, type PersonQuery, type PersonSummary } from './api';

const MAX_SELECTION = 1000;

async function fetchPeopleByIds(scope: PersonQuery['scope'], projectId: string | undefined, ids: string[], excludeIds?: string[]): Promise<PersonSummary[]> {
  if (!ids.length) return [];
  const out: PersonSummary[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const page = await queryPeople({ scope, projectId, ids: chunk, excludeIds, pageSize: 100 });
    out.push(...page.items);
  }
  return out;
}

export function PersonField({
  id, scope, projectId, multiple, value, onChange, required, invalid, disabled, excludeIds, describedBy, placeholder = '选择人员',
}: {
  id: string; scope: PersonQuery['scope']; projectId?: string; multiple?: boolean;
  value: string[]; onChange: (ids: string[]) => void;
  required?: boolean; invalid?: boolean; disabled?: boolean; excludeIds?: string[]; describedBy?: string; placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const trigger = useRef<HTMLButtonElement>(null);

  const label = value.length === 0 ? placeholder
    : value.length === 1 ? names[value[0]] ?? '1 人'
      : value.length === 2 ? `${names[value[0]] ?? value[0]}、${names[value[1]] ?? value[1]}`
        : `${names[value[0]] ?? value[0]} 等 ${value.length} 人`;

  useEffect(() => {
    const missing = value.filter(item => !names[item]);
    if (!missing.length) return;
    fetchPeopleByIds(scope, projectId, missing, excludeIds)
      .then(items => setNames(current => ({ ...current, ...Object.fromEntries(items.map(item => [item.id, `${item.name}（${item.directoryId}）`])) })))
      .catch(() => undefined);
  }, [value.join(','), scope, projectId, excludeIds?.join(',')]);

  return <>
    <button type="button" id={id} ref={trigger} className={`person-trigger ${invalid ? 'is-invalid' : ''}`}
      disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-required={required} aria-invalid={invalid || undefined}
      aria-describedby={describedBy} onClick={() => !disabled && setOpen(true)}>
      <span className={value.length ? 'person-value' : 'date-placeholder'}>{label}</span>
      <Icon name="users" size={15} />
    </button>
    {open && <PersonPicker scope={scope} projectId={projectId} multiple={multiple} initial={value} required={required} excludeIds={excludeIds}
      onClose={() => { setOpen(false); trigger.current?.focus(); }}
      onConfirm={(ids, people) => {
        onChange(ids);
        setNames(current => ({ ...current, ...Object.fromEntries(people.map(item => [item.id, `${item.name}（${item.directoryId}）`])) }));
        setOpen(false);
        trigger.current?.focus();
      }} />}
  </>;
}

function PersonPicker({ scope, projectId, multiple, initial, required, excludeIds, onClose, onConfirm }: {
  scope: PersonQuery['scope']; projectId?: string; multiple?: boolean; required?: boolean; excludeIds?: string[];
  initial: string[]; onClose: () => void; onConfirm: (ids: string[], people: PersonSummary[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'' | 'employee' | 'contractor'>('');
  const [organizationId, setOrganizationId] = useState('');
  const [includeChildren, setIncludeChildren] = useState(true);
  const [orgSearch, setOrgSearch] = useState('');
  const [orgPage, setOrgPage] = useState(1);
  const [orgTotal, setOrgTotal] = useState(0);
  const [rootOrgs, setRootOrgs] = useState<PersonOrganization[]>([]);
  const [childrenMap, setChildrenMap] = useState<Record<string, PersonOrganization[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [orgError, setOrgError] = useState('');
  const [orgLoading, setOrgLoading] = useState(false);

  const [items, setItems] = useState<PersonSummary[]>([]);
  const [selected, setSelected] = useState<PersonSummary[]>([]);
  const [missingIds, setMissingIds] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [mobileTab, setMobileTab] = useState<'orgs' | 'people' | 'selected'>('people');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { searchRef.current?.focus(); }, []);

  const loadOrgs = useCallback(async (pageNum = 1, append = false) => {
    setOrgLoading(true);
    setOrgError('');
    try {
      const res = await queryPersonOrganizations({
        scope, projectId,
        parentId: orgSearch.trim() ? undefined : null,
        query: orgSearch.trim() || undefined,
        page: pageNum, pageSize: 30,
      });
      setRootOrgs(prev => append ? [...prev, ...res.items.filter(i => !prev.some(p => p.id === i.id))] : res.items);
      setOrgTotal(res.total);
      setOrgPage(pageNum);
    } catch (e) {
      setOrgError(e instanceof Error ? e.message : '组织读取失败');
    } finally {
      setOrgLoading(false);
    }
  }, [scope, projectId, orgSearch]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadOrgs(1, false); }, 180);
    return () => window.clearTimeout(timer);
  }, [loadOrgs]);

  async function toggleExpand(org: PersonOrganization) {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(org.id)) next.delete(org.id); else next.add(org.id);
      return next;
    });
    if (!childrenMap[org.id] && org.hasChildren) {
      try {
        const res = await queryPersonOrganizations({ scope, projectId, parentId: org.id, page: 1, pageSize: 50 });
        setChildrenMap(prev => ({ ...prev, [org.id]: res.items }));
      } catch { /* keep expandable */ }
    }
  }

  useEffect(() => {
    if (!initial.length) { setSelected([]); setMissingIds([]); return; }
    let alive = true;
    fetchPeopleByIds(scope, projectId, initial, excludeIds)
      .then(found => {
        if (!alive) return;
        const byId = new Map(found.map(p => [p.id, p]));
        setSelected(initial.map(id => byId.get(id)).filter((p): p is PersonSummary => Boolean(p)));
        setMissingIds(initial.filter(id => !byId.has(id)));
      })
      .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : '已选人员核验失败'); });
    return () => { alive = false; };
  }, [scope, projectId, initial.join(','), excludeIds?.join(',')]);

  const loadPeople = useCallback(async (pageNum = 1, append = false) => {
    setBusy(true);
    setError('');
    try {
      const value = await queryPeople({
        scope, projectId,
        query: query.trim() || undefined,
        organizationId: organizationId || undefined,
        includeChildren,
        category: category || undefined,
        excludeIds,
        page: pageNum,
        pageSize: 40,
      });
      setItems(prev => append ? [...prev, ...value.items.filter(item => !prev.some(existing => existing.id === item.id))] : value.items);
      setTotal(value.total);
      setPage(pageNum);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '人员读取失败');
    } finally {
      setBusy(false);
    }
  }, [scope, projectId, query, organizationId, includeChildren, category, excludeIds]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void loadPeople(1, false); }, 200);
    return () => window.clearTimeout(timer);
  }, [loadPeople]);

  const chosen = new Set(selected.map(person => person.id));
  const selectableOnPage = items.filter(person => person.selectable);
  const unavailableSelected = selected.filter(person => !person.selectable);
  const hasInvalidSelection = missingIds.length > 0 || unavailableSelected.length > 0;
  const totalSelectedCount = selected.length + missingIds.length;

  function toggle(person: PersonSummary) {
    if (!person.selectable) return;
    if (!multiple) {
      setSelected([person]);
      setMissingIds([]);
      return;
    }
    setSelected(current => {
      if (chosen.has(person.id)) return current.filter(item => item.id !== person.id);
      if (current.length >= MAX_SELECTION) return current;
      return [...current, person];
    });
  }

  function selectPage() {
    if (!multiple) return;
    setSelected(current => {
      const seen = new Set(current.map(person => person.id));
      const added = selectableOnPage.filter(person => !seen.has(person.id));
      return [...current, ...added].slice(0, MAX_SELECTION);
    });
  }

  async function confirmSelection() {
    if (hasInvalidSelection) return;
    const ids = selected.map(p => p.id);
    if (required && !ids.length) return;
    if (!ids.length) { onConfirm([], []); return; }
    setConfirming(true);
    setError('');
    try {
      const verified = await fetchPeopleByIds(scope, projectId, ids, excludeIds);
      const byId = new Map(verified.map(p => [p.id, p]));
      const nextMissing = ids.filter(id => !byId.has(id));
      const nextSelected = ids.map(id => byId.get(id)).filter((p): p is PersonSummary => Boolean(p));
      setSelected(nextSelected);
      setMissingIds(nextMissing);
      if (nextMissing.length > 0 || nextSelected.some(p => !p.selectable)) {
        setError('部分已选人员状态已变更或不可用，请在右侧移除后再确认。');
        return;
      }
      onConfirm(ids, nextSelected);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '确认核验失败，请重试');
    } finally {
      setConfirming(false);
    }
  }

  function renderOrgNode(org: PersonOrganization, depth = 0): React.ReactNode {
    const isExp = expanded.has(org.id);
    const children = childrenMap[org.id] ?? [];
    return <div key={org.id}>
      <div className={`org-tree-row ${organizationId === org.id ? 'is-selected' : ''}`} style={{ paddingLeft: `${8 + depth * 14}px` }}>
        {org.hasChildren && !orgSearch.trim()
          ? <button type="button" className="org-tree-toggle" aria-label={isExp ? '收起下级组织' : '展开下级组织'} onClick={() => void toggleExpand(org)}>
            {isExp ? '▾' : '▸'}
          </button>
          : <span className="org-tree-spacer" aria-hidden="true" />}
        <button type="button" className="org-tree-btn" onClick={() => { setOrganizationId(org.id); setMobileTab('people'); }}>
          <span>{org.name}</span>
          {!org.active && <small className="muted">（停用）</small>}
        </button>
      </div>
      {isExp && children.map(child => renderOrgNode(child, depth + 1))}
    </div>;
  }

  return <Modal title={multiple ? '选择人员（可多选，最多 1000 人）' : '选择人员'} subtitle="仅显示当前账号可见范围，确认时会重新核验人员状态。" icon="users" onClose={onClose} size="xl"
    footer={<><span className="foot-note">
      已选 {totalSelectedCount} 人{multiple ? ` / 上限 ${MAX_SELECTION} 人` : ''}
      {hasInvalidSelection ? ' · 请先移除不可用人员' : ''}
    </span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={onClose} disabled={confirming}>取消</button>
        <button type="button" className="btn btn-primary"
          disabled={confirming || busy || hasInvalidSelection || (required && totalSelectedCount === 0)}
          onClick={() => void confirmSelection()}>
          {confirming ? '正在核验…' : totalSelectedCount === 0 ? '确认清空' : '确认选择'}
        </button>
      </div></>}>
    <div className="person-mobile-tabs seg" role="tablist" aria-label="选择区域">
      <button type="button" role="tab" aria-selected={mobileTab === 'orgs'} onClick={() => setMobileTab('orgs')}>组织</button>
      <button type="button" role="tab" aria-selected={mobileTab === 'people'} onClick={() => setMobileTab('people')}>候选 ({total})</button>
      <button type="button" role="tab" aria-selected={mobileTab === 'selected'} onClick={() => setMobileTab('selected')}>已选 ({totalSelectedCount})</button>
    </div>

    <div className="person-search">
      <label className="field grow"><span className="label">搜索人员</span>
        <input ref={searchRef} className="input" value={query} placeholder="姓名、账号或组织路径"
          onChange={event => setQuery(event.target.value)} />
      </label>
      <label className="field"><span className="label">类别</span>
        <Select value={category} onChange={v => setCategory(v as typeof category)} options={[
          { value: '', label: '全部类别' },
          { value: 'employee', label: '员工' },
          { value: 'contractor', label: '外部协作' },
        ]} />
      </label>
      <label className="person-scope-toggle">
        <input type="checkbox" checked={includeChildren} onChange={event => setIncludeChildren(event.target.checked)} />包含下级
      </label>
      {multiple && selectableOnPage.length > 0 && <button type="button" className="btn btn-sm" onClick={selectPage}>全选当前页</button>}
    </div>
    {error && <div className="notice is-danger" role="alert">
      {error} <button type="button" className="link-btn" onClick={() => void loadPeople(1, false)}>重试</button>
    </div>}

    <div className={`person-layout is-three-pane tab-${mobileTab}`}>
      <aside className="person-orgs" aria-label="组织筛选">
        <input className="input" value={orgSearch} onChange={e => setOrgSearch(e.target.value)} placeholder="搜索组织…" aria-label="搜索组织" />
        <div className="org-tree-list">
          <div className={`org-tree-row ${organizationId === '' ? 'is-selected' : ''}`}>
            <span className="org-tree-spacer" aria-hidden="true" />
            <button type="button" className="org-tree-btn" onClick={() => { setOrganizationId(''); setMobileTab('people'); }}>全部组织</button>
          </div>
          {rootOrgs.map(org => renderOrgNode(org, 0))}
          {orgError && <div className="notice is-danger">{orgError} <button type="button" className="link-btn" onClick={() => void loadOrgs(1, false)}>重试</button></div>}
          {orgLoading && <p className="secondary person-empty">正在读取组织…</p>}
          {rootOrgs.length < orgTotal && <button type="button" className="btn btn-sm person-more" disabled={orgLoading} onClick={() => void loadOrgs(orgPage + 1, true)}>更多组织</button>}
        </div>
      </aside>

      <div className="person-results">
        {items.map(person => <button type="button" key={person.id} className={`person-row ${chosen.has(person.id) ? 'is-selected' : ''}`}
          aria-pressed={chosen.has(person.id)} disabled={!person.selectable} onClick={() => toggle(person)}>
          <span className="person-check" aria-hidden="true">{chosen.has(person.id) ? (multiple ? '✓' : '●') : ''}</span>
          <span className="person-main">
            <span className="person-name">{person.name}<span className="person-account">{person.directoryId}</span></span>
            <span className="person-path">
              {person.organizationPath || '未归属组织'} · {person.category === 'employee' ? '员工' : '外部协作'}
              {person.validUntil ? ` · 有效期至 ${date(person.validUntil)}` : ''}
            </span>
            {!person.selectable && <span className="person-reason">{person.unavailableReason ?? '当前不可选'}</span>}
          </span>
        </button>)}
        {!items.length && !busy && <p className="secondary person-empty">{query ? '没有匹配的人员' : '当前范围没有可选人员'}</p>}
        {busy && <p className="secondary person-empty">正在读取…</p>}
        {items.length > 0 && items.length < total && <button type="button" className="btn btn-sm person-more" disabled={busy} onClick={() => void loadPeople(page + 1, true)}>
          加载更多（已显示 {items.length} / {total}）
        </button>}
      </div>

      <aside className="person-chosen">
        <p className="eyebrow">已选 {totalSelectedCount} 人</p>
        {missingIds.map(id => <div key={id} className="person-chip is-bad">
          <span>{id}<small>人员已不存在或不可见</small></span>
          <button type="button" className="icon-btn" aria-label={`移除 ${id}`} onClick={() => setMissingIds(cur => cur.filter(x => x !== id))}>
            <Icon name="close" size={13} />
          </button>
        </div>)}
        {selected.map(person => <div key={person.id} className={`person-chip ${!person.selectable ? 'is-bad' : ''}`}>
          <span>
            {person.name}<small>{person.directoryId}{person.organizationPath ? ` · ${person.organizationPath}` : ''}</small>
            {!person.selectable && <small className="person-reason">{person.unavailableReason ?? '当前不可用'}</small>}
          </span>
          <button type="button" className="icon-btn" aria-label={`移除 ${person.name}`} onClick={() => setSelected(current => current.filter(item => item.id !== person.id))}>
            <Icon name="close" size={13} />
          </button>
        </div>)}
        {!totalSelectedCount && <p className="secondary">还没有选择人员。确认后才会回填到当前表单。</p>}
        {totalSelectedCount > 0 && <button type="button" className="link-btn" onClick={() => { setSelected([]); setMissingIds([]); }}>清空</button>}
      </aside>
    </div>
  </Modal>;
}
