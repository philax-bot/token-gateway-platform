import { useEffect, useState } from 'react';
import { QUOTA_FOREVER, type Approval, type PlatformSnapshot } from '@ai-gateway/contracts';
import { approvalDetail, approvalFailureMessage, type ApprovalDetail } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { organizationPath, readyPoolModelIds } from '../model-readiness';
import {
  approvalKindLabel, date, dateTime, defaultExpiry, endOfDay, isPermanentExpiry,
  isResponsibleForApproval, money, toDateInput, todayStamp,
} from '../format';

type Section = 'todo' | 'initiated' | 'done' | 'all';
type ApprovalRow = Approval & { responsibleIds?: string[] };
const sections: [Section, string][] = [['todo', '待我处理'], ['initiated', '我发起的'], ['done', '已结束'], ['all', '全部']];
const statusLabels: Record<string, string> = {
  pending: '待处理', approved: '已批准（待执行）', effective: '已生效', rejected: '已驳回',
  withdrawn: '已撤回', failed: '执行失败', closed: '已关闭',
};
const historyLabels: Record<string, string> = {
  'approval.submit': '提交申请',
  'approval.decide': '审批决定',
  'approval.execute': '执行生效',
  'approval.execution_failed': '执行失败',
  'approval.execution_repaired': '修正执行参数',
  'approval.repair': '修正执行参数',
  'approval.withdraw': '撤回申请',
  'approval.close': '关闭申请',
};

