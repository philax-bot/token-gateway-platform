import { useEffect, useMemo, useState } from 'react';
import {
  describeCallError, hasPermission, METER_UNITS, ROUTING_STRATEGIES,
  type CallQuery, type Member, type MeteredUsage, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, BillablePill, Modal, OutcomePill, PageHead, Pill, StatStrip } from '../ui';
import { DateField } from '../date-field';
import { RequestTracesModal, RoutingDecisionView } from '../diagnostics';
import { EditorDialog, type FormValues } from '../editor';
import { Select } from '../select';
import { useCommands } from '../commands';
import { callRelations, queryCalls, type CallLog, type CallPage } from '../api';
import { compactNumber, dateTime, integer, labelPurpose, labelSubject, money, timeAgoWindow, todayStamp } from '../format';
import { organizationPath } from '../model-readiness';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { pricingWindowLabel } from '../time-pricing';

type Preset = 'today' | '7' | '30' | 'all' | 'custom';

interface Filters {
  preset: Preset;
  from: string;
  to: string;
  requestId: string;
  modelId: string;
  purpose: string;
  result: string;
  resultGroup: '' | 'errors';
  billable: string;
  subjectId: string;
  subjectType: '' | 'employee' | 'application';
  credentialId: string;
  projectId: string;
  organizationId: string;
  serviceId: string;
  poolId: string;
  errorCode: string;
  errorCodeMissing: '' | 'true';
  serviceMissing: '' | 'true';
}

const RESULT_OPTIONS: [string, string][] = [
  ['', '全部结果'],
  ['completed', '完成'],
  ['upstream_error', '上游失败'],
  ['timeout', '超时'],
  ['partial', '用量不完整'],
  ['client_cancelled', '已取消'],
  ['rejected_before_upstream', '生成前拒绝'],
];

const PROTOCOL_LABELS: Record<string, string> = {
  chat: 'Chat Completions',
  responses: 'Responses',
  messages: 'Anthropic Messages',
};

const toIso = (value: string) => {
  if (!value) return undefined;
  if (value.includes('T') && (value.endsWith('Z') || /[+-]\d{2}:\d{2}$/.test(value))) return value;
  return new Date(value.replace(' ', 'T')).toISOString();
};

function meteredUsageText(usage?: MeteredUsage | null): string | null {
  if (!usage) return null;
  const unitLabel = usage.unit === 'per_1000_characters' ? '字符' : (METER_UNITS[usage.unit] ?? usage.unit);
  return `${usage.quantity} ${unitLabel}`;
}

function reviewReasonText(log: CallLog): string {
  if (log.usageFinal === false) return '用量未完整返回';
  if (log.forwarded === null || log.forwarded === undefined) return '转发状态待核验';
  if (!log.reservationId) return '缺少预占证据';
  if (log.outcome !== 'completed') return `调用异常（${describeCallError(log.errorCode).label}）`;
  return '实际用量超出可补扣余额或待确认';
}

