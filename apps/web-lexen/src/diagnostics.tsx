import { useCallback, useEffect, useState } from 'react';
import {
  describeCallError, hasPermission, ROUTING_STRATEGIES,
  type CallErrorBreakdown, type CallErrorBucket, type CapacitySnapshot, type GatewayRequestTrace,
  type GatewayStage, type GatewayTracePage, type Member, type ModelService, type MonitorSnapshot,
  type PlatformSnapshot, type RoutingDecision, type VerificationRun,
} from '@ai-gateway/contracts';
import {
  executeCommand, loadCapacity, loadMonitoring, queryCallErrors, queryTraces, runServiceAcceptance,
} from './api';
import { dateTime, integer, labelOutcome, outcomeTone } from './format';
import { EditorDialog } from './editor';
import { Select } from './select';
import { EmptyState, Modal, Pill, ShareBar, StatStrip } from './ui';

/* ---------- 1. 选路依据（RoutingDecisionView，供 Pools 与 Calls 共用） ---------- */
const ROUTING_REASON_LABELS: Record<string, string> = {
  selected: '已选中',
  candidate: '候选待命',
  service_disabled: '服务已停用',
  service_unverified: '服务未验证通过',
  provider_disabled: '供应商已停用',
  entry_closed: '来源未开放',
  price_unconfigured: '价格未完整配置',
  cooldown: '故障隔离冷却中',
  rate_limited: '容量达到上限',
  capacity_blocked: '容量受限',
  lower_priority: '优先级靠后',
  unhealthy: '近期健康异常',
};

export function translateRoutingReason(reason: string): string {
  if (!reason) return '—';
  return ROUTING_REASON_LABELS[reason] ?? (/[\u4e00-\u9fff]/.test(reason) ? reason : reason);
}

export function RoutingDecisionView({ decision, data }: { decision: RoutingDecision; data: PlatformSnapshot }) {
  const serviceName = (id: string) => data.services.find(s => s.id === id)?.name ?? id;
  const candidates = decision.candidates ?? [];
  const statusMap: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
    selected: { label: '已选中', tone: 'ok' },
    eligible: { label: '候选可用', tone: 'neutral' },
    not_selected: { label: '备选未中', tone: 'neutral' },
    cooldown: { label: '隔离冷却中', tone: 'warn' },
    capacity: { label: '容量受限', tone: 'warn' },
    quota_insufficient: { label: '额度不足', tone: 'bad' },
    excluded: { label: '已排除', tone: 'warn' },
  };
  return <div className="stack">
    <div className="detail-lead">
      <div><span>路由策略</span><b>{ROUTING_STRATEGIES[decision.strategy] ?? decision.strategy}</b></div>
      <div><span>候选来源</span><b className="mono">{decision.candidateCount ?? candidates.length} 个</b></div>
      <div><span>策略版本</span><b className="mono">{decision.policyVersion ? `v${decision.policyVersion}` : '—'}</b></div>
      <div><span>采样时间</span><b className="mono">{decision.sampledAt ? dateTime(decision.sampledAt) : '—'}</b></div>
    </div>
    <div className="table-scroll"><table>
      <thead><tr>
        <th>候选来源 / 配置版本</th>
        <th>结果与原因</th>
        <th>排序 / 分数 / 同分序值</th>
        <th>权重 / 优先级</th>
        <th>容量快照</th>
        <th>健康样本</th>
      </tr></thead>
      <tbody>{candidates.map(c => {
        const meta = statusMap[c.status] ?? { label: c.status, tone: 'neutral' as const };
        const scopeText = (c.scopes ?? []).map(sc => {
          const parts = [
            sc.rpm !== undefined ? `RPM ${sc.requests}/${sc.rpm}` : '',
            sc.tpm !== undefined ? `TPM ${sc.tokens}/${sc.tpm}` : '',
            sc.concurrency !== undefined ? `并发 ${sc.active}/${sc.concurrency}` : '',
          ].filter(Boolean);
          return `${sc.id}: ${parts.join(' · ') || '未设上限'}`;
        });
        return <tr key={c.id || c.serviceId} className={c.status === 'selected' ? 'is-row-selected' : undefined}>
          <td>
            <div className="cell-main">{c.serviceName || serviceName(c.serviceId)}</div>
            <div className="cell-sub mono">{c.configVersion !== null ? `v${c.configVersion}` : '—'}</div>
          </td>
          <td>
            <Pill tone={meta.tone}>{meta.label}</Pill>
            {c.reason && <div className="cell-sub">{translateRoutingReason(c.reason)}</div>}
            {c.cooldownUntil && <div className="cell-sub mono">冷却至 {dateTime(c.cooldownUntil)}</div>}
          </td>
          <td className="mono">
            {c.rank !== null ? `#${c.rank}` : '—'}
            {c.score !== null ? ` · ${c.score.toFixed(3)}` : ''}
            {c.tie !== null ? <div className="cell-sub">同分序值 {c.tie.toFixed(4)}</div> : null}
          </td>
          <td className="mono">权重 {c.weight} / P{c.priority}</td>
          <td className="mono">
            {scopeText.length ? scopeText.map((t, i) => <div key={i} className="cell-sub">{t}</div>) : '—'}
            {c.blockedScopes?.length ? <div className="cell-sub" style={{ color: 'var(--bad-ink)' }}>阻塞：{c.blockedScopes.join('、')}</div> : null}
          </td>
          <td className="mono">
            {c.latencySamples ? `${c.latencyMs !== null ? `${Math.round(c.latencyMs)} ms` : '—'}（${c.latencySamples} 样本）` : '无样本'}
          </td>
        </tr>;
      })}</tbody>
    </table></div>
  </div>;
}