export function ApprovalsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const actor = data.actor.id;
  const approvals = data.approvals as ApprovalRow[];
  const actionable = (approval: ApprovalRow) => ['pending', 'approved', 'failed'].includes(approval.status);
  const responsible = (approval: ApprovalRow) => isResponsibleForApproval(data, approval);
  const hasTodo = approvals.some(approval => actionable(approval) && responsible(approval));

  const [section, setSection] = useState<Section>(() => space === 'personal' && !hasTodo ? 'initiated' : 'todo');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<ApprovalDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [detailTick, setDetailTick] = useState(0);
  const [edit, setEdit] = useState<{ mode: 'approve' | 'repair' | 'reject' | 'close'; approval: ApprovalRow; draft: FormValues } | null>(null);
  const [submitting, setSubmitting] = useState<{ draft: FormValues } | null>(null);

  /* Handle incoming targetId deep link */
  useEffect(() => {
    if (!nav.targetId) return;
    const found = approvals.find(a => a.id === nav.targetId);
    if (found) {
      setSection('all');
      setSelectedId(found.id);
    }
    nav.clearTarget();
  }, [nav.targetId, approvals]);

  const inSection = (approval: ApprovalRow, sec: Section) => {
    if (sec === 'todo') return actionable(approval) && responsible(approval);
    if (sec === 'initiated') return approval.applicantId === actor;
    if (sec === 'done') return !actionable(approval);
    return true;
  };
  const memberName = (id: string | null | undefined) => id ? data.members.find(member => member.id === id)?.name ?? id : '—';
  const objectName = (approval: ApprovalRow) =>
    data.projects.find(project => project.id === approval.objectId)?.name
    ?? data.applications.find(application => application.id === approval.objectId)?.name
    ?? data.entitlements.find(entitlement => entitlement.id === approval.objectId)?.planSnapshot.name
    ?? approval.proposedName;

  const rows = approvals
    .filter(a => inSection(a, section))
    .filter(approval => {
      const needle = query.trim().toLowerCase();
      return !needle || [approval.id, approvalKindLabel(approval.kind), memberName(approval.applicantId), objectName(approval)]
        .some(value => value?.toLowerCase().includes(needle));
    })
    .slice()
    .sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed') || b.createdAt.localeCompare(a.createdAt));

  useEffect(() => {
    if ((!selectedId || !rows.some(r => r.id === selectedId)) && rows[0]) {
      setSelectedId(rows[0].id);
    }
  }, [section, rows.map(r => r.id).join(',')]);

  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let alive = true;
    setDetailError('');
    approvalDetail(selectedId)
      .then(value => { if (alive) setDetail(value); })
      .catch(cause => { if (alive) { setDetail(null); setDetailError(cause instanceof Error ? cause.message : '申请详情读取失败'); } });
    return () => { alive = false; };
  }, [selectedId, data.revision, detailTick]);

  const isAccountingAppCreate = (a: ApprovalRow) => a.kind === 'application_create' && (a.proposedApplication?.billingMode ?? 'accounting') === 'accounting';
  const isExtendKind = (kind: string) => kind === 'project_extend' || kind === 'application_extend';
  const supportsPermanent = (kind: string) => !kind.startsWith('personal_');

  function openEdit(mode: 'approve' | 'repair' | 'reject' | 'close', approval: ApprovalRow) {
    const execution = approval.execution ?? {};
    const expIso = mode === 'repair' ? (approval.approvedExpiresAt ?? approval.requestedExpiresAt) : approval.requestedExpiresAt;
    const range = execution.range as { poolId?: string; mode?: string; definitionIds?: string[] } | undefined;
    const defaultPool = range?.poolId
      ?? (approval.kind === 'project_create' ? data.settings.projectDefaultPoolId : data.settings.personalDefaultPoolId)
      ?? data.pools.find(p => readyPoolModelIds(data, p.id).length > 0)?.id
      ?? data.pools[0]?.id
      ?? '';
    const projectBatches = approval.kind === 'project_member_quota'
      ? data.projectBudgets.filter(b => b.projectId === approval.objectId && !b.closedAt && b.availableAmount > 0 && Date.parse(b.expiresAt) > Date.now())
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
      : [];
    const draft: FormValues = mode === 'approve' || mode === 'repair' ? {
      amount: String(mode === 'repair' ? (approval.approvedAmount ?? approval.amount) : approval.amount),
      validity: isPermanentExpiry(expIso) ? 'permanent' : 'dated',
      expiresAt: toDateInput(expIso) || defaultExpiry(90),
      planId: String(execution.planId ?? ''),
      managerId: execution.managerId ? [String(execution.managerId)] : approval.proposedManagerId ? [approval.proposedManagerId] : [],
      poolId: defaultPool,
      rangeMode: range?.mode ?? 'follow',
      definitionIds: range?.definitionIds ?? [],
      sourceBatchId: String(execution.sourceBatchId ?? projectBatches[0]?.id ?? ''),
      reason: '',
    } : { reason: '' };
    setEdit({ mode, approval, draft });
  }

  async function act(mode: 'approve' | 'repair' | 'reject' | 'close', values: FormValues) {
    if (!edit) return;
    const approval = edit.approval;
    setEdit({ mode, approval, draft: values });
    let outcome;
    if (mode === 'approve' || mode === 'repair') {
      const accountingApp = isAccountingAppCreate(approval);
      const extend = isExtendKind(approval.kind);
      const projectMember = approval.kind === 'project_member_quota';
      const chosenBatch = projectMember ? data.projectBudgets.find(b => b.id === values.sourceBatchId) : undefined;
      const resolvedExpires = accountingApp
        ? QUOTA_FOREVER
        : projectMember
          ? (chosenBatch?.expiresAt ?? approval.requestedExpiresAt)
          : (supportsPermanent(approval.kind) && values.validity === 'permanent')
            ? QUOTA_FOREVER
            : endOfDay(String(values.expiresAt));
      const payload: Record<string, unknown> = {
        id: approval.id,
        ...(mode === 'approve' ? { decision: 'approve' } : {}),
        reason: String(values.reason).trim(),
        amount: accountingApp || extend ? 0 : Number(values.amount),
        expiresAt: resolvedExpires,
      };
      if (approval.kind === 'personal_open') payload.planId = values.planId;
      if (approval.kind === 'project_create') {
        const mgr = Array.isArray(values.managerId) ? values.managerId[0] : String(values.managerId ?? '');
        payload.managerId = mgr || undefined;
        payload.range = {
          poolId: values.poolId,
          mode: values.rangeMode || 'follow',
          definitionIds: values.rangeMode === 'specific' ? values.definitionIds : [],
        };
      }
      if (approval.kind === 'application_create') {
        payload.range = {
          poolId: values.poolId,
          mode: values.rangeMode || 'follow',
          definitionIds: values.rangeMode === 'specific' ? values.definitionIds : [],
        };
      }
      if (projectMember && values.sourceBatchId) payload.sourceBatchId = values.sourceBatchId;
      outcome = await run(mode === 'approve' ? 'approval.decide' : 'approval.repair', payload, {
        success: mode === 'approve' ? '已批准，正在自动执行生效…' : '已修正执行参数，可点击重试执行。',
      });
      if (outcome.executed) {
        setEdit(null);
        /* Approve automatically chains approval.execute just like apps/web */
        if (mode === 'approve') {
          try {
            await run('approval.execute', { id: approval.id }, { confirm: false, success: '已批准并生效。' });
          } catch (cause) {
            onToast(cause instanceof Error ? `已批准，但自动执行未完成：${approvalFailureMessage(cause.message)}` : '已批准，但自动执行未完成，请核对后修正或重试。');
          }
        }
        return;
      }
    } else if (mode === 'reject') {
      outcome = await run('approval.decide', { id: approval.id, decision: 'reject', reason: String(values.reason).trim() }, { success: '已驳回。' });
    } else {
      outcome = await run('approval.close', { id: approval.id, reason: String(values.reason).trim() }, { success: '已关闭。', danger: true });
    }
    if (outcome?.executed) setEdit(null);
  }

  async function execute(approval: Approval) {
    try {
      await run('approval.execute', { id: approval.id }, { confirm: false, success: '已执行并生效。' });
    } catch (cause) {
      onToast(cause instanceof Error ? approvalFailureMessage(cause.message) : '执行失败，可修正参数后重试');
    }
  }

  async function withdraw(approval: Approval) {
    try {
      await run('approval.withdraw', { id: approval.id }, { success: '已撤回申请。' });
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '撤回失败');
    }
  }

  function openResubmit(approval: ApprovalRow) {
    setSubmitting({
      draft: {
        kind: approval.kind,
        entitlementId: approval.kind === 'personal_topup' ? (approval.objectId ?? '') : '',
        projectId: approval.kind === 'project_member_quota' ? (approval.objectId ?? '') : '',
        name: approval.proposedName ?? '',
        managerId: approval.proposedManagerId ? [approval.proposedManagerId] : [],
        ownerId: approval.proposedApplication?.ownerId ? [approval.proposedApplication.ownerId] : [actor],
        organizationId: approval.proposedApplication?.organizationId ?? data.actor.organizationId,
        billingMode: approval.proposedApplication?.billingMode ?? 'accounting',
        amount: String(approval.amount || 100),
        validity: isPermanentExpiry(approval.requestedExpiresAt) ? 'permanent' : 'dated',
        expiresAt: toDateInput(approval.requestedExpiresAt) || defaultExpiry(90),
        scenario: approval.scenario ?? '',
        reason: approval.reason ?? '',
      },
    });
  }

  async function submitNewRequest(values: FormValues) {
    setSubmitting({ draft: values });
    const kind = String(values.kind);
    const accountingApp = kind === 'application_create' && values.billingMode === 'accounting';
    const mgr = Array.isArray(values.managerId) ? values.managerId[0] : String(values.managerId ?? '');
    const owner = Array.isArray(values.ownerId) ? values.ownerId[0] : String(values.ownerId ?? '');
    const payload: Record<string, unknown> = {
      kind,
      objectId: kind === 'personal_topup' ? values.entitlementId || null : kind === 'project_member_quota' ? values.projectId || null : null,
      name: kind === 'project_create' || kind === 'application_create' ? String(values.name ?? '').trim() : '',
      amount: accountingApp ? 0 : Number(values.amount || 0),
      expiresAt: accountingApp || (supportsPermanent(kind) && values.validity === 'permanent')
        ? QUOTA_FOREVER
        : endOfDay(String(values.expiresAt)),
      scenario: String(values.scenario).trim(),
      reason: String(values.reason).trim(),
      ...(kind === 'project_create' && mgr ? { managerId: mgr } : {}),
      ...(kind === 'application_create' ? {
        billingMode: values.billingMode || 'accounting',
        ownerId: owner || actor,
        organizationId: values.organizationId || data.actor.organizationId,
      } : {}),
    };
    const outcome = await run('approval.submit', payload, { success: '申请已提交，等待审批。' });
    if (outcome.executed) {
      setSubmitting(null);
      setSection('initiated');
      if (outcome.result && typeof outcome.result === 'object' && 'id' in outcome.result) {
        setSelectedId(String((outcome.result as { id: string }).id));
      }
    }
  }

  const selected = approvals.find(approval => approval.id === selectedId);
  const planOptions = data.plans.filter(plan => plan.active).map(plan => ({ value: plan.id, label: plan.name }));
  const myEntitlements = data.entitlements.filter(e => e.memberId === actor && e.status === 'active' && Date.parse(e.expiresAt) > Date.now());
  const myProjects = data.projects.filter(p => p.status === 'active' && (p.memberIds.includes(actor) || p.managerId === actor));

  const editFields = (mode: 'approve' | 'repair' | 'reject' | 'close', approval: ApprovalRow) => (values: FormValues): FieldSpec[] => {
    if (mode === 'reject' || mode === 'close') {
      return [{
        key: 'reason', label: mode === 'reject' ? '驳回原因' : '关闭原因', type: 'textarea', required: true,
        help: mode === 'reject' ? '写清缺少的材料或不符合的条件。' : '关闭后不可再执行；已生效的对象需要另行处理。',
      }];
    }
    const accountingApp = isAccountingAppCreate(approval);
    const extend = isExtendKind(approval.kind);
    const projectMember = approval.kind === 'project_member_quota';
    const permAllowed = supportsPermanent(approval.kind) && !projectMember && !accountingApp;
    const list: FieldSpec[] = [];
    if (!accountingApp && !extend) {
      list.push({ key: 'amount', label: '批准金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01', help: '可以低于申请金额；批准金额会计入预算与额度。' });
    }
    if (!accountingApp && !projectMember) {
      if (permAllowed) {
        list.push({ key: 'validity', label: '批准有效期', type: 'choice', required: true, options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] });
      }
      list.push({
        key: 'expiresAt', label: '批准到期日', type: 'date', required: true,
        show: v => !permAllowed || v.validity !== 'permanent',
        help: '早于今天会导致执行失败。',
      });
    }
    if (approval.kind === 'personal_open') {
      list.push({ key: 'planId', label: '开通方案', type: 'select', required: true, options: planOptions, help: '个人开通必须选定方案；方案范围会被写入权益快照。' });
    }
    if (approval.kind === 'project_create' || approval.kind === 'application_create') {
      if (approval.kind === 'project_create') {
        list.push({ key: 'managerId', label: '项目经理', type: 'person', personScope: 'manager', multiplePeople: false, required: true });
      }
      const readyPools = data.pools.filter(p => readyPoolModelIds(data, p.id).length > 0 || p.id === values.poolId);
      const readyModelIds = readyPoolModelIds(data, String(values.poolId ?? ''));
      const readyDefs = readyModelIds.map(id => data.definitions.find(d => d.id === id)).filter((d): d is NonNullable<typeof d> => Boolean(d));
      list.push({
        key: 'poolId', label: '模型池', type: 'select', required: true,
        options: (readyPools.length ? readyPools : data.pools).map(p => ({ value: p.id, label: `${p.name}（${readyPoolModelIds(data, p.id).length} 个就绪模型）` })),
        onChange: () => ({ definitionIds: [] }),
      });
      list.push({
        key: 'rangeMode', label: '模型范围', type: 'choice', required: true,
        options: [
          { value: 'follow', label: '跟随模型池', help: `当前包含 ${readyDefs.length} 个就绪开放模型。` },
          { value: 'specific', label: '仅指定模型', help: '只允许使用选中的模型。' },
        ],
      });
      list.push({
        key: 'definitionIds', label: '指定模型', type: 'multiple', required: true,
        show: v => v.rangeMode === 'specific',
        options: readyDefs.map(m => ({ value: m.id, label: m.name, help: m.modelId })),
      });
    }
    if (projectMember) {
      const batches = data.projectBudgets
        .filter(b => b.projectId === approval.objectId && !b.closedAt && b.availableAmount > 0 && Date.parse(b.expiresAt) > Date.now())
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
      list.push({
        key: 'sourceBatchId', label: '项目来源批次', type: 'select', required: true,
        options: batches.map(b => ({ value: b.id, label: `${money(b.availableAmount)} 待分配 · 到期 ${date(b.expiresAt)}` })),
        help: '成员额度自动继承所选来源批次的到期时间，无需单独填写到期日。',
      });
    }
    list.push({ key: 'reason', label: mode === 'repair' ? '修正依据' : '审批说明', type: 'textarea', required: true, help: '申请人会在通知与处理记录里看到。' });
    return list;
  };

  function jumpToResult(approval: Approval) {
    const receipt = approval.receipt;
    if (approval.kind.startsWith('project_')) {
      nav.navigate('projects', { space, targetId: receipt?.objectId ?? approval.objectId ?? undefined });
    } else if (approval.kind.startsWith('application_')) {
      nav.navigate('applications', { space, targetId: receipt?.objectId ?? approval.objectId ?? undefined });
    } else {
      nav.navigate('quota', { space: 'personal', targetId: receipt?.entitlementId ?? approval.objectId ?? undefined });
    }
  }

  const content = <div className="stack">
    <PageHead icon="checklist" title="申请与审批" sub="批准后将自动尝试执行生效；若执行失败会写明原因，可修正参数后重试或关闭。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className={space === 'personal' && !(detail && (detail.permissions.decide || detail.permissions.execute || detail.permissions.repair)) ? 'btn btn-primary' : 'btn'} onClick={() => setSubmitting({
        draft: {
          kind: myEntitlements.length ? 'personal_topup' : 'personal_open',
          entitlementId: myEntitlements[0]?.id ?? '', projectId: myProjects[0]?.id ?? '',
          name: '', managerId: [], ownerId: [actor], organizationId: data.actor.organizationId,
          billingMode: 'accounting', amount: '100', validity: 'dated', expiresAt: defaultExpiry(90), scenario: '', reason: '',
        },
      })}>发起申请</button>} />

    <div className="segmented" role="tablist" aria-label="申请范围">
      {sections.map(([value, label]) => <button type="button" key={value} role="tab" aria-selected={section === value}
        className={section === value ? 'is-active' : ''} onClick={() => setSection(value)}>
        {label}<span className="seg-count">{approvals.filter(approval => inSection(approval, value)).length}</span>
      </button>)}
    </div>

    <div className="approval-layout">
      <section className="card" aria-label="申请列表">
        <div className="list-toolbar">
          <input className="input" value={query} placeholder="搜索申请人、事项或编号" aria-label="搜索申请" onChange={event => setQuery(event.target.value)} />
          <span className="list-count">{rows.length} / {approvals.length}</span>
        </div>
        <div className="approval-list">
          {rows.map(approval => <button type="button" key={approval.id} className={`approval-item ${selectedId === approval.id ? 'is-selected' : ''}`}
            aria-pressed={selectedId === approval.id} onClick={() => setSelectedId(approval.id)}>
            <span className="approval-head">
              <b>{approvalKindLabel(approval.kind)}</b>
              <Pill tone={approval.status === 'failed' ? 'bad' : approval.status === 'pending' || approval.status === 'approved' ? 'warn' : approval.status === 'effective' ? 'ok' : 'neutral'}>
                {statusLabels[approval.status] ?? approval.status}
              </Pill>
            </span>
            <span className="approval-sub">{memberName(approval.applicantId)} · {isAccountingAppCreate(approval) ? '记账模式' : isExtendKind(approval.kind) ? '额度延期' : money(approval.amount)}</span>
            <span className="approval-sub">{objectName(approval) || approval.scenario}</span>
            <span className="approval-time">{dateTime(approval.createdAt)}</span>
          </button>)}
          {!rows.length && <p className="empty-note">{query ? '没有匹配的申请' : section === 'todo' ? '当前没有需要你处理的申请' : '暂无申请'}</p>}
        </div>
      </section>

      <section className="card" aria-label="申请详情">
        {!selectedId && <EmptyState title="选择一条申请">从列表中选择申请查看额度、期限、申请人说明与执行结果。</EmptyState>}
        {selectedId && detailError && <div className="notice is-danger" role="alert">
          {detailError} <button type="button" className="link-btn" onClick={() => setDetailTick(t => t + 1)}>重新读取</button>
        </div>}
        {selectedId && !detail && !detailError && <p className="secondary" style={{ padding: 20 }}>正在读取申请详情…</p>}
        {detail && (() => {
          const a = detail.approval;
          const canResubmit = a.applicantId === actor && ['rejected', 'withdrawn', 'closed'].includes(a.status);
          const takeover = (a.status === 'approved' || a.status === 'failed') && a.approverId && a.approverId !== actor && detail.permissions.repair;
          const stepIdx = a.status === 'pending' ? 1 : a.status === 'approved' || a.status === 'failed' ? 2 : 3;
          return <div className="approval-detail">
            <div className="approval-title">
              <div>
                <p className="eyebrow">{approvalKindLabel(a.kind)} · {a.id.slice(0, 12)}</p>
                <h2>{objectName(a) || approvalKindLabel(a.kind)}</h2>
                <p className="secondary">{detail.applicantName} 发起于 {dateTime(a.createdAt)}</p>
              </div>
              <Pill tone={a.status === 'failed' ? 'bad' : a.status === 'pending' || a.status === 'approved' ? 'warn' : a.status === 'effective' ? 'ok' : 'neutral'}>
                {statusLabels[a.status] ?? a.status}
              </Pill>
            </div>

            <ol className="steps" aria-label="申请进度">
              <li className="is-done"><span style={{ padding: '4px 10px', fontSize: 12 }}>✓ 提交申请</span></li>
              <li className={stepIdx > 1 ? 'is-done' : 'is-current'}><span style={{ padding: '4px 10px', fontSize: 12 }}>{stepIdx > 1 ? '✓' : '2'} 审批决定</span></li>
              <li className={a.status === 'effective' ? 'is-done' : stepIdx === 2 ? 'is-current' : ''}><span style={{ padding: '4px 10px', fontSize: 12 }}>{a.status === 'effective' ? '✓ 已生效' : a.status === 'failed' ? '执行失败' : '执行生效'}</span></li>
            </ol>

            <dl className="fact-grid">
              <div><dt>申请金额</dt><dd className="mono">{isAccountingAppCreate(a) ? '记账模式' : isExtendKind(a.kind) ? '仅延长有效期' : money(a.amount)}</dd></div>
              <div><dt>申请到期</dt><dd>{date(a.requestedExpiresAt)}</dd></div>
              <div><dt>批准金额</dt><dd className="mono">{a.approvedAmount === null ? '未批准' : money(a.approvedAmount)}</dd></div>
              <div><dt>批准到期</dt><dd>{a.approvedExpiresAt ? date(a.approvedExpiresAt) : '未批准'}</dd></div>
              <div><dt>当前处理人</dt><dd>{detail.responsible.map(person => person.name).join('、') || '无'}</dd></div>
              <div><dt>场景</dt><dd>{a.scenario || '—'}</dd></div>
              {a.proposedApplication && <div><dt>拟建应用</dt><dd>{a.proposedApplication.billingMode === 'accounting' ? '记账模式' : '额度模式'} · 负责人 {memberName(a.proposedApplication.ownerId)} · {organizationPath(data.organizations, a.proposedApplication.organizationId)}</dd></div>}
              {a.requestedBatchId && <div><dt>拟延期批次</dt><dd className="mono">{a.requestedBatchId}</dd></div>}
              {a.closedAt && <div><dt>关闭信息</dt><dd>{memberName(a.closedBy)} 于 {dateTime(a.closedAt)} 关闭：{a.closeReason || '无说明'}</dd></div>}
            </dl>

            {takeover && <div className="notice is-warn">原批准人：{memberName(a.approverId)}。你可以接手并核对执行参数后继续执行。</div>}
            {a.reason && <div className="quote"><span>申请说明</span><p>{a.reason}</p></div>}
            {a.decisionReason && <div className="quote"><span>审批说明</span><p>{a.decisionReason}</p></div>}
            {a.failure && <div className="notice is-danger" style={{ marginTop: 12 }}><b>执行失败</b> {approvalFailureMessage(a.failure)}</div>}
            {a.receipt && <div className="notice is-info" style={{ marginTop: 12 }}>
              <b>生效回执</b> {a.receipt.sourceName} → {a.receipt.destinationName} ·{' '}
              {a.receipt.amount === 0 && !a.receipt.batchId && a.receipt.entitlementId ? '权益已生效（未新增批次额度）' : money(a.receipt.amount)} ·{' '}
              {a.receipt.expiresAt ? date(a.receipt.expiresAt) : '无到期'} · 模型：{a.receipt.modelNames.join('、') || '—'}
              <div className="cell-sub mono" style={{ marginTop: 4 }}>
                {[a.receipt.objectId ? `对象 ${a.receipt.objectId}` : '', a.receipt.batchId ? `批次 ${a.receipt.batchId}` : '', a.receipt.entitlementId ? `权益 ${a.receipt.entitlementId}` : ''].filter(Boolean).join(' · ')}
              </div>
            </div>}

            <div className="row-actions approval-actions">
              {a.status === 'pending' && detail.permissions.decide && <>
                <button type="button" className="btn btn-primary" onClick={() => openEdit('approve', a)}>批准并生效</button>
                <button type="button" className="btn" onClick={() => openEdit('reject', a)}>驳回</button>
              </>}
              {detail.permissions.repair && (a.status === 'failed' || a.status === 'approved') &&
                <button type="button" className={a.status === 'failed' ? 'btn btn-primary' : 'btn'} onClick={() => openEdit('repair', a)}>
                  {takeover ? '接手并核对参数' : '修正执行参数'}
                </button>}
              {(a.status === 'approved' || a.status === 'failed') && detail.permissions.execute &&
                <button type="button" className={a.status === 'failed' ? 'btn' : 'btn btn-primary'} onClick={() => void execute(a)}>
                  {a.status === 'failed' ? '重试执行' : '执行并生效'}
                </button>}
              {a.status === 'effective' && (
                <button type="button" className="btn btn-primary" onClick={() => jumpToResult(a)}>查看业务结果 →</button>
              )}
              {canResubmit && (
                <button type="button" className="btn" onClick={() => openResubmit(a)}>修改后重新申请</button>
              )}
              {detail.permissions.withdraw && <button type="button" className="btn" onClick={() => void withdraw(a)}>撤回申请</button>}
              {['approved', 'failed'].includes(a.status) && detail.permissions.close &&
                <button type="button" className="btn btn-danger" onClick={() => openEdit('close', a)}>关闭申请</button>}
              {!detail.permissions.decide && !detail.permissions.execute && !detail.permissions.repair && !detail.permissions.withdraw && !detail.permissions.close && a.status !== 'effective' && !canResubmit &&
                <span className="cell-sub">当前账号没有可执行的审批动作，只能查看。</span>}
            </div>

            <div className="history">
              <h3>处理记录</h3>
              {detail.history.length ? <ol>{detail.history.map(entry => {
                const repairDetail = entry.action === 'approval.execution_repaired' ? entry.detail as { before?: { amount?: number; expiresAt?: string }; after?: { amount?: number; expiresAt?: string } } : null;
                return <li key={entry.id}>
                  <span className="history-dot" aria-hidden="true" />
                  <div>
                    <b>{entry.actorName ?? memberName(entry.actorId)}</b> · {historyLabels[entry.action] ?? entry.action}
                    <p>{entry.action === 'approval.execution_failed' ? approvalFailureMessage(entry.reason) : (entry.reason || '无补充说明')}</p>
                    {repairDetail?.before && repairDetail?.after && (
                      <p className="cell-sub mono">
                        金额 {money(repairDetail.before.amount)} → {money(repairDetail.after.amount)} · 到期 {date(repairDetail.before.expiresAt)} → {date(repairDetail.after.expiresAt)}
                      </p>
                    )}
                    <small>{dateTime(entry.createdAt)}</small>
                  </div>
                </li>;
              })}</ol> : <p className="secondary">还没有处理记录。</p>}
            </div>
            {selected && <p className="cell-sub mono">申请编号 {selected.id}</p>}
          </div>;
        })()}
      </section>
    </div>

    <details className="disclosure">
      <summary>哪些操作需要审批？</summary>
      <p className="secondary">个人开通与追加额度、创建项目、项目总额度/延期、创建应用、应用额度/延期/切换模式均由企业运营审批；项目成员额度由该项目经理审批（经理不可用时自动转企业运营处理）。本人不能审批自己发起的申请。</p>
    </details>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {edit && !previewing && <EditorDialog
      title={edit.mode === 'approve' ? '批准并执行申请' : edit.mode === 'repair' ? '修正执行参数' : edit.mode === 'reject' ? '驳回申请' : '关闭未生效申请'}
      top={<div className="notice" style={{ marginBottom: 12 }}>
        <b>{approvalKindLabel(edit.approval.kind)}</b> · 申请人 {memberName(edit.approval.applicantId)} · 对象 {objectName(edit.approval) || '新建'} · 申请场景：{edit.approval.scenario || '—'}
      </div>}
      wide={edit.mode === 'approve' || edit.mode === 'repair'}
      fields={editFields(edit.mode, edit.approval)}
      initial={edit.draft}
      submitLabel={edit.mode === 'approve' ? '预览批准并生效' : edit.mode === 'repair' ? '预览修正' : edit.mode === 'reject' ? '驳回' : '关闭申请'}
      submitTone={edit.mode === 'close' ? 'danger' : 'primary'}
      note={edit.mode === 'approve' ? '确认后先写入批准并自动尝试执行生效；取消预览保留草稿。' : '操作会写入审计记录。'}
      onSubmit={values => act(edit.mode, values)} onClose={() => setEdit(null)} />}

    {submitting && !previewing && <EditorDialog title="发起申请" wide
      top={v => <div className="notice" style={{ marginBottom: 12 }}>
        审批流向：{v.kind === 'project_member_quota' ? '由所属项目经理审批（经理不可用时转运营）' : '由企业运营管理员审批'}。提交前可先核对预览摘要。
      </div>}
      fields={[
        { key: 'kind', label: '申请类型', type: 'select', required: true, options: [
          { value: 'personal_open', label: '个人开通模型与额度' },
          ...(myEntitlements.length ? [{ value: 'personal_topup', label: '个人追加额度' }] : []),
          ...(myProjects.length ? [{ value: 'project_member_quota', label: '申请项目成员额度' }] : []),
          { value: 'project_create', label: '申请创建项目' },
          { value: 'application_create', label: '申请创建独立应用' },
        ] },
        { key: 'entitlementId', label: '追加的个人套餐', type: 'select', required: true, show: v => v.kind === 'personal_topup',
          options: myEntitlements.map(e => ({ value: e.id, label: `${e.planSnapshot.name}（到期 ${date(e.expiresAt)}）` })) },
        { key: 'projectId', label: '所属项目', type: 'select', required: true, show: v => v.kind === 'project_member_quota',
          options: myProjects.map(p => ({ value: p.id, label: p.name })) },
        { key: 'name', label: '项目 / 应用名称', required: true, show: v => v.kind === 'project_create' || v.kind === 'application_create', placeholder: '例如：知识库试点' },
        { key: 'managerId', label: '建议项目经理', type: 'person', personScope: 'manager', multiplePeople: false, show: v => v.kind === 'project_create' },
        { key: 'ownerId', label: '建议应用负责人', type: 'person', personScope: 'owner', multiplePeople: false, show: v => v.kind === 'application_create' },
        { key: 'organizationId', label: '归属组织', type: 'select', required: true, show: v => v.kind === 'application_create',
          options: data.organizations.map(o => ({ value: o.id, label: organizationPath(data.organizations, o.id) })) },
        { key: 'billingMode', label: '计费模式', type: 'choice', required: true, show: v => v.kind === 'application_create', options: [
          { value: 'accounting', label: '记账模式', help: '0 元起用，按实际使用记账。' },
          { value: 'quota', label: '独立额度', help: '预授额度，用完即停。' },
        ] },
        { key: 'amount', label: '申请金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01', show: v => !(v.kind === 'application_create' && v.billingMode === 'accounting') },
        { key: 'validity', label: '期望有效期', type: 'choice', required: true, show: v => supportsPermanent(String(v.kind ?? '')) && !(v.kind === 'application_create' && v.billingMode === 'accounting'), options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
        { key: 'expiresAt', label: '期望到期日', type: 'date', required: true, show: v => !(v.kind === 'application_create' && v.billingMode === 'accounting') && (!supportsPermanent(String(v.kind ?? '')) || v.validity !== 'permanent') },
        { key: 'scenario', label: '使用场景', required: true, placeholder: '例如：代码评审与文档整理' },
        { key: 'reason', label: '申请说明', type: 'textarea', required: true, help: '简述预期用量与周期，便于审批人核对。' },
      ]}
      initial={submitting.draft} submitLabel="预览并提交申请" note="提交后进入对应审批人待办队列，可随时查看进度或撤回。"
      onSubmit={submitNewRequest} onClose={() => setSubmitting(null)} />}
    {dialog}
  </>;
}
