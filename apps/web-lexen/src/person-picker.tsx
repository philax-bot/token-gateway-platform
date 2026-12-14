import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';
import { Modal } from './ui';
import { date } from './format';
import { queryPeople, queryPersonOrganizations, type PersonOrganization, type PersonQuery, type PersonSummary } from './api';

export function PersonField({ id, scope, projectId, multiple, value, onChange, required, invalid, describedBy, placeholder = '选择人员' }: {
  id: string; scope: PersonQuery['scope']; projectId?: string; multiple?: boolean;
  value: string[]; onChange: (ids: string[]) => void;
  required?: boolean; invalid?: boolean; describedBy?: string; placeholder?: string;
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
    queryPeople({ scope, projectId, ids: missing, pageSize: 100 })
      .then(page => setNames(current => ({ ...current, ...Object.fromEntries(page.items.map(item => [item.id, `${item.name}（${item.directoryId}）`])) })))
      .catch(() => undefined);
  }, [value.join(','), scope, projectId]);

  return <>
    <button type="button" id={id} ref={trigger} className={`person-trigger ${invalid ? 'is-invalid' : ''}`}
      aria-haspopup="dialog" aria-expanded={open} aria-required={required} aria-invalid={invalid || undefined}
      aria-describedby={describedBy} onClick={() => setOpen(true)}>
      <span className={value.length ? 'person-value' : 'date-placeholder'}>{label}</span>
      <Icon name="users" size={15} />
    </button>
    {open && <PersonPicker scope={scope} projectId={projectId} multiple={multiple} initial={value}
      onClose={() => { setOpen(false); trigger.current?.focus(); }}
      onConfirm={ids => {
        onChange(ids);
        queryPeople({ scope, projectId, ids, pageSize: 100 })
          .then(page => setNames(current => ({ ...current, ...Object.fromEntries(page.items.map(item => [item.id, `${item.name}（${item.directoryId}）`])) })))
          .catch(() => undefined);
        setOpen(false);
        trigger.current?.focus();
      }} />}
  </>;
}

function PersonPicker({ scope, projectId, multiple, initial, onClose, onConfirm }: {
  scope: PersonQuery['scope']; projectId?: string; multiple?: boolean;
  initial: string[]; onClose: () => void; onConfirm: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [includeChildren, setIncludeChildren] = useState(true);
  const [organizations, setOrganizations] = useState<PersonOrganization[]>([]);
  const [items, setItems] = useState<PersonSummary[]>([]);
  const [selected, setSelected] = useState<PersonSummary[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { searchRef.current?.focus(); }, []);
  useEffect(() => {
    queryPersonOrganizations({ scope, projectId, pageSize: 100 })
      .then(value => setOrganizations(value.items))
      .catch(() => setOrganizations([]));
    if (initial.length) {
      queryPeople({ scope, projectId, ids: initial, pageSize: 100 })
        .then(value => setSelected(value.items))
        .catch(() => undefined);
    }
  }, [scope, projectId]);
  useEffect(() => {
    let alive = true;
    setBusy(true); setError('');
    const timer = window.setTimeout(() => {
      queryPeople({ scope, projectId, query: query.trim() || undefined, organizationId: organizationId || undefined, includeChildren, page: 1, pageSize: 40 })
        .then(value => { if (alive) { setItems(value.items); setTotal(value.total); setPage(1); } })
        .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : '人员读取失败'); })
        .finally(() => { if (alive) setBusy(false); });
    }, 220);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [query, organizationId, includeChildren, scope, projectId]);

  const chosen = new Set(selected.map(person => person.id));
  const selectableOnPage = items.filter(person => person.selectable);

  function toggle(person: PersonSummary) {
    if (!person.selectable) return;
    if (!multiple) { onConfirm([person.id]); return; }
    setSelected(current => chosen.has(person.id) ? current.filter(item => item.id !== person.id) : [...current, person]);
  }
  function selectPage() {
    if (!multiple) return;
    setSelected(current => {
      const seen = new Set(current.map(person => person.id));
      return [...current, ...selectableOnPage.filter(person => !seen.has(person.id))];
    });
  }
  function loadMore() {
    const next = page + 1;
    setBusy(true);
    queryPeople({ scope, projectId, query: query.trim() || undefined, organizationId: organizationId || undefined, includeChildren, page: next, pageSize: 40 })
      .then(value => { setItems(current => [...current, ...value.items.filter(item => !current.some(existing => existing.id === item.id))]); setPage(next); })
      .catch(cause => setError(cause instanceof Error ? cause.message : '更多人员读取失败'))
      .finally(() => setBusy(false));
  }

  return <Modal title={multiple ? '选择人员（可多选）' : '选择人员'} subtitle="仅显示当前账号可见范围，确认后回填到表单。" icon="users" onClose={onClose} wide
    footer={<><span className="foot-note">已选 {selected.length} 人 · 仅显示当前账号可见范围</span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn btn-primary" disabled={!selected.length || busy}
          onClick={() => onConfirm(selected.map(person => person.id))}>确认选择</button>
      </div></>}>
    <div className="person-search">
      <label className="field grow"><span className="label">搜索</span>
        <input ref={searchRef} className="input" value={query} placeholder="姓名、账号或组织路径"
          onChange={event => setQuery(event.target.value)} />
      </label>
      <label className="field"><span className="label">组织</span>
        <select className="select" value={organizationId} onChange={event => setOrganizationId(event.target.value)}>
          <option value="">全部组织</option>
          {organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.path || organization.name}</option>)}
        </select>
      </label>
      <label className="person-scope-toggle">
        <input type="checkbox" checked={includeChildren} onChange={event => setIncludeChildren(event.target.checked)} />包含下级
      </label>
      {multiple && selectableOnPage.length > 0 && <button type="button" className="btn btn-sm" onClick={selectPage}>全选当前页</button>}
    </div>
    {error && <div className="notice is-danger" role="alert">{error}</div>}
    <div className="person-layout">
      <div className="person-results">
        {items.map(person => <button type="button" key={person.id} className={`person-row ${chosen.has(person.id) ? 'is-selected' : ''}`}
          aria-pressed={chosen.has(person.id)} disabled={!person.selectable} onClick={() => toggle(person)}>
          <span className="person-check" aria-hidden="true">{chosen.has(person.id) ? '✓' : ''}</span>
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
        {items.length > 0 && items.length < total && <button type="button" className="btn btn-sm person-more" disabled={busy} onClick={loadMore}>
          加载更多（已显示 {items.length} / {total}）
        </button>}
      </div>
      <aside className="person-chosen">
        <p className="eyebrow">已选 {selected.length} 人</p>
        {selected.map(person => <div key={person.id} className="person-chip">
          <span>{person.name}<small>{person.directoryId}</small></span>
          <button type="button" className="icon-btn" aria-label={`移除 ${person.name}`} onClick={() => setSelected(current => current.filter(item => item.id !== person.id))}>
            <Icon name="close" size={13} />
          </button>
        </div>)}
        {!selected.length && <p className="secondary">还没有选择人员。确认后才会回填到当前表单。</p>}
        {selected.length > 0 && <button type="button" className="link-btn" onClick={() => setSelected([])}>清空</button>}
      </aside>
    </div>
  </Modal>;
}
