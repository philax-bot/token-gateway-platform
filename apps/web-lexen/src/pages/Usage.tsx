import { useEffect, useMemo, useState } from 'react';
import type { PlatformSnapshot, UsageAnalytics, UsageAnalyticsQuery, UsageBucket } from '@ai-gateway/contracts';
import { usageAnalytics } from '../api';
import { DateField } from '../date-field';
import { AreaNav, EmptyState, PageHead, ShareBar, StatStrip } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { compactNumber, date, integer, money, todayStamp } from '../format';

const iso = (value: string, end = false) => end ? new Date(`${value}T23:59:59.999`).toISOString() : new Date(`${value}T00:00:00`).toISOString();
const day = (offset: number) => {
  const value = new Date();
  value.setDate(value.getDate() + offset);
  return value.toISOString().slice(0, 10);
};

function downloadCsv(filename: string, headers: string[], rows: (string | number)[][]) {
  const escape = (cell: string | number) => {
    const s = String(cell ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = '\uFEFF' + [headers, ...rows].map(row => row.map(escape).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function useUsage(data: PlatformSnapshot) {
  const [presetDays, setPresetDays] = useState<7 | 30 | 90 | null>(30);
  const [from, setFrom] = useState(day(-29));
  const [to, setTo] = useState(day(0));
  const [organizationId, setOrganizationId] = useState('');
  const [modelId, setModelId] = useState('');
  const [purpose, setPurpose] = useState('');
  const [applied, setApplied] = useState<UsageAnalyticsQuery>({ from: iso(day(-29)), to: iso(day(0), true) });
  const [value, setValue] = useState<UsageAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    usageAnalytics(applied)
      .then(result => { if (alive) setValue(result); })
      .catch(cause => { if (alive) { setValue(null); setError(cause instanceof Error ? cause.message : '用量读取失败'); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [applied]);

  const apply = () => setApplied({
    from: iso(from), to: iso(to, true),
    organizationId: organizationId || undefined,
    modelId: modelId || undefined,
    purpose: (purpose || undefined) as UsageAnalyticsQuery['purpose'],
  });
  const clear = () => {
    setPresetDays(30);
    const f = day(-29), t = day(0);
    setFrom(f); setTo(t); setOrganizationId(''); setModelId(''); setPurpose('');
    setApplied({ from: iso(f), to: iso(t, true) });
  };
  const preset = (days: 7 | 30 | 90) => {
    const next = { from: day(-(days - 1)), to: day(0) };
    setPresetDays(days);
    setFrom(next.from); setTo(next.to);
    setApplied({ ...applied, from: iso(next.from), to: iso(next.to, true) });
  };

  const filterCount = [presetDays !== 30, organizationId, modelId, purpose].filter(Boolean).length;

  const filters = <div className="filter-bar">
    <div className="filter-group">
      <span className="label">时间</span>
      <div className="seg" role="group" aria-label="快捷时间">
        {([7, 30, 90] as const).map(days => <button key={days} type="button" aria-pressed={presetDays === days} onClick={() => preset(days)}>近 {days} 天</button>)}
      </div>
    </div>
    <label className="field"><span className="label">开始</span>
      <DateField id="usage-from" value={from} onChange={v => { setFrom(v); setPresetDays(null); }} compact /></label>
    <label className="field"><span className="label">结束</span>
      <DateField id="usage-to" value={to} onChange={v => { setTo(v); setPresetDays(null); }} compact /></label>
    <label className="field"><span className="label">组织</span>
      <select className="select" value={organizationId} onChange={event => setOrganizationId(event.target.value)}>
        <option value="">全部组织</option>{data.organizations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
    <label className="field"><span className="label">模型</span>
      <select className="select" value={modelId} onChange={event => setModelId(event.target.value)}>
        <option value="">全部模型</option>{data.definitions.map(model => <option key={model.id} value={model.modelId}>{model.name}</option>)}
      </select></label>
    <label className="field"><span className="label">用途</span>
      <select className="select" value={purpose} onChange={event => setPurpose(event.target.value)}>
        <option value="">全部用途</option><option value="personal">个人</option><option value="project">项目</option><option value="application">应用</option>
      </select></label>
    <div className="filter-bar-foot">
      <span>{filterCount ? `已设置 ${filterCount} 项筛选条件` : '默认最近 30 天全部调用'}</span>
      <span className="grow" />
      <button type="button" className="btn btn-sm" disabled={!filterCount} onClick={clear}>清除筛选</button>
      <button type="button" className="btn btn-sm btn-primary" disabled={loading} onClick={apply}>{loading ? '查询中…' : '查询'}</button>
    </div>
  </div>;

  return { value, loading, error, filters, applied, reload: () => setApplied({ ...applied }), clear };
}

function nameOf(data: PlatformSnapshot, bucket: UsageBucket) {
  return data.members.find(member => member.id === bucket.key)?.name
    ?? data.applications.find(application => application.id === bucket.key)?.name
    ?? data.projects.find(project => project.id === bucket.key)?.name
    ?? data.definitions.find(definition => definition.id === bucket.key || definition.modelId === bucket.key)?.name
    ?? data.organizations.find(organization => organization.id === bucket.key)?.name
    ?? (bucket.key || '未归属');
}

export function UsagePage({ data, page, space, onNavigate }: {
  data: PlatformSnapshot; page: string; space: Space; onNavigate: (page: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const usage = useUsage(data);
  const value = usage.value;
  const maxDay = Math.max(0.000001, ...(value?.days.map(bucket => bucket.confirmedAmount) ?? [0]));
  const total = value?.totals.confirmedAmount ?? 0;

  function exportSummary() {
    if (!value) return;
    downloadCsv(`usage-models-${date(value.from)}-${date(value.to)}.csv`,
      ['模型', '请求数', '输入 Token', '输出 Token', '已确认费用', '待核对数', '未知用量数'],
      value.models.map(b => [nameOf(data, b), b.requests, b.inputTokens, b.outputTokens, b.confirmedAmount, b.pendingReview, b.unknownUsage]));
  }

  const content = <div className="stack">
    <PageHead icon="chart" title="用量驾驶舱" sub="只统计已结束调用；待核对金额不计入确认收入，未知用量单列，不按 0 处理。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" disabled={!value} onClick={exportSummary}><Icon name="download" size={15} />导出 CSV</button>
        <button type="button" className="btn" onClick={() => onNavigate('leaderboard')}>完整排行榜</button>
      </>} />
    {usage.filters}
    {usage.error && <div className="notice is-danger" role="alert">{usage.error}<button type="button" className="link-btn" onClick={usage.reload}>重试</button></div>}
    {usage.loading && !value && <p className="secondary">正在汇总调用记录…</p>}
    {value && <>
      <StatStrip cells={[
        { label: '确认金额', value: money(value.totals.confirmedAmount), note: `${value.timezone} · ${date(value.from)} — ${date(value.to)}` },
        { label: '结束调用', value: integer(value.totals.requests), note: `${integer(value.totals.activePeople)} 人 · ${integer(value.totals.activeApplications)} 个应用` },
        { label: '待核对', value: integer(value.totals.pendingReview), note: `金额 ${money(value.totals.pendingAmount)} · 不计入收入`, tone: value.totals.pendingReview ? 'alert' : undefined },
        { label: '未知用量', value: integer(value.totals.unknownUsage), note: '上游未回传用量，Token 不计', tone: value.totals.unknownUsage ? 'alert' : undefined },
        { label: '上游失败', value: integer(value.totals.upstreamFailures), note: `转发 ${integer(value.totals.forwarded)} 次`, tone: value.totals.upstreamFailures ? 'danger' : undefined },
      ]} />

      <section className="card">
        <div className="card-head">
          <h2>每日确认金额</h2>
          <span className="card-sub">按调用结束日归档；窗口内有 {value.days.length} 天产生调用。</span>
        </div>
        <div className="card-body">
          {value.days.length === 0 ? <EmptyState title="这段时间没有已结束调用" actions={<button type="button" className="btn" onClick={usage.clear}>恢复默认 30 天</button>}>
            放宽时间范围，或确认调用是否仍在进行。
          </EmptyState>
            : value.days.length === 1 ? <div className="day-single">
              <div>
                <span>{value.days[0].key}（单日样本）</span>
                <div><b>{money(value.days[0].confirmedAmount)}</b></div>
              </div>
              <span>{integer(value.days[0].requests)} 次调用 · {compactNumber(value.days[0].inputTokens + value.days[0].outputTokens)} Token · 多日调用产生后自动展开趋势柱</span>
            </div>
              : <div className="day-chart" role="img" aria-label={`每日确认金额柱状图，共 ${value.days.length} 天，峰值 ${money(maxDay)}`}>
                {value.days.map(bucket => <div className="day-col" key={bucket.key} title={`${bucket.key} · ${money(bucket.confirmedAmount)} · ${bucket.requests} 次`}>
                  <div className="day-bar" style={{ height: `${Math.max(6, (bucket.confirmedAmount / maxDay) * 100)}%` }} />
                  <span>{bucket.key.slice(5)}</span>
                </div>)}
              </div>}
        </div>
      </section>

      <div className="split-cards">
        <section className="card">
          <div className="card-head"><h2>模型用量</h2><span className="card-sub">按确认金额排序</span></div>
          <div className="card-body tight">
            {value.models.length ? <div className="table-scroll"><table>
              <thead><tr><th scope="col">模型</th><th scope="col" className="num">调用</th><th scope="col" className="num">确认金额</th><th scope="col">占比</th></tr></thead>
              <tbody>{value.models.map(bucket => <tr key={bucket.key}>
                <td>
                  <div className="cell-main" style={{ whiteSpace: 'nowrap' }}>{nameOf(data, bucket)}</div>
                  <div className="cell-sub mono">{compactNumber(bucket.inputTokens + bucket.outputTokens)} tokens</div>
                </td>
                <td className="num mono">{integer(bucket.requests)}</td>
                <td className="num mono">{money(bucket.confirmedAmount)}</td>
                <td><ShareBar ratio={total > 0 ? bucket.confirmedAmount / total : 0} /></td>
              </tr>)}</tbody>
            </table></div> : <p className="empty-note">这段时间没有模型调用。</p>}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>人员用量</h2>
            <span className="card-sub">前 8 名</span>
            <div className="card-actions"><button type="button" className="link-btn" onClick={() => onNavigate('leaderboard')}>查看完整排行</button></div>
          </div>
          <div className="card-body tight">
            {value.people.length ? <ol className="rank-list">{value.people.slice(0, 8).map((bucket, index) => <li key={bucket.key}>
              <span className="rank-index">{index + 1}</span>
              <span className="rank-main"><b>{nameOf(data, bucket)}</b><small>{integer(bucket.requests)} 次 · {compactNumber(bucket.inputTokens + bucket.outputTokens)} tokens</small></span>
              <span className="rank-amount mono">{money(bucket.confirmedAmount)}</span>
            </li>)}</ol> : <p className="empty-note">这段时间没有人员调用。</p>}
          </div>
        </section>
      </div>

      <div className="notice is-info"><b>统计口径</b> 确认金额只统计已确认结算的调用；待核对金额在复核完成后才计入。未知用量与上游失败单独展示，避免把缺失数据当成 0。</div>
    </>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content;
}

type Dimension = 'people' | 'projects' | 'applications' | 'organizations';
type Metric = 'cost' | 'requests' | 'tokens';
const DIMENSIONS: [Dimension, string][] = [['people', '人员'], ['projects', '项目'], ['applications', '应用'], ['organizations', '组织']];
const METRICS: [Metric, string][] = [['cost', '已确认费用'], ['requests', '请求数'], ['tokens', '总 Token']];

export function LeaderboardPage({ data, page, space, onNavigate }: {
  data: PlatformSnapshot; page: string; space: Space; onNavigate: (page: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const usage = useUsage(data);
  const [dimension, setDimension] = useState<Dimension>('people');
  const [metric, setMetric] = useState<Metric>('cost');

  const metricOf = (b: UsageBucket) => metric === 'cost' ? b.confirmedAmount : metric === 'requests' ? b.requests : b.inputTokens + b.outputTokens;
  const rows = useMemo(() => {
    const src = usage.value?.[dimension] ?? [];
    return src.slice().sort((a, b) => metricOf(b) - metricOf(a));
  }, [usage.value, dimension, metric]);
  const totalMetric = rows.reduce((sum, b) => sum + metricOf(b), 0);

  function exportRows() {
    if (!usage.value) return;
    downloadCsv(`leaderboard-${dimension}-${date(usage.value.from)}-${date(usage.value.to)}.csv`,
      ['排名', '对象', '请求数', '输入 Token', '输出 Token', '已确认费用', '未知用量', '待核对'],
      rows.map((b, idx) => [idx + 1, nameOf(data, b), b.requests, b.inputTokens, b.outputTokens, b.confirmedAmount, b.unknownUsage, b.pendingReview]));
  }

  const content = <div className="stack">
    <PageHead icon="chart" title="排行榜" sub="人员 / 项目 / 应用 / 组织的完整排名；未知用量与待核对不计入确认金额，但会在明细中单列。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" disabled={!rows.length} onClick={exportRows}><Icon name="download" size={15} />导出 CSV</button>
        <button type="button" className="btn" onClick={() => onNavigate('usage')}>用量驾驶舱</button>
      </>} />
    {usage.filters}
    {usage.error && <div className="notice is-danger" role="alert">{usage.error}</div>}

    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div className="segmented" role="tablist" aria-label="排行维度">
        {DIMENSIONS.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={dimension === id}
          className={dimension === id ? 'is-active' : ''} onClick={() => setDimension(id)}>
          {label}<span className="seg-count">{usage.value?.[id]?.length ?? 0}</span>
        </button>)}
      </div>
      <div className="seg" role="group" aria-label="排序口径">
        {METRICS.map(([id, label]) => <button key={id} type="button" aria-pressed={metric === id} onClick={() => setMetric(id)}>{label}</button>)}
      </div>
    </div>

    {usage.value && <section className="card">
      <div className="card-head">
        <h2>{DIMENSIONS.find(([id]) => id === dimension)?.[1]}排行</h2>
        <span className="card-sub">{rows.length} 项 · 确认金额合计 {money(usage.value.totals.confirmedAmount)}</span>
      </div>
      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">排名</th>
            <th scope="col">对象</th>
            <th scope="col" className="num">请求数</th>
            <th scope="col" className="num">输入 / 输出 Token</th>
            <th scope="col" className="num">已确认费用</th>
            <th scope="col">占比</th>
            <th scope="col">待核对 / 未知</th>
          </tr></thead>
          <tbody>{rows.map((bucket, index) => <tr key={bucket.key || index}>
            <td><span className="rank-index">{index + 1}</span></td>
            <td><div className="cell-main">{nameOf(data, bucket)}</div></td>
            <td className="num mono">{integer(bucket.requests)}</td>
            <td className="num mono">{compactNumber(bucket.inputTokens)} / {compactNumber(bucket.outputTokens)}</td>
            <td className="num mono">{money(bucket.confirmedAmount)}</td>
            <td><ShareBar ratio={totalMetric > 0 ? metricOf(bucket) / totalMetric : 0} /></td>
            <td><div className="cell-sub">{bucket.pendingReview > 0 ? `待核对 ${bucket.pendingReview}` : '—'}{bucket.unknownUsage > 0 ? ` · 未知 ${bucket.unknownUsage}` : ''}</div></td>
          </tr>)}</tbody>
        </table></div> : <EmptyState title="这个维度暂无数据" actions={<button type="button" className="btn" onClick={usage.clear}>恢复默认筛选</button>}>
          当前查询条件下没有归属到该维度的已结束调用。
        </EmptyState>}
      </div>
    </section>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content;
}
