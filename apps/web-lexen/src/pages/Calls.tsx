import { useEffect, useMemo, useState } from 'react';
import { hasPermission, METER_UNITS, type Member, type PlatformSnapshot } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, BillablePill, Modal, OutcomePill, PageHead, StatStrip } from '../ui';
import { DateField } from '../date-field';
import { EditorDialog, type FormValues } from '../editor';
import { Select } from '../select';
import { useCommands } from '../commands';
import { callRelations, queryCalls, type CallLog, type CallPage } from '../api';
import { compactNumber, dateTime, integer, labelPurpose, labelSubject, money, timeAgoWindow, todayStamp } from '../format';
import { areaOf, pageBadges, type Space } from '../nav';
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
  billable: string;
  projectId: string;
  organizationId: string;
  serviceId: string;
  poolId: string;
}

const RESULT_OPTIONS: [string, string][] = [
  ['', '全部结果'], ['completed', '完成'], ['upstream_error', '上游失败'],
  ['timeout', '超时'], ['partial', '用量不完整'], ['client_cancelled', '已取消'], ['rejected', '已拒绝'],
];

const toIso = (value: string) => value ? new Date(value.replace(' ', 'T')).toISOString() : undefined;

export function CallsPage({ data, space, page, onNavigate, onToast, onRefresh, initialBillable }: {
  data: PlatformSnapshot; space: Space; page: string;
  onNavigate: (page: string) => void; onToast: (message: string) => void; onRefresh?: () => Promise<boolean>; initialBillable?: string;
}) {
  const isReview = page === 'reviews';
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const canReconcile = hasPermission(data.actor as Member, 'finance.write');
  const { run, dialog, previewing } = useCommands({
    data,
    refresh: async () => {
      setRefreshTick(tick => tick + 1);
      return onRefresh ? onRefresh() : true;
    },
    notify: onToast,
  });

  const emptyFilters: Filters = {
    preset: isReview ? 'all' : '7', from: '', to: '', requestId: '', modelId: '', purpose: '', result: '',
    billable: initialBillable ?? '', projectId: '', organizationId: '', serviceId: '', poolId: '',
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

  const query = useMemo(() => {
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
      ...(applied.billable ? { billableState: applied.billable as CallLog['billableState'] } : {}),
      ...(applied.projectId ? { projectId: applied.projectId } : {}),
      ...(applied.organizationId ? { organizationId: applied.organizationId } : {}),
      ...(applied.serviceId ? { serviceId: applied.serviceId } : {}),
      ...(applied.poolId ? { poolId: applied.poolId } : {}),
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

  const activeCount = [
    filters.preset !== emptyFilters.preset,
    filters.requestId.trim(), filters.modelId, filters.purpose, filters.result,
    !isReview && filters.billable,
    filters.projectId, filters.organizationId, filters.serviceId, filters.poolId,
  ].filter(Boolean).length;
  const advancedCount = [filters.projectId, filters.organizationId, filters.serviceId, filters.poolId].filter(Boolean).length;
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

  const content = <div className="calls">
    <PageHead
      icon={isReview ? 'checklist' : 'list'}
      title={isReview ? '费用核对' : '调用记录'}
      sub={isReview
        ? '上游未返回完整用量时保留预占，需要人工核对实际用量后结算或释放预占。'
        : '每次已结束调用的结果、用量与计费依据。默认不保存、不展示正文。'}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className="btn" disabled={busy} onClick={() => { setRefreshTick(tick => tick + 1); onToast('已按当前条件重新读取调用记录'); }}>
        <Icon name="refresh" size={15} />{busy ? '读取中…' : '刷新记录'}
      </button>}
    />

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

        {space === 'operations' && <details className="disclosure" style={{ margin: '0 20px' }} open={advancedCount > 0}>
          <summary>更多筛选{advancedCount ? ` · 已选 ${advancedCount} 项` : ''}</summary>
          <div className="filters" style={{ padding: 0 }}>
            <label className="field span-4"><span className="label">项目</span>
              <Select value={filters.projectId} onChange={value => setFilters(c => ({ ...c, projectId: value }))} options={[
                { value: '', label: '全部项目' },
                ...data.projects.map(project => ({ value: project.id, label: project.name })),
              ]} />
            </label>
            <label className="field span-4"><span className="label">组织</span>
              <Select value={filters.organizationId} onChange={value => setFilters(c => ({ ...c, organizationId: value }))} options={[
                { value: '', label: '全部组织' },
                ...data.organizations.map(org => ({ value: org.id, label: org.name })),
              ]} />
            </label>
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
          </div>
        </details>}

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
      { label: '已结束请求', value: summary ? integer(summary.ended) : '—', note: '按当前筛选统计' },
      { label: '确认费用', value: summary ? money(summary.confirmedAmount) : '—', note: '只含已结算金额' },
      { label: '待核对', value: summary ? integer(summary.pendingReview) : '—', note: '确认后计入费用', tone: summary?.pendingReview ? 'alert' : undefined },
      { label: '用量未知', value: summary ? integer(summary.unknownUsage) : '—', note: '上游未返回完整用量', tone: summary?.unknownUsage ? 'alert' : undefined },
    ]} />

    <div className="calls-note">
      {result ? <>读取于 {dateTime(result.collectedAt)} · 已知用量 {integer(summary?.knownUsage)} 条 · 输入 {compactNumber(summary?.inputTokens)} / 输出 {compactNumber(summary?.outputTokens)} Token</> : '正在读取…'}
    </div>

    <div className="table-card">
      <div className="table-scroll">
        <table>
          <thead><tr>
            <th scope="col">请求 / 模型</th>
            <th scope="col">主体 / 用途</th>
            <th scope="col">结果</th>
            <th scope="col" className="num">输入 / 输出 / 缓存</th>
            <th scope="col" className="num">实际费用</th>
            <th scope="col">计费状态</th>
            <th scope="col">完成时间</th>
            {isReview && <th scope="col" className="col-actions">操作</th>}
          </tr></thead>
          <tbody>
            {result?.items.map(log => <tr key={log.requestId} className="is-clickable" tabIndex={0}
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
              <td><OutcomePill outcome={log.outcome} />{log.errorCode && <div className="cell-sub">{log.errorCode}</div>}</td>
              <td className="num mono">{log.usageFinal ? `${integer(log.inputTokens)} / ${integer(log.outputTokens)} / ${integer(log.cachedInputTokens)}` : '未知 / 不完整'}</td>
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
            </tr>)}
            {result && !result.items.length && <tr><td className="empty" colSpan={isReview ? 8 : 7}>
              <strong>{activeCount ? '当前筛选没有匹配的调用' : isReview ? '当前没有待核对的调用' : '还没有调用记录'}</strong>
              {activeCount ? '放宽时间范围或清除筛选后再查看。' : isReview ? '所有已结束调用均已核对结算。' : '在线使用或接入密钥后，已结束的调用会出现在这里。'}
              {activeCount > 0 && <div className="empty-actions-row"><button type="button" className="btn btn-sm" onClick={clearAll}>清除筛选</button></div>}
            </td></tr>}
            {!result && busy && <tr><td className="empty" colSpan={isReview ? 8 : 7}>正在读取调用记录…</td></tr>}
          </tbody>
        </table>
      </div>
    </div>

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

    {detailId && <CallDetail requestId={detailId} data={data} canReconcile={canReconcile} onReconcile={log => { setDetailId(null); startReconcile(log); }} onClose={() => setDetailId(null)} />}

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

function CallDetail({ requestId, data, canReconcile, onReconcile, onClose }: {
  requestId: string; data: PlatformSnapshot; canReconcile: boolean; onReconcile: (log: CallLog) => void; onClose: () => void;
}) {
  const [state, setState] = useState<{ loading: boolean; log: CallLog | null; retries: CallLog[]; error: string }>({ loading: true, log: null, retries: [], error: '' });
  useEffect(() => {
    let current = true;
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
  const service = log?.admission?.route?.serviceId ? data.services.find(item => item.id === log.admission?.route?.serviceId)?.name : undefined;
  const pool = log?.admission?.route?.poolId ? data.pools.find(item => item.id === log.admission?.route?.poolId)?.name : undefined;

  return <Modal title="调用详情" subtitle={`请求编号 ${requestId}`} icon="activity" onClose={onClose} wide footer={<>
    <span className="foot-note">结论在前，分组在后；未知值不写成 0。</span>
    <div className="foot-actions">
      {log?.billableState === 'pending_review' && canReconcile && <button type="button" className="btn btn-primary" onClick={() => onReconcile(log)}>核对并结算</button>}
      <button type="button" className="btn" onClick={onClose}>关闭</button>
    </div>
  </>}>
    {state.loading && <p className="secondary">正在读取调用详情…</p>}
    {state.error && <div className="notice is-danger" role="alert">{state.error}<button type="button" className="link-btn" onClick={onClose}>关闭</button></div>}
    {log && <>
      <dl className="detail-lead">
        <div><dt>请求结果</dt><dd><OutcomePill outcome={log.outcome} /></dd></div>
        <div><dt>计费状态</dt><dd><BillablePill state={log.billableState} /></dd></div>
        <div><dt>实际费用</dt><dd className="mono">{log.billableState === 'pending_review' ? '待核对' : money(log.actualAmount)}</dd></div>
        <div><dt>完成时间</dt><dd className="mono">{dateTime(log.completedAt)}</dd></div>
      </dl>
      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">身份与路由</div>
          <dl className="detail-list">
            <div><dt>主体</dt><dd>{subject} · {labelSubject(log.subjectType)} · {labelPurpose(log.purpose)}</dd></div>
            <div><dt>模型</dt><dd>{modelName} <span className="mono">({log.modelId})</span></dd></div>
            <div><dt>服务 / 池</dt><dd>{service ?? '未记录'} / {pool ?? '未记录'}</dd></div>
            <div><dt>请求编号</dt><dd className="mono">{log.requestId}</dd></div>
            <div><dt>上游请求号</dt><dd className="mono">{log.upstreamRequestId ?? '未采集'}</dd></div>
            <div><dt>错误码</dt><dd>{log.errorCode ?? '无'}{log.reasonCode ? ` · ${log.reasonCode}` : ''}</dd></div>
          </dl>
        </section>
        <section className="detail-group">
          <div className="detail-head">用量与计价</div>
          <dl className="detail-list">
            <div><dt>用量完整性</dt><dd>{log.usageFinal ? '已完整返回' : '上游未返回完整用量'}</dd></div>
            <div><dt>Token</dt><dd className="mono">{log.usageFinal ? `输入 ${integer(log.inputTokens)} · 输出 ${integer(log.outputTokens)} · 缓存输入 ${integer(log.cachedInputTokens)}` : '未知 / 不完整'}</dd></div>
            <div><dt>实际费用</dt><dd className="mono">{log.billableState === 'pending_review' ? '待核对' : money(log.actualAmount)}</dd></div>
            <div><dt>预占金额</dt><dd className="mono">{money(log.admission?.reservedAmount)}</dd></div>
            {log.admission?.price?.pricingWindow && <div><dt>计费时段</dt><dd>{pricingWindowLabel(log.admission.price.pricingWindow)}</dd></div>}
            {log.admission?.price?.pricingWindow?.calendarVersion && <div><dt>计费日历版本</dt><dd className="mono">{log.admission.price.pricingWindow.calendarVersion}</dd></div>}
            {hasPermission(data.actor as Member, 'costs.read') && log.admission?.costPrice?.pricingWindow && (
              <div><dt>上游成本时段</dt><dd>{pricingWindowLabel(log.admission.costPrice.pricingWindow)}</dd></div>
            )}
            {hasPermission(data.actor as Member, 'costs.read') && log.admission?.price?.billing?.timeMultiplier !== undefined && (
              <div><dt>时段计费倍率</dt><dd className="mono">×{log.admission.price.billing.timeMultiplier}</dd></div>
            )}
            <div><dt>价格版本</dt><dd className="mono">{log.admission?.price?.version ?? '未记录'}</dd></div>
            <div><dt>计量方式</dt><dd>{meterKind(log.admission?.kind)}{log.meteredUsage ? ` · ${log.meteredUsage.unit ?? ''} ${log.meteredUsage.quantity ?? ''}` : ''}</dd></div>
          </dl>
        </section>
        <section className="detail-group">
          <div className="detail-head">时序与追踪</div>
          <dl className="detail-list">
            <div><dt>开始</dt><dd className="mono">{dateTime(log.startedAt)}</dd></div>
            <div><dt>完成</dt><dd className="mono">{dateTime(log.completedAt)}</dd></div>
            <div><dt>延迟</dt><dd className="mono">{log.latencyMs === null || log.latencyMs === undefined ? '未采集' : `${log.latencyMs} ms`}{log.ttftMs ? ` · 首字 ${log.ttftMs} ms` : ''}</dd></div>
            <div><dt>重试关系</dt><dd>{log.retryOfRequestId ? `重试自 ${log.retryOfRequestId}` : state.retries.length ? `本请求有 ${state.retries.length} 次重试` : '无'}</dd></div>
            <div><dt>安全事件</dt><dd>{log.safety ? `${log.safety.action === 'block' ? '已拦截' : '仅记录'} · ${[...new Set(log.safety.matches.map(match => match.category))].join('、') || '无命中类别'}` : '无'}</dd></div>
          </dl>
        </section>
      </div>
    </>}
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
