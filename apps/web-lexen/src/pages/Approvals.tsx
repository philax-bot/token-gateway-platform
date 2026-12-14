import { useEffect, useState } from 'react';
import { QUOTA_FOREVER, type Approval, type PlatformSnapshot } from '@ai-gateway/contracts';
import { approvalDetail, type ApprovalDetail } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, dateTime, money, todayStamp } from '../format';

type Section = 'todo' | 'initiated' | 'done' | 'all';
type ApprovalRow = Approval & { responsibleIds?: string[] };
const sections: [Section, string][] = [['todo', '待我处理'], ['initiated', '我发起的'], ['done', '已结束'], ['all', '全部']];
const kindLabels: Record<string, string> = {
  project_create: '项目创建', project_budget: '项目总额度', project_member_quota: '个人项目额度',
  personal_open: '个人开通', personal_topup: '个人追加额度', application_quota: '应用额度',
  application_billing: '应用切换额度模式', application_create: '应用创建',
  project_extend: '项目额度延期', application_extend: '应用额度延期',
};
const statusLabels: Record<string, string> = {
  pending: '待处理', approved: '已批准', effective: '已生效', rejected: '已驳回',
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
const endOfDay = (value: string) => new Date(`${value}T23:59:59`).toISOString();
const dayOf = (value: string | null) => value ? value.slice(0, 10) : '';
const defaultExpiry = () => new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);