export function CallsPage({ data, space, page, onNavigate, onToast, onRefresh, initialBillable }: {
  data: PlatformSnapshot; space: Space; page: string;
  onNavigate: (page: string) => void; onToast: (message: string) => void; onRefresh?: () => Promise<boolean>; initialBillable?: string;
}) {
  const nav = useNav();
  const isReview = page === 'reviews';
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canReconcile = hasPermission(actor, 'finance.write');
  const canReadAll = hasPermission(actor, 'calls.read.all');
  const { run, dialog, previewing } = useCommands({
    data,
    refresh: async () => {
      setRefreshTick(tick => tick + 1);
      return onRefresh ? onRefresh() : true;
    },
    notify: onToast,
  });

  const emptyFilters: Filters = {
    preset: isReview ? 'all' : '7', from: '', to: '', requestId: '', modelId: '', purpose: '', result: '', resultGroup: '',
    billable: initialBillable ?? '', subjectId: '', subjectType: '', credentialId: '',
    projectId: '', organizationId: '', serviceId: '', poolId: '',
    errorCode: '', errorCodeMissing: '', serviceMissing: '',
  };
  const [filters, setFilters] = useState<Filters>(emptyFilters);
  const [applied, setApplied] = useState<Filters>(emptyFilters);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [prevCursors, setPrevCursors] = useState<(string | undefined)[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);
  const [result, setResult] = useState<CallPage | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [reconciling, setReconciling] = useState<{ log: CallLog; draft: FormValues } | null>(null);
  const [traceRequestId, setTraceRequestId] = useState<string | null>(null);

  /* Consume incoming drill-down filters or targetId from Usage / Monitoring / Online */
  useEffect(() => {
    if (nav.page !== page) return;
    if (nav.targetId) {
      const next: Filters = { ...emptyFilters, preset: 'all', requestId: nav.targetId };
      setFilters(next);
      setApplied(next);
      setDetailId(nav.targetId);
      setCursor(undefined);
      setPrevCursors([]);
    } else if (nav.filter && Object.keys(nav.filter).length > 0) {
      const f = nav.filter;
      const next: Filters = {
        ...emptyFilters,
        preset: f.from || f.to ? 'custom' : 'all',
        from: f.from ?? '',
        to: f.to ?? '',
        requestId: f.requestId ?? '',
        modelId: f.modelId ?? '',
        purpose: f.purpose ?? '',
        result: f.outcome ?? '',
        resultGroup: (f.resultGroup as '' | 'errors') ?? '',
        billable: f.billableState ?? (initialBillable ?? ''),
        subjectId: f.subjectId ?? '',
        subjectType: (f.subjectType as '' | 'employee' | 'application') ?? '',
        credentialId: f.credentialId ?? '',
        projectId: f.projectId ?? '',
        organizationId: f.organizationId ?? '',
        serviceId: f.serviceId ?? '',
        poolId: f.poolId ?? '',
        errorCode: f.errorCode ?? '',
        errorCodeMissing: (f.errorCodeMissing as '' | 'true') ?? '',
        serviceMissing: (f.serviceMissing as '' | 'true') ?? '',
      };
      setFilters(next);
      setApplied(next);
      setCursor(undefined);
      setPrevCursors([]);
    }
  }, [nav.targetId, nav.filter, nav.page, page]);

  const query = useMemo<CallQuery>(() => {
    const window = applied.preset === 'all'
      ? {}
      : applied.preset === 'custom'
        ? { ...(applied.from ? { from: toIso(applied.from) } : {}), ...(applied.to ? { to: toIso(applied.to) } : {}) }
        : timeAgoWindow(applied.preset === 'today' ? 0 : Number(applied.preset));
    return {
      ...window,
      ...(applied.requestId.trim() ? { requestId: applied.requestId.trim() } : {}),
      ...(applied.modelId ? { modelId: applied.modelId } : {}),
      ...(applied.purpose ? { purpose: applied.purpose as CallLog['purpose'] } : {}),
      ...(applied.result ? { outcome: applied.result as CallLog['outcome'] } : {}),
      ...(applied.resultGroup ? { resultGroup: applied.resultGroup } : {}),
      ...(applied.billable ? { billableState: applied.billable as CallLog['billableState'] } : {}),
      ...(applied.subjectId ? { subjectId: applied.subjectId } : {}),
      ...(applied.subjectType ? { subjectType: applied.subjectType } : {}),
      ...(applied.credentialId ? { credentialId: applied.credentialId } : {}),
      ...(applied.projectId ? { projectId: applied.projectId } : {}),
      ...(applied.organizationId ? { organizationId: applied.organizationId } : {}),
      ...(applied.serviceId ? { serviceId: applied.serviceId } : {}),
      ...(applied.poolId ? { poolId: applied.poolId } : {}),
      ...(applied.errorCode ? { errorCode: applied.errorCode } : {}),
      ...(applied.errorCodeMissing ? { errorCodeMissing: applied.errorCodeMissing } : {}),
      ...(applied.serviceMissing ? { serviceMissing: applied.serviceMissing } : {}),
      ...(cursor ? { cursor } : {}),
      limit: 50,
    };
  }, [applied, cursor]);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setBusy(true);
    setError('');
    queryCalls(query, controller.signal)
      .then(value => { if (current) setResult(value); })
      .catch(cause => { if (current && (cause as Error).name !== 'AbortError') { setResult(null); setError(cause instanceof Error ? cause.message : '调用记录读取失败'); } })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; controller.abort(); };
  }, [query, data.revision, refreshTick]);

  const models = data.definitions;
  const modelName = (id: string) => models.find(item => item.modelId === id)?.name ?? id;
  const subjectName = (log: CallLog) => log.subjectType === 'application'
    ? data.applications.find(item => item.id === log.subjectId)?.name ?? log.subjectId
    : data.members.find(item => item.id === log.subjectId)?.name ?? log.subjectId;

  const hasReasonDrill = Boolean(applied.errorCode || applied.errorCodeMissing || applied.serviceMissing);
  const advancedCount = [
    filters.subjectId, filters.subjectType, filters.credentialId, filters.resultGroup,
    filters.projectId, filters.organizationId, filters.serviceId, filters.poolId,
  ].filter(Boolean).length;
  const activeCount = [
    filters.preset !== emptyFilters.preset,
    filters.requestId.trim(), filters.modelId, filters.purpose, filters.result,
    !isReview && filters.billable,
    filters.subjectId, filters.subjectType, filters.credentialId, filters.resultGroup,
    filters.projectId, filters.organizationId, filters.serviceId, filters.poolId,
    filters.errorCode, filters.errorCodeMissing, filters.serviceMissing,
  ].filter(Boolean).length;
  const summary = result?.summary;

  function applySearch() {
    setCursor(undefined);
    setPrevCursors([]);
    setApplied({ ...filters });
  }

  function clearAll() {
    setFilters(emptyFilters);
    setApplied(emptyFilters);
    setCursor(undefined);
    setPrevCursors([]);
    nav.clearTarget();
  }

  function clearReasonDrill() {
    const next: Filters = { ...filters, errorCode: '', errorCodeMissing: '', serviceMissing: '' };
    setFilters(next);
    setApplied(next);
    setCursor(undefined);
    setPrevCursors([]);
  }

  function startReconcile(log: CallLog) {
    setReconciling({
      log,
      draft: {
        mode: '',
        quantity: log.meteredUsage?.quantity.toString() ?? '',
        inputTokens: log.usageFinal ? String(log.inputTokens) : '',
        outputTokens: log.usageFinal ? String(log.outputTokens) : '',
        cachedInputTokens: log.usageFinal ? String(log.cachedInputTokens) : '0',
        reason: '',
      },
    });
  }

  async function submitReconcile(values: FormValues) {
    if (!reconciling) return;
    const log = reconciling.log;
    setReconciling({ log, draft: values });
    const meter = log.admission?.price?.meter;
    const payload: Record<string, unknown> = {
      requestId: log.requestId,
      mode: values.mode,
      reason: String(values.reason).trim(),
    };
    if (values.mode === 'confirm_usage') {
      if (meter) {
        payload.meteredUsage = { unit: meter.unit, quantity: Number(values.quantity) };
      } else {
        payload.inputTokens = Number(values.inputTokens);
        payload.outputTokens = Number(values.outputTokens);
        payload.cachedInputTokens = Number(values.cachedInputTokens);
      }
    }
    const outcome = await run('usage.reconcile', payload, { success: '费用核对已完成。' });
    if (outcome.executed) setReconciling(null);
  }

  const errRate = summary && summary.ended > 0 ? `${((summary.errors / summary.ended) * 100).toFixed(1)}%` : '0.0%';
  const upFailRate = summary && summary.forwarded > 0 ? `${((summary.upstreamFailures / summary.forwarded) * 100).toFixed(1)}%` : '0.0%';

  const content = <div className="calls">
    <PageHead
      icon={isReview ? 'checklist' : 'list'}
      title={isReview ? '费用核对' : '调用记录'}
      sub={isReview
        ? '上游未返回完整用量时保留预占，需要人工核对实际用量后结算或释放预占。'
        : '每次已结束调用的结果、用量与计费依据。默认不保存、不展示正文。'}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        {nav.returnTo && <button type="button" className="btn" onClick={() => nav.navigate(nav.returnTo!.page, { space: nav.returnTo!.space })}>
          ← {nav.returnTo.label}
        </button>}
        <button type="button" className="btn" disabled={busy} onClick={() => { setRefreshTick(tick => tick + 1); onToast('已按当前条件重新读取调用记录'); }}>
          <Icon name="refresh" size={15} />{busy ? '读取中…' : '刷新记录'}
        </button>
      </>}
    />

    {hasReasonDrill && <div className="notice is-info" role="status">
      按异常原因下钻中：
      {applied.errorCode ? `错误码 ${applied.errorCode}（${describeCallError(applied.errorCode).label}）` : ''}
      {applied.errorCodeMissing ? ' 错误码未采集' : ''}
      {applied.serviceMissing ? ' 未进入路由（未记录服务）' : ''}
      <button type="button" className="link-btn" onClick={clearReasonDrill}>取消原因筛选</button>
    </div>}

    <section className="card" aria-label="筛选条件">
      <div className="card-body tight">
        <div className="filters">
          <div className="field span-6">
            <span className="label">时间范围</span>
            <div className="seg" role="group" aria-label="时间范围">
              {([['today', '今天'], ['7', '近 7 天'], ['30', '近 30 天'], ['all', '全部'], ['custom', '自定义']] as [Preset, string][]).map(([value, label]) =>
                <button key={value} type="button" aria-pressed={filters.preset === value}
                  onClick={() => setFilters(current => ({ ...current, preset: value }))}>{label}</button>)}
            </div>
          </div>
          {filters.preset === 'custom' && <>
            <div className="field span-6"><span className="label">完成时间从</span>
              <DateField id="calls-from" mode="datetime" value={filters.from} onChange={value => setFilters(c => ({ ...c, from: value }))} compact placeholder="不限起始时间" />
            </div>
            <div className="field span-6"><span className="label">完成时间至</span>
              <DateField id="calls-to" mode="datetime" value={filters.to} onChange={value => setFilters(c => ({ ...c, to: value }))} compact placeholder="不限截止时间" />
            </div>
          </>}
          <label className="field span-6"><span className="label">请求编号（精确）</span>
            <input className="input" value={filters.requestId} placeholder="request-…"
              onChange={event => setFilters(current => ({ ...current, requestId: event.target.value }))}
              onKeyDown={event => { if (event.key === 'Enter') applySearch(); }} />
          </label>
          <label className="field span-4"><span className="label">模型</span>
            <Select value={filters.modelId} onChange={value => setFilters(current => ({ ...current, modelId: value }))} options={[
              { value: '', label: '全部模型' },
              ...models.map(model => ({ value: model.modelId, label: model.name })),
            ]} />
          </label>
          <label className="field span-4"><span className="label">用途</span>
            <Select value={filters.purpose} onChange={value => setFilters(current => ({ ...current, purpose: value }))} options={[
              { value: '', label: '全部用途' },
              { value: 'personal', label: '个人' },
              { value: 'project', label: '项目' },
              { value: 'application', label: '应用' },
            ]} />
          </label>
          <label className="field span-4"><span className="label">结果</span>
            <Select value={filters.result} onChange={value => setFilters(current => ({ ...current, result: value }))}
              options={RESULT_OPTIONS.map(([value, label]) => ({ value, label }))} />
          </label>
          {!isReview && <label className="field span-4"><span className="label">计费状态</span>
            <Select value={filters.billable} onChange={value => setFilters(current => ({ ...current, billable: value }))} options={[
              { value: '', label: '全部状态' },
              { value: 'confirmed', label: '已结算' },
              { value: 'pending_review', label: '待核对' },
              { value: 'not_billable', label: '不计费' },
            ]} />
          </label>}
        </div>

        <details className="disclosure" style={{ margin: '0 20px' }} open={advancedCount > 0}>
          <summary>更多筛选{advancedCount ? ` · 已选 ${advancedCount} 项` : ''}</summary>
          <div className="filters" style={{ padding: 0 }}>
            {canReadAll && <label className="field span-4"><span className="label">主体</span>
              <Select value={filters.subjectId} onChange={value => setFilters(c => ({ ...c, subjectId: value }))} options={[
                { value: '', label: '全部主体' },
                ...data.members.map(m => ({ value: m.id, label: `${m.name}（${m.directoryId}）` })),
                ...data.applications.map(a => ({ value: a.id, label: `应用 · ${a.name}` })),
              ]} />
            </label>}
            <label className="field span-4"><span className="label">主体类型</span>
              <Select value={filters.subjectType} onChange={value => setFilters(c => ({ ...c, subjectType: value as Filters['subjectType'] }))} options={[
                { value: '', label: '全部类型' },
                { value: 'employee', label: '人员' },
                { value: 'application', label: '应用' },
              ]} />
            </label>
            <label className="field span-4"><span className="label">异常分组</span>
              <Select value={filters.resultGroup} onChange={value => setFilters(c => ({ ...c, resultGroup: value as Filters['resultGroup'] }))} options={[
                { value: '', label: '全部调用' },
                { value: 'errors', label: '异常调用（不含客户端取消）' },
              ]} />
            </label>
            <label className="field span-4"><span className="label">密钥</span>
              <Select value={filters.credentialId} onChange={value => setFilters(c => ({ ...c, credentialId: value }))} options={[
                { value: '', label: '全部密钥' },
                ...data.keys.map(k => ({ value: k.id, label: `${k.name}（${k.masked}）` })),
              ]} />
            </label>
            <label className="field span-4"><span className="label">项目</span>
              <Select value={filters.projectId} onChange={value => setFilters(c => ({ ...c, projectId: value }))} options={[
                { value: '', label: '全部项目' },
                ...data.projects.map(project => ({ value: project.id, label: project.name })),
              ]} />
            </label>
            <label className="field span-4"><span className="label">组织</span>
              <Select value={filters.organizationId} onChange={value => setFilters(c => ({ ...c, organizationId: value }))} options={[
                { value: '', label: '全部组织' },
                ...data.organizations.map(org => ({ value: org.id, label: organizationPath(data.organizations, org.id) })),
              ]} />
            </label>
            {space === 'operations' && <>
              <label className="field span-4"><span className="label">模型服务</span>
                <Select value={filters.serviceId} onChange={value => setFilters(c => ({ ...c, serviceId: value }))} options={[
                  { value: '', label: '全部服务' },
                  ...data.services.map(service => ({ value: service.id, label: service.name })),
                ]} />
              </label>
              <label className="field span-4"><span className="label">模型池</span>
                <Select value={filters.poolId} onChange={value => setFilters(c => ({ ...c, poolId: value }))} options={[
                  { value: '', label: '全部模型池' },
                  ...data.pools.map(pool => ({ value: pool.id, label: pool.name })),
                ]} />
              </label>
            </>}
          </div>
        </details>

        <div className="filters-foot" style={{ padding: '12px 20px 6px' }}>
          <span>{activeCount ? `已设置 ${activeCount} 项条件` : '未设置筛选条件'}</span>
          <span aria-hidden="true">·</span>
          <span>统计基于当前筛选的全部已结束调用</span>
          <span className="grow" />
          <button type="button" className="btn btn-sm" disabled={!activeCount} onClick={clearAll}>清除筛选</button>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={applySearch}>{busy ? '查询中…' : '查询'}</button>
        </div>
      </div>
    </section>

    {error && <div className="notice is-danger" role="alert">{error}<button type="button" className="link-btn" onClick={() => setRefreshTick(t => t + 1)}>重新读取</button></div>}

    <StatStrip cells={isReview ? [
      { label: '待核对笔数', value: summary ? integer(summary.pendingReview) : '—', note: '需人工确认后结算', tone: summary?.pendingReview ? 'alert' : undefined },
      { label: '原预占处理', value: '保留待确认', note: '待核对不代表免费', isText: true },
      { label: '读取时间', value: result ? dateTime(result.collectedAt) : '—', note: '按需刷新', isText: true },
    ] : [
      { label: '已结束请求', value: summary ? integer(summary.ended) : '—', note: summary ? `活跃 ${summary.activeUsers} 人 · ${summary.activeProjects} 项目 · ${summary.activeApplications} 应用` : '按当前筛选统计' },
      { label: '确认费用', value: summary ? money(summary.confirmedAmount) : '—', note: '只含已结算金额' },
      { label: '错误率 / 上游故障率', value: summary ? `${errRate} / ${upFailRate}` : '—', note: summary ? `超时 ${summary.timeouts} · 部分 ${summary.partial} · 拒绝 ${summary.rejected} · 取消 ${summary.cancelled}` : '', tone: summary?.errors ? 'alert' : undefined, isText: true },
      { label: '待核对 / 未知用量', value: summary ? `${integer(summary.pendingReview)} / ${integer(summary.unknownUsage)}` : '—', note: summary ? `转发未知 ${summary.unknownForwarding}` : '', tone: summary?.pendingReview || summary?.unknownUsage ? 'alert' : undefined },
    ]} />

    <div className="calls-note">
      {result ? <>读取于 {dateTime(result.collectedAt)} · 已知用量 {integer(summary?.knownUsage)} 条 · 输入 {compactNumber(summary?.inputTokens)}（含缓存 {compactNumber(summary?.cachedInputTokens)}）/ 输出 {compactNumber(summary?.outputTokens)} Token</> : '正在读取…'}
    </div>

    <div className="table-card">
      <div className="table-scroll">
        <table>
          <thead><tr>
            <th scope="col">请求 / 模型</th>
            <th scope="col">主体 / 用途</th>
            <th scope="col">结果</th>
            {isReview && <th scope="col">待核对原因</th>}
            <th scope="col" className="num">用量（Token / 计量）</th>
            <th scope="col" className="num">实际费用</th>
            <th scope="col">计费状态</th>
            <th scope="col">完成时间</th>
            {isReview && <th scope="col" className="col-actions">操作</th>}
          </tr></thead>
          <tbody>
            {result?.items.map(log => {
              const metered = meteredUsageText(log.meteredUsage);
              const safetyBlocked = log.errorCode === 'safety_policy_violation';
              return <tr key={log.requestId} className="is-clickable" tabIndex={0}
                onClick={() => setDetailId(log.requestId)}
                onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setDetailId(log.requestId); } }}>
                <td>
                  <button type="button" className="call-id" onClick={event => { event.stopPropagation(); setDetailId(log.requestId); }}>{log.requestId}</button>
                  <div className="cell-sub">{modelName(log.modelId)}</div>
                </td>
                <td>
                  <div className="subject"><span className="avatar-sm" aria-hidden="true">{subjectName(log).slice(0, 1)}</span><span className="cell-main">{subjectName(log)}</span></div>
                  <div className="cell-sub">{labelSubject(log.subjectType)} · {labelPurpose(log.purpose)}</div>
                </td>
                <td>
                  {safetyBlocked ? <Pill tone="bad">已拦截</Pill> : <OutcomePill outcome={log.outcome} />}
                  {log.errorCode && <div className="cell-sub">{describeCallError(log.errorCode).label}</div>}
                </td>
                {isReview && <td><span className="cell-sub">{reviewReasonText(log)}</span></td>}
                <td className="num mono">
                  {metered ?? (log.usageFinal ? `${integer(log.inputTokens)} / ${integer(log.outputTokens)} / ${integer(log.cachedInputTokens)}` : '未知 / 不完整')}
                </td>
                <td className="num">
                  <div className="amount">{log.billableState === 'pending_review' ? '待核对' : money(log.actualAmount)}</div>
                  {log.admission?.reservedAmount !== undefined && <div className="amount-sub">预占 {money(log.admission.reservedAmount)}</div>}
                </td>
                <td><BillablePill state={log.billableState} /></td>
                <td><span className="mono" title={dateTime(log.completedAt)}>{dateTime(log.completedAt)}</span></td>
                {isReview && <td className="col-actions" onClick={event => event.stopPropagation()}>
                  {log.billableState === 'pending_review' && canReconcile
                    ? <button type="button" className="link-btn" onClick={() => startReconcile(log)}>核对</button>
                    : <span className="cell-sub">{log.billableState === 'pending_review' ? '无核对权限' : '已处理'}</span>}
                </td>}
              </tr>;
            })}
            {result && !result.items.length && <tr><td className="empty" colSpan={isReview ? 9 : 7}>
              <strong>{activeCount ? '当前筛选没有匹配的调用' : isReview ? '当前没有待核对的调用' : '还没有调用记录'}</strong>
              {activeCount ? '放宽时间范围或清除筛选后再查看。' : isReview ? '所有已结束调用均已核对结算。' : '在线使用或接入密钥后，已结束的调用会出现在这里。'}
              {activeCount > 0 && <div className="empty-actions-row"><button type="button" className="btn btn-sm" onClick={clearAll}>清除筛选</button></div>}
            </td></tr>}
            {!result && busy && <tr><td className="empty" colSpan={isReview ? 9 : 7}>正在读取调用记录…</td></tr>}
          </tbody>
        </table>
      </div>
    </div>

    {isReview && <p className="secondary">确认核对后会按原准入时的单价结算实收金额，超出原预占部分从同一原始批次补扣，释放预占则退回原批次。</p>}

    {(prevCursors.length > 0 || result?.nextCursor) && <div className="row">
      <button type="button" className="btn btn-sm" disabled={busy || !prevCursors.length} onClick={() => {
        const last = prevCursors[prevCursors.length - 1];
        setPrevCursors(prev => prev.slice(0, -1));
        setCursor(last);
      }}>上一页</button>
      <span className="secondary">第 {prevCursors.length + 1} 页 · 每页最多 50 条</span>
      <button type="button" className="btn btn-sm" disabled={busy || !result?.nextCursor} onClick={() => {
        if (!result?.nextCursor) return;
        setPrevCursors(prev => [...prev, cursor]);
        setCursor(result.nextCursor);
      }}>下一页</button>
    </div>}

    {detailId && <CallDetail
      requestId={detailId}
      data={data}
      canReconcile={canReconcile}
      onSelectRequest={id => setDetailId(id)}
      onOpenTraces={id => setTraceRequestId(id)}
      onReconcile={log => { setDetailId(null); startReconcile(log); }}
      onClose={() => setDetailId(null)}
    />}

    {traceRequestId && <RequestTracesModal data={data} requestId={traceRequestId} onClose={() => setTraceRequestId(null)} />}

    {reconciling && !previewing && <EditorDialog title="核对调用费用" wide
      fields={[
        { key: 'mode', label: '核对结果', type: 'choice', required: true, options: [
          { value: 'confirm_usage', label: '根据已确认的完整用量结算', help: '按原预占时的价格计算实收金额，超出预占从同一原始批次补扣。' },
          { value: 'release_hold', label: '确认不计费，释放预占', help: '把原预占金额全额退回原批次，记录标记为不计费。' },
        ] },
        { key: 'inputTokens', label: '已确认输入 Token（含缓存子集）', type: 'number', required: true, min: 0,
          show: v => v.mode === 'confirm_usage' && !reconciling.log.admission?.price?.meter },
        { key: 'outputTokens', label: '已确认输出 Token', type: 'number', required: true, min: 0,
          show: v => v.mode === 'confirm_usage' && !reconciling.log.admission?.price?.meter },
        { key: 'cachedInputTokens', label: '其中缓存输入 Token', type: 'number', required: true, min: 0,
          show: v => v.mode === 'confirm_usage' && !reconciling.log.admission?.price?.meter },
        { key: 'quantity', label: `已确认用量（${reconciling.log.admission?.price?.meter ? (reconciling.log.admission.price.meter.unit === 'per_1000_characters' ? '字符' : METER_UNITS[reconciling.log.admission.price.meter.unit]) : ''}）`,
          type: 'number', step: '0.000001', required: true, min: 0,
          show: v => v.mode === 'confirm_usage' && !!reconciling.log.admission?.price?.meter },
        { key: 'reason', label: '依据与处理说明', type: 'textarea', required: true, help: '说明核对依据（如上游账单或日志）；写入审计记录。' },
      ]}
      initial={reconciling.draft}
      submitLabel="预览核对影响"
      note={`请求 ${reconciling.log.requestId} · 原预占 ${money(reconciling.log.admission?.reservedAmount)}`}
      onSubmit={submitReconcile}
      onClose={() => setReconciling(null)} />}
    {dialog}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}