/* ---------- 2. 网关访问链路（RequestTracesPanel & Modal） ---------- */
const STAGE_LABELS: Record<GatewayStage, string> = {
  accepted: '接收请求',
  authenticated: '身份验证',
  admitted: '准入通过',
  dispatched: '转发上游',
  upstream_response: '上游响应',
  first_output: '首字输出',
  generation_finished: '生成结束',
  settled: '费用结算',
  completed: '请求完成',
  interrupted: '中断结束',
};

export function RequestTracesPanel({ data, initialRequestId, initialServiceId, initialPoolId, active = true }: {
  data: PlatformSnapshot; initialRequestId?: string; initialServiceId?: string; initialPoolId?: string; active?: boolean;
}) {
  const [requestId, setRequestId] = useState(initialRequestId ?? '');
  const [traceId, setTraceId] = useState('');
  const [state, setState] = useState<'' | 'active' | 'ended' | 'failed'>('');
  const [subjectId, setSubjectId] = useState('');
  const [paused, setPaused] = useState(false);
  const [page, setPage] = useState<GatewayTracePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<GatewayRequestTrace | null>(null);

  useEffect(() => { if (initialRequestId !== undefined) setRequestId(initialRequestId); }, [initialRequestId]);

  const load = useCallback(async (cursor?: GatewayTracePage['nextCursor']) => {
    setLoading(true);
    setError('');
    try {
      const result = await queryTraces({
        requestId: requestId.trim() || undefined,
        traceId: traceId.trim() || undefined,
        state: state || undefined,
        subjectId: subjectId || undefined,
        serviceId: initialServiceId || undefined,
        poolId: initialPoolId || undefined,
        cursor: cursor ?? undefined,
        limit: 30,
      });
      setPage(prev => cursor && prev ? { ...result, items: [...prev.items, ...result.items] } : result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '访问链路读取失败');
    } finally {
      setLoading(false);
    }
  }, [requestId, traceId, state, subjectId, initialServiceId, initialPoolId]);

  useEffect(() => {
    if (!active) return;
    void load();
    if (paused) return;
    const timer = window.setInterval(() => { void load(); }, 5000);
    return () => window.clearInterval(timer);
  }, [active, paused, load]);

  const subjectName = (trace: GatewayRequestTrace) => {
    if (!trace.identity) return '未识别';
    return data.members.find(m => m.id === trace.identity!.subjectId)?.name
      ?? data.applications.find(a => a.id === trace.identity!.subjectId)?.name
      ?? trace.identity.subjectId;
  };

  return <div className="stack">
    <form className="filter-bar" onSubmit={e => { e.preventDefault(); void load(); }}>
      <div className="filter-grid">
        <div className="field"><span className="label">请求编号</span>
          <input className="input mono" value={requestId} onChange={e => setRequestId(e.target.value)} placeholder="requestId" />
        </div>
        <div className="field"><span className="label">Trace ID</span>
          <input className="input mono" value={traceId} onChange={e => setTraceId(e.target.value)} placeholder="traceId" />
        </div>
        <div className="field"><span className="label">状态</span>
          <Select value={state} onChange={v => setState(v as typeof state)} options={[
            { value: '', label: '全部状态' },
            { value: 'active', label: '进行中' },
            { value: 'ended', label: '已结束' },
            { value: 'failed', label: '异常' },
          ]} />
        </div>
        <div className="field"><span className="label">主体</span>
          <Select value={subjectId} onChange={setSubjectId} options={[
            { value: '', label: '全部主体' },
            ...data.members.map(m => ({ value: m.id, label: `${m.name}（${m.directoryId}）` })),
            ...data.applications.map(a => ({ value: a.id, label: `应用 · ${a.name}` })),
          ]} />
        </div>
      </div>
      <div className="filter-actions">
        <span className="secondary">{page ? `采样时间 ${dateTime(page.collectedAt)} · 共 ${page.items.length} 条` : '每 5 秒自动刷新'}</span>
        <div className="inline-actions">
          <button type="button" className="btn btn-sm" onClick={() => setPaused(p => !p)}>{paused ? '恢复刷新' : '暂停刷新'}</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>{loading ? '查询中…' : '查询链路'}</button>
        </div>
      </div>
    </form>
    {error && <div className="notice is-danger" role="alert">{error}</div>}
    <div className="table-scroll"><table>
      <thead><tr><th>请求 / 阶段</th><th>主体 / 模型</th><th>路由目标</th><th>状态 / 错误</th><th>更新时间</th><th className="col-actions">详情</th></tr></thead>
      <tbody>{page?.items.length ? page.items.map(item => {
        const lastStage = item.stages[item.stages.length - 1]?.stage;
        const tone = item.errorCode || (item.status && item.status >= 400) ? 'bad' : item.completedAt ? 'ok' : 'info';
        return <tr key={item.attemptId}>
          <td>
            <div className="cell-main mono">{item.requestId}</div>
            <div className="cell-sub">{item.method} {item.path}{lastStage ? ` · ${STAGE_LABELS[lastStage] ?? lastStage}` : ''}</div>
          </td>
          <td><div>{subjectName(item)}</div><div className="cell-sub mono">{item.modelId ?? '—'}</div></td>
          <td><div>{item.route?.audit?.serviceName ?? item.route?.serviceId ?? '—'}</div><div className="cell-sub">{item.route?.audit?.poolName ?? item.route?.poolId ?? '—'}</div></td>
          <td>
            <Pill tone={tone}>{item.status ?? (item.completedAt ? '结束' : '进行中')}</Pill>
            {item.errorCode && <div className="cell-sub mono">{item.errorCode}</div>}
          </td>
          <td className="mono">{dateTime(item.updatedAt)}</td>
          <td className="col-actions"><button type="button" className="link-btn" onClick={() => setSelected(item)}>查看阶段</button></td>
        </tr>;
      }) : <tr><td colSpan={6}><EmptyState title={loading ? '正在读取访问链路…' : '暂无匹配的网关访问记录'} /></td></tr>}</tbody>
    </table></div>
    {page?.nextCursor && <div className="inline-actions">
      <button type="button" className="btn btn-sm" disabled={loading} onClick={() => void load(page.nextCursor)}>加载更多</button>
    </div>}
    {selected && <Modal title="网关访问详情" subtitle={`请求 ${selected.requestId}`} icon="activity" wide onClose={() => setSelected(null)}>
      <div className="stack">
        <div className="detail-lead">
          <div><span>HTTP 状态</span><b className="mono">{selected.status ?? '进行中'}</b></div>
          <div><span>当前阶段</span><b>{STAGE_LABELS[selected.stages[selected.stages.length - 1]?.stage] ?? '—'}</b></div>
          <div><span>同键重放</span><b>{selected.replayed ? '是' : '否'}</b></div>
          <div><span>错误码</span><b className="mono">{selected.errorCode ?? '无'}</b></div>
        </div>
        <section className="detail-group">
          <div className="detail-head">路由与追踪标识</div>
          <dl className="detail-list">
            <div><dt>主体</dt><dd>{subjectName(selected)}</dd></div>
            <div><dt>接口路径</dt><dd className="mono">{selected.method} {selected.path}</dd></div>
            <div><dt>服务 / 配置版本</dt><dd>{selected.route?.audit?.serviceName ?? selected.route?.serviceId ?? '—'}{selected.route?.audit?.configVersion ? ` · v${selected.route.audit.configVersion}` : ''}</dd></div>
            <div><dt>模型池 / 上游模型</dt><dd>{selected.route?.audit?.poolName ?? selected.route?.poolId ?? '—'} / <span className="mono">{selected.route?.upstreamModel ?? '—'}</span></dd></div>
            <div><dt>Trace ID</dt><dd className="mono">{selected.traceId}</dd></div>
            <div><dt>Attempt / Span</dt><dd className="mono">{selected.attemptId} / {selected.spanId}{selected.parentSpanId ? ` ← ${selected.parentSpanId}` : ''}</dd></div>
            <div><dt>上游请求 ID</dt><dd className="mono">{selected.upstreamRequestId ?? '未返回'}</dd></div>
          </dl>
        </section>
        <section className="detail-group">
          <div className="detail-head">阶段时间轴（共 {selected.stages.length} 步）</div>
          <div className="table-scroll"><table>
            <thead><tr><th>阶段</th><th>时间</th><th className="num">距上一步</th><th className="num">累计耗时</th></tr></thead>
            <tbody>{selected.stages.map((st, idx) => {
              const startMs = Date.parse(selected.stages[0]?.at ?? st.at);
              const prevMs = idx > 0 ? Date.parse(selected.stages[idx - 1].at) : startMs;
              const curMs = Date.parse(st.at);
              return <tr key={`${st.stage}-${idx}`}>
                <td><b>{STAGE_LABELS[st.stage] ?? st.stage}</b> <span className="muted mono">{st.stage}</span></td>
                <td className="mono">{dateTime(st.at)}</td>
                <td className="num mono">{idx === 0 ? '—' : `+${Math.max(0, curMs - prevMs)} ms`}</td>
                <td className="num mono">{Math.max(0, curMs - startMs)} ms</td>
              </tr>;
            })}</tbody>
          </table></div>
        </section>
      </div>
    </Modal>}
  </div>;
}

