import { useEffect, useMemo, useState } from 'react';
import {
  hasPermission, QUOTA_FOREVER, type BusinessQuotaBatch, type Member, type PlatformSnapshot, type Project, type ProjectDetail,
} from '@ai-gateway/contracts';
import { projectDetail } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { PersonField } from '../person-picker';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { limitFields, limitInitial, readLimits } from '../limit-fields';
import { organizationPath, readyPoolModelIds } from '../model-readiness';
import {
  auditActionLabel, date, defaultExpiry, endOfDay, integer, isPermanentExpiry,
  isResponsibleForApproval, money, toDateInput, todayStamp,
} from '../format';

const projectStatus: Record<string, string> = { active: '进行中', paused: '已暂停', ended: '已结束' };
const statusRank: Record<string, number> = { active: 0, paused: 1, ended: 2 };
const live = (batch: { closedAt?: string | null; expiresAt: string }) => !batch.closedAt && Date.parse(batch.expiresAt) > Date.now();
const sum = (values: number[]) => Number(values.reduce((total, value) => total + value, 0).toFixed(6));

export function ProjectsPage({ data, page, space, onNavigate, onRefresh, onToast, onUseModel }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  onUseModel: (purposeId: string, modelId: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [staleWarning, setStaleWarning] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [scope, setScope] = useState('');
  const [editor, setEditor] = useState<
    | { kind: 'project'; existing?: Project; draft: FormValues }
    | { kind: 'fund'; project: Project; draft: FormValues }
    | { kind: 'allocate'; project: Project; draft: FormValues }
    | { kind: 'end'; project: Project; draft: FormValues }
    | { kind: 'quotaChange'; project: Project; batchId: string; op: 'extend' | 'reclaim' | 'return'; draft: FormValues }
    | { kind: 'request'; reqKind: 'project_create' | 'project_budget' | 'project_member_quota' | 'project_extend'; projectId?: string; batchId?: string; title: string; draft: FormValues }
    | null
  >(null);
  const [addingMembers, setAddingMembers] = useState<{ project: Project; ids: string[] } | null>(null);

  const actor = data.actor as Member;
  const admin = hasPermission(actor, 'administration.manage');
  const canFund = hasPermission(actor, 'finance.write');
  const canReadFunds = hasPermission(actor, 'finance.read');
  const isOps = space === 'operations';

  useEffect(() => {
    if (!nav.targetId) return;
    const found = data.projects.find(p => p.id === nav.targetId);
    if (found) { setSelectedId(found.id); setStaleWarning(''); }
    else setStaleWarning(`未找到项目 ${nav.targetId}（可能已无可见权限或已被移除）。`);
    nav.clearTarget();
  }, [nav.targetId, data.projects]);

  const memberIdentity = (id: string) => {
    const m = data.members.find(item => item.id === id);
    return m ? `${m.name}（${m.directoryId} · ${organizationPath(data.organizations, m.organizationId)}）` : id;
  };
  const memberName = (id: string) => data.members.find(m => m.id === id)?.name ?? id;

  const selectedProject = selectedId ? data.projects.find(p => p.id === selectedId) : undefined;

  function openProjectEditor(existing?: Project) {
    const defaultPool = data.settings.projectDefaultPoolId
      ?? data.pools.find(p => readyPoolModelIds(data, p.id).length > 0)?.id
      ?? data.pools[0]?.id ?? '';
    setEditor({
      kind: 'project', existing,
      draft: existing ? {
        name: existing.name, description: existing.description ?? '', managerId: [existing.managerId],
        poolId: existing.range.poolId, rangeMode: existing.range.mode, definitionIds: existing.range.definitionIds,
        status: existing.status,
        ...limitInitial('project', existing.limits),
      } : {
        name: '', description: '', managerId: [], initialAmount: '500', validity: 'dated', expiresAt: defaultExpiry(90),
        poolId: defaultPool, rangeMode: 'follow', definitionIds: [], status: 'active',
        ...limitInitial('project'),
      },
    });
  }

  function openFund(project: Project) {
    if (canFund) {
      setEditor({ kind: 'fund', project, draft: { amount: '', validity: 'dated', expiresAt: defaultExpiry(90), reason: '' } });
    } else {
      setEditor({
        kind: 'request', reqKind: 'project_budget', projectId: project.id, title: `申请补充项目总额度 · ${project.name}`,
        draft: { amount: '', validity: 'dated', expiresAt: defaultExpiry(90), scenario: '', reason: '' },
      });
    }
  }

  function openMemberRequest(project: Project) {
    setEditor({
      kind: 'request', reqKind: 'project_member_quota', projectId: project.id, title: `申请项目成员额度 · ${project.name}`,
      draft: { amount: '50', validity: 'dated', expiresAt: defaultExpiry(30), scenario: '', reason: '' },
    });
  }

  function openAllocate(project: Project, memberId?: string) {
    const budgets = data.projectBudgets
      .filter(b => b.projectId === project.id && live(b) && b.availableAmount > 0)
      .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
    setEditor({
      kind: 'allocate', project,
      draft: { sourceBatchId: budgets[0]?.id ?? '', memberId: memberId ? [memberId] : [], amount: '' },
    });
  }

  async function handleSubmit(values: FormValues) {
    if (!editor) return;
    setEditor({ ...editor, draft: values });
    if (editor.kind === 'project') {
      const manager = Array.isArray(values.managerId) ? values.managerId[0] : String(values.managerId ?? '');
      const payload: Record<string, unknown> = {
        id: editor.existing?.id,
        name: String(values.name).trim(),
        description: String(values.description ?? '').trim(),
        managerId: manager,
        range: { poolId: values.poolId, mode: values.rangeMode, definitionIds: values.rangeMode === 'specific' ? values.definitionIds : [] },
        status: values.status,
        limits: readLimits('project', values),
      };
      if (!editor.existing) {
        payload.initialAmount = Number(values.initialAmount);
        payload.expiresAt = values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt));
      }
      const outcome = await run('save.project', payload, { success: editor.existing ? '项目已更新。' : '项目已创建并写入初始预算。' });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'fund') {
      const outcome = await run('project.fund', {
        projectId: editor.project.id,
        amount: Number(values.amount),
        expiresAt: values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt)),
        reason: String(values.reason).trim(),
      }, { success: '项目预算已发放。' });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'allocate') {
      const member = Array.isArray(values.memberId) ? values.memberId[0] : String(values.memberId ?? '');
      const outcome = await run('project.allocate', {
        projectId: editor.project.id,
        sourceBatchId: values.sourceBatchId,
        memberId: member,
        amount: Number(values.amount),
      }, { success: '已为成员分配项目额度。' });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'end') {
      const outcome = await run('project.end', {
        projectId: editor.project.id,
        reason: String(values.reason).trim(),
      }, { success: '项目已结束，未使用余额已回收。', danger: true });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'quotaChange') {
      const { project, batchId, op } = editor;
      const outcome = await run(`project.${op}`, {
        projectId: project.id,
        batchId,
        ...(op === 'extend' ? { expiresAt: values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt)) } : { amount: Number(values.amount) }),
        reason: String(values.reason).trim(),
      }, { success: op === 'extend' ? '有效期已延长。' : op === 'return' ? '成员额度已退回原预算。' : '预算已回收。', danger: op !== 'extend' });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'request') {
      const mgr = Array.isArray(values.managerId) ? values.managerId[0] : String(values.managerId ?? '');
      const outcome = await run('approval.submit', {
        kind: editor.reqKind,
        objectId: editor.projectId ?? null,
        batchId: editor.batchId,
        name: editor.reqKind === 'project_create' ? String(values.name ?? '').trim() : '',
        ...(editor.reqKind === 'project_create' && mgr ? { managerId: mgr } : {}),
        amount: editor.reqKind === 'project_extend' ? 0 : Number(values.amount || 0),
        expiresAt: values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt)),
        scenario: String(values.scenario).trim(),
        reason: String(values.reason).trim(),
      }, { success: '项目申请已提交。' });
      if (outcome.executed) setEditor(null);
    }
  }

  async function saveMembers() {
    if (!addingMembers || !addingMembers.ids.length) return;
    const outcome = await run('project.members', { projectId: addingMembers.project.id, memberIds: addingMembers.ids }, { success: `已添加 ${addingMembers.ids.length} 名项目成员。` });
    if (outcome.executed) setAddingMembers(null);
  }

  const counts = useMemo(() => {
    const c = { active: 0, paused: 0, ended: 0 };
    for (const p of data.projects) c[p.status] += 1;
    return c;
  }, [data.projects]);
  const pendingApprovals = data.approvals.filter(a => a.kind.startsWith('project') && ['pending', 'approved', 'failed'].includes(a.status) && isResponsibleForApproval(data, a)).length;
  const activeCount = [query.trim(), status, scope].filter(Boolean).length;
  const rows = useMemo(() => data.projects.filter(p => {
    if (status && p.status !== status) return false;
    if (scope === 'managed' && p.managerId !== actor.id) return false;
    if (scope === 'joined' && !p.memberIds.includes(actor.id)) return false;
    const needle = query.trim().toLowerCase();
    return !needle || `${p.name} ${p.description ?? ''} ${memberName(p.managerId)}`.toLowerCase().includes(needle);
  }).slice().sort((a, b) => (statusRank[a.status] ?? 3) - (statusRank[b.status] ?? 3) || a.name.localeCompare(b.name, 'zh-CN')), [data.projects, status, scope, query, actor.id]);

  function fundsOf(p: Project) {
    const budgets = data.projectBudgets.filter(b => b.projectId === p.id && live(b));
    if (admin || canReadFunds) return {
      main: money(sum(budgets.map(b => b.availableAmount))),
      help: `成员剩余 ${money(sum(data.quotaBatches.filter(b => b.projectId === p.id && b.purpose === 'project' && live(b)).map(b => b.availableAmount)))}`,
    };
    if (p.managerId === actor.id) return { main: money(sum(budgets.map(b => b.availableAmount))), help: '待分配给成员' };
    if (p.memberIds.includes(actor.id)) return { main: money(sum(data.quotaBatches.filter(b => b.projectId === p.id && b.purpose === 'project' && live(b)).map(b => b.availableAmount))), help: '我的项目额度' };
    return { main: '—', help: '未加入成员' };
  }

  function attentionOf(p: Project): string[] {
    if (p.status !== 'active') return [];
    const notes: string[] = [];
    const unfunded = p.memberIds.filter(mid => !data.quotaBatches.some(b => b.projectId === p.id && b.sourceId === mid && live(b) && b.availableAmount > 0));
    if (unfunded.length > 0 && (admin || p.managerId === actor.id)) notes.push(`${unfunded.length} 人待分配`);
    const expiringAmt = sum(data.projectBudgets.filter(b => b.projectId === p.id && live(b) && !isPermanentExpiry(b.expiresAt) && Date.parse(b.expiresAt) - Date.now() <= 7 * 86_400_000).map(b => b.availableAmount));
    if (expiringAmt > 0 && (admin || p.managerId === actor.id || canReadFunds)) notes.push(`${money(expiringAmt)} 7天内到期`);
    return notes;
  }

  const projectFields = (values: FormValues): FieldSpec[] => {
    const readyPools = data.pools.filter(p => readyPoolModelIds(data, p.id).length > 0 || p.id === values.poolId);
    const readyDefs = readyPoolModelIds(data, String(values.poolId ?? ''))
      .map(id => data.definitions.find(d => d.id === id))
      .filter((d): d is NonNullable<typeof d> => Boolean(d));
    const isCreate = editor?.kind === 'project' && !editor.existing;
    return [
      { key: 'name', label: '项目名称', required: true, placeholder: '例如：知识助手试点' },
      { key: 'managerId', label: '项目经理', type: 'person', personScope: 'manager', multiplePeople: false, required: true },
      { key: 'description', label: '业务说明', type: 'textarea', placeholder: '简述项目目标与使用范围' },
      ...(isCreate ? [
        { key: 'initialAmount', label: '初始预算（元）', type: 'number' as const, required: true, min: 0, step: '0.01' },
        { key: 'validity', label: '预算有效期', type: 'choice' as const, required: true, options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
        { key: 'expiresAt', label: '到期日', type: 'date' as const, required: true, show: (v: FormValues) => v.validity !== 'permanent' },
      ] : []),
      {
        key: 'poolId', label: '模型池', type: 'select', required: true,
        options: (readyPools.length ? readyPools : data.pools).map(p => ({ value: p.id, label: `${p.name}（${readyPoolModelIds(data, p.id).length} 个就绪模型）` })),
        onChange: () => ({ definitionIds: [] }),
      },
      { key: 'rangeMode', label: '模型范围', type: 'choice', required: true, options: [
        { value: 'follow', label: '跟随模型池', help: `当前包含 ${readyDefs.length} 个就绪开放模型。` },
        { value: 'specific', label: '仅指定模型', help: '只允许使用选中的模型。' },
      ] },
      { key: 'definitionIds', label: '指定模型', type: 'multiple', required: true, show: v => v.rangeMode === 'specific',
        options: readyDefs.map(m => ({ value: m.id, label: m.name, help: m.modelId })) },
      { key: 'status', label: '状态', type: 'select', required: true, options: [{ value: 'active', label: '进行中' }, { value: 'paused', label: '已暂停' }] },
      ...limitFields('project', '项目整体保护'),
    ];
  };

  const editorDialog = (() => {
    if (!editor || previewing) return null;
    if (editor.kind === 'project') {
      return <EditorDialog title={editor.existing ? `编辑项目 · ${editor.existing.name}` : '创建项目'} wide fields={projectFields}
        initial={editor.draft} submitLabel={editor.existing ? '保存项目' : '创建项目'}
        note="创建时写入初始预算；添加成员后再按需分配，成员不会自动获得余额。"
        onSubmit={handleSubmit} onClose={() => setEditor(null)} />;
    }
    if (editor.kind === 'fund') {
      return <EditorDialog title={`补充项目预算 · ${editor.project.name}`} wide
        fields={[
          { key: 'amount', label: '发放金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01' },
          { key: 'validity', label: '有效期', type: 'choice', required: true, options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
          { key: 'expiresAt', label: '到期日', type: 'date', required: true, show: v => v.validity !== 'permanent' },
          { key: 'reason', label: '发放原因', type: 'textarea', required: true },
        ]}
        initial={editor.draft} submitLabel="预览发放影响" onSubmit={handleSubmit} onClose={() => setEditor(null)} />;
    }
    if (editor.kind === 'allocate') {
      const budgets = data.projectBudgets
        .filter(b => b.projectId === editor.project.id && live(b) && b.availableAmount > 0)
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
      return <EditorDialog title={`分配成员额度 · ${editor.project.name}`} wide
        fields={[
          { key: 'sourceBatchId', label: '来源预算批次（按最早到期排序）', type: 'select', required: true,
            options: budgets.map(b => ({ value: b.id, label: `${money(b.availableAmount)} 待分配 · 到期 ${date(b.expiresAt)}` })) },
          { key: 'memberId', label: '项目成员', type: 'person', personScope: 'project-allocation', projectId: editor.project.id, multiplePeople: false, required: true },
          { key: 'amount', label: '分配金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01' },
        ]}
        initial={editor.draft} submitLabel="预览分配影响" note="从选定项目批次转给成员，继承原到期日，不会重复充值。"
        onSubmit={handleSubmit} onClose={() => setEditor(null)} />;
    }
    if (editor.kind === 'end') {
      return <EditorDialog title={`结束项目 · ${editor.project.name}`}
        fields={[{ key: 'reason', label: '结束依据', type: 'textarea', required: true, help: '结束为终态，未分配预算与成员未使用余额将回收。' }]}
        initial={editor.draft} submitLabel="预览结束回收" submitTone="danger" onSubmit={handleSubmit} onClose={() => setEditor(null)} />;
    }
    if (editor.kind === 'quotaChange') {
      const isExtend = editor.op === 'extend';
      return <EditorDialog title={isExtend ? '延长预算有效期' : editor.op === 'return' ? '退回成员额度至原预算' : '回收未使用预算'}
        fields={[
          ...(isExtend ? [
            { key: 'validity', label: '新有效期', type: 'choice' as const, required: true, options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
            { key: 'expiresAt', label: '新到期日', type: 'date' as const, required: true, show: (v: FormValues) => v.validity !== 'permanent' },
          ] : [{ key: 'amount', label: '金额（元）', type: 'number' as const, required: true, min: 0.000001, step: '0.01' }]),
          { key: 'reason', label: '变更原因', type: 'textarea', required: true },
        ]}
        initial={editor.draft} submitLabel="预览变更影响" submitTone={isExtend ? 'primary' : 'danger'}
        onSubmit={handleSubmit} onClose={() => setEditor(null)} />;
    }
    return <EditorDialog title={editor.title} wide
      fields={[
        ...(editor.reqKind === 'project_create' ? [
          { key: 'name', label: '项目名称', required: true, full: true },
          { key: 'managerId', label: '建议项目经理', type: 'person' as const, personScope: 'manager' as const, multiplePeople: false },
        ] : []),
        ...(editor.reqKind !== 'project_extend' ? [{ key: 'amount', label: '申请金额（元）', type: 'number' as const, required: true, min: 0.000001, step: '0.01' }] : []),
        { key: 'validity', label: '期望有效期', type: 'choice', required: true, options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
        { key: 'expiresAt', label: '期望到期日', type: 'date', required: true, show: v => v.validity !== 'permanent' },
        { key: 'scenario', label: '使用场景', required: true, full: true },
        { key: 'reason', label: '申请说明', type: 'textarea', required: true },
      ]}
      initial={editor.draft} submitLabel="预览并提交申请" onSubmit={handleSubmit} onClose={() => setEditor(null)} />;
  })();

  const listView = <div className="stack">
    <PageHead icon="briefcase" title={isOps ? '项目' : '我的项目'}
      sub="项目承载一组成员的共同额度；预算按来源批次分配给成员，结束项目时回收未使用余额。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{isOps ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={isOps && admin
        ? <button type="button" className="btn btn-primary" onClick={() => openProjectEditor()}>创建项目</button>
        : !isOps
          ? <button type="button" className="btn btn-primary" onClick={() => setEditor({
            kind: 'request', reqKind: 'project_create', title: '申请创建项目',
            draft: { name: '', managerId: [actor.id], amount: '500', validity: 'dated', expiresAt: defaultExpiry(90), scenario: '', reason: '' },
          })}>申请创建项目</button>
          : undefined} />

    {staleWarning && <div className="notice is-warn" role="status">{staleWarning}</div>}

    <StatStrip cells={[
      { label: '进行中', value: integer(counts.active), note: '可以分配与调用' },
      { label: '已暂停', value: integer(counts.paused), note: '暂停期间不接受新调用', tone: counts.paused ? 'alert' : undefined },
      { label: '已结束', value: integer(counts.ended), note: '终态，仅可查看记录' },
      { label: '待你处理申请', value: integer(pendingApprovals), note: '按当前审批职责统计', tone: pendingApprovals ? 'alert' : undefined },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>项目列表</h2>
        <span className="card-sub" role="status">即时筛选 · 显示 {rows.length} / {data.projects.length} 个项目</span>
        {activeCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setStatus(''); setScope(''); }}>清除筛选</button></div>}
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索</span>
          <input className="input" value={query} placeholder="名称、说明或项目经理" onChange={e => setQuery(e.target.value)} /></label>
        <div className="field"><span className="label">状态</span>
          <Select value={status} onChange={setStatus} options={[
            { value: '', label: '全部状态' },
            ...Object.entries(projectStatus).map(([v, label]) => ({ value: v, label })),
          ]} /></div>
        <div className="field"><span className="label">我的角色</span>
          <Select value={scope} onChange={setScope} options={[
            { value: '', label: '全部项目' },
            { value: 'managed', label: '我负责的' },
            { value: 'joined', label: '我参与的' },
          ]} /></div>
      </div>
      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">项目</th><th scope="col">状态</th><th scope="col">项目经理</th><th scope="col">成员</th><th scope="col" className="num">额度</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{rows.map(p => {
            const amount = fundsOf(p);
            const canManage = admin || p.managerId === actor.id;
            const isMember = p.memberIds.includes(actor.id);
            const att = attentionOf(p);
            return <tr key={p.id} className="is-clickable" onClick={() => setSelectedId(p.id)}>
              <td>
                <div className="cell-main">{p.name}</div>
                <div className="cell-sub">{p.description || '无说明'}</div>
                {att.length > 0 && <div className="cell-sub"><Pill tone="warn">{att.join(' · ')}</Pill></div>}
              </td>
              <td>
                <Pill tone={p.status === 'active' ? 'ok' : p.status === 'paused' ? 'warn' : 'neutral'}>{projectStatus[p.status]}</Pill>
                {p.closedAt && <div className="cell-sub mono">{date(p.closedAt)} 结束</div>}
              </td>
              <td><div className="cell-main">{memberName(p.managerId)}</div><div className="cell-sub">{p.managerId === actor.id ? '我负责' : memberIdentity(p.managerId)}</div></td>
              <td className="mono">{p.memberIds.length} 人</td>
              <td className="num"><div className="amount">{amount.main}</div><div className="amount-sub">{amount.help}</div></td>
              <td className="col-actions" onClick={e => e.stopPropagation()}>
                <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                  <button type="button" className="link-btn" onClick={() => setSelectedId(p.id)}>{p.status === 'ended' ? '查看记录' : canManage ? '管理项目' : '查看详情'}</button>
                  {p.status === 'active' && (canFund || canManage) && <button type="button" className="link-btn" onClick={() => openFund(p)}>{canFund ? '补充预算' : '申请预算'}</button>}
                  {p.status === 'active' && !canManage && isMember && <button type="button" className="link-btn" onClick={() => openMemberRequest(p)}>申请额度</button>}
                </div>
              </td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="briefcase" title={data.projects.length ? '没有符合条件的项目' : '还没有项目'}
          actions={data.projects.length ? <button type="button" className="btn" onClick={() => { setQuery(''); setStatus(''); setScope(''); }}>清除筛选</button> : undefined}>
          {data.projects.length ? '调整筛选条件或清除筛选后再看。' : isOps ? '项目为一组成员承载共同额度，创建时填写初始预算。' : '你还没有参与任何项目；日常使用无需先建项目。'}
        </EmptyState>}
      </div>
    </section>
  </div>;

  const main = selectedProject
    ? <ProjectDetailView project={selectedProject} data={data} space={space} admin={admin} canFund={canFund} canReadFunds={canReadFunds}
      onBack={() => setSelectedId(null)} onEdit={() => openProjectEditor(selectedProject)} onFund={() => openFund(selectedProject)}
      onRequestMemberQuota={() => openMemberRequest(selectedProject)}
      onAllocate={memberId => openAllocate(selectedProject, memberId)} onAddMembers={() => setAddingMembers({ project: selectedProject, ids: [] })}
      onEnd={() => setEditor({ kind: 'end', project: selectedProject, draft: { reason: '' } })}
      onQuotaChange={(batchId, op, currentExpiresAt) => {
        const expDate = toDateInput(currentExpiresAt) || defaultExpiry(90);
        const validity = isPermanentExpiry(currentExpiresAt) ? 'permanent' : 'dated';
        if (op === 'extend' && !canFund) {
          setEditor({ kind: 'request', reqKind: 'project_extend', projectId: selectedProject.id, batchId, title: '申请延长项目预算有效期', draft: { validity, expiresAt: expDate, scenario: '项目延期', reason: '' } });
        } else {
          setEditor({ kind: 'quotaChange', project: selectedProject, batchId, op, draft: { amount: '', validity, expiresAt: expDate, reason: '' } });
        }
      }}
      onRemoveMember={async memberId => {
        await run('project.members', { projectId: selectedProject.id, removeMemberIds: [memberId], memberIds: [] }, { success: '成员已移出项目。', danger: true });
      }}
      onUseModel={onUseModel} />
    : listView;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{main}</div></div>
    : main}
    {editorDialog}
    {addingMembers && !previewing && <Modal title={`添加项目成员 · ${addingMembers.project.name}`} subtitle="仅建立成员关系，不自动发放额度。" icon="users" wide onClose={() => setAddingMembers(null)}
      footer={<>
        <span className="foot-note">加入项目只建立成员关系，不会自动发放额度。</span>
        <div className="foot-actions">
          <button type="button" className="btn" onClick={() => setAddingMembers(null)}>取消</button>
          <button type="button" className="btn btn-primary" disabled={!addingMembers.ids.length} onClick={() => void saveMembers()}>预览添加 {addingMembers.ids.length} 人</button>
        </div>
      </>}>
      <div className="field">
        <span className="label">选择企业成员<span className="req">*</span></span>
        <PersonField id="project-add-members" scope="project-members" projectId={addingMembers.project.id} multiple
          value={addingMembers.ids} onChange={ids => setAddingMembers({ ...addingMembers, ids })} placeholder="搜索并选择要加入的成员" />
      </div>
    </Modal>}
    {dialog}
  </>;
}