function CallDetail({ requestId, data, canReconcile, onSelectRequest, onOpenTraces, onReconcile, onClose }: {
  requestId: string; data: PlatformSnapshot; canReconcile: boolean;
  onSelectRequest: (id: string) => void;
  onOpenTraces: (id: string) => void;
  onReconcile: (log: CallLog) => void;
  onClose: () => void;
}) {
  const actor = data.actor as Member;
  const canCost = hasPermission(actor, 'costs.read');
  const canModels = hasPermission(actor, 'models.read');
  const canTraces = hasPermission(actor, 'monitoring.read');
  const [state, setState] = useState<{ loading: boolean; log: CallLog | null; retries: CallLog[]; error: string }>({ loading: true, log: null, retries: [], error: '' });

  useEffect(() => {
    let current = true;
    setState(s => ({ ...s, loading: true, error: '' }));
    callRelations(requestId)
      .then(value => { if (current) setState({ loading: false, log: value.original, retries: value.retries, error: '' }); })
      .catch(cause => { if (current) setState({ loading: false, log: null, retries: [], error: cause instanceof Error ? cause.message : '调用详情读取失败' }); });
    return () => { current = false; };
  }, [requestId]);

  const log = state.log;
  const modelName = log ? data.definitions.find(item => item.modelId === log.modelId)?.name ?? log.modelId : '';
  const subject = log ? (log.subjectType === 'application'
    ? data.applications.find(item => item.id === log.subjectId)?.name ?? log.subjectId
    : data.members.find(item => item.id === log.subjectId)?.name ?? log.subjectId) : '';
  const service = log?.admission?.route?.serviceId
    ? data.services.find(item => item.id === log.admission?.route?.serviceId)?.name ?? log.admission.route.audit?.serviceName
    : log?.admission?.route?.audit?.serviceName;
  const pool = log?.admission?.route?.poolId
    ? data.pools.find(item => item.id === log.admission?.route?.poolId)?.name ?? log.admission.route.audit?.poolName
    : log?.admission?.route?.audit?.poolName;
  const orgId = log?.admission?.attributionOrganizationId ?? log?.organizationId ?? null;
  const project = log?.projectId ? data.projects.find(p => p.id === log.projectId)?.name ?? log.projectId : null;
  const key = log?.credentialId ? data.keys.find(k => k.id === log.credentialId) : undefined;
  const price = log?.admission?.price;
  const costPrice = log?.admission?.costPrice;
  const protocol = log?.admission?.protocol;
  const routing = log?.admission?.routing;
  const metered = meteredUsageText(log?.meteredUsage);
  const safetyBlocked = log?.errorCode === 'safety_policy_violation';

  return <Modal title="调用详情" subtitle={`请求编号 ${requestId}`} icon="activity" onClose={onClose} size="xl" footer={<>
    <span className="foot-note">结论在前，分组在后；未知值不写成 0。</span>
    <div className="foot-actions">
      {canTraces && <button type="button" className="btn" onClick={() => onOpenTraces(requestId)}>查看访问链路</button>}
      {log?.billableState === 'pending_review' && canReconcile && <button type="button" className="btn btn-primary" onClick={() => onReconcile(log)}>核对并结算</button>}
      <button type="button" className="btn" onClick={onClose}>关闭</button>
    </div>
  </>}>
    {state.loading && <p className="secondary">正在读取调用详情…</p>}
    {state.error && <div className="notice is-danger" role="alert">{state.error}<button type="button" className="link-btn" onClick={onClose}>关闭</button></div>}
    {log && <div className="stack">
      <dl className="detail-lead">
        <div><dt>请求结果</dt><dd>{safetyBlocked ? <Pill tone="bad">被安全策略拦截</Pill> : <OutcomePill outcome={log.outcome} />}</dd></div>
        <div><dt>计费状态</dt><dd><BillablePill state={log.billableState} /></dd></div>
        <div><dt>实际费用</dt><dd className="mono">{log.billableState === 'pending_review' ? '待核对' : money(log.actualAmount)}</dd></div>
        <div><dt>完成时间</dt><dd className="mono">{dateTime(log.completedAt)}</dd></div>
      </dl>

      {log.safety && <div className={`notice ${log.safety.action === 'block' ? 'is-danger' : 'is-warn'}`}>
        安全围栏（策略 v{log.safety.policyVersion}）：{log.safety.action === 'block' ? '已拦截外发且未扣费' : '命中仅记录'} ·
        规则 {log.safety.matches.map(m => `${m.category}[${m.ruleId}]`).join('、') || '无'}
      </div>}

      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">身份与路由</div>
          <dl className="detail-list">
            <div><dt>主体</dt><dd>{subject} · {labelSubject(log.subjectType)} · {labelPurpose(log.purpose)}</dd></div>
            <div><dt>调用时组织</dt><dd>{orgId ? organizationPath(data.organizations, orgId) : '未归属'}</dd></div>
            {project && <div><dt>关联项目</dt><dd>{project}</dd></div>}
            <div><dt>密钥 / 身份</dt><dd className="mono">{key ? `${key.name} (${key.masked})` : log.credentialId || '在线会话'}</dd></div>
            <div><dt>模型</dt><dd>{modelName} <span className="mono">({log.modelId})</span></dd></div>
            <div><dt>服务 / 池</dt><dd>{service ?? '未记录'} / {pool ?? '未记录'}</dd></div>
            {protocol && <div><dt>协议适配</dt><dd>{PROTOCOL_LABELS[protocol.requested] ?? protocol.requested} → {PROTOCOL_LABELS[protocol.upstream] ?? protocol.upstream}（{protocol.mode === 'native' ? '原生透传' : 'Chat 适配'}）</dd></div>}
            {canModels && log.admission?.route?.upstreamModel && <div><dt>上游模型</dt><dd className="mono">{log.admission.route.upstreamModel}</dd></div>}
            {canModels && log.admission?.route?.audit?.configVersion !== undefined && <div><dt>服务配置版本</dt><dd className="mono">v{log.admission.route.audit.configVersion}</dd></div>}
            <div><dt>上游转发</dt><dd>{log.forwarded === true ? '已开始转发' : log.forwarded === false ? '未转发' : '未知'}</dd></div>
            {routing && <div><dt>路由策略</dt><dd>{ROUTING_STRATEGIES[routing.strategy] ?? routing.strategy} · {routing.candidateCount} 个候选服务</dd></div>}
            <div><dt>错误码</dt><dd>{log.errorCode ? `${describeCallError(log.errorCode).label} (${log.errorCode})` : '无'}{log.reasonCode ? ` · ${log.reasonCode}` : ''}</dd></div>
          </dl>
        </section>

        <section className="detail-group">
          <div className="detail-head">用量与计价</div>
          <dl className="detail-list">
            <div><dt>用量完整性</dt><dd>{log.usageFinal ? '已完整返回' : '上游未返回完整用量'}</dd></div>
            <div><dt>计费用量</dt><dd className="mono">{metered ?? (log.usageFinal ? `输入 ${integer(log.inputTokens)} · 输出 ${integer(log.outputTokens)} · 缓存输入 ${integer(log.cachedInputTokens)}` : '未知 / 不完整')}</dd></div>
            <div><dt>实际费用</dt><dd className="mono">{log.billableState === 'pending_review' ? '待核对' : money(log.actualAmount)}</dd></div>
            <div><dt>预占金额</dt><dd className="mono">{money(log.admission?.reservedAmount)}</dd></div>
            {price && !price.meter && <div><dt>生效单价（元/百万）</dt><dd className="mono">输入 {price.inputPrice} / 输出 {price.outputPrice} / 缓存 {price.cachedInputPrice}</dd></div>}
            {price?.meter && <div><dt>计量单价</dt><dd className="mono">{price.meter.price} 元 / {METER_UNITS[price.meter.unit] ?? price.meter.unit}</dd></div>}
            {canCost && price?.billing && <>
              <div><dt>计费倍率</dt><dd className="mono">×{price.billing.multiplier}{price.billing.timeMultiplier !== undefined ? ` · 时段 ×${price.billing.timeMultiplier}` : ''}</dd></div>
              <div><dt>计费基准价</dt><dd className="mono">输入 {price.billing.base.inputPrice} / 输出 {price.billing.base.outputPrice} / 缓存 {price.billing.base.cachedInputPrice}</dd></div>
            </>}
            {canCost && costPrice && <div><dt>成本单价</dt><dd className="mono">{costPrice.meter ? `${costPrice.meter.price} 元 / ${METER_UNITS[costPrice.meter.unit] ?? costPrice.meter.unit}` : `输入 ${costPrice.inputPrice} / 输出 ${costPrice.outputPrice} / 缓存 ${costPrice.cachedInputPrice}`}</dd></div>}
            {price?.pricingWindow && <div><dt>计费时段</dt><dd>{pricingWindowLabel(price.pricingWindow)}</dd></div>}
            {price?.pricingWindow?.calendarVersion && <div><dt>计费日历版本</dt><dd className="mono">{price.pricingWindow.calendarVersion}</dd></div>}
            {canCost && costPrice?.pricingWindow && <div><dt>上游成本时段</dt><dd>{pricingWindowLabel(costPrice.pricingWindow)}</dd></div>}
            <div><dt>价格版本</dt><dd className="mono">{price?.version ?? '未记录'}</dd></div>
            <div><dt>计量方式</dt><dd>{meterKind(log.admission?.kind)}</dd></div>
          </dl>
        </section>

        <section className="detail-group">
          <div className="detail-head">时序与追踪</div>
          <dl className="detail-list">
            <div><dt>请求编号</dt><dd className="mono">{log.requestId}</dd></div>
            <div><dt>预占 ID</dt><dd className="mono">{log.reservationId ?? '未创建预占'}</dd></div>
            <div><dt>上游请求号</dt><dd className="mono">{log.upstreamRequestId ?? '未采集'}</dd></div>
            <div><dt>开始 / 完成</dt><dd className="mono">{dateTime(log.startedAt)} → {dateTime(log.completedAt)}</dd></div>
            <div><dt>延迟</dt><dd className="mono">{log.latencyMs === null || log.latencyMs === undefined ? '未采集' : `${log.latencyMs} ms`}{log.ttftMs ? ` · 首字 ${log.ttftMs} ms` : ''}</dd></div>
            <div><dt>重试来源</dt><dd>{log.retryOfRequestId ? <button type="button" className="link-btn mono" onClick={() => onSelectRequest(log.retryOfRequestId!)}>查看原调用 {log.retryOfRequestId}</button> : '无'}</dd></div>
          </dl>
        </section>
      </div>

      {canModels && routing && <details className="disclosure">
        <summary>本次选路依据（{ROUTING_STRATEGIES[routing.strategy] ?? routing.strategy} · {routing.candidateCount} 个候选）</summary>
        <RoutingDecisionView decision={routing} data={data} />
      </details>}

      {state.retries.length > 0 && <details className="disclosure" open>
        <summary>关联重试调用（{state.retries.length} 次）</summary>
        <div className="table-scroll"><table>
          <thead><tr><th>请求编号</th><th>结果</th><th>计费状态</th><th className="num">实际费用</th><th>完成时间</th></tr></thead>
          <tbody>{state.retries.map(r => <tr key={r.requestId}>
            <td><button type="button" className="link-btn mono" onClick={() => onSelectRequest(r.requestId)}>{r.requestId}</button></td>
            <td><OutcomePill outcome={r.outcome} /></td>
            <td><BillablePill state={r.billableState} /></td>
            <td className="num mono">{r.billableState === 'pending_review' ? '待核对' : money(r.actualAmount)}</td>
            <td className="mono">{dateTime(r.completedAt)}</td>
          </tr>)}</tbody>
        </table></div>
      </details>}
    </div>}
  </Modal>;
}

const METER_KIND: Record<string, string> = {
  chat: '对话', embedding: '向量', embeddings: '向量', rerank: '重排', image: '图片', speech: '语音',
  tts: '语音', asr: '识别', video: '视频', recognition: '识别', combined: '组合', audio: '语音', configured: '按配置计价',
};
function meterKind(kind: string | null | undefined) { return kind ? METER_KIND[kind] ?? kind : '未记录'; }

export function ReviewPage({ data, page, space, onNavigate, onToast, onRefresh }: {
  data: PlatformSnapshot; page: string; space: Space; onNavigate: (page: string) => void; onToast: (message: string) => void; onRefresh?: () => Promise<boolean>;
}) {
  return <CallsPage data={data} space={space} page={page} onNavigate={onNavigate} onToast={onToast} onRefresh={onRefresh} initialBillable="pending_review" />;
}