export function RequestTracesModal({ data, requestId, serviceId, poolId, onClose }: {
  data: PlatformSnapshot; requestId?: string; serviceId?: string; poolId?: string; onClose: () => void;
}) {
  return <Modal title="网关访问链路" subtitle={requestId ? `按请求 ${requestId} 筛选` : '实时查看网关各阶段状态'} icon="activity" size="xl" onClose={onClose}>
    <RequestTracesPanel data={data} initialRequestId={requestId} initialServiceId={serviceId} initialPoolId={poolId} active />
  </Modal>;
}

/* ---------- 3. 异常原因分布（CallErrorBreakdownPanel） ---------- */
export function CallErrorBreakdownPanel({ data, from, to, onDrillDown }: {
  data: PlatformSnapshot; from?: string; to?: string; onDrillDown?: (filter: Record<string, string>) => void;
}) {
  const [report, setReport] = useState<CallErrorBreakdown | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    queryCallErrors({ from, to, limit: 30 })
      .then(v => { if (alive) { setReport(v); setError(''); } })
      .catch(e => { if (alive) setError(e instanceof Error ? e.message : '异常原因分布读取失败'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [from, to]);

  const serviceName = (id: string | null) => id ? (data.services.find(s => s.id === id)?.name ?? id) : '未进入路由（未记录服务）';
  const modelName = (id: string) => data.definitions.find(d => d.modelId === id || d.id === id)?.name ?? id;

  function bucketFilter(bucket: CallErrorBucket): Record<string, string> {
    const f: Record<string, string> = { modelId: bucket.modelId, outcome: bucket.outcome };
    if (from) f.from = from;
    if (to) f.to = to;
    if (bucket.serviceId) f.serviceId = bucket.serviceId;
    else f.serviceMissing = 'true';
    if (bucket.errorCode) f.errorCode = bucket.errorCode;
    else f.errorCodeMissing = 'true';
    return f;
  }

  if (error) return <div className="notice is-danger" role="alert">{error}</div>;
  if (!report && loading) return <p className="secondary">正在统计异常原因分布…</p>;
  if (!report) return null;

  return <div className="stack">
    <StatStrip inCard cells={[
      { label: '已结束请求', value: integer(report.ended) },
      { label: '异常调用', value: integer(report.errors), tone: report.errors > 0 ? 'danger' : undefined },
      { label: '客户端取消', value: integer(report.cancelled) },
      { label: '异常缺少错误码', value: integer(report.unknownCode), tone: report.unknownCode > 0 ? 'alert' : undefined },
    ]} />
    {report.bucketCount > report.buckets.length && <div className="notice">仅展示前 {report.buckets.length} 组（共 {report.bucketCount} 组），完整明细可进入调用记录查看。</div>}
    <div className="table-scroll"><table>
      <thead><tr><th>服务 / 模型</th><th>结果</th><th>错误原因</th><th className="num">笔数</th><th className="num">占同类</th>{onDrillDown && <th className="col-actions">操作</th>}</tr></thead>
      <tbody>{report.buckets.length ? report.buckets.map((b, idx) => {
        const denom = b.group === 'cancelled' ? report.cancelled : report.errors;
        const desc = describeCallError(b.errorCode);
        return <tr key={`${b.serviceId}-${b.modelId}-${b.outcome}-${b.errorCode}-${idx}`}>
          <td><div className="cell-main">{serviceName(b.serviceId)}</div><div className="cell-sub">{modelName(b.modelId)}</div></td>
          <td><Pill tone={outcomeTone(b.outcome)}>{labelOutcome(b.outcome)}</Pill></td>
          <td><div>{desc.label}</div>{b.errorCode && <div className="cell-sub mono">{b.errorCode}</div>}</td>
          <td className="num mono">{integer(b.calls)}</td>
          <td className="num">{denom > 0 ? <ShareBar ratio={b.calls / denom} tone={b.group === 'error' ? 'danger' : 'warn'} /> : '—'}</td>
          {onDrillDown && <td className="col-actions">
            <button type="button" className="link-btn" onClick={() => onDrillDown(bucketFilter(b))}>查看调用</button>
          </td>}
        </tr>;
      }) : <tr><td colSpan={onDrillDown ? 6 : 5}><EmptyState title="当前窗口没有异常或取消调用" /></td></tr>}</tbody>
    </table></div>
    {onDrillDown && report.errors > 0 && <div className="inline-actions">
      <button type="button" className="btn btn-sm" onClick={() => onDrillDown({ resultGroup: 'errors', ...(from ? { from } : {}), ...(to ? { to } : {}) })}>
        查看全部异常调用
      </button>
    </div>}
  </div>;
}

/* ---------- 4. 实时容量与压力监控（CapacityMonitoringPanel） ---------- */
const CAP_KIND_LABELS: Record<string, string> = {
  service: '模型服务',
  service_model: '服务下模型',
  pool: '模型池',
  shared: '共享容量',
};

export function CapacityMonitoringPanel({ data, active = true }: { data: PlatformSnapshot; active?: boolean }) {
  const [snap, setSnap] = useState<CapacitySnapshot | null>(null);
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [kindFilter, setKindFilter] = useState('');
  const [traceTarget, setTraceTarget] = useState<{ serviceId?: string; poolId?: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await loadCapacity();
      setSnap(next);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '实时容量读取失败');
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    if (paused) return;
    const timer = window.setInterval(() => { void load(); }, 5000);
    return () => window.clearInterval(timer);
  }, [active, paused, load]);

  const rowMaxRatio = (row: CapacitySnapshot['rows'][number]) =>
    Math.max(row.rpm.percent ?? 0, row.tpm.percent ?? 0, row.concurrency.percent ?? 0) / 100;

  const allRows = snap?.rows ?? [];
  const items = allRows
    .filter(item => !kindFilter || item.kind === kindFilter)
    .sort((a, b) => rowMaxRatio(b) - rowMaxRatio(a));

  const servicesRows = allRows.filter(r => r.kind === 'service');
  const poolRows = allRows.filter(r => r.kind === 'pool');
  const servicesNear = servicesRows.filter(r => rowMaxRatio(r) >= 0.8).length;
  const poolsNear = poolRows.filter(r => rowMaxRatio(r) >= 0.8).length;
  const servicesFull = servicesRows.filter(r => rowMaxRatio(r) >= 1).length;
  const poolsFull = poolRows.filter(r => rowMaxRatio(r) >= 1).length;

  const stale = snap ? Date.now() - Date.parse(snap.collectedAt) > 15_000 : false;
  const pressure = (maxUtil: number, hasLimit: boolean): { label: string; tone: 'bad' | 'warn' | 'ok' | 'neutral' } => {
    if (!hasLimit) return { label: '未设上限', tone: 'neutral' };
    if (maxUtil >= 1) return { label: '已满载', tone: 'bad' };
    if (maxUtil >= 0.9) return { label: '高占用', tone: 'bad' };
    if (maxUtil >= 0.8) return { label: '接近上限', tone: 'warn' };
    return { label: '未达预警线', tone: 'ok' };
  };

  return <div className="stack">
    <div className="inline-actions" style={{ justifyContent: 'space-between' }}>
      <div className="inline-actions">
        <Select value={kindFilter} onChange={setKindFilter} options={[
          { value: '', label: '全部层级' },
          ...Object.entries(CAP_KIND_LABELS).map(([value, label]) => ({ value, label })),
        ]} />
        {snap && <span className="secondary mono">采样：{dateTime(snap.collectedAt)}{stale ? ' · 已超过 15 秒未更新' : ''}</span>}
      </div>
      <div className="inline-actions">
        <button type="button" className="btn btn-sm" onClick={() => setPaused(p => !p)}>{paused ? '恢复 5s 刷新' : '暂停刷新'}</button>
        <button type="button" className="btn btn-sm" onClick={() => void load()}>立即刷新</button>
      </div>
    </div>
    {error && <div className="notice is-danger" role="alert">{error}</div>}
    {snap && <StatStrip inCard cells={[
      { label: '模型服务', value: integer(servicesRows.length) },
      { label: '模型池', value: integer(poolRows.length) },
      { label: '服务 / 池 ≥80%', value: `${integer(servicesNear)} / ${integer(poolsNear)}`, tone: (servicesNear + poolsNear) > 0 ? 'alert' : undefined },
      { label: '服务 / 池 满载', value: `${integer(servicesFull)} / ${integer(poolsFull)}`, tone: (servicesFull + poolsFull) > 0 ? 'danger' : undefined },
    ]} />}
    <div className="table-scroll"><table>
      <thead><tr><th>层级 / 对象</th><th>RPM</th><th>TPM</th><th>并发</th><th>压力状态</th><th className="col-actions">链路</th></tr></thead>
      <tbody>{items.length ? items.map(item => {
        const hasLimit = item.rpm.limit !== null || item.tpm.limit !== null || item.concurrency.limit !== null;
        const maxUtil = rowMaxRatio(item);
        const state = pressure(maxUtil, hasLimit);
        const renderCell = (m: CapacitySnapshot['rows'][number]['rpm']) => {
          const ratio = m.percent !== null ? m.percent / 100 : (m.limit && m.limit > 0 ? m.used / m.limit : 0);
          return m.limit !== null
            ? <><ShareBar ratio={ratio} tone={ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'warn' : undefined} /><div className="cell-sub mono">{integer(m.used)} / {integer(m.limit)}</div></>
            : <span className="muted mono">{integer(m.used)} / ∞</span>;
        };
        return <tr key={item.scopeId}>
          <td>
            <div className="cell-main">{item.name}</div>
            <div className="cell-sub">{CAP_KIND_LABELS[item.kind] ?? item.kind}{item.inherited ? ' · 继承默认' : ''}{item.modelId ? ` · ${item.modelId}` : ''}</div>
          </td>
          <td>{renderCell(item.rpm)}</td>
          <td>{renderCell(item.tpm)}</td>
          <td>{renderCell(item.concurrency)}</td>
          <td><Pill tone={state.tone}>{state.label}</Pill></td>
          <td className="col-actions">
            {(item.kind === 'service' || item.kind === 'pool')
              ? <button type="button" className="link-btn" onClick={() => setTraceTarget(item.kind === 'service' ? { serviceId: item.resourceId } : { poolId: item.resourceId })}>查看访问链路</button>
              : <span className="muted">—</span>}
          </td>
        </tr>;
      }) : <tr><td colSpan={6}><EmptyState title="当前没有实时容量记录" /></td></tr>}</tbody>
    </table></div>
    <details className="disclosure">
      <summary>容量口径与瓶颈说明</summary>
      <p className="secondary">RPM/TPM 按滑动 1 分钟窗口统计，并发按当前进行中请求计数。服务、模型入口、模型池与共享容量彼此独立生效，不能直接相加。</p>
    </details>
    {traceTarget && <RequestTracesModal data={data} serviceId={traceTarget.serviceId} poolId={traceTarget.poolId} onClose={() => setTraceTarget(null)} />}
  </div>;
}

