import { useEffect, useMemo, useState } from 'react';
import {
  hasPermission, parseMemberImport, ROLE_LABELS, type Member, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { limitFields, limitInitial, readLimits } from '../limit-fields';
import { organizationEnabled, organizationPath, organizationTree } from '../model-readiness';
import { date, endOfDay, toDateInput, todayStamp } from '../format';

type MemberRow = PlatformSnapshot['members'][number];

const roles = Object.entries(ROLE_LABELS).map(([value, label]) => ({ value, label }));

export function MembersPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canManage = hasPermission(actor, 'administration.manage');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [query, setQuery] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [includeChildren, setIncludeChildren] = useState(true);
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<{ member?: MemberRow; draft: FormValues } | null>(null);
  const [organization, setOrganization] = useState<{ existing?: PlatformSnapshot['organizations'][number]; draft: FormValues } | null>(null);
  const [importing, setImporting] = useState<FormValues | null>(null);

  useEffect(() => {
    if (nav.targetId && data.organizations.some(o => o.id === nav.targetId)) {
      setOrganizationId(nav.targetId);
      nav.clearTarget();
    }
  }, [nav.targetId, data.organizations]);

  if (!canManage) {
    return <div className="card"><EmptyState icon="lock" title="没有组织与成员管理权限"
      actions={<button type="button" className="btn" onClick={() => nav.navigate('home', { space: 'personal' })}>返回个人空间</button>}>
      组织与成员维护仅限企业运营管理员使用。
    </EmptyState></div>;
  }

  const organizations = useMemo(
    () => data.organizations.slice().sort((a, b) => organizationPath(data.organizations, a.id).localeCompare(organizationPath(data.organizations, b.id), 'zh-CN')),
    [data.organizations],
  );
  const filterCount = [query.trim(), organizationId, category].filter(Boolean).length;

  const orgScopeIds = useMemo(
    () => organizationId ? (includeChildren ? organizationTree(data.organizations, organizationId) : new Set([organizationId])) : null,
    [data.organizations, organizationId, includeChildren],
  );

  const rows = useMemo(() => data.members
    .filter(member => !orgScopeIds || orgScopeIds.has(member.organizationId))
    .filter(member => !category || member.category === category)
    .filter(member => {
      const needle = query.trim().toLowerCase();
      return !needle || [member.name, member.directoryId ?? '', organizationPath(data.organizations, member.organizationId), ...(member.tags ?? [])]
        .some(value => value.toLowerCase().includes(needle));
    })
    .slice()
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN')),
    [data.members, data.organizations, orgScopeIds, category, query]);

  function openMember(member?: MemberRow) {
    setEditing({
      member,
      draft: member ? {
        name: member.name, directoryId: member.directoryId ?? '', organizationId: member.organizationId ?? '',
        category: member.category ?? 'employee', roles: member.roles, tags: (member.tags ?? []).join(', '),
        sponsorId: member.sponsorId ? [member.sponsorId] : [],
        validUntil: toDateInput(member.validUntil),
        active: String(member.active), password: '',
        ...limitInitial('member', member.limits),
      } : {
        name: '', directoryId: '', organizationId: data.actor.organizationId || organizations[0]?.id || '', category: 'employee',
        roles: ['employee'], tags: '', sponsorId: [], validUntil: '', active: 'true', password: '',
        ...limitInitial('member'),
      },
    });
  }

  function openOrg(id?: string) {
    const existing = id ? organizations.find(item => item.id === id) : undefined;
    setOrganization({
      existing,
      draft: existing ? {
        name: existing.name,
        parentId: existing.parentId ?? '',
        active: String(existing.active),
      } : { name: '', parentId: organizations.find(item => !item.parentId)?.id ?? '', active: 'true' },
    });
  }

  const memberFields = (values: FormValues): FieldSpec[] => {
    const isContractor = values.category === 'contractor';
    return [
      { key: 'name', label: '姓名', required: true, placeholder: '例如：陈默' },
      { key: 'directoryId', label: '登录账号', required: true, placeholder: '例如：chen.mo', help: '同企业内唯一，登录时使用。' },
      { key: 'organizationId', label: '组织', type: 'select', required: true, options: organizations.map(item => ({ value: item.id, label: organizationPath(data.organizations, item.id) })) },
      { key: 'category', label: '人员类型', type: 'choice', required: true, options: [
        { value: 'employee', label: '员工', help: '参与自动开通规则与组织继承。' },
        { value: 'contractor', label: '外部协作', help: '默认不参与员工自动开通，需要指定内部责任人与有效期。' },
      ] },
      {
        key: 'sponsorId', label: '内部责任人', type: 'person', personScope: 'sponsor', multiplePeople: false,
        excludeIds: editing?.member ? [editing.member.id] : undefined,
        required: true, show: () => isContractor, help: '外部协作人员必须指定一名有效员工作为内部责任人（不能选本人）。',
      },
      { key: 'roles', label: '角色', type: 'multiple', options: roles, help: '运营角色会扩大可见范围与命令权限，请谨慎授予。' },
      { key: 'tags', label: '标签', placeholder: '用逗号分隔，例如：研发, 北京' },
      { key: 'validUntil', label: '有效期至（北京时间）', type: 'date', required: isContractor, help: isContractor ? '外部协作人员必填；到期后不能登录与调用。' : '留空表示长期有效；到期后不能登录与调用。' },
      { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      { key: 'password', label: '登录密码', type: 'password', required: !editing?.member, help: editing?.member ? '留空表示不修改密码（修改时至少 12 位）。' : '新建时必填，至少 12 位。' },
      ...limitFields('member', '人员使用限制'),
    ];
  };

  async function saveMember(values: FormValues) {
    const editingMember = editing?.member;
    setEditing({ member: editingMember, draft: values });
    const sponsorVal = Array.isArray(values.sponsorId) ? values.sponsorId[0] : String(values.sponsorId ?? '');
    const payload: Record<string, unknown> = {
      id: editingMember?.id,
      name: String(values.name).trim(),
      directoryId: String(values.directoryId).trim(),
      organizationId: values.organizationId,
      category: values.category,
      sponsorId: values.category === 'contractor' ? (sponsorVal || null) : null,
      roles: values.roles,
      tags: String(values.tags ?? '').split(/[,，]/).map(tag => tag.trim()).filter(Boolean),
      validUntil: values.validUntil ? endOfDay(String(values.validUntil)) : null,
      active: values.active === 'true',
      limits: readLimits('member', values),
    };
    if (values.password) payload.password = values.password;
    const outcome = await run('save.member', payload, { success: editingMember ? '成员已更新。' : '成员已创建。' });
    if (outcome.executed) setEditing(null);
  }

  async function saveOrganization(values: FormValues) {
    const existing = organization?.existing;
    setOrganization({ existing, draft: values });
    const isRoot = Boolean(existing && !existing.parentId);
    const outcome = await run('save.organization', {
      id: existing?.id,
      name: String(values.name).trim(),
      parentId: isRoot ? null : (values.parentId || null),
      active: isRoot ? true : values.active === 'true',
    }, { success: existing ? '组织已更新。' : '组织已创建。' });
    if (outcome.executed) setOrganization(null);
  }

  async function submitImport(values: FormValues) {
    setImporting(values);
    const raw = String(values.text ?? '').trim();
    const parsed = parseMemberImport(raw, data);
    if (!parsed.length) throw new Error('未解析出任何成员行，请检查 CSV / TSV 格式与表头。');
    const outcome = await run('import.members', { rows: parsed }, { success: `已导入 ${parsed.length} 名成员。` });
    if (outcome.executed) setImporting(null);
  }

  const orgEditorFields = (): FieldSpec[] => {
    const existing = organization?.existing;
    const isRoot = Boolean(existing && !existing.parentId);
    const blockedIds = existing ? organizationTree(data.organizations, existing.id) : new Set<string>();
    return [
      { key: 'name', label: '组织名称', required: true, placeholder: '例如：平台研发部' },
      ...(!isRoot ? [
        {
          key: 'parentId', label: '上级组织', type: 'select' as const, required: true,
          options: organizations.filter(item => !blockedIds.has(item.id)).map(item => ({ value: item.id, label: organizationPath(data.organizations, item.id) })),
          help: '不能选择本组织或其下级组织作为上级；变更上级会重新计算成员可见范围与自动开通匹配。',
        },
        { key: 'active', label: '状态', type: 'choice' as const, required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ] : []),
    ];
  };

  const content = <div className="stack">
    <PageHead icon="users" title="组织与成员" sub="组织决定可见范围与自动开通；成员账号用于登录、在线使用与额度归属。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => setImporting({ text: '' })}>导入成员</button>
        <button type="button" className="btn" onClick={() => openOrg()}>新建组织</button>
        <button type="button" className="btn btn-primary" onClick={() => openMember()}>新建成员</button>
      </>} />

    <div className="split-cards">
      <section className="card">
        <div className="card-head"><h2>组织</h2><span className="card-sub">{organizations.length} 个 · 成员数含全部下级组织。</span></div>
        <div className="card-body tight">
          <div className="org-list">
            {organizations.map(item => {
              const subtree = organizationTree(data.organizations, item.id);
              const subtreeMembers = data.members.filter(m => subtree.has(m.organizationId)).length;
              const enabled = organizationEnabled(data.organizations, item.id);
              const statusLabel = !item.active ? '已停用' : !enabled ? '上级停用' : '启用';
              return <button type="button" key={item.id} className="org-row" onClick={() => openOrg(item.id)}>
                <span className="org-main">
                  <b>{item.name}</b>
                  <small>{item.parentId ? organizationPath(data.organizations, item.parentId) : '企业根组织'} · {subtreeMembers} 人</small>
                </span>
                <Pill tone={enabled ? 'ok' : !item.active ? 'neutral' : 'warn'}>{statusLabel}</Pill>
              </button>;
            })}
            {!organizations.length && <p className="empty-note">还没有组织。先创建组织，再添加成员。</p>}
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>成员</h2>
          <span className="card-sub" role="status">即时筛选 · 显示 {rows.length} / {data.members.length} 人</span>
          {filterCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setOrganizationId(''); setCategory(''); }}>清除筛选</button></div>}
        </div>
        <div className="filter-bar">
          <label className="field grow"><span className="label">搜索</span>
            <input className="input" value={query} placeholder="姓名、账号、组织或标签" onChange={event => setQuery(event.target.value)} /></label>
          <div className="field"><span className="label">组织</span>
            <Select value={organizationId} onChange={setOrganizationId} options={[
              { value: '', label: '全部组织' },
              ...organizations.map(item => ({ value: item.id, label: organizationPath(data.organizations, item.id) })),
            ]} /></div>
          {organizationId && <label className="check-inline" style={{ alignSelf: 'flex-end', paddingBottom: 8 }}>
            <input type="checkbox" checked={includeChildren} onChange={e => setIncludeChildren(e.target.checked)} />含下级
          </label>}
          <div className="field"><span className="label">类型</span>
            <Select value={category} onChange={setCategory} options={[
              { value: '', label: '全部类型' },
              { value: 'employee', label: '员工' },
              { value: 'contractor', label: '外部协作' },
            ]} /></div>
        </div>
        <div className="card-body tight">
          {rows.length ? <div className="table-scroll"><table>
            <thead><tr><th scope="col">成员</th><th scope="col">组织</th><th scope="col">角色</th><th scope="col">状态</th><th scope="col">有效期</th><th scope="col" className="col-actions">操作</th></tr></thead>
            <tbody>{rows.map(member => {
              const expired = member.validUntil ? Date.parse(member.validUntil) <= Date.now() : false;
              const orgOk = organizationEnabled(data.organizations, member.organizationId);
              const statusText = !member.active ? '已停用' : expired ? '已到期' : !orgOk ? '组织停用，不可用' : '启用';
              const statusTone = !member.active || expired ? 'neutral' : !orgOk ? 'warn' : 'ok';
              return <tr key={member.id}>
                <td><div className="cell-main">{member.name}</div><div className="cell-sub mono">{member.directoryId}{(member.tags ?? []).length ? ` · ${(member.tags ?? []).join(' / ')}` : ''}</div></td>
                <td><div className="cell-main">{organizationPath(data.organizations, member.organizationId)}</div><div className="cell-sub">{member.category === 'employee' ? '员工' : '外部协作'}</div></td>
                <td><div className="cell-sub">{member.roles.map(role => ROLE_LABELS[role as keyof typeof ROLE_LABELS] ?? role).join('、') || '无运营角色'}</div></td>
                <td><Pill tone={statusTone}>{statusText}</Pill></td>
                <td><div className="mono">{member.validUntil ? date(member.validUntil) : '长期'}</div></td>
                <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                  <button type="button" className="link-btn" onClick={() => openMember(member)}>编辑</button>
                  <button type="button" className="link-btn" onClick={() => nav.navigate('onboarding', { space: 'operations', targetId: member.id })}>开通方案</button>
                </div></td>
              </tr>;
            })}</tbody>
          </table></div> : <EmptyState title="没有符合条件的成员" actions={filterCount > 0 ? <button type="button" className="btn" onClick={() => { setQuery(''); setOrganizationId(''); setCategory(''); }}>清除筛选</button> : undefined}>
            调整筛选条件，或新建成员。
          </EmptyState>}
        </div>
      </section>
    </div>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog title={editing.member ? `编辑 ${editing.member.name}` : '新建成员'} wide
      fields={memberFields}
      initial={editing.draft}
      submitLabel={editing.member ? '保存成员' : '创建成员'}
      note={editing.member ? '停用或改组织会立即影响登录与可见范围；取消预览保留草稿。' : '创建后成员即可登录；额度需要另行开通。'}
      onSubmit={saveMember} onClose={() => setEditing(null)} />}

    {organization && !previewing && <EditorDialog title={organization.existing ? `编辑组织 · ${organization.existing.name}` : '新建组织'}
      fields={orgEditorFields}
      initial={organization.draft}
      submitLabel={organization.existing ? '保存组织' : '创建组织'}
      onSubmit={saveOrganization} onClose={() => setOrganization(null)} />}

    {importing && !previewing && <EditorDialog title="批量导入成员（CSV / TSV）" wide
      subtitle="支持上传或粘贴包含 directoryId, name, organizationId, category, tags, validUntil, sponsorDirectoryId, password 的文本。"
      fields={[
        { key: 'text', label: '导入内容', type: 'import', required: true, help: '保存前会先预览新增/更新成员与自动开通规则触发影响。' },
      ]}
      initial={importing}
      submitLabel="预览导入影响"
      onSubmit={submitImport} onClose={() => setImporting(null)} />}
    {dialog}
  </>;
}
