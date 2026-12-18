import { useEffect, useState } from 'react';
import {
  ALERT_METRICS, hasPermission,
  type AlertEvent, type AlertMetric, type AlertRule, type CollectionAlertEvent, type CollectionStage,
  type Member, type MonitorSnapshot, type PlatformSnapshot, type WebhookChannel, type WebhookDelivery,
} from '@ai-gateway/contracts';
import { checkMonitoring, loadMonitoring } from '../api';
import { useCommands } from '../commands';
import { CallErrorBreakdownPanel, CapacityMonitoringPanel, RequestTracesPanel } from '../diagnostics';
import { EditorDialog, type FormValues } from '../editor';
import { AreaNav, EmptyState, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { dateTime, integer, todayStamp } from '../format';

const qualityLabels: Record<string, string> = {
  ready: '样本充分', no_traffic: '无流量，证据不足', insufficient: '样本 / 转发证据不足', collection_failed: '采集失败',
};
const stageLabels: Record<CollectionStage, string> = {
  in_flight: '在途预占统计', call_totals: '调用总量统计', service_models: '服务与模型统计',
  rule_windows: '告警窗口统计', capacity: '实时容量统计', backlog: '任务与结算积压统计',
};
const deliveryStatusLabels: Record<WebhookDelivery['status'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' | 'info' }> = {
  pending: { label: '等待投递', tone: 'neutral' },
  sending: { label: '投递中', tone: 'info' },
  succeeded: { label: '投递成功', tone: 'ok' },
  failed: { label: '重试已耗尽', tone: 'bad' },
  suppressed: { label: '配置变化或静默，已抑制', tone: 'warn' },
};

function metricOutcomeFilter(metric: AlertMetric): Record<string, string> {
  if (metric === 'timeout_rate') return { outcome: 'timeout' };
  if (metric === 'stream_failure_rate') return { outcome: 'partial' };
  if (metric === 'cancellation_rate') return { outcome: 'client_cancelled' };
  if (metric === 'upstream_failure_rate') return { outcome: 'upstream_error' };
  if (metric === 'request_error_rate') return { resultGroup: 'errors' };
  return {};
}

export function MonitoringPage({ data, page, space, active, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space; active: boolean;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'monitoring.read');
  const canWrite = hasPermission(actor, 'monitoring.write');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [report, setReport] = useState<MonitorSnapshot | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [checkResult, setCheckResult] = useState('');
  const [paused, setPaused] = useState(false);
  const [checking, setChecking] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [lastAttempt, setLastAttempt] = useState<string | null>(null);
  const [lastGood, setLastGood] = useState<string | null>(null);
  const [ruleEditor, setRuleEditor] = useState<{ existing?: AlertRule; draft: FormValues } | null>(null);
  const [silenceRule, setSilenceRule] = useState<{ rule: AlertRule; draft: FormValues } | null>(null);
  const [channelEditor, setChannelEditor] = useState<{ existing?: WebhookChannel; draft: FormValues } | null>(null);

  async function fetchNow() {
    setLastAttempt(new Date().toISOString());
    try {
      const next = await loadMonitoring();
      setReport(next);
      setError('');
      if (next.quality === 'collected') {
        setLastGood(prev => {
          const candidates = [prev, next.collectedAt, next.collection.lastSuccessAt].filter(Boolean) as string[];
          return candidates.sort().at(-1) ?? next.collectedAt;
        });
      }
    } catch {
      setError('暂时无法连接监控服务，请重试。');
    }
  }

  useEffect(() => {
    if (!active || !canRead) return;
    const t = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [active, canRead]);

  useEffect(() => {
    if (!active || !canRead || paused) return;
    void fetchNow();
    const timer = window.setInterval(() => void fetchNow(), 15000);
    return () => window.clearInterval(timer);
  }, [active, canRead, paused, data.revision]);

  async function recheck() {
    setChecking(true);
    setActionError('');
    setCheckResult('');
    try {
      const res = await checkMonitoring();
      await onRefresh();
      await fetchNow();
      const msg = res.collectionQuality === 'collected' ? '本次完整采集成功。' : '采集仍存在故障，请检查数据源。';
      setCheckResult(msg);
      onToast(msg);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '重新检查采集失败';
      setActionError(msg);
      onToast(msg);
    } finally {
      setChecking(false);
    }
  }

  async function ack(event: AlertEvent | CollectionAlertEvent, kind: 'alert' | 'collection') {
    setActionError('');
    try {
      await run('alert.ack', { id: event.id, kind }, { confirm: false, success: '已标记为已知晓。' });
      await fetchNow();
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '知晓操作失败';
      setActionError(msg);
    }
  }

  function openRuleEditor(existing?: AlertRule) {
    setRuleEditor({
      existing,
      draft: {
        name: existing?.name ?? '',
        metric: existing?.metric ?? 'request_error_rate',
        serviceId: existing?.serviceId ?? '',
        poolId: existing?.poolId ?? '',
        modelId: existing?.modelId ?? '',
        windowMinutes: String(existing?.windowMinutes ?? 5),
        threshold: String(existing?.threshold ?? 10),
        minSamples: String(existing?.minSamples ?? 10),
        triggerCount: String(existing?.triggerCount ?? 2),
        recoveryThreshold: String(existing?.recoveryThreshold ?? 5),
        recoveryCount: String(existing?.recoveryCount ?? 2),
        active: existing ? (existing.active ? 'true' : 'false') : 'true',
      },
    });
  }

  async function submitRule(values: FormValues) {
    if (!ruleEditor) return;
    setRuleEditor({ ...ruleEditor, draft: values });
    const outcome = await run('save.alert-rule', {
      ...(ruleEditor.existing ? { id: ruleEditor.existing.id } : {}),
      name: String(values.name).trim(),
      metric: values.metric,
      serviceId: values.serviceId ? String(values.serviceId) : null,
      poolId: values.poolId ? String(values.poolId) : null,
      modelId: values.modelId ? String(values.modelId) : null,
      windowMinutes: Number(values.windowMinutes),
      threshold: Number(values.threshold),
      minSamples: Number(values.minSamples),
      triggerCount: Number(values.triggerCount),
      recoveryThreshold: Number(values.recoveryThreshold),
      recoveryCount: Number(values.recoveryCount),
      active: values.active !== 'false',
    }, { success: '告警规则已保存。' });
    if (outcome.executed) { setRuleEditor(null); await fetchNow(); }
  }

  async function submitSilence(values: FormValues) {
    if (!silenceRule) return;
    setSilenceRule({ ...silenceRule, draft: values });
    const hours = Number(values.hours);
    const silencedUntil = values.mode === 'clear' ? null : new Date(Date.now() + hours * 3_600_000).toISOString();
    const outcome = await run('alert.silence', {
      ruleId: silenceRule.rule.id,
      silencedUntil,
      reason: String(values.reason ?? '').trim(),
    }, { success: values.mode === 'clear' ? '已恢复告警通知。' : `已静默该规则通知 ${hours} 小时。` });
    if (outcome.executed) { setSilenceRule(null); await fetchNow(); }
  }

  function openChannelEditor(existing?: WebhookChannel) {
    setChannelEditor({
      existing,
      draft: {
        name: existing?.name ?? '',
        url: existing?.url ?? '',
        signingKeyRef: existing?.signingKeyRef ?? '',
        active: existing ? (existing.active ? 'true' : 'false') : 'true',
      },
    });
  }

  async function submitChannel(values: FormValues) {
    if (!channelEditor) return;
    setChannelEditor({ ...channelEditor, draft: values });
    const outcome = await run('notification.channel.save', {
      ...(channelEditor.existing ? { id: channelEditor.existing.id } : {}),
      name: String(values.name).trim(),
      url: String(values.url).trim(),
      signingKeyRef: String(values.signingKeyRef ?? '').trim(),
      active: values.active !== 'false',
    }, { success: '告警接收端已保存。' });
    if (outcome.executed) { setChannelEditor(null); await fetchNow(); }
  }

  function drillAlertCalls(e: AlertEvent) {
    nav.navigate('calls', {
      space: 'operations',
      filter: {
        from: e.reading.from,
        to: e.reading.to,
        ...(e.ruleSnapshot.serviceId ? { serviceId: e.ruleSnapshot.serviceId } : {}),
        ...(e.ruleSnapshot.modelId && e.ruleSnapshot.modelId !== '*' ? { modelId: e.ruleSnapshot.modelId } : {}),
        ...(e.ruleSnapshot.poolId ? { poolId: e.ruleSnapshot.poolId } : {}),
        ...metricOutcomeFilter(e.ruleSnapshot.metric),
      },
      returnLabel: '返回运行监控',
      returnPage: 'monitoring',
      returnSpace: 'operations',
    });
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有运行监控查看权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    运行监控仅供具备监控权限的运营人员使用。
  </EmptyState></div>;

  const serviceName = (id: string | null | undefined) => id ? data.services.find(s => s.id === id)?.name ?? id : '全部服务';
  const poolName = (id: string | null | undefined) => id ? data.pools.find(p => p.id === id)?.name ?? id : '全部池';
  const modelName = (id: string | null | undefined) => id && id !== '*' ? data.definitions.find(m => m.modelId === id)?.name ?? id : '全部模型';
  const memberName = (id: string | null | undefined) => id ? data.members.find(m => m.id === id)?.name ?? id : '';
  const stale = report ? clock - Date.parse(report.collectedAt) > 90000 : false;
  const total = report?.rows.find(r => r.serviceId === null);
  const readable = !error && !stale && report?.quality === 'collected' && !!total;
  const activeCollection = report?.collectionEvents.find(e => e.status === 'active');
  const activeEvents = report?.events.filter(e => e.status === 'active') ?? [];
  const recoveredEvents = report?.events.filter(e => e.status === 'recovered') ?? [];
  const collectionProblem = !!error || stale || report?.quality === 'collection_failed' || !!activeCollection;

  const content = <div className="stack">
    <PageHead icon="activity" title="运行监控" sub="服务健康、实时容量、异常分布、访问链路与告警投递。没有流量不代表健康；采集失败时不显示 0。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => setPaused(p => !p)}>{paused ? '恢复自动刷新' : '暂停刷新'}</button>
        <button type="button" className="btn" onClick={() => void fetchNow()}><Icon name="refresh" size={15} />刷新读数</button>
        {canWrite && <button type="button" className={`btn ${collectionProblem ? 'btn-primary' : ''}`} disabled={checking} onClick={() => void recheck()}>
          {checking ? '检查中…' : '重新检查采集'}
        </button>}
      </>} />

    <div className={`notice ${collectionProblem ? 'is-warn' : 'is-info'}`} role="status">
      {error ? error
        : report?.quality === 'collection_failed' ? `当前采集失败：${report.failedStages.map(s => stageLabels[s]).join('、')}`
          : stale ? '采集读数已超过 90 秒，请刷新或重新检查。'
            : readable && !total.summary.ended ? '近 5 分钟没有已结束调用，证据不足，暂不能判断服务健康。'
              : report ? `读数采集正常（${dateTime(report.collectedAt)}）` : '正在读取监控数据…'}
      {paused ? ' · 自动刷新已暂停' : ' · 每 15 秒自动刷新'}
      {report?.collection.lastAttemptAt && ` · 后台巡检：${report.collection.quality === 'collected' ? '正常' : report.collection.quality === 'collection_failed' ? '失败' : '未知'}（${dateTime(report.collection.lastAttemptAt)}）`}
      {lastAttempt && ` · 最近尝试 ${dateTime(lastAttempt)}`}
      {lastGood && ` · 最近有效 ${dateTime(lastGood)}`}
    </div>
    {checkResult && <div className="notice is-ok" role="status">{checkResult}</div>}
    {actionError && <div className="notice is-danger" role="alert">{actionError}</div>}

    <StatStrip cells={[
      { label: '近 5 分钟结束请求', value: readable ? integer(total.summary.ended) : '未知', note: '已识别身份的已结束调用' },
      { label: '请求异常', value: readable ? integer(total.summary.errors) : '未知', note: '不含客户端主动取消', tone: readable && total.summary.errors > 0 ? 'alert' : undefined },
      { label: '在途预占', value: readable ? integer(total.activeReservations) : '未知', note: '已准入尚未结算' },
      { label: '待恢复告警', value: readable ? integer(activeEvents.length + (activeCollection ? 1 : 0)) : '未知', note: '业务告警 + 采集告警', tone: readable && (activeEvents.length + (activeCollection ? 1 : 0)) > 0 ? 'danger' : undefined },
    ]} />

    {activeCollection && <div className="notice is-warn">
      <div>
        <b>采集故障待恢复</b> · 首次异常 {dateTime(activeCollection.openedAt)} · 故障环节：{activeCollection.failedStages.map(s => stageLabels[s]).join('、')} · 连续成功 {activeCollection.recoveries} / 2 分钟
        {activeCollection.acknowledgedAt ? ` · 已由 ${memberName(activeCollection.acknowledgedBy)} 于 ${dateTime(activeCollection.acknowledgedAt)} 知晓` : ''}
      </div>
      {!activeCollection.acknowledgedAt && canWrite && <button type="button" className="link-btn" onClick={() => void ack(activeCollection, 'collection')}>我已知晓</button>}
    </div>}

    <section className="card">
      <div className="card-head">
        <h2>需要处理的调用异常（{activeEvents.length}）</h2>
        <span className="card-sub">达到恢复条件且有足够样本后告警自动恢复。</span>
      </div>
      <div className="card-body tight">
        {activeEvents.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">规则 / 对象</th><th scope="col">读数 / 阈值</th><th scope="col">窗口 / 样本</th>
            <th scope="col">状态 / 知晓</th><th scope="col">首次触发 / 最近更新</th><th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{activeEvents.slice().reverse().map(e => <tr key={e.id}>
            <td><div className="cell-main">{e.ruleSnapshot.name}</div><div className="cell-sub">{serviceName(e.ruleSnapshot.serviceId)} / {modelName(e.ruleSnapshot.modelId)}</div></td>
            <td className="mono">{e.reading.value === null ? '未知' : `${e.reading.value.toFixed(2)}${ALERT_METRICS[e.ruleSnapshot.metric].unit}`} / {e.ruleSnapshot.threshold}{ALERT_METRICS[e.ruleSnapshot.metric].unit}
              <div className="cell-sub">{qualityLabels[e.reading.quality]} · 持续 {e.occurrences} 次</div></td>
            <td className="mono">{e.ruleSnapshot.windowMinutes} 分钟 / {e.reading.sampleCount}</td>
            <td>
              <Pill tone="bad">触发中</Pill>
              <div className="cell-sub">{e.acknowledgedAt ? `${memberName(e.acknowledgedBy)} 已于 ${dateTime(e.acknowledgedAt)} 知晓` : '尚未确认知晓'}</div>
            </td>
            <td className="mono">{dateTime(e.openedAt)}<div className="cell-sub">更新 {dateTime(e.updatedAt)}</div></td>
            <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              {!e.acknowledgedAt && canWrite && <button type="button" className="link-btn" onClick={() => void ack(e, 'alert')}>我已知晓</button>}
              <button type="button" className="link-btn" onClick={() => drillAlertCalls(e)}>查看窗口调用</button>
            </div></td>
          </tr>)}</tbody>
        </table></div> : <p className="empty-note">{readable ? '当前没有待恢复的调用告警；无流量不代表健康。' : '监控读数尚未就绪。'}</p>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>异常原因分布</h2>
        <span className="card-sub">与当前监控窗口完全对齐，点击任一行可按原因下钻调用记录</span>
      </div>
      <div className="card-body">
        <CallErrorBreakdownPanel
          data={data}
          from={report?.from}
          to={report?.to}
          onDrillDown={filter => nav.navigate('calls', { space: 'operations', filter, returnLabel: '返回运行监控', returnPage: 'monitoring', returnSpace: 'operations' })}
        />
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>实时容量与压力</h2>
        <span className="card-sub">每 5 秒刷新服务、模型入口、模型池与共享容量的瞬时水位</span>
      </div>
      <div className="card-body">
        <CapacityMonitoringPanel data={data} active={active} />
      </div>
    </section>

    <details className="disclosure" open={readable && (report?.rows.length ?? 0) > 0}>
      <summary>近 5 分钟服务与模型运行指标（{report?.rows.length ?? 0}）</summary>
      {readable && report ? <div className="table-scroll"><table>
        <thead><tr>
          <th scope="col">服务 / 模型</th>
          <th scope="col" className="num">已结束 / RPM</th>
          <th scope="col" className="num">在途</th>
          <th scope="col" className="num">错误 / 上游失败</th>
          <th scope="col" className="num">拒绝 / 限流</th>
          <th scope="col" className="num">取消 / 超时 / 部分</th>
          <th scope="col" className="num">P95 时延 / 样本</th>
          <th scope="col" className="num">P95 TTFT / 样本</th>
          <th scope="col">数据质量</th>
        </tr></thead>
        <tbody>{report.rows.map((row, idx) => {
          const s = row.summary;
          return <tr key={`${row.serviceId ?? 'all'}-${row.modelId ?? 'all'}-${idx}`}>
            <td><div className="cell-main">{serviceName(row.serviceId)}</div><div className="cell-sub">{modelName(row.modelId)}</div></td>
            <td className="num mono">{s.ended} / {(s.ended / 5).toFixed(2)}</td>
            <td className="num mono">{row.activeReservations}</td>
            <td className="num mono">{s.errors} / {s.upstreamFailures}</td>
            <td className="num mono">{s.rejected} / {s.rateLimited}</td>
            <td className="num mono">{s.cancelled} / {s.timeouts} / {s.partial}</td>
            <td className="num mono">{s.latencySamples ? `${s.p95LatencyMs} ms (${s.latencySamples})` : '未知'}</td>
            <td className="num mono">{s.ttftSamples ? `${s.p95TtftMs} ms (${s.ttftSamples})` : '未知'}</td>
            <td><div className="cell-sub">{s.ended ? `用量未知 ${s.unknownUsage} · 转发未知 ${s.unknownForwarding}` : '无流量，证据不足'}</div></td>
          </tr>;
        })}</tbody>
      </table></div> : <p className="secondary">当前指标不可用，请刷新或重新检查采集。</p>}
    </details>

    <details className="disclosure">
      <summary>网关访问链路（按请求/Trace 追踪各阶段耗时）</summary>
      <RequestTracesPanel data={data} active={active} />
    </details>

    <details className="disclosure">
      <summary>查看告警与采集恢复记录（{(report?.collectionEvents.length ?? 0) + recoveredEvents.length}）</summary>
      <div className="stack">
        <h4>采集故障与恢复</h4>
        {report?.collectionEvents.length ? <div className="table-scroll"><table>
          <thead><tr><th>状态</th><th>失败环节</th><th>首次异常</th><th>恢复时间</th><th>知晓记录</th></tr></thead>
          <tbody>{report.collectionEvents.slice().reverse().map(ev => <tr key={ev.id}>
            <td><Pill tone={ev.status === 'active' ? 'bad' : 'ok'}>{ev.status === 'active' ? '异常中' : '已恢复'}</Pill></td>
            <td>{ev.failedStages.map(s => stageLabels[s]).join('、')}</td>
            <td className="mono">{dateTime(ev.openedAt)}</td>
            <td className="mono">{ev.recoveredAt ? dateTime(ev.recoveredAt) : '—'}</td>
            <td>{ev.acknowledgedAt ? `${memberName(ev.acknowledgedBy)} · ${dateTime(ev.acknowledgedAt)}` : '—'}</td>
          </tr>)}</tbody>
        </table></div> : <p className="secondary">尚无采集异常记录。</p>}

        <h4>已恢复的调用告警</h4>
        {recoveredEvents.length ? <div className="table-scroll"><table>
          <thead><tr><th>规则 / 对象</th><th>读数 / 阈值</th><th>首次触发</th><th>恢复时间</th><th>知晓记录</th></tr></thead>
          <tbody>{recoveredEvents.slice().reverse().map(ev => <tr key={ev.id}>
            <td><div className="cell-main">{ev.ruleSnapshot.name}</div><div className="cell-sub">{serviceName(ev.ruleSnapshot.serviceId)} / {modelName(ev.ruleSnapshot.modelId)}</div></td>
            <td className="mono">{ev.reading.value === null ? '—' : `${ev.reading.value.toFixed(2)}${ALERT_METRICS[ev.ruleSnapshot.metric].unit}`} / {ev.ruleSnapshot.threshold}{ALERT_METRICS[ev.ruleSnapshot.metric].unit}</td>
            <td className="mono">{dateTime(ev.openedAt)}</td>
            <td className="mono">{ev.recoveredAt ? dateTime(ev.recoveredAt) : '—'}</td>
            <td>{ev.acknowledgedAt ? `${memberName(ev.acknowledgedBy)} · ${dateTime(ev.acknowledgedAt)}` : '—'}</td>
          </tr>)}</tbody>
        </table></div> : <p className="secondary">尚无已恢复的调用告警记录。</p>}
      </div>
    </details>

    <section className="card">
      <div className="card-head">
        <h2>告警规则管理（{report?.rules.length ?? 0}）</h2>
        <span className="card-sub">支持按服务、模型池、模型配置触发与恢复阈值及临时静默</span>
        {canWrite && <div className="card-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => openRuleEditor()}>创建告警规则</button>
        </div>}
      </div>
      <div className="card-body tight">
        {report?.rules.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">规则 / 范围</th><th scope="col">指标</th><th scope="col">触发 / 恢复条件</th>
            <th scope="col">最近评估</th><th scope="col">状态 / 静默</th>
            {canWrite && <th scope="col" className="col-actions">操作</th>}
          </tr></thead>
          <tbody>{report.rules.map(r => {
            const evalRec = report.evaluations[r.id];
            const silenced = Boolean(r.silencedUntil && Date.parse(r.silencedUntil) > clock);
            const unit = ALERT_METRICS[r.metric].unit;
            return <tr key={r.id}>
              <td>
                <div className="cell-main">{r.name}</div>
                <div className="cell-sub">{serviceName(r.serviceId)} / {poolName(r.poolId)} / {modelName(r.modelId)}</div>
              </td>
              <td>{ALERT_METRICS[r.metric].label}</td>
              <td className="mono">
                <div>触发 ≥ {r.threshold}{unit} · {r.windowMinutes}m · 样本≥{r.minSamples} · 连续 {r.triggerCount} 次</div>
                <div className="cell-sub">恢复 &lt; {r.recoveryThreshold}{unit} · 连续 {r.recoveryCount} 次</div>
              </td>
              <td>
                {evalRec ? <>
                  <div>{qualityLabels[evalRec.reading.quality] ?? evalRec.reading.quality}</div>
                  <div className="cell-sub mono">{dateTime(evalRec.reading.collectedAt)}</div>
                </> : <span className="muted">尚未评估</span>}
              </td>
              <td>
                <Pill tone={r.active ? 'ok' : 'neutral'}>{r.active ? '启用' : '暂停'}</Pill>
                {silenced && <div className="cell-sub">静默至 {dateTime(r.silencedUntil)}</div>}
              </td>
              {canWrite && <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="link-btn" onClick={() => openRuleEditor(r)}>编辑规则</button>
                <button type="button" className="link-btn" onClick={() => setSilenceRule({ rule: r, draft: { mode: silenced ? 'clear' : 'silence', hours: '2', reason: '' } })}>
                  {silenced ? '恢复通知' : '静默通知'}
                </button>
              </div></td>}
            </tr>;
          })}</tbody>
        </table></div> : <p className="empty-note">暂未配置自定义告警规则。</p>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>Webhook 通知接收端（{report?.channels?.length ?? 0}）与投递记录（{report?.deliveries?.length ?? 0}）</h2>
        {canWrite && <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => openChannelEditor()}>创建接收端</button>
        </div>}
      </div>
      <div className="card-body stack">
        {report?.channels?.length ? <div className="table-scroll"><table>
          <thead><tr><th>接收端名称</th><th>地址 / 版本</th><th>签名密钥引用</th><th>状态</th>{canWrite && <th className="col-actions">操作</th>}</tr></thead>
          <tbody>{report.channels.map(ch => <tr key={ch.id}>
            <td className="cell-main">{ch.name}</td>
            <td className="mono">{ch.url} <span className="muted">v{ch.version}</span></td>
            <td className="mono">{ch.signingKeyRef || '—'}</td>
            <td><Pill tone={ch.active ? 'ok' : 'neutral'}>{ch.active ? '启用' : '停用'}</Pill></td>
            {canWrite && <td className="col-actions"><button type="button" className="link-btn" onClick={() => openChannelEditor(ch)}>编辑接收端</button></td>}
          </tr>)}</tbody>
        </table></div> : <p className="secondary">尚未配置 Webhook 告警接收端。</p>}

        {report?.deliveries?.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">接收端 / 事件</th><th scope="col">投递状态</th><th scope="col">尝试 / HTTP</th>
            <th scope="col">最近尝试 / 下次重试</th><th scope="col">说明</th><th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{report.deliveries.slice(-100).reverse().map(d => {
            const st = deliveryStatusLabels[d.status] ?? { label: d.status, tone: 'neutral' as const };
            return <tr key={d.id}>
              <td><div className="cell-main">{d.channel.name} <span className="muted mono">v{d.channel.version}</span></div><div className="cell-sub mono">{d.eventType} · {d.eventId}</div></td>
              <td><Pill tone={st.tone}>{st.label}</Pill></td>
              <td className="mono">{d.attempts} / {d.httpStatus ?? '—'}</td>
              <td className="mono">
                <div>{d.lastAttemptAt ? dateTime(d.lastAttemptAt) : '—'}</div>
                {d.nextAttemptAt && <div className="cell-sub">下次 {dateTime(d.nextAttemptAt)}</div>}
              </td>
              <td className="cell-sub">{d.lastError || '—'}</td>
              <td className="col-actions">
                {d.status === 'failed' && canWrite
                  ? <button type="button" className="link-btn" onClick={() => void run('notification.delivery.retry', { id: d.id }, { success: '已安排投递重试。' }).then(res => { if (res.executed) void fetchNow(); })}>重试</button>
                  : <span className="cell-sub">—</span>}
              </td>
            </tr>;
          })}</tbody>
        </table></div> : null}
      </div>
    </section>
  </div>;

  return <>
    {area && area.pages.length > 1
      ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
      : content}

    {ruleEditor && !previewing && <EditorDialog
      title={ruleEditor.existing ? '编辑告警规则' : '创建告警规则'}
      wide
      initial={ruleEditor.draft}
      submitLabel="预览规则变更"
      fields={[
        { key: 'name', label: '规则名称', required: true, full: true },
        { key: 'metric', label: '监控指标', type: 'select', required: true, options: Object.entries(ALERT_METRICS).map(([value, m]) => ({ value, label: `${m.label}（${m.unit}）` })) },
        { key: 'active', label: '规则状态', type: 'select', options: [{ value: 'true', label: '启用' }, { value: 'false', label: '暂停' }] },
        { key: 'serviceId', label: '限定模型服务', type: 'select', options: [{ value: '', label: '全部服务' }, ...data.services.map(s => ({ value: s.id, label: s.name }))] },
        { key: 'poolId', label: '限定模型池', type: 'select', options: [{ value: '', label: '全部模型池' }, ...data.pools.map(p => ({ value: p.id, label: p.name }))] },
        { key: 'modelId', label: '限定模型', type: 'select', options: [{ value: '', label: '全部模型' }, ...data.definitions.map(d => ({ value: d.modelId, label: d.name }))] },
        { key: 'windowMinutes', label: '统计窗口（分钟）', type: 'number', required: true, min: 1, max: 1440 },
        { key: 'threshold', label: '触发阈值', type: 'number', required: true, step: '0.01' },
        { key: 'minSamples', label: '最小样本数', type: 'number', required: true, min: 1 },
        { key: 'triggerCount', label: '连续命中次数', type: 'number', required: true, min: 1, max: 20 },
        { key: 'recoveryThreshold', label: '恢复阈值', type: 'number', required: true, step: '0.01' },
        { key: 'recoveryCount', label: '连续恢复次数', type: 'number', required: true, min: 1, max: 20 },
      ]}
      onSubmit={submitRule}
      onClose={() => setRuleEditor(null)}
    />}

    {silenceRule && !previewing && <EditorDialog
      title={`${silenceRule.rule.name} · 静默 / 恢复通知`}
      initial={silenceRule.draft}
      submitLabel="预览变更"
      fields={[
        { key: 'mode', label: '操作', type: 'choice', required: true, options: [
          { value: 'silence', label: '静默告警通知', help: '静默期间规则仍正常评估，但不发送外部 Webhook 通知（最长 7 天 / 168 小时）。' },
          { value: 'clear', label: '立即恢复通知', help: '清除当前静默期限，恢复通知投递。' },
        ] },
        { key: 'hours', label: '静默时长（小时，1–168）', type: 'number', required: true, min: 1, max: 168, show: v => v.mode === 'silence' },
        { key: 'reason', label: '原因说明', type: 'textarea', required: true },
      ]}
      onSubmit={submitSilence}
      onClose={() => setSilenceRule(null)}
    />}

    {channelEditor && !previewing && <EditorDialog
      title={channelEditor.existing ? '编辑 Webhook 接收端' : '创建 Webhook 接收端'}
      initial={channelEditor.draft}
      submitLabel="预览保存影响"
      fields={[
        { key: 'name', label: '接收端名称', required: true, full: true },
        { key: 'url', label: 'Webhook URL', required: true, full: true, placeholder: 'https://hooks.example.com/alerts' },
        { key: 'signingKeyRef', label: '签名密钥环境变量名', full: true, placeholder: 'NOTIFICATION_SIGNING_KEY_OPS', help: '由服务端环境变量读取签名密钥，不在前端明文存储。' },
        { key: 'active', label: '启用状态', type: 'select', options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      onSubmit={submitChannel}
      onClose={() => setChannelEditor(null)}
    />}
    {dialog}
  </>;
}