function ProjectDetailView({ project, data, space, admin, canFund, canReadFunds, onBack, onEdit, onFund, onRequestMemberQuota, onAllocate, onAddMembers, onEnd, onQuotaChange, onRemoveMember, onUseModel }: {
  project: Project; data: PlatformSnapshot; space: Space; admin: boolean; canFund: boolean; canReadFunds: boolean;
  onBack: () => void; onEdit: () => void; onFund: () => void; onRequestMemberQuota: () => void;
  onAllocate: (memberId?: string) => void; onAddMembers: () => void; onEnd: () => void;
  onQuotaChange: (batchId: string, op: 'extend' | 'reclaim' | 'return', currentExpiresAt?: string) => void;
  onRemoveMember: (memberId: string) => Promise<void>;
  onUseModel: (purposeId: string, modelId: string) => void;
}) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [pickedModel, setPickedModel] = useState('');

  async function load() {
    setBusy(true); setError('');
    try { setDetail(await projectDetail(project.id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '读取项目详情失败'); }
    finally { setBusy(false); }
  }

  useEffect(() => { void load(); }, [project.id, data.revision]);

  const memberIdentity = (id: string) => {
    const m = data.members.find(item => item.id === id);
    return m ? `${m.name}（${m.directoryId}）` : id;
  };
  const purpose = data.purposes.find(item => item.projectId === project.id);
  const readyModels = purpose?.models.filter(m => m.status === 'ready') ?? [];
  const selectedModelId = readyModels.some(m => m.modelId === pickedModel) ? pickedModel : (readyModels[0]?.modelId ?? '');

  if (!detail) return <div className="stack">
    <div><button type="button" className="link-btn" onClick={onBack}>← 返回项目列表</button></div>
    <div className="card"><div className="card-body">
      {error ? <div className="notice is-danger" role="alert">{error}<button type="button" className="link-btn" onClick={() => void load()}>重试</button></div>
        : <p className="secondary">正在读取项目预算与成员…</p>}
    </div></div>
  </div>;

  const { members, budgets, consumedByBatch: spent } = detail;
  const batches = members.flatMap(m => m.batches);
  const canSeeBudget = detail.canManage || canReadFunds;
  const consumed = (rows: BusinessQuotaBatch[]) => sum(rows.map(b => spent[b.id] ?? 0));
  const pendingOf = (rows: BusinessQuotaBatch[]) => sum(rows.map(b => Math.max(0, b.totalAmount - b.availableAmount - (spent[b.id] ?? 0) - (b.closedAmount ?? 0) - (b.returnedAmount ?? 0))));
  const remainingBudget = sum(budgets.filter(live).map(b => b.availableAmount));
  const memberRemaining = sum(batches.filter(live).map(b => b.availableAmount));
  const expiredBalance = sum([...budgets, ...batches].filter(b => !b.closedAt && Date.parse(b.expiresAt) <= Date.now()).map(b => b.availableAmount));
  const reclaimedTotal = sum(budgets.map(b => b.closedAmount ?? 0));
  const pendingReturn = sum(batches.filter(b => b.closedAt && (b.closedAmount ?? 0) > 0).map(b => b.closedAmount ?? 0));

  return <div className="stack">
    <div><button type="button" className="link-btn" onClick={onBack}>← 返回项目列表</button></div>
    <PageHead icon="briefcase" title={project.name}
      sub={`项目经理：${memberIdentity(project.managerId)} · 成员 ${project.memberIds.length} 人${project.description ? ` · ${project.description}` : ''}`}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'} · 项目详情<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <Pill tone={project.status === 'active' ? 'ok' : project.status === 'paused' ? 'warn' : 'neutral'}>{projectStatus[project.status]}</Pill>
        <button type="button" className="btn" disabled={busy} onClick={() => void load()}><Icon name="refresh" size={15} />刷新</button>
        {detail.canManage && project.status === 'active' && <button type="button" className="btn" onClick={onAddMembers}>添加成员</button>}
        {project.status === 'active' && (canFund || detail.canManage) && <button type="button" className="btn btn-primary" onClick={remainingBudget > 0 && detail.canManage ? () => onAllocate() : onFund}>
          {remainingBudget > 0 && detail.canManage ? '分配成员额度' : canFund ? '补充项目预算' : '申请项目预算'}
        </button>}
      </>} />

    {project.closedAt && <div className="notice is-warn">项目已于 {date(project.closedAt)} 结束（{project.closeReason}）。未使用余额已回收。</div>}

    <StatStrip cells={project.status === 'ended' ? [
      { label: '已确认消费', value: money(consumed(batches)), note: '按已结算调用统计' },
      { label: '结束回收总额', value: money(sum([...budgets, ...batches].map(b => b.closedAmount ?? 0))), note: '未分配与成员未使用合计' },
      { label: '可用模型', value: integer(detail.models.length), note: '历史配置范围' },
    ] : canSeeBudget ? [
      { label: '可分配预算', value: money(remainingBudget), note: '有效项目预算余额', tone: remainingBudget <= 0 ? 'alert' : undefined },
      { label: '成员剩余额度', value: money(memberRemaining), note: '已分配未用完' },
      { label: '已确认消费', value: money(consumed(batches)), note: `预占 / 待核对 ${money(pendingOf(batches))}` },
      { label: '开放模型', value: integer(detail.models.length), note: detail.models.slice(0, 2).map(m => m.name).join('、') || '暂无' },
    ] : [
      { label: '我的剩余额度', value: money(memberRemaining), note: '本项目下可用' },
      { label: '我的已确认消费', value: money(consumed(batches)), note: `预占 / 待核对 ${money(pendingOf(batches))}` },
      { label: '可用模型', value: integer(readyModels.length), note: readyModels.slice(0, 2).map(m => m.name).join('、') || '暂无' },
    ]} />

    <section className="card">
      <div className="card-head"><h2>额度账目汇总</h2><span className="card-sub">按项目预算与成员批次实时计算</span></div>
      <div className="card-body">
        <dl className="kv-grid">
          <div><dt>{canSeeBudget ? '项目累计发放' : '我的累计分配'}</dt><dd className="mono">{money(sum((canSeeBudget ? budgets : batches).map(b => b.totalAmount)))}</dd></div>
          <div><dt>已过期余额</dt><dd className="mono">{money(expiredBalance)}</dd></div>
          <div><dt>预占 / 待核对</dt><dd className="mono">{money(pendingOf(batches))}</dd></div>
          {canSeeBudget && <div><dt>已回收预算</dt><dd className="mono">{money(reclaimedTotal)}</dd></div>}
          {canSeeBudget && <div><dt>成员待退回</dt><dd className="mono">{money(pendingReturn)}</dd></div>}
        </dl>
      </div>
    </section>

    {detail.canManage && project.status === 'active' && detail.attention && (detail.attention.unfundedMemberIds.length > 0 || detail.attention.expiringBudgets.length > 0) && (
      <section className="card">
        <div className="card-head"><h2>项目额度待办</h2><span className="card-sub">优先处理未分配额度的成员与 7 天内到期的项目预算</span></div>
        <div className="card-body stack">
          {detail.attention.unfundedMemberIds.length > 0 && <div>
            <b>待分配成员（{detail.attention.unfundedMemberIds.length} 人）</b>
            <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
              {detail.attention.unfundedMemberIds.map(id => (
                <button key={id} type="button" className="btn btn-sm" disabled={remainingBudget <= 0} onClick={() => onAllocate(id)}>
                  为 {memberIdentity(id)} 分配额度
                </button>
              ))}
            </div>
          </div>}
          {detail.attention.expiringBudgets.length > 0 && <div>
            <b>临期预算（{detail.attention.expiringBudgets.length} 笔）</b>
            <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
              {detail.attention.expiringBudgets.map(b => (
                <button key={b.id} type="button" className="btn btn-sm" onClick={() => onQuotaChange(b.id, 'extend', b.expiresAt)}>
                  {money(b.amount)}（{date(b.expiresAt)} 到期）· {canFund ? '延期' : '申请延期'}
                </button>
              ))}
            </div>
          </div>}
        </div>
      </section>
    )}

    {purpose && project.status === 'active' && <section className="card">
      <div className="card-head"><h2>使用我的项目额度</h2><span className="card-sub">可用余额 {money(purpose.availableAmount)}</span></div>
      <div className="card-body">
        {readyModels.length > 0 ? <div className="row">
          <div style={{ minWidth: 240 }}>
            <Select value={selectedModelId} onChange={setPickedModel} options={readyModels.map(m => ({ value: m.modelId, label: `${m.name} (${m.modelId})` }))} />
          </div>
          <button type="button" className="btn btn-primary" onClick={() => onUseModel(purpose.id, selectedModelId)}>用项目额度开始使用 →</button>
        </div> : <div className="notice is-warn">
          {purpose.status === 'no_quota' || purpose.status === 'quota_insufficient'
            ? <>你在本项目下暂无可用余额。<button type="button" className="link-btn" onClick={onRequestMemberQuota}>申请成员额度 →</button></>
            : '当前项目暂无就绪可用的模型，请联系项目经理或运营管理员检查模型池配置。'}
        </div>}
      </div>
    </section>}

    <section className="card">
      <div className="card-head">
        <h2>{detail.canManage ? '项目成员与额度' : '我的项目额度'}</h2>
        <span className="card-sub">{members.length} 人</span>
        {detail.canManage && project.status === 'active' && <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={onAddMembers}>添加成员</button>
          <button type="button" className="btn btn-sm" disabled={remainingBudget <= 0} onClick={() => onAllocate()}>分配额度</button>
        </div>}
      </div>
      <div className="card-body tight">
        {members.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">成员</th><th scope="col">状态</th><th scope="col" className="num">剩余额度</th><th scope="col" className="num">预占 / 待核对</th><th scope="col" className="num">已确认消费</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{members.map(m => {
            const rem = sum(m.batches.filter(live).map(b => b.availableAmount));
            return <tr key={m.id}>
              <td><div className="cell-main">{m.name}</div><div className="cell-sub">{memberIdentity(m.id)}</div></td>
              <td><Pill tone={!m.active || !m.isMember ? 'neutral' : 'ok'}>{!m.active ? '已停用' : !m.isMember ? '已移出' : '有效成员'}</Pill></td>
              <td className="num mono">{money(rem)}</td>
              <td className="num mono">{money(pendingOf(m.batches))}</td>
              <td className="num mono">{money(consumed(m.batches))}</td>
              <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                {detail.canManage && project.status === 'active' && m.active && m.isMember && <>
                  <button type="button" className="link-btn" disabled={remainingBudget <= 0} onClick={() => onAllocate(m.id)}>分配额度</button>
                  {m.id !== project.managerId && <button type="button" className="link-btn is-danger" onClick={() => void onRemoveMember(m.id)}>移出</button>}
                </>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="empty-note">还没有成员。添加成员后可从项目预算分配额度。</p>}
      </div>
    </section>

    {canSeeBudget && (() => {
      const hasBudgetActions = project.status !== 'ended' && budgets.some(b => live(b) && (!isPermanentExpiry(b.expiresAt) || (canFund && b.availableAmount > 0)));
      return <section className="card">
        <div className="card-head">
          <h2>项目来源预算</h2>
          <span className="card-sub">{budgets.length} 个批次</span>
          {project.status === 'active' && (canFund || detail.canManage) && <div className="card-actions">
            <button type="button" className="btn btn-sm" onClick={onFund}>{canFund ? '补充预算' : '申请预算'}</button>
          </div>}
        </div>
        <div className="card-body tight">
          {budgets.length ? <div className="table-scroll"><table>
            <thead><tr><th scope="col">批次</th><th scope="col" className="num">原始金额</th><th scope="col" className="num">待分配余额</th><th scope="col" className="num">已回收</th><th scope="col">有效期</th>{hasBudgetActions && <th scope="col" className="col-actions">操作</th>}</tr></thead>
            <tbody>{budgets.map(b => <tr key={b.id}>
              <td><code className="mono">{b.id.slice(0, 14)}</code></td>
              <td className="num mono">{money(b.totalAmount)}</td>
              <td className="num mono">{money(b.availableAmount)}</td>
              <td className="num mono">{money(b.closedAmount ?? 0)}</td>
              <td className="mono nowrap">{date(b.expiresAt)}</td>
              {hasBudgetActions && <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                {project.status !== 'ended' && live(b) && !isPermanentExpiry(b.expiresAt) && <button type="button" className="link-btn" onClick={() => onQuotaChange(b.id, 'extend', b.expiresAt)}>{canFund ? '延期' : '申请延期'}</button>}
                {project.status !== 'ended' && live(b) && canFund && b.availableAmount > 0 && <button type="button" className="link-btn is-danger" onClick={() => onQuotaChange(b.id, 'reclaim')}>回收</button>}
              </div></td>}
            </tr>)}</tbody>
          </table></div> : <p className="empty-note">还没有项目预算批次。</p>}
        </div>
      </section>;
    })()}

    <details className="disclosure">
      <summary>{detail.canManage ? '项目设置、成员来源批次与管理记录' : '我的项目额度批次与记录'}</summary>
      <div className="stack">
        {detail.canManage && project.status !== 'ended' && <div className="row">
          {admin && <button type="button" className="btn btn-sm" onClick={onEdit}>修改项目与模型范围</button>}
          <button type="button" className="btn btn-sm btn-danger" onClick={onEnd}>结束项目并回收余额</button>
        </div>}
        {batches.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th scope="col">成员</th><th scope="col">来源预算</th><th scope="col" className="num">原始 / 剩余 / 退回回收</th><th scope="col">状态 / 到期</th>{detail.canManage && <th scope="col" className="col-actions">操作</th>}</tr></thead>
          <tbody>{members.flatMap(m => m.batches.map(b => <tr key={b.id}>
            <td>{m.name}</td>
            <td className="mono">{b.sourceBatchId ? b.sourceBatchId.slice(0, 12) : '—'}</td>
            <td className="num mono">{money(b.totalAmount)} / {money(b.availableAmount)} / {money((b.returnedAmount ?? 0) + (b.closedAmount ?? 0))}</td>
            <td><Pill tone={live(b) ? 'ok' : 'neutral'}>{b.closedAt ? '已关闭' : live(b) ? '有效' : '已到期'}</Pill> <span className="mono">{date(b.expiresAt)}</span></td>
            {detail.canManage && <td className="col-actions">
              {project.status !== 'ended' && b.sourceBatchId && (b.closedAt ? b.closedAmount ?? 0 : b.availableAmount) > 0
                ? <button type="button" className="link-btn" onClick={() => onQuotaChange(b.id, 'return')}>退回原预算</button>
                : <span className="cell-sub">—</span>}
            </td>}
          </tr>))}</tbody>
        </table></div>}
        {detail.history.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th scope="col">时间</th><th scope="col">操作人</th><th scope="col">动作</th><th scope="col">说明</th></tr></thead>
          <tbody>{detail.history.map(h => <tr key={h.id}>
            <td className="mono">{date(h.createdAt)}</td>
            <td>{memberIdentity(h.actorId)}</td>
            <td>{auditActionLabel(h.action)}</td>
            <td>{h.reason || '—'}</td>
          </tr>)}</tbody>
        </table></div>}
      </div>
    </details>
  </div>;
}