export function ApprovalsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const actor = data.actor.id;
  const approvals = data.approvals as ApprovalRow[];
  const actionable = (approval: ApprovalRow) => ['pending', 'approved', 'failed'].includes(approval.status);
  const responsible = (approval: ApprovalRow) => (approval.responsibleIds ?? []).includes(actor);
  const hasTodo = approvals.some(approval => actionable(approval) && responsible(approval));

  const [section, setSection] = useState<Section>(() => space === 'personal' && !hasTodo ? 'initiated' : 'todo');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<ApprovalDetail | null>(null);
  const [detailError, setDetailError] = useState('');
  const [edit, setEdit] = useState<{ mode: 'approve' | 'repair' | 'reject' | 'close'; approval: ApprovalRow; draft: FormValues } | null>(null);
  const [submitting, setSubmitting] = useState<{ draft: FormValues } | null>(null);

  const inSection = (approval: ApprovalRow) => {
    if (section === 'todo') return actionable(approval) && responsible(approval);
    if (section === 'initiated') return approval.applicantId === actor;
    if (section === 'done') return !actionable(approval) || (!responsible(approval) && approval.applicantId !== actor);
    return true;
  };
  const memberName = (id: string | null) => id ? data.members.find(member => member.id === id)?.name ?? id : '—';
  const objectName = (approval: ApprovalRow) =>
    data.projects.find(project => project.id === approval.objectId)?.name
    ?? data.applications.find(application => application.id === approval.objectId)?.name
    ?? data.entitlements.find(entitlement => entitlement.id === approval.objectId)?.planSnapshot.name
    ?? approval.proposedName;

  const rows = approvals
    .filter(inSection)
    .filter(approval => {
      const needle = query.trim().toLowerCase();
      return !needle || [approval.id, kindLabels[approval.kind], memberName(approval.applicantId), objectName(approval)]
        .some(value => value?.toLowerCase().includes(needle));
    })
    .slice()
    .sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed') || b.createdAt.localeCompare(a.createdAt));

  // Auto-select first matching row so detail pane isn't left empty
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
  }, [selectedId, data.revision]);

  function openEdit(mode: 'approve' | 'repair' | 'reject' | 'close', approval: ApprovalRow) {
    const execution = approval.execution ?? {};
    const draft: FormValues = mode === 'approve' || mode === 'repair' ? {
      amount: String(mode === 'repair' ? (approval.approvedAmount ?? approval.amount) : approval.amount),
      expiresAt: dayOf(mode === 'repair' ? (approval.approvedExpiresAt ?? approval.requestedExpiresAt) : approval.requestedExpiresAt),
      planId: String(execution.planId ?? ''),
      managerId: String(execution.managerId ?? approval.proposedManagerId ?? ''),
      poolId: String((execution.range as { poolId?: string } | undefined)?.poolId ?? data.settings.projectDefaultPoolId ?? data.pools[0]?.id ?? ''),
      sourceBatchId: String(execution.sourceBatchId ?? ''),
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
      const payload: Record<string, unknown> = {
        id: approval.id,
        ...(mode === 'approve' ? { decision: 'approve' } : {}),
        reason: String(values.reason).trim(),
        amount: Number(values.amount),
        expiresAt: values.expiresAt ? endOfDay(String(values.expiresAt)) : QUOTA_FOREVER,
      };
      if (approval.kind === 'personal_open') payload.planId = values.planId;
      if (approval.kind === 'project_create') {
        payload.managerId = values.managerId || undefined;
        payload.range = { poolId: values.poolId, mode: 'follow', definitionIds: [] };
      }
      if (approval.kind === 'application_create') {
        payload.range = { poolId: values.poolId, mode: 'follow', definitionIds: [] };
      }
      if (approval.kind === 'project_member_quota' && values.sourceBatchId) payload.sourceBatchId = values.sourceBatchId;
      outcome = await run(mode === 'approve' ? 'approval.decide' : 'approval.repair', payload, {
        success: mode === 'approve' ? '已批准。请执行生效。' : '已修正执行参数，请重新执行。',
      });
    } else if (mode === 'reject') {
      outcome = await run('approval.decide', { id: approval.id, decision: 'reject', reason: String(values.reason).trim() }, { success: '已驳回。' });
    } else {
      outcome = await run('approval.close', { id: approval.id, reason: String(values.reason).trim() }, { success: '已关闭。', danger: true });
    }
    if (outcome.executed) setEdit(null);
  }

  async function execute(approval: Approval) {
    try {
      await run('approval.execute', { id: approval.id }, { confirm: false, success: '已执行并生效。' });
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '执行失败，可修正参数后重试');
    }
  }

  async function withdraw(approval: Approval) {
    try {
      await run('approval.withdraw', { id: approval.id }, { success: '已撤回申请。' });
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '撤回失败');
    }
  }

  async function submitNewRequest(values: FormValues) {
    setSubmitting({ draft: values });
    const kind = String(values.kind);
    const payload: Record<string, unknown> = {
      kind,
      objectId: kind === 'personal_topup' ? values.entitlementId || null : kind === 'project_member_quota' ? values.projectId || null : null,
      name: kind === 'project_create' || kind === 'application_create' ? String(values.name ?? '').trim() : '',
      amount: Number(values.amount || 0),
      expiresAt: values.expiresAt ? endOfDay(String(values.expiresAt)) : QUOTA_FOREVER,
      scenario: String(values.scenario).trim(),
      reason: String(values.reason).trim(),
      ...(kind === 'application_create' ? { billingMode: values.billingMode || 'accounting', ownerId: actor, organizationId: data.actor.organizationId } : {}),
    };
    const outcome = await run('approval.submit', payload, { confirm: false, success: '申请已提交，等待审批。' });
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
  const myEntitlements = data.entitlements.filter(e => e.memberId === actor && e.status === 'active');
  const myProjects = data.projects.filter(p => p.status === 'active' && (p.memberIds.includes(actor) || p.managerId === actor));

  const editFields = (mode: 'approve' | 'repair' | 'reject' | 'close', approval: ApprovalRow): FieldSpec[] => {
    if (mode === 'reject' || mode === 'close') {
      return [{
        key: 'reason', label: mode === 'reject' ? '驳回原因' : '关闭原因', type: 'textarea', required: true,
        help: mode === 'reject' ? '写清缺少的材料或不符合的条件。' : '关闭后不可再执行；已生效的对象需要另行处理。',
      }];
    }
    const list: FieldSpec[] = [
      { key: 'amount', label: '批准金额（元）', type: 'number', required: true, min: 0, step: '0.01', help: '可以低于申请金额；批准金额会计入预算与额度。' },
      { key: 'expiresAt', label: '批准到期日', type: 'date', required: true, help: '早于今天会导致执行失败。' },
    ];
    if (approval.kind === 'personal_open') {
      list.push({ key: 'planId', label: '开通方案', type: 'select', required: true, options: planOptions, help: '个人开通必须选定方案；方案范围会被写入权益快照。' });
    }
    if (approval.kind === 'project_create') {
      list.push({ key: 'managerId', label: '项目经理', type: 'person', personScope: 'manager', multiplePeople: false, required: true });
      list.push({ key: 'poolId', label: '模型池', type: 'select', required: true, options: data.pools.map(p => ({ value: p.id, label: p.name })) });
    }
    if (approval.kind === 'application_create') {
      list.push({ key: 'poolId', label: '模型池', type: 'select', required: true, options: data.pools.map(p => ({ value: p.id, label: p.name })) });
    }
    if (approval.kind === 'project_member_quota') {
      const batches = data.projectBudgets.filter(b => b.projectId === approval.objectId && !b.closedAt && b.availableAmount > 0 && Date.parse(b.expiresAt) > Date.now());
      list.push({ key: 'sourceBatchId', label: '项目来源批次', type: 'select', required: true, options: batches.map(b => ({ value: b.id, label: `${money(b.availableAmount)} · 到期 ${date(b.expiresAt)}` })) });
    }
    list.push({ key: 'reason', label: mode === 'repair' ? '修正依据' : '审批说明', type: 'textarea', required: true, help: '申请人会在通知与处理记录里看到。' });
    return list;
  };

  const content = <div className="stack">
    <PageHead icon="checklist" title="申请与审批" sub="批准不会自动生效；批准后需要执行一次，执行失败会写明原因并允许修正参数。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className={space === 'personal' && !(detail && (detail.permissions.decide || detail.permissions.execute || detail.permissions.repair)) ? 'btn btn-primary' : 'btn'} onClick={() => setSubmitting({
        draft: { kind: myEntitlements.length ? 'personal_topup' : 'personal_open', entitlementId: myEntitlements[0]?.id ?? '', projectId: myProjects[0]?.id ?? '', name: '', billingMode: 'accounting', amount: '100', expiresAt: defaultExpiry(), scenario: '', reason: '' },
      })}>发起申请</button>} />

    <div className="segmented" role="tablist" aria-label="申请范围">
      {sections.map(([value, label]) => <button type="button" key={value} role="tab" aria-selected={section === value}
        className={section === value ? 'is-active' : ''} onClick={() => setSection(value)}>
        {label}{value === 'todo' && <span className="seg-count">{approvals.filter(approval => actionable(approval) && responsible(approval)).length}</span>}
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
              <b>{kindLabels[approval.kind] ?? approval.kind}</b>
              <Pill tone={approval.status === 'failed' ? 'bad' : approval.status === 'pending' ? 'warn' : approval.status === 'effective' ? 'ok' : 'neutral'}>
                {statusLabels[approval.status] ?? approval.status}
              </Pill>
            </span>
            <span className="approval-sub">{memberName(approval.applicantId)} · {money(approval.amount)}</span>
            <span className="approval-sub">{objectName(approval) || approval.scenario}</span>
            <span className="approval-time">{dateTime(approval.createdAt)}</span>
          </button>)}
          {!rows.length && <p className="empty-note">{query ? '没有匹配的申请' : section === 'todo' ? '当前没有需要你处理的申请' : '暂无申请'}</p>}
        </div>
      </section>

      <section className="card" aria-label="申请详情">
        {!selectedId && <EmptyState title="选择一条申请">从列表中选择申请查看额度、期限、申请人说明与执行结果。</EmptyState>}
        {selectedId && detailError && <div className="notice is-danger" role="alert">{detailError}</div>}
        {selectedId && !detail && !detailError && <p className="secondary" style={{ padding: 20 }}>正在读取申请详情…</p>}
        {detail && <div className="approval-detail">
          <div className="approval-title">
            <div>
              <p className="eyebrow">{kindLabels[detail.approval.kind] ?? detail.approval.kind} · {detail.approval.id.slice(0, 12)}</p>
              <h2>{objectName(detail.approval) || kindLabels[detail.approval.kind] || '未命名申请'}</h2>
              <p className="secondary">{detail.applicantName} 发起于 {dateTime(detail.approval.createdAt)}</p>
            </div>
            <Pill tone={detail.approval.status === 'failed' ? 'bad' : detail.approval.status === 'pending' ? 'warn' : detail.approval.status === 'effective' ? 'ok' : 'neutral'}>
              {statusLabels[detail.approval.status] ?? detail.approval.status}
            </Pill>
          </div>

          <dl className="fact-grid">
            <div><dt>申请金额</dt><dd className="mono">{money(detail.approval.amount)}</dd></div>
            <div><dt>申请到期</dt><dd>{date(detail.approval.requestedExpiresAt)}</dd></div>
            <div><dt>批准金额</dt><dd className="mono">{detail.approval.approvedAmount === null ? '未批准' : money(detail.approval.approvedAmount)}</dd></div>
            <div><dt>批准到期</dt><dd>{detail.approval.approvedExpiresAt ? date(detail.approval.approvedExpiresAt) : '未批准'}</dd></div>
            <div><dt>审批责任</dt><dd>{detail.responsible.map(person => person.name).join('、') || '无'}</dd></div>
            <div><dt>场景</dt><dd>{detail.approval.scenario || '—'}</dd></div>
          </dl>

          {detail.approval.reason && <div className="quote"><span>申请说明</span><p>{detail.approval.reason}</p></div>}
          {detail.approval.decisionReason && <div className="quote"><span>审批说明</span><p>{detail.approval.decisionReason}</p></div>}
          {detail.approval.failure && <div className="notice is-danger" style={{ marginTop: 12 }}><b>执行失败</b> {detail.approval.failure}</div>}
          {detail.approval.receipt && <div className="notice is-info" style={{ marginTop: 12 }}>
            <b>生效回执</b> {detail.approval.receipt.sourceName} → {detail.approval.receipt.destinationName} ·
            {money(detail.approval.receipt.amount)} · {detail.approval.receipt.expiresAt ? date(detail.approval.receipt.expiresAt) : '无到期'} ·
            模型：{detail.approval.receipt.modelNames.join('、') || '—'}
          </div>}

          <div className="row-actions approval-actions">
            {detail.approval.status === 'pending' && detail.permissions.decide && <>
              <button type="button" className="btn btn-primary" onClick={() => openEdit('approve', detail.approval)}>批准</button>
              <button type="button" className="btn" onClick={() => openEdit('reject', detail.approval)}>驳回</button>
            </>}
            {detail.permissions.repair && (detail.approval.status === 'failed' || detail.approval.status === 'approved') &&
              <button type="button" className={detail.approval.status === 'failed' ? 'btn btn-primary' : 'btn'} onClick={() => openEdit('repair', detail.approval)}>
                修正执行参数
              </button>}
            {(detail.approval.status === 'approved' || detail.approval.status === 'failed') && detail.permissions.execute &&
              <button type="button" className={detail.approval.status === 'failed' ? 'btn' : 'btn btn-primary'} onClick={() => void execute(detail.approval)}>
                {detail.approval.status === 'failed' ? '重试执行' : '执行并生效'}
              </button>}
            {detail.permissions.withdraw && <button type="button" className="btn" onClick={() => void withdraw(detail.approval)}>撤回申请</button>}
            {['approved', 'failed'].includes(detail.approval.status) && detail.permissions.close &&
              <button type="button" className="btn btn-danger" onClick={() => openEdit('close', detail.approval)}>关闭申请</button>}
            {!detail.permissions.decide && !detail.permissions.execute && !detail.permissions.repair && !detail.permissions.withdraw && !detail.permissions.close &&
              <span className="cell-sub">当前账号没有可执行的审批动作，只能查看。</span>}
          </div>

          <div className="history">
            <h3>处理记录</h3>
            {detail.history.length ? <ol>{detail.history.map(entry => <li key={entry.id}>
              <span className="history-dot" aria-hidden="true" />
              <div><b>{entry.actorName ?? memberName(entry.actorId)}</b> · {historyLabels[entry.action] ?? entry.action}
                <p>{entry.reason || '无补充说明'}</p><small>{dateTime(entry.createdAt)}</small></div>
            </li>)}</ol> : <p className="secondary">还没有处理记录。</p>}
          </div>
          {selected && <p className="cell-sub">申请编号 {selected.id}</p>}
        </div>}
      </section>
    </div>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {edit && !previewing && <EditorDialog
      title={edit.mode === 'approve' ? '批准申请' : edit.mode === 'repair' ? '修正执行参数' : edit.mode === 'reject' ? '驳回申请' : '关闭未生效申请'}
      wide={edit.mode === 'approve' || edit.mode === 'repair'}
      fields={editFields(edit.mode, edit.approval)}
      initial={edit.draft}
      submitLabel={edit.mode === 'approve' ? '预览批准' : edit.mode === 'repair' ? '预览修正' : edit.mode === 'reject' ? '驳回' : '关闭申请'}
      submitTone={edit.mode === 'close' ? 'danger' : 'primary'}
      note={edit.mode === 'approve' ? '批准后还需要执行一次才生效；取消预览保留草稿。' : '操作会写入审计记录。'}
      onSubmit={values => act(edit.mode, values)} onClose={() => setEdit(null)} />}

    {submitting && !previewing && <EditorDialog title="发起申请" wide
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
        { key: 'billingMode', label: '计费模式', type: 'choice', required: true, show: v => v.kind === 'application_create', options: [
          { value: 'accounting', label: '记账模式', help: '0 元起用，按实际使用记账。' },
          { value: 'quota', label: '独立额度', help: '预授额度，用完即停。' },
        ] },
        { key: 'amount', label: '申请金额（元）', type: 'number', required: true, min: 0, step: '0.01', show: v => !(v.kind === 'application_create' && v.billingMode === 'accounting') },
        { key: 'expiresAt', label: '期望到期日', type: 'date', required: true, show: v => !(v.kind === 'application_create' && v.billingMode === 'accounting') },
        { key: 'scenario', label: '使用场景', required: true, placeholder: '例如：代码评审与文档整理' },
        { key: 'reason', label: '申请说明', type: 'textarea', required: true, help: '简述预期用量与周期，便于审批人核对。' },
      ]}
      initial={submitting.draft} submitLabel="提交申请" note="提交后进入对应审批人待办队列，可随时查看进度或撤回。"
      onSubmit={submitNewRequest} onClose={() => setSubmitting(null)} />}
    {dialog}
  </>;
}
