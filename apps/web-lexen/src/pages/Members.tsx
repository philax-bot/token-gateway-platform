import { useMemo, useState } from 'react';
import type { PlatformSnapshot } from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, todayStamp } from '../format';

type MemberRow = PlatformSnapshot['members'][number];

const roleLabels: Record<string, string> = {
  operator: '企业运营', model_operator: '模型运营', finance_operator: '财务', auditor: '审计', employee: '员工',
};
const roles = Object.keys(roleLabels).map(value => ({ value, label: roleLabels[value] }));

function orgPath(orgs: PlatformSnapshot['organizations'], id: string | null): string {
  if (!id) return '未归属组织';
  const byId = new Map(orgs.map(o => [o.id, o]));
  const parts: string[] = [];
  const seen = new Set<string>();
  let cur: string | null = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const node = byId.get(cur);
    if (!node) break;
    parts.unshift(node.name);
    cur = node.parentId;
  }
  return parts.join(' / ') || '未归属组织';
}

export function MembersPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const [query, setQuery] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<{ member?: MemberRow; draft: FormValues } | null>(null);
  const [organization, setOrganization] = useState<{ id?: string; draft: FormValues } | null>(null);

  const organizations = useMemo(() => data.organizations.slice().sort((a, b) => orgPath(data.organizations, a.id).localeCompare(orgPath(data.organizations, b.id), 'zh-CN')), [data.organizations]);
  const filterCount = [query.trim(), organizationId, category].filter(Boolean).length;

  const rows = useMemo(() => data.members
    .filter(member => !organizationId || member.organizationId === organizationId)
    .filter(member => !category || member.category === category)
    .filter(member => {
      const needle = query.trim().toLowerCase();
      return !needle || [member.name, member.directoryId ?? '', orgPath(data.organizations, member.organizationId), ...(member.tags ?? [])]
        .some(value => value.toLowerCase().includes(needle));
    })
    .slice()
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN')),
    [data.members, data.organizations, organizationId, category, query]);

  function openMember(member?: MemberRow) {
    setEditing({
      member,
      draft: member ? {
        name: member.name, directoryId: member.directoryId ?? '', organizationId: member.organizationId ?? '',
        category: member.category ?? 'employee', roles: member.roles, tags: (member.tags ?? []).join(', '),
        sponsorId: member.sponsorId ? [member.sponsorId] : [],
        validUntil: member.validUntil ? member.validUntil.slice(0, 10) : '',
        active: String(member.active), password: '',
      } : {
        name: '', directoryId: '', organizationId: organizations[0]?.id ?? '', category: 'employee',
        roles: ['employee'], tags: '', sponsorId: [], validUntil: '', active: 'true', password: '',
      },
    });
  }

  function openOrg(id?: string) {
    const existing = id ? organizations.find(item => item.id === id) : undefined;
    setOrganization({
      id,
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
      { key: 'organizationId', label: '组织', type: 'select', required: true, options: organizations.map(item => ({ value: item.id, label: orgPath(data.organizations, item.id) })) },
      { key: 'category', label: '人员类型', type: 'choice', required: true, options: [
        { value: 'employee', label: '员工', help: '参与自动开通规则与组织继承。' },
        { value: 'contractor', label: '外部协作', help: '默认不参与员工自动开通，需要指定内部责任人与有效期。' },
      ] },
      { key: 'sponsorId', label: '内部责任人', type: 'person', personScope: 'sponsor', multiplePeople: false, required: true, show: () => isContractor, help: '外部协作人员必须指定一名有效员工作为内部责任人。' },
      { key: 'roles', label: '角色', type: 'multiple', options: roles, help: '运营角色会扩大可见范围与命令权限，请谨慎授予。' },
      { key: 'tags', label: '标签', placeholder: '用逗号分隔，例如：研发,北京' },
      { key: 'validUntil', label: '有效期至', type: 'date', required: isContractor, help: isContractor ? '外部协作人员必填；到期后不能登录与调用。' : '留空表示长期有效；到期后不能登录与调用。' },
      { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      { key: 'password', label: '登录密码', type: 'password', required: !editing?.member, help: editing?.member ? '留空表示不修改密码。' : '新建时必填，至少 8 位。' },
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
      tags: String(values.tags ?? '').split(/[,，\s]+/).map(tag => tag.trim()).filter(Boolean),
      validUntil: values.validUntil ? new Date(`${values.validUntil}T23:59:59`).toISOString() : null,
      active: values.active === 'true',
    };
    if (values.password) payload.password = values.password;
    const outcome = await run('save.member', payload, { success: editingMember ? '成员已更新。' : '成员已创建。' });
    if (outcome.executed) setEditing(null);
  }

  async function saveOrganization(values: FormValues) {
    const id = organization?.id;
    setOrganization({ id, draft: values });
    const outcome = await run('save.organization', {
      id,
      name: String(values.name).trim(),
      parentId: values.parentId || null,
      active: values.active === 'true',
    }, { success: id ? '组织已更新。' : '组织已创建。' });
    if (outcome.executed) setOrganization(null);
  }

  const content = <div className="stack">
    <PageHead icon="users" title="组织与成员" sub="组织决定可见范围与自动开通；成员账号用于登录、在线使用与额度归属。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<><button type="button" className="btn" onClick={() => openOrg()}>新建组织</button>
        <button type="button" className="btn btn-primary" onClick={() => openMember()}>新建成员</button></>} />

    <div className="split-cards">
      <section className="card">
        <div className="card-head"><h2>组织</h2><span className="card-sub">{organizations.length} 个 · 组织变更会影响继承与自动开通。</span></div>
        <div className="card-body tight">
          <div className="org-list">
            {organizations.map(item => <button type="button" key={item.id} className="org-row" onClick={() => openOrg(item.id)}>
              <span className="org-main">
                <b>{item.name}</b>
                <small>{item.parentId ? orgPath(data.organizations, item.parentId) : '企业根组织'} · {data.members.filter(member => member.organizationId === item.id).length} 人</small>
              </span>
              <Pill tone={item.active ? 'ok' : 'neutral'}>{item.active ? '启用' : '停用'}</Pill>
            </button>)}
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
          <label className="field"><span className="label">组织</span>
            <select className="select" value={organizationId} onChange={event => setOrganizationId(event.target.value)}>
              <option value="">全部组织</option>{organizations.map(item => <option key={item.id} value={item.id}>{orgPath(data.organizations, item.id)}</option>)}
            </select></label>
          <label className="field"><span className="label">类型</span>
            <select className="select" value={category} onChange={event => setCategory(event.target.value)}>
              <option value="">全部类型</option><option value="employee">员工</option><option value="contractor">外部协作</option>
            </select></label>
        </div>
        <div className="card-body tight">
          {rows.length ? <div className="table-scroll"><table>
            <thead><tr><th scope="col">成员</th><th scope="col">组织</th><th scope="col">角色</th><th scope="col">状态</th><th scope="col">有效期</th><th scope="col" className="col-actions">操作</th></tr></thead>
            <tbody>{rows.map(member => {
              const expired = member.validUntil ? Date.parse(member.validUntil) <= Date.now() : false;
              return <tr key={member.id}>
                <td><div className="cell-main">{member.name}</div><div className="cell-sub mono">{member.directoryId}{(member.tags ?? []).length ? ` · ${(member.tags ?? []).join(' / ')}` : ''}</div></td>
                <td><div className="cell-main">{orgPath(data.organizations, member.organizationId)}</div><div className="cell-sub">{member.category === 'employee' ? '员工' : '外部协作'}</div></td>
                <td><div className="cell-sub">{member.roles.map(role => roleLabels[role] ?? role).join('、') || '无运营角色'}</div></td>
                <td><Pill tone={!member.active || expired ? 'neutral' : 'ok'}>{!member.active ? '已停用' : expired ? '已到期' : '启用'}</Pill></td>
                <td><div className="mono">{member.validUntil ? date(member.validUntil) : '长期'}</div></td>
                <td className="col-actions"><button type="button" className="link-btn" onClick={() => openMember(member)}>编辑</button></td>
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

    {organization && !previewing && <EditorDialog title={organization.id ? '编辑组织' : '新建组织'}
      fields={[
        { key: 'name', label: '组织名称', required: true, placeholder: '例如：平台研发部' },
        { key: 'parentId', label: '上级组织', type: 'select',
          options: organizations.filter(item => item.id !== organization.id).map(item => ({ value: item.id, label: orgPath(data.organizations, item.id) })),
          help: '只有企业根组织可以没有上级；变更上级会重新计算成员可见范围。' },
        { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      initial={organization.draft}
      submitLabel={organization.id ? '保存组织' : '创建组织'}
      onSubmit={saveOrganization} onClose={() => setOrganization(null)} />}
    {dialog}
  </>;
}
