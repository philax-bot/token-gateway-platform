import { useEffect, useMemo, useState } from 'react';
import {
  hasPermission, reportIsoTime, reportLocalTime, usagePeriodWindow, usagePeriods,
  type Member, type PlatformSnapshot, type UsageAnalytics, type UsageAnalyticsQuery, type UsageBucket, type UsagePeriod,
} from '@ai-gateway/contracts';
import { usageAnalytics } from '../api';
import { DonutChart, GaugeChart, TrendChart } from '../charts';
import { DateField } from '../date-field';
import { AreaNav, EmptyState, PageHead, Pill, ShareBar, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, isActiveProjectManager, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { organizationPath } from '../model-readiness';
import { compactNumber, date, dateTime, integer, money, todayStamp } from '../format';
import { exportUsageCsv, exportUsageExcel, usageNameResolvers } from '../usage-export';

function calendarDays(fromIso: string, toIso: string): string[] {
  const start = reportLocalTime(new Date(fromIso)).slice(0, 10);
  const end = reportLocalTime(new Date(Math.max(Date.parse(fromIso), Date.parse(toIso) - 1))).slice(0, 10);
  const out: string[] = [];
  let cursor = Date.parse(`${start}T00:00:00+08:00`);
  const limit = Date.parse(`${end}T00:00:00+08:00`);
  while (cursor <= limit && out.length < 366) {
    out.push(reportLocalTime(new Date(cursor)).slice(0, 10));
    cursor += 86_400_000;
  }
  return out;
}

function pendingText(count: number, amount: number): string {
  if (!count) return '—';
  return amount === 0 ? `${integer(count)} 笔 · 金额待定` : `${integer(count)} 笔 · ${money(amount)}`;
}

function useUsage(data: PlatformSnapshot, isOperator: boolean) {
  const initialRange = useMemo(() => usagePeriodWindow('month'), []);
  const [period, setPeriod] = useState<UsagePeriod | 'custom'>('month');
  const [from, setFrom] = useState(() => reportLocalTime(new Date(initialRange.from)).slice(0, 16).replace('T', ' '));
  const [to, setTo] = useState(() => reportLocalTime(new Date(initialRange.to)).slice(0, 16).replace('T', ' '));
  const [organizationId, setOrganizationId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [applicationId, setApplicationId] = useState('');
  const [modelId, setModelId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [purpose, setPurpose] = useState('');
  const [applied, setApplied] = useState<UsageAnalyticsQuery>({ from: initialRange.from, to: initialRange.to });
  const [value, setValue] = useState<UsageAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exportNotice, setExportNotice] = useState('');
  const [exportBusy, setExportBusy] = useState(false);

  const invalidRange = period === 'custom' && !!from && !!to && from >= to;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    usageAnalytics(applied)
      .then(result => { if (alive) setValue(result); })
      .catch(cause => { if (alive) { setValue(null); setError(cause instanceof Error ? cause.message : '用量读取失败'); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [applied, data.revision]);

  function selectPeriod(next: UsagePeriod | 'custom') {
    setPeriod(next);
    if (next !== 'custom') {
      const range = usagePeriodWindow(next);
      setFrom(reportLocalTime(new Date(range.from)).slice(0, 16).replace('T', ' '));
      setTo(reportLocalTime(new Date(range.to)).slice(0, 16).replace('T', ' '));
      setApplied(curr => ({ ...curr, from: range.from, to: range.to }));
    }
  }

  function apply() {
    if (invalidRange) return;
    const range = period === 'custom'
      ? { from: reportIsoTime(from.replace(' ', 'T')), to: reportIsoTime(to.replace(' ', 'T')) }
      : usagePeriodWindow(period);
    setApplied({
      from: range.from,
      to: range.to,
      organizationId: organizationId || undefined,
      projectId: projectId || undefined,
      applicationId: applicationId || undefined,
      modelId: modelId || undefined,
      serviceId: isOperator && serviceId ? serviceId : undefined,
      purpose: (purpose || undefined) as UsageAnalyticsQuery['purpose'],
    });
  }

  function clear() {
    const range = usagePeriodWindow('month');
    setPeriod('month');
    setFrom(reportLocalTime(new Date(range.from)).slice(0, 16).replace('T', ' '));
    setTo(reportLocalTime(new Date(range.to)).slice(0, 16).replace('T', ' '));
    setOrganizationId('');
    setProjectId('');
    setApplicationId('');
    setModelId('');
    setServiceId('');
    setPurpose('');
    setApplied({ from: range.from, to: range.to });
  }

  async function doExport(kind: 'csv' | 'xlsx') {
    if (!value || exportBusy) return;
    setExportBusy(true);
    setExportNotice('');
    try {
      const msg = kind === 'csv'
        ? exportUsageCsv(value, data, applied)
        : await exportUsageExcel(value, data, applied);
      setExportNotice(msg);
    } catch (cause) {
      setExportNotice(cause instanceof Error ? cause.message : '导出失败，请重试。');
    } finally {
      setExportBusy(false);
    }
  }

  const filterCount = [period !== 'month', organizationId, projectId, applicationId, modelId, serviceId, purpose].filter(Boolean).length;

  const filters = <form className="filter-bar" onSubmit={e => { e.preventDefault(); apply(); }}>
    <div className="field"><span className="label">时间周期</span>
      <Select value={period} onChange={v => selectPeriod(v as UsagePeriod | 'custom')} options={[
        ...usagePeriods.map(([value, label]) => ({ value, label })),
        { value: 'custom', label: '自定义时间范围' },
      ]} />
    </div>
    {period === 'custom' && <>
      <div className="field"><span className="label">开始时间（北京时间）</span>
        <DateField id="usage-from" mode="datetime" value={from} onChange={setFrom} compact />
      </div>
      <div className="field"><span className="label">截止时间（北京时间）</span>
        <DateField id="usage-to" mode="datetime" value={to} onChange={setTo} compact />
      </div>
    </>}
    <div className="field"><span className="label">组织</span>
      <Select value={organizationId} onChange={setOrganizationId} options={[
        { value: '', label: '全部组织' },
        ...data.organizations.map(item => ({ value: item.id, label: organizationPath(data.organizations, item.id) })),
      ]} />
    </div>
    <div className="field"><span className="label">项目</span>
      <Select value={projectId} onChange={setProjectId} options={[
        { value: '', label: '全部项目' },
        ...data.projects.map(item => ({ value: item.id, label: item.name })),
      ]} />
    </div>
    <div className="field"><span className="label">应用</span>
      <Select value={applicationId} onChange={setApplicationId} options={[
        { value: '', label: '全部应用' },
        ...data.applications.map(item => ({ value: item.id, label: item.name })),
      ]} />
    </div>
    <div className="field"><span className="label">模型</span>
      <Select value={modelId} onChange={setModelId} options={[
        { value: '', label: '全部模型' },
        ...data.definitions.map(model => ({ value: model.modelId, label: model.name })),
      ]} />
    </div>
    {isOperator && <div className="field"><span className="label">服务来源</span>
      <Select value={serviceId} onChange={setServiceId} options={[
        { value: '', label: '全部服务' },
        ...data.services.map(svc => ({ value: svc.id, label: svc.name })),
      ]} />
    </div>}
    <div className="field"><span className="label">用途</span>
      <Select value={purpose} onChange={setPurpose} options={[
        { value: '', label: '全部用途' },
        { value: 'personal', label: '个人' },
        { value: 'project', label: '项目' },
        { value: 'application', label: '应用' },
      ]} />
    </div>
    {invalidRange && <div className="notice is-warn is-full" role="alert">自定义开始时间必须早于截止时间。</div>}
    <div className="filter-bar-foot">
      <span>{filterCount ? `已设置 ${filterCount} 项筛选条件` : '默认本月至今（北京时间）'}</span>
      <span className="grow" />
      <button type="button" className="btn btn-sm" disabled={!filterCount} onClick={clear}>清除筛选</button>
      <button type="submit" className="btn btn-sm btn-primary" disabled={loading || invalidRange}>{loading ? '查询中…' : '查询'}</button>
    </div>
  </form>;

  return { value, loading, error, filters, applied, reload: () => setApplied({ ...applied }), clear, doExport, exportBusy, exportNotice };
}

/* ---------- 计费与成本报表（UsageCostReport） ---------- */
type CostDim = 'days' | 'organizations' | 'projects' | 'applications' | 'people' | 'models' | 'services';
const COST_DIMS: { value: CostDim; label: string }[] = [
  { value: 'days', label: '逐日' },
  { value: 'organizations', label: '组织' },
  { value: 'projects', label: '项目' },
  { value: 'applications', label: '应用' },
  { value: 'people', label: '人员' },
  { value: 'models', label: '模型' },
  { value: 'services', label: '服务来源' },
];

function CostReportSection({ report, data }: { report: UsageAnalytics; data: PlatformSnapshot }) {
  const [dim, setDim] = useState<CostDim>('models');
  const cost = report.totals.cost;
  if (!cost) return null;
  const names = usageNameResolvers(data);
  const rows = report[dim] ?? [];
  const labelFor = (key: string) => {
    if (dim === 'days') return key;
    if (dim === 'organizations') return names.organization(key);
    if (dim === 'projects') return names.project(key);
    if (dim === 'applications') return names.application(key) ?? '未识别应用';
    if (dim === 'people') return names.subject(key);
    if (dim === 'models') return names.model(key);
    return names.service(key);
  };

  return <section className="card">
    <div className="card-head">
      <h2>计费与成本报表</h2>
      <span className="card-sub">配置价格估算，非供应商账单；差额仅比较同一批计费与成本均已知的调用</span>
      <div className="card-actions" style={{ minWidth: 150 }}>
        <Select value={dim} onChange={v => setDim(v as CostDim)} options={COST_DIMS} />
      </div>
    </div>
    <div className="card-body">
      <StatStrip inCard cells={[
        { label: '已确认计费', value: money(report.totals.confirmedAmount), note: `已结束 ${integer(report.totals.requests)} 次` },
        { label: '已知估算成本', value: cost.unknownRequests < report.totals.requests || report.totals.requests === 0 ? money(cost.knownAmount) : '—', note: `成本未知 ${integer(cost.unknownRequests)} 条`, tone: cost.unknownRequests > 0 ? 'alert' : undefined },
        { label: '同批可比计费 / 成本', value: cost.comparableRequests ? `${money(cost.comparableBilledAmount)} / ${money(cost.comparableCostAmount)}` : '—', note: `同批 ${integer(cost.comparableRequests)} 条调用`, isText: true },
        { label: '可比差额', value: cost.comparableRequests ? money(cost.differenceAmount) : '—', note: '可比计费 − 可比成本，非财务利润', tone: cost.comparableRequests && cost.differenceAmount < 0 ? 'danger' : undefined },
      ]} />
      <div className="table-scroll" style={{ marginTop: 14 }}><table>
        <thead><tr>
          <th>主体</th>
          <th className="num">请求</th>
          <th className="num">已确认计费</th>
          <th className="num">已知估算成本</th>
          <th className="num">成本未知</th>
          <th className="num">可比计费 / 成本</th>
          <th className="num">可比差额</th>
        </tr></thead>
        <tbody>{rows.length ? rows.map(row => {
          const rc = row.cost;
          const knownCost = (rc && rc.unknownRequests < row.requests) || row.requests === 0 ? money(rc?.knownAmount ?? 0) : '—';
          return <tr key={row.key || 'empty'}>
            <td><div className="cell-main">{labelFor(row.key)}</div></td>
            <td className="num mono">{integer(row.requests)}</td>
            <td className="num mono">{money(row.confirmedAmount)}</td>
            <td className="num mono">{knownCost}</td>
            <td className="num mono">{integer(rc?.unknownRequests ?? row.requests)}</td>
            <td className="num mono">{rc?.comparableRequests ? `${money(rc.comparableBilledAmount)} / ${money(rc.comparableCostAmount)}` : '—'}</td>
            <td className="num mono">{rc?.comparableRequests ? money(rc.differenceAmount) : '—'}</td>
          </tr>;
        }) : <tr><td colSpan={7} className="muted">该维度暂无数据</td></tr>}</tbody>
      </table></div>
    </div>
  </section>;
}

export function UsagePage({ data, page, space, onNavigate }: {
  data: PlatformSnapshot; page: string; space: Space; onNavigate: (page: string) => void;
}) {
  const nav = useNav();
  const actor = data.actor as Member;
  const canReadAll = hasPermission(actor, 'usage.read.all');
  const isPM = isActiveProjectManager(data);
  const area = areaOf(page, space);
  const badges = pageBadges(data);

  if (!canReadAll) {
    return <div className="card"><EmptyState icon="lock" title="没有全量用量驾驶舱权限"
      actions={<>
        {isPM && <button type="button" className="btn btn-primary" onClick={() => nav.navigate('leaderboard', { space: 'personal' })}>查看项目用量</button>}
        <button type="button" className="btn" onClick={() => nav.navigate('quota', { space: 'personal' })}>查看我的额度</button>
        <button type="button" className="btn" onClick={() => nav.navigate('calls', { space: 'personal' })}>查看调用记录</button>
      </>}>
      用量驾驶舱仅供具备全量用量查看权限的运营人员使用。
    </EmptyState></div>;
  }

  const usage = useUsage(data, true);
  const value = usage.value;
  const names = useMemo(() => usageNameResolvers(data), [data]);
  const [userMetric, setUserMetric] = useState<'cost' | 'tokens' | 'requests'>('cost');
  const [attrTab, setAttrTab] = useState<'organizations' | 'projects' | 'applications'>('organizations');

  const drillCalls = (extra: Record<string, string>) => {
    nav.navigate('calls', {
      space: 'operations',
      filter: {
        ...(usage.applied.from ? { from: usage.applied.from } : {}),
        ...(usage.applied.to ? { to: usage.applied.to } : {}),
        ...(usage.applied.organizationId ? { organizationId: usage.applied.organizationId } : {}),
        ...(usage.applied.projectId ? { projectId: usage.applied.projectId } : {}),
        ...(usage.applied.modelId ? { modelId: usage.applied.modelId } : {}),
        ...(usage.applied.serviceId ? { serviceId: usage.applied.serviceId } : {}),
        ...(usage.applied.purpose ? { purpose: usage.applied.purpose } : {}),
        ...extra,
      },
      returnLabel: '返回用量驾驶舱',
      returnPage: 'usage',
      returnSpace: 'operations',
    });
  };

  const trendPoints = useMemo(() => {
    if (!value) return [];
    const byDay = new Map(value.days.map(d => [d.key, d]));
    return calendarDays(value.from, value.to).map(day => ({
      day,
      amount: byDay.get(day)?.confirmedAmount ?? 0,
      calls: byDay.get(day)?.requests ?? 0,
    }));
  }, [value]);

  const donutSegments = useMemo(() => {
    if (!value || !value.models.length) return [];
    const totalAmt = value.totals.confirmedAmount || 0;
    const sorted = value.models.slice().sort((a, b) => b.confirmedAmount - a.confirmedAmount);
    const top = sorted.slice(0, 3);
    const rest = sorted.slice(3);
    const segs = top.map(m => ({
      label: names.model(m.key),
      value: money(m.confirmedAmount),
      ratio: totalAmt > 0 ? m.confirmedAmount / totalAmt : 0,
    }));
    if (rest.length) {
      const restAmt = rest.reduce((s, m) => s + m.confirmedAmount, 0);
      segs.push({ label: `其他 ${rest.length} 个模型`, value: money(restAmt), ratio: totalAmt > 0 ? restAmt / totalAmt : 0 });
    }
    return segs;
  }, [value, names]);

  const entitledMemberIds = useMemo(() => new Set(data.entitlements.filter(e => e.status === 'active' && Date.parse(e.expiresAt) > Date.now()).map(e => e.memberId)), [data.entitlements]);
  const memberIds = useMemo(() => new Set(data.members.map(m => m.id)), [data.members]);
  const knownPeople = useMemo(() => (value?.people ?? []).filter(b => memberIds.has(b.key)), [value, memberIds]);
  const unknownPeople = useMemo(() => (value?.people ?? []).filter(b => !memberIds.has(b.key)), [value, memberIds]);
  const activeEntitled = knownPeople.filter(p => entitledMemberIds.has(p.key)).length;
  const inactiveEntitled = Math.max(0, entitledMemberIds.size - activeEntitled);

  const rankedPeople = useMemo(() => {
    const score = (b: UsageBucket) => userMetric === 'cost' ? b.confirmedAmount : userMetric === 'tokens' ? b.inputTokens + b.outputTokens : b.requests;
    return knownPeople.slice().sort((a, b) => score(b) - score(a));
  }, [knownPeople, userMetric]);

  const attrRows = (value?.[attrTab] ?? []).filter(b => b.key !== '');
  const unattributedOrgCalls = attrTab === 'organizations' ? (value?.organizations.find(b => b.key === '')?.requests ?? 0) : 0;
  const attrTotal = value?.totals.confirmedAmount ?? 0;

  const content = <div className="stack">
    <PageHead icon="chart" title="用量驾驶舱" sub="只统计已结束调用；待核对金额不计入确认收入，未知用量与成本未知单列。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" disabled={!value || usage.exportBusy} onClick={() => void usage.doExport('csv')}><Icon name="download" size={15} />导出 CSV</button>
        <button type="button" className="btn" disabled={!value || usage.exportBusy} onClick={() => void usage.doExport('xlsx')}><Icon name="download" size={15} />导出 Excel</button>
      </>} />
    {usage.filters}
    {usage.exportNotice && <div className="notice is-info" role="status">{usage.exportNotice}</div>}
    {usage.error && <div className="notice is-danger" role="alert">{usage.error}<button type="button" className="link-btn" onClick={usage.reload}>重试</button></div>}
    {usage.loading && !value && <p className="secondary">正在汇总调用记录…</p>}
    {value && <>
      <StatStrip cells={[
        { label: '已确认费用', value: money(value.totals.confirmedAmount), note: `${value.timezone} · ${date(value.from)} — ${date(value.to)}` },
        {
          label: '已结束调用',
          value: integer(value.totals.requests),
          note: `人均 ${value.totals.activePeople ? (value.totals.requests / value.totals.activePeople).toFixed(1) : '0'} 次 · 异常 ${integer(value.totals.errors)}`,
          onClick: () => drillCalls({}),
        },
        {
          label: '活跃人员',
          value: `${integer(activeEntitled)} / ${integer(entitledMemberIds.size)}`,
          note: `应用 ${integer(value.totals.activeApplications)} · Token ${compactNumber(value.totals.inputTokens + value.totals.outputTokens)}（缓存 ${compactNumber(value.totals.cachedInputTokens)}）`,
        },
        {
          label: '待核对费用',
          value: integer(value.totals.pendingReview),
          note: pendingText(value.totals.pendingReview, value.totals.pendingAmount),
          tone: value.totals.pendingReview ? 'alert' : undefined,
          onClick: () => drillCalls({ billableState: 'pending_review' }),
        },
        {
          label: '上游故障 / 未知用量',
          value: `${integer(value.totals.upstreamFailures)} / ${integer(value.totals.unknownUsage)}`,
          note: `已转发 ${integer(value.totals.forwarded)} 次`,
          tone: value.totals.upstreamFailures || value.totals.unknownUsage ? 'danger' : undefined,
          onClick: () => drillCalls({ resultGroup: 'errors' }),
        },
      ]} />

      <section className="card">
        <div className="card-head">
          <h2>每日费用与调用趋势</h2>
          <span className="card-sub">按北京时间调用结束日归档；无流量日已补零展示（共 {trendPoints.length} 天）</span>
        </div>
        <div className="card-body">
          <TrendChart label="每日费用与请求趋势" points={trendPoints} formatAmount={money} formatCalls={integer} />
          {value.days.length > 0 && <details className="disclosure" style={{ marginTop: 12 }}>
            <summary>逐日数值明细（{value.days.length} 天有调用）</summary>
            <div className="table-scroll"><table>
              <thead><tr><th>日期</th><th className="num">请求</th><th className="num">输入 / 输出 / 缓存 Token</th><th className="num">已确认费用</th><th>待核对</th></tr></thead>
              <tbody>{value.days.map(d => <tr key={d.key}>
                <td className="mono">{d.key}</td>
                <td className="num mono">{integer(d.requests)}</td>
                <td className="num mono">{compactNumber(d.inputTokens)} / {compactNumber(d.outputTokens)} / {compactNumber(d.cachedInputTokens)}</td>
                <td className="num mono">{money(d.confirmedAmount)}</td>
                <td>{pendingText(d.pendingReview, d.pendingAmount)}</td>
              </tr>)}</tbody>
            </table></div>
          </details>}
        </div>
      </section>

      <div className="split-cards">
        <section className="card">
          <div className="card-head">
            <h2>模型费用结构</h2>
            <div className="card-actions"><button type="button" className="link-btn" onClick={() => onNavigate('models')}>模型配置</button></div>
          </div>
          <div className="card-body">
            <DonutChart label="模型费用分布" centerValue={money(value.totals.confirmedAmount)} centerCaption="已确认费用" segments={donutSegments} />
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>人员活跃度</h2>
            <span className="card-sub">已开通有效个人权益人员在本期的使用比例</span>
          </div>
          <div className="card-body">
            <GaugeChart
              label="人员活跃度"
              ratio={entitledMemberIds.size > 0 ? activeEntitled / entitledMemberIds.size : 0}
              valueText={entitledMemberIds.size > 0 ? `${((activeEntitled / entitledMemberIds.size) * 100).toFixed(1)}%` : '0%'}
              caption={`${activeEntitled} / ${entitledMemberIds.size} 人活跃`}
              boxes={[
                { label: '本期有调用', value: `${integer(activeEntitled)} 人` },
                { label: '本期无调用', value: `${integer(inactiveEntitled)} 人` },
              ]}
            />
          </div>
        </section>
      </div>

      <div className="split-cards">
        <section className="card">
          <div className="card-head">
            <h2>人员用量（前 8 名）</h2>
            <div className="card-actions">
              <div className="seg" role="group" aria-label="人员排序口径">
                <button type="button" aria-pressed={userMetric === 'cost'} onClick={() => setUserMetric('cost')}>费用</button>
                <button type="button" aria-pressed={userMetric === 'tokens'} onClick={() => setUserMetric('tokens')}>Token</button>
                <button type="button" aria-pressed={userMetric === 'requests'} onClick={() => setUserMetric('requests')}>请求</button>
              </div>
              <button type="button" className="link-btn" onClick={() => nav.navigate('leaderboard', { space: 'operations', targetId: 'people' })}>完整排行</button>
            </div>
          </div>
          <div className="card-body tight">
            {rankedPeople.length ? <div className="table-scroll"><table>
              <thead><tr><th>人员</th><th className="num">费用 / 请求</th><th>占比</th><th className="col-actions">操作</th></tr></thead>
              <tbody>
                {rankedPeople.slice(0, 8).map(b => {
                  const member = data.members.find(m => m.id === b.key);
                  const ratio = value.totals.confirmedAmount > 0 ? b.confirmedAmount / value.totals.confirmedAmount : 0;
                  return <tr key={b.key}>
                    <td>
                      <button type="button" className="link-btn" onClick={() => drillCalls({ subjectId: b.key })}>{names.subject(b.key)}</button>
                      <div className="cell-sub">{member ? `${member.directoryId} · ${organizationPath(data.organizations, member.organizationId)}` : b.key}</div>
                    </td>
                    <td className="num mono">{money(b.confirmedAmount)}<div className="cell-sub">{integer(b.requests)} 次 · {compactNumber(b.inputTokens + b.outputTokens)} Token</div></td>
                    <td><ShareBar ratio={ratio} /></td>
                    <td className="col-actions"><button type="button" className="link-btn" onClick={() => nav.navigate('onboarding', { space: 'operations', targetId: b.key })}>额度</button></td>
                  </tr>;
                })}
                {rankedPeople.length > 8 && <tr>
                  <td colSpan={4} className="muted">其余 {rankedPeople.length - 8} 人 · 合计 {money(rankedPeople.slice(8).reduce((s, b) => s + b.confirmedAmount, 0))}</td>
                </tr>}
              </tbody>
            </table></div> : <p className="empty-note">这段时间没有人员调用。</p>}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>归属排名</h2>
            <div className="card-actions">
              <div className="seg" role="tablist" aria-label="归属维度">
                <button type="button" role="tab" aria-selected={attrTab === 'organizations'} onClick={() => setAttrTab('organizations')}>组织</button>
                <button type="button" role="tab" aria-selected={attrTab === 'projects'} onClick={() => setAttrTab('projects')}>项目</button>
                <button type="button" role="tab" aria-selected={attrTab === 'applications'} onClick={() => setAttrTab('applications')}>应用</button>
              </div>
              <button type="button" className="link-btn" onClick={() => nav.navigate('leaderboard', { space: 'operations', targetId: attrTab })}>完整排行榜</button>
            </div>
          </div>
          <div className="card-body tight">
            {attrRows.length ? <div className="table-scroll"><table>
              <thead><tr><th>对象</th><th className="num">已确认费用</th><th>占比</th><th className="col-actions">入口</th></tr></thead>
              <tbody>{attrRows.slice(0, 5).map(b => <tr key={b.key}>
                <td>
                  <button type="button" className="link-btn" onClick={() => drillCalls(
                    attrTab === 'organizations' ? { organizationId: b.key } : attrTab === 'projects' ? { projectId: b.key } : { subjectId: b.key },
                  )}>
                    {attrTab === 'organizations' ? names.organization(b.key) : attrTab === 'projects' ? names.project(b.key) : names.application(b.key) ?? b.key}
                  </button>
                  <div className="cell-sub mono">{integer(b.requests)} 次请求</div>
                </td>
                <td className="num mono">{money(b.confirmedAmount)}</td>
                <td><ShareBar ratio={attrTotal > 0 ? b.confirmedAmount / attrTotal : 0} /></td>
                <td className="col-actions">
                  <button type="button" className="link-btn" onClick={() => nav.navigate(
                    attrTab === 'organizations' ? 'members' : attrTab === 'projects' ? 'projects' : 'applications',
                    { space: 'operations', targetId: b.key },
                  )}>{attrTab === 'organizations' ? '成员' : '详情'}</button>
                </td>
              </tr>)}</tbody>
            </table></div> : <p className="empty-note">当前维度暂无调用。</p>}
            {unattributedOrgCalls > 0 && <p className="secondary" style={{ padding: '8px 16px' }}>另有 {integer(unattributedOrgCalls)} 次调用没有组织归属。</p>}
          </div>
        </section>
      </div>

      <CostReportSection report={value} data={data} />

      <section className="card">
        <div className="card-head">
          <h2>数据质量与采集口径</h2>
          <div className="card-actions"><button type="button" className="link-btn" onClick={() => onNavigate('monitoring')}>检查监控采集</button></div>
        </div>
        <div className="card-body">
          <dl className="kv-grid">
            <div><dt>采集状态</dt><dd><Pill tone={data.callDataQuality === 'collection_failed' ? 'bad' : 'ok'}>{data.callDataQuality === 'collection_failed' ? '采集异常' : '采集正常'}</Pill></dd></div>
            <div><dt>最近读取</dt><dd className="mono">{dateTime(value.collectedAt)}</dd></div>
            <div><dt>用量未知记录</dt><dd className="mono">{integer(value.totals.unknownUsage)} 条</dd></div>
            <div><dt>待核对记录</dt><dd><button type="button" className="link-btn mono" onClick={() => drillCalls({ billableState: 'pending_review' })}>{pendingText(value.totals.pendingReview, value.totals.pendingAmount)}</button></dd></div>
            <div><dt>未识别身份</dt><dd className="mono">{integer(unknownPeople.reduce((s, b) => s + b.requests, 0))} 次请求 / {unknownPeople.length} 个主体</dd></div>
            <div><dt>本期无调用人员</dt><dd className="mono">{integer(inactiveEntitled)} 人</dd></div>
          </dl>
        </div>
      </section>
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
  const nav = useNav();
  const actor = data.actor as Member;
  const canReadAll = hasPermission(actor, 'usage.read.all');
  const isPM = isActiveProjectManager(data);
  const area = areaOf(page, space);
  const badges = pageBadges(data);

  if (!canReadAll && !isPM) {
    return <div className="card"><EmptyState icon="lock" title="没有排行查看权限"
      actions={<button type="button" className="btn" onClick={() => nav.navigate('quota', { space: 'personal' })}>查看我的额度</button>}>
      排行榜仅供运营人员或项目经理查看。
    </EmptyState></div>;
  }

  const usage = useUsage(data, canReadAll);
  const names = useMemo(() => usageNameResolvers(data), [data]);
  const availableDims = canReadAll ? DIMENSIONS : DIMENSIONS.filter(([id]) => id === 'people' || id === 'projects');
  const [dimension, setDimension] = useState<Dimension>(canReadAll ? 'people' : 'projects');
  const [metric, setMetric] = useState<Metric>('cost');

  useEffect(() => {
    if (nav.targetId && availableDims.some(([id]) => id === nav.targetId)) {
      setDimension(nav.targetId as Dimension);
      nav.clearTarget();
    }
  }, [nav.targetId]);

  const memberIds = useMemo(() => new Set(data.members.map(m => m.id)), [data.members]);
  const appIds = useMemo(() => new Set(data.applications.map(a => a.id)), [data.applications]);

  const metricOf = (b: UsageBucket) => metric === 'cost' ? b.confirmedAmount : metric === 'requests' ? b.requests : b.inputTokens + b.outputTokens;
  const rows = useMemo(() => {
    let src = usage.value?.[dimension] ?? [];
    if (dimension === 'people') src = src.filter(b => memberIds.has(b.key));
    if (dimension === 'applications') src = src.filter(b => appIds.has(b.key));
    return src.slice().sort((a, b) => metricOf(b) - metricOf(a));
  }, [usage.value, dimension, metric, memberIds, appIds]);

  const totalMetric = rows.reduce((sum, b) => sum + metricOf(b), 0);
  const labelFor = (b: UsageBucket) => {
    if (dimension === 'people') return names.subject(b.key);
    if (dimension === 'projects') return names.project(b.key);
    if (dimension === 'applications') return names.application(b.key) ?? b.key;
    return names.organization(b.key);
  };

  function drillRow(b: UsageBucket) {
    const extra: Record<string, string> = dimension === 'people' || dimension === 'applications'
      ? { subjectId: b.key }
      : dimension === 'projects' ? { projectId: b.key } : { organizationId: b.key };
    nav.navigate('calls', {
      space: canReadAll ? 'operations' : 'personal',
      filter: {
        ...(usage.applied.from ? { from: usage.applied.from } : {}),
        ...(usage.applied.to ? { to: usage.applied.to } : {}),
        ...extra,
      },
      returnLabel: '返回排行榜',
      returnPage: 'leaderboard',
      returnSpace: space,
    });
  }

  const top1 = rows[0];
  const content = <div className="stack">
    <PageHead icon="chart" title={canReadAll ? '排行榜' : '项目用量'} sub={canReadAll
      ? '人员 / 项目 / 应用 / 组织的完整排名；未知用量与待核对不计入确认金额，但会在明细中单列。'
      : '仅显示你担任项目经理的活跃项目范围内的用量统计。'}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" disabled={!usage.value || usage.exportBusy} onClick={() => void usage.doExport('csv')}><Icon name="download" size={15} />导出 CSV</button>
        <button type="button" className="btn" disabled={!usage.value || usage.exportBusy} onClick={() => void usage.doExport('xlsx')}><Icon name="download" size={15} />导出 Excel</button>
        {canReadAll && <button type="button" className="btn" onClick={() => onNavigate('usage')}>用量驾驶舱</button>}
      </>} />
    {usage.filters}
    {usage.exportNotice && <div className="notice is-info" role="status">{usage.exportNotice}</div>}
    {usage.error && <div className="notice is-danger" role="alert">{usage.error}</div>}

    <div className="row" style={{ justifyContent: 'space-between' }}>
      <div className="segmented" role="tablist" aria-label="排行维度">
        {availableDims.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={dimension === id}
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
        <h2>{availableDims.find(([id]) => id === dimension)?.[1]}排行</h2>
        <span className="card-sub">
          {rows.length} 项{top1 ? ` · 首位：${labelFor(top1)}（${money(top1.confirmedAmount)}）` : ''}
        </span>
      </div>
      <div className="card-body tight">
        {rows.length ? <>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">排名</th>
              <th scope="col">对象</th>
              <th scope="col" className="num">请求数</th>
              <th scope="col" className="num">输入 / 输出 Token</th>
              <th scope="col" className="num">已确认费用</th>
              <th scope="col">占比</th>
              <th scope="col">异常 / 上游故障</th>
              <th scope="col">待核对</th>
              <th scope="col">最近活跃</th>
              <th scope="col" className="col-actions">操作</th>
            </tr></thead>
            <tbody>{rows.map((bucket, index) => {
              const member = dimension === 'people' ? data.members.find(m => m.id === bucket.key) : undefined;
              const errPct = bucket.requests > 0 ? ((bucket.errors / bucket.requests) * 100).toFixed(1) : '0.0';
              const upPct = bucket.forwarded > 0 ? ((bucket.upstreamFailures / bucket.forwarded) * 100).toFixed(1) : '0.0';
              return <tr key={bucket.key || index}>
                <td><span className="rank-index">{index + 1}</span></td>
                <td>
                  <button type="button" className="link-btn" onClick={() => drillRow(bucket)}>{labelFor(bucket)}</button>
                  {member && <div className="cell-sub">{member.directoryId} · {organizationPath(data.organizations, member.organizationId)}</div>}
                </td>
                <td className="num mono">{integer(bucket.requests)}</td>
                <td className="num mono">{compactNumber(bucket.inputTokens)} / {compactNumber(bucket.outputTokens)}</td>
                <td className="num mono">{money(bucket.confirmedAmount)}</td>
                <td><ShareBar ratio={totalMetric > 0 ? metricOf(bucket) / totalMetric : 0} /></td>
                <td className="mono">{bucket.errors} ({errPct}%)<div className="cell-sub">上游 {bucket.upstreamFailures} ({upPct}%)</div></td>
                <td>{pendingText(bucket.pendingReview, bucket.pendingAmount)}</td>
                <td className="mono">{bucket.lastActiveAt ? dateTime(bucket.lastActiveAt) : '—'}</td>
                <td className="col-actions">
                  <button type="button" className="link-btn" onClick={() => {
                    if (dimension === 'people') nav.navigate('onboarding', { space: 'operations', targetId: bucket.key });
                    else if (dimension === 'projects') nav.navigate('projects', { space, targetId: bucket.key });
                    else if (dimension === 'applications') nav.navigate('applications', { space, targetId: bucket.key });
                    else nav.navigate('members', { space: 'operations', targetId: bucket.key });
                  }}>{dimension === 'organizations' ? '成员' : '额度 / 详情'}</button>
                </td>
              </tr>;
            })}</tbody>
          </table></div>
          <dl className="kv-grid" style={{ padding: '14px 20px', borderTop: '1px solid var(--line)' }}>
            <div><dt>已确认费用合计</dt><dd className="mono">{money(rows.reduce((s, r) => s + r.confirmedAmount, 0))}</dd></div>
            <div><dt>已结束请求合计</dt><dd className="mono">{integer(rows.reduce((s, r) => s + r.requests, 0))}</dd></div>
            <div><dt>Token 合计</dt><dd className="mono">{compactNumber(rows.reduce((s, r) => s + r.inputTokens + r.outputTokens, 0))}</dd></div>
            <div><dt>待核对合计</dt><dd className="mono">{pendingText(rows.reduce((s, r) => s + r.pendingReview, 0), rows.reduce((s, r) => s + r.pendingAmount, 0))}</dd></div>
          </dl>
        </> : <EmptyState title="这个维度暂无数据" actions={<button type="button" className="btn" onClick={usage.clear}>恢复默认筛选</button>}>
          当前查询条件下没有归属到该维度的已结束调用。
        </EmptyState>}
      </div>
    </section>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content;
}