/* ---------- 5. 全局活跃告警弹窗（AlertWatcherModal） ---------- */
export function AlertWatcherModal({ data, active, onNavigate, onRefresh }: {
  data: PlatformSnapshot; active: boolean; onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>;
}) {
  const canWrite = hasPermission(data.actor as Member, 'monitoring.write');
  const [snap, setSnap] = useState<MonitorSnapshot | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!active || !canWrite) return;
    let alive = true;
    const poll = () => {
      loadMonitoring().then(v => { if (alive) setSnap(v); }).catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [active, canWrite]);

  if (!active || !canWrite || !snap) return null;
  const activeCollection = snap.collectionEvents.find(e => e.status === 'active' && !e.acknowledgedAt && !dismissedIds.has(e.id));
  const activeAlert = snap.events.find(e => e.status === 'active' && !e.acknowledgedAt && !dismissedIds.has(e.id));
  const current = activeCollection ?? activeAlert;
  if (!current) return null;

  const isCollection = Boolean(activeCollection);
  async function ack() {
    setBusy(true);
    try {
      await executeCommand({ type: 'alert.ack', payload: { id: current!.id, kind: isCollection ? 'collection' : 'alert' }, idempotencyKey: crypto.randomUUID() });
      setDismissedIds(prev => new Set(prev).add(current!.id));
      await onRefresh();
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={isCollection ? '监控采集异常提醒' : '运行监控活跃告警'} icon="activity" tone="danger"
    onClose={() => setDismissedIds(prev => new Set(prev).add(current.id))}
    footer={<div className="foot-actions">
      <button type="button" className="btn" onClick={() => setDismissedIds(prev => new Set(prev).add(current.id))}>关闭本次弹窗</button>
      <button type="button" className="btn" onClick={() => { setDismissedIds(prev => new Set(prev).add(current.id)); onNavigate('monitoring'); }}>
        {isCollection ? '查看采集与处理入口' : '查看异常与调用'}
      </button>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void ack()}>{busy ? '正在确认…' : '我已知晓'}</button>
    </div>}>
    <div className="stack">
      <div className="notice is-danger" role="alert">
        {isCollection
          ? `监控采集自 ${dateTime(activeCollection!.openedAt)} 起连续异常，失败环节：${activeCollection!.failedStages.join('、') || '未知'}`
          : `规则「${activeAlert!.ruleSnapshot.name}」触发告警：实测 ${activeAlert!.reading.value ?? '—'}${activeAlert!.reading.unit ?? ''} / 阈值 ${activeAlert!.ruleSnapshot.threshold}`}
      </div>
      <p className="secondary">点击「我已知晓」仅标记确认状态，不会静默或关闭规则；指标恢复正常后告警会自动解除。</p>
    </div>
  </Modal>;
}

