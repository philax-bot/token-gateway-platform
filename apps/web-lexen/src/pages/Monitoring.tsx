import { useEffect, useState } from 'react';
import {
  ALERT_METRICS, hasPermission,
  type AlertEvent, type CollectionAlertEvent, type CollectionStage, type Member, type MonitorSnapshot, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { checkMonitoring, loadMonitoring } from '../api';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { dateTime, integer, todayStamp } from '../format';

const qualityLabels: Record<string, string> = {
  ready: '样本充分', no_traffic: '无流量，证据不足', insufficient: '样本 / 转发证据不足', collection_failed: '采集失败',
};
const stageLabels: Record<CollectionStage, string> = {
  in_flight: '在途预占统计', call_totals: '调用总量统计', service_models: '服务与模型统计',
  rule_windows: '告警窗口统计', capacity: '实时容量统计', backlog: '任务与结算积压统计',
};

export function MonitoringPage({ data, page, space, active, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space; active: boolean;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'monitoring.read');
  const canWrite = hasPermission(actor, 'monitoring.write');
  const { run, dialog } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [report, setReport] = useState<MonitorSnapshot | null>(null);
  const [error, setError] = useState('');
  const [paused, setPaused] = useState(false);
  const [checking, setChecking] = useState(false);
  const [clock, setClock] = useState(Date.now());

  async function fetchNow() {
    try {
      const next = await loadMonitoring();
      setReport(next);
      setError('');
    } catch {
      setError('暂时无法连接监控服务，请重试。');
    }
  }

  useEffect(() => {
    if (!active || !canRead) return;
    const t = window.setInterval(() => setClock(Date.now()), 5000);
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
    try {
      const res = await checkMonitoring();
      await onRefresh();
      await fetchNow();
      onToast(res.collectionQuality === 'collected' ? '本次完整采集成功。' : '采集仍存在故障，请检查数据源。');
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '重新检查采集失败');
    } finally {
      setChecking(false);
    }
  }

  async function ack(event: AlertEvent | CollectionAlertEvent) {
    try {
      await run('alert.ack', { id: event.id }, { confirm: false, success: '已标记为已知晓。' });
      await fetchNow();
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '知晓操作失败');
    }
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有运行监控查看权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    运行监控仅供具备监控权限的运营人员使用。
  </EmptyState></div>;

  const serviceName = (id: string | null) => id ? data.services.find(s => s.id === id)?.name ?? id : '全部服务';
  const modelName = (id: string | null) => id && id !== '*' ? data.definitions.find(m => m.modelId === id)?.name ?? id : '全部模型';
  const stale = report ? clock - Date.parse(report.collectedAt) > 90000 : false;
  const total = report?.rows.find(r => r.serviceId === null);
  const readable = !error && !stale && report?.quality === 'collected' && !!total;
  const activeCollection = report?.collectionEvents.find(e => e.status === 'active');
  const activeEvents = report?.events.filter(e => e.status === 'active') ?? [];
  const collectionProblem = !!error || stale || report?.quality === 'collection_failed' || !!activeCollection;

  const content = <div className="stack">
    <PageHead icon="activity" title="运行监控" sub="服务健康、上游连通与采集状态。没有流量不代表健康；采集失败时不显示 0。"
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
    </div>

    <StatStrip cells={[
      { label: '近 5 分钟结束请求', value: readable ? integer(total.summary.ended) : '未知', note: '已识别身份的已结束调用' },
      { label: '请求异常', value: readable ? integer(total.summary.errors) : '未知', note: '不含客户端主动取消', tone: readable && total.summary.errors > 0 ? 'alert' : undefined },
      { label: '在途预占', value: readable ? integer(total.activeReservations) : '未知', note: '已准入尚未结算' },
      { label: '待恢复告警', value: readable ? integer(activeEvents.length + (activeCollection ? 1 : 0)) : '未知', note: '业务告警 + 采集告警', tone: readable && (activeEvents.length + (activeCollection ? 1 : 0)) > 0 ? 'danger' : undefined },
    ]} />

    {activeCollection && <div className="notice is-warn">
      <div><b>采集故障待恢复</b> · 故障环节：{activeCollection.failedStages.map(s => stageLabels[s]).join('、')} · 连续成功 {activeCollection.recoveries} / 2 分钟</div>
      {!activeCollection.acknowledgedAt && canWrite && <button type="button" className="link-btn" onClick={() => void ack(activeCollection)}>我已知晓</button>}
    </div>}

    <section className="card">
      <div className="card-head">
        <h2>需要处理的调用异常（{activeEvents.length}）</h2>
        <span className="card-sub">达到恢复条件且有足够样本后告警自动恢复。</span>
      </div>
      <div className="card-body tight">
        {activeEvents.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">规则 / 对象</th><th scope="col">读数 / 阈值</th><th scope="col">窗口 / 样本</th><th scope="col">首次触发</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{activeEvents.slice().reverse().map(e => <tr key={e.id}>
            <td><div className="cell-main">{e.ruleSnapshot.name}</div><div className="cell-sub">{serviceName(e.ruleSnapshot.serviceId)} / {modelName(e.ruleSnapshot.modelId)}</div></td>
            <td className="mono">{e.reading.value === null ? '未知' : `${e.reading.value.toFixed(2)}${ALERT_METRICS[e.ruleSnapshot.metric].unit}`} / {e.ruleSnapshot.threshold}{ALERT_METRICS[e.ruleSnapshot.metric].unit}
              <div className="cell-sub">{qualityLabels[e.reading.quality]} · 持续 {e.occurrences} 次</div></td>
            <td className="mono">{e.ruleSnapshot.windowMinutes} 分钟 / {e.reading.sampleCount}</td>
            <td className="mono">{dateTime(e.openedAt)}</td>
            <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              {!e.acknowledgedAt && canWrite && <button type="button" className="link-btn" onClick={() => void ack(e)}>我已知晓</button>}
              <button type="button" className="link-btn" onClick={() => onNavigate('calls')}>查看调用</button>
            </div></td>
          </tr>)}</tbody>
        </table></div> : <p className="empty-note">{readable ? '当前没有待恢复的调用告警；无流量不代表健康。' : '监控读数尚未就绪。'}</p>}
      </div>
    </section>

    <details className="disclosure" open={readable && (report?.rows.length ?? 0) > 0}>
      <summary>近 5 分钟服务与模型运行指标（{report?.rows.length ?? 0}）</summary>
      {readable && report ? <div className="table-scroll"><table>
        <thead><tr>
          <th scope="col">服务 / 模型</th><th scope="col" className="num">已结束 / RPM</th><th scope="col" className="num">在途</th>
          <th scope="col" className="num">错误 / 上游失败</th><th scope="col" className="num">P95 时延</th><th scope="col">数据质量</th>
        </tr></thead>
        <tbody>{report.rows.map((row, idx) => {
          const s = row.summary;
          return <tr key={`${row.serviceId ?? 'all'}-${row.modelId ?? 'all'}-${idx}`}>
            <td><div className="cell-main">{serviceName(row.serviceId)}</div><div className="cell-sub">{modelName(row.modelId)}</div></td>
            <td className="num mono">{s.ended} / {(s.ended / 5).toFixed(2)}</td>
            <td className="num mono">{row.activeReservations}</td>
            <td className="num mono">{s.errors} / {s.upstreamFailures}</td>
            <td className="num mono">{s.latencySamples ? `${s.p95LatencyMs} ms` : '未知'}</td>
            <td><div className="cell-sub">{s.ended ? `用量未知 ${s.unknownUsage} · 转发未知 ${s.unknownForwarding}` : '无流量，证据不足'}</div></td>
          </tr>;
        })}</tbody>
      </table></div> : <p className="secondary">当前指标不可用，请刷新或重新检查采集。</p>}
    </details>

    <details className="disclosure">
      <summary>告警规则（{report?.rules.length ?? 0}）与 Webhook 投递（{report?.deliveries?.length ?? 0}）</summary>
      <div className="stack">
        {report?.rules.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">规则</th><th scope="col">指标</th><th scope="col">触发条件</th><th scope="col">状态</th></tr></thead>
          <tbody>{report.rules.map(r => <tr key={r.id}>
            <td><div className="cell-main">{r.name}</div><div className="cell-sub">{serviceName(r.serviceId)} / {modelName(r.modelId)}</div></td>
            <td>{ALERT_METRICS[r.metric].label}</td>
            <td className="mono">≥ {r.threshold}{ALERT_METRICS[r.metric].unit} · {r.windowMinutes} 分钟</td>
            <td><Pill tone={r.active ? 'ok' : 'neutral'}>{r.active ? '启用' : '暂停'}</Pill></td>
          </tr>)}</tbody>
        </table></div> : <p className="secondary">暂未配置自定义告警规则。</p>}

        {report?.deliveries?.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">事件 / 接收端</th><th scope="col">状态</th><th scope="col">尝试 / HTTP</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{report.deliveries.slice(-30).reverse().map(d => <tr key={d.id}>
            <td><div className="cell-main">{d.channel.name}</div><div className="cell-sub mono">{d.eventId}</div></td>
            <td><Pill tone={d.status === 'succeeded' ? 'ok' : d.status === 'failed' ? 'bad' : 'neutral'}>{d.status}</Pill></td>
            <td className="mono">{d.attempts} / {d.httpStatus ?? '—'}</td>
            <td className="col-actions">
              {d.status === 'failed' && canWrite
                ? <button type="button" className="link-btn" onClick={() => void run('notification.delivery.retry', { id: d.id }, { confirm: false, success: '已安排投递重试。' }).then(() => fetchNow())}>重试</button>
                : <span className="cell-sub">—</span>}
            </td>
          </tr>)}</tbody>
        </table></div> : null}
      </div>
    </details>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}{dialog}</>;
}