/* ---------- 6. 模型服务实际接入验收（ModelAcceptanceModal） ---------- */
export function ModelAcceptanceModal({ data, service, onResult, onClose }: {
  data: PlatformSnapshot; service: ModelService; onResult: (run: VerificationRun) => void; onClose: () => void;
}) {
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const definitions = data.definitions.filter(model =>
    service.mappings.some(mapping => mapping.definitionId === model.id) && (model.kind ?? 'chat') !== 'video',
  );

  if (!definitions.length) {
    return <Modal title={`${service.name} · 实际接入验收`} icon="check" onClose={onClose}
      footer={<button type="button" className="btn" onClick={onClose}>关闭</button>}>
      <p className="secondary">当前服务仅映射了视频模型或没有可验收的模型。异步视频请在「多模态工作台」提交，并在「视频任务中心」核对结果。</p>
    </Modal>;
  }

  return <EditorDialog
    title={`${service.name} · 实际接入验收`}
    subtitle="会发送一次真实请求。仅记录响应格式与用量证据，不修改当前连接验证结果。"
    icon="check"
    submitLabel="执行一次验收"
    note="按已配置上游成本限制测试规模；未知用量保留待确认，不自动重发。"
    initial={{ definitionId: definitions[0]?.id ?? '', probe: 'basic', maxCost: '0.1' }}
    fields={[
      { key: 'definitionId', label: '验收模型', type: 'select', required: true, full: true, options: definitions.map(m => ({ value: m.id, label: m.name })) },
      {
        key: 'probe', label: '聊天测试项目', type: 'select', full: true,
        show: v => (definitions.find(m => m.id === v.definitionId)?.kind ?? 'chat') === 'chat',
        options: [
          { value: 'basic', label: '普通 Chat 响应' },
          { value: 'stream', label: 'Chat 流式与终止标记' },
          { value: 'tools', label: 'Chat 工具调用' },
        ],
      },
      {
        key: 'maxCost', label: '本次诊断费用预估上限（CNY）', type: 'number', required: true, full: true, min: 0, step: '0.01',
        help: '按已配置上游成本限制测试请求规模；未配置成本时拒绝执行。',
      },
    ]}
    onClose={onClose}
    onSubmit={async values => {
      const def = definitions.find(m => m.id === values.definitionId);
      const kind = def?.kind ?? 'chat';
      const probe = (kind === 'chat' ? String(values.probe || 'basic') : 'actual') as 'basic' | 'stream' | 'tools' | 'actual';
      const res = await runServiceAcceptance(service.id, {
        definitionId: String(values.definitionId),
        probe,
        maxCost: Number(values.maxCost),
        idempotencyKey,
      });
      onResult(res.run);
      onClose();
    }}
  />;
}
