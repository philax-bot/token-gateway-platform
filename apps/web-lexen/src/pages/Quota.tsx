import { useState } from 'react';
import type { PlatformSnapshot, PurposeView } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, PageHead, Pill, StatStrip } from '../ui';
import { EditorDialog, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, integer, money, todayStamp } from '../format';

type Batch = PlatformSnapshot['quotaBatches'][number];
type BatchState = 'live' | 'used' | 'expired' | 'closed' | 'accounting';

const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};

function batchState(batch: Batch): BatchState {
  if (batch.accounting) return 'accounting';
  if (batch.closedAt) return 'closed';
  if (Date.parse(batch.expiresAt) <= Date.now()) return 'expired';
  if (batch.availableAmount <= 0) return 'used';
  return 'live';
}
const STATE_LABEL: Record<BatchState, string> = {
  live: '有效', used: '已用完', expired: '已到期', closed: '已关闭', accounting: '记账余额',
};
const STATE_TONE: Record<BatchState, 'ok' | 'warn' | 'neutral' | 'info'> = {
  live: 'ok', used: 'neutral', expired: 'warn', closed: 'neutral', accounting: 'info',
};

const defaultExpiry = () => new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);

export function QuotaPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space; onNavigate: (page: string) => void;
  onRefresh?: () => Promise<boolean>; onToast?: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({
    data,
    refresh: async () => (onRefresh ? onRefresh() : true),
    notify: message => onToast?.(message),
  });
  const [purposeId, setPurposeId] = useState(data.purposes[0]?.id ?? '');
  const [requesting, setRequesting] = useState<{ kind: 'personal_open' | 'personal_topup' | 'project_member_quota'; objectId: string | null; title: string; draft: FormValues } | null>(null);

  const purpose: PurposeView | undefined = data.purposes.find(item => item.id === purposeId) ?? data.purposes[0];
  const batches = purpose
    ? data.quotaBatches.filter(batch => batch.sourceId === data.actor.id && batch.purpose === purpose.purpose && batch.projectId === purpose.projectId)
    : [];
  const live = batches.filter(batch => batchState(batch) === 'live');
  const expiring = live.slice().sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0];
  const myCalls = data.callLogs.filter(log => log.subjectType === 'employee' && log.subjectId === data.actor.id);
  const pending = myCalls.filter(log => log.billableState === 'pending_review').length;
  const totalLive = live.reduce((sum, batch) => sum + batch.availableAmount, 0);
  const ribbon = live.filter(batch => batch.availableAmount > 0);
  const nameOf = (modelId: string) => data.definitions.find(definition => definition.modelId === modelId)?.name ?? modelId;
  const sourceName = (batch: Batch) => {
    const entitlement = data.entitlements.find(item => item.id === batch.entitlementId);
    if (entitlement) return entitlement.planSnapshot.name;
    if (batch.sourceBatchId) return `${data.projects.find(project => project.id === batch.projectId)?.name ?? '项目'} · 额度分配`;
    return '来源批次';
  };

  function openRequest(kind: 'personal_open' | 'personal_topup' | 'project_member_quota', objectId: string | null, title: string) {
    setRequesting({
      kind, objectId, title,
      draft: { amount: '100', expiresAt: defaultExpiry(), scenario: '', reason: '' },
    });
  }

  async function submitRequest(values: FormValues) {
    if (!requesting) return;
    setRequesting({ ...requesting, draft: values });
    const outcome = await run('approval.submit', {
      kind: requesting.kind,
      objectId: requesting.objectId,
      amount: Number(values.amount),
      expiresAt: new Date(`${values.expiresAt}T23:59:59`).toISOString(),
      scenario: String(values.scenario).trim(),
      reason: String(values.reason).trim(),
    }, { confirm: false, success: '额度申请已提交，可在「申请与审批」查看进度。' });
    if (outcome.executed) setRequesting(null);
  }

  const body = <div className="quota">
    <PageHead icon="wallet" title="我的额度" sub="按用途查看额度来源、剩余金额，以及一次调用能使用的上限。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />个人空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => openRequest(
          purpose?.projectId ? 'project_member_quota' : 'personal_open',
          purpose?.projectId ?? null,
          purpose?.projectId ? '申请项目成员额度' : '申请开通新模型与额度',
        )}>{purpose?.projectId ? '申请项目额度' : '申请开通额度'}</button>
        <button type="button" className="btn btn-primary" onClick={() => onNavigate('online')}><Icon name="spark" size={15} />去在线使用</button>
      </>} />

    <section className="card" aria-labelledby="quota-balance-title">
      <div className="card-head">
        <h2 id="quota-balance-title">余额构成</h2>
        <span className="card-sub">只统计仍有效、仍有剩余的批次；已关闭与已到期批次保留在下方表格。</span>
      </div>
      <div className="card-body">
        <div className="quota-summary">
          <div>
            <div className="quota-balance">{money(purpose?.availableAmount ?? 0)}<small>{purpose?.name ?? '未选择用途'}</small></div>
            <p className="quota-caption">
              {purpose ? <>可用 {live.length} 个批次，最近到期 {expiring ? date(expiring.expiresAt) : '无'}。
                {purpose.status !== 'ready' && ` 当前状态：${STATUS_LABEL[purpose.status] ?? purpose.status}。`}</> : '当前没有可用用途。'}
            </p>
          </div>
          <div>
            {ribbon.length > 0
              ? <>
                <div className="quota-ribbon" aria-hidden="true">
                  {ribbon.map((batch, index) => <i key={batch.id} data-tone={String(index % 4 + 1)}
                    style={{ width: `${totalLive > 0 ? (batch.availableAmount / totalLive) * 100 : 0}%` }} />)}
                </div>
                <div className="quota-legend">
                  {ribbon.map((batch, index) => <span key={batch.id}>
                    <i data-tone={String(index % 4 + 1)} aria-hidden="true" />{sourceName(batch)}
                    <b>{money(batch.availableAmount)}</b>
                  </span>)}
                </div>
              </>
              : <p className="secondary">还没有有效额度。提交开通申请或由运营分配后，这里会显示来源构成。</p>}
          </div>
        </div>
      </div>
    </section>

    <StatStrip cells={[
      { label: '当前用途可用', value: money(purpose?.availableAmount ?? 0), note: purpose?.name ?? '未选择用途' },
      { label: '有效批次', value: integer(live.length), note: '未用完且未到期' },
      { label: '单次可用上限', value: money(Math.max(0, ...(purpose?.models.map(model => model.largestBatchAmount) ?? []))), note: '按单个模型的最大来源' },
      { label: '待核对', value: integer(pending), note: '上游用量不完整', tone: pending ? 'alert' : undefined },
    ]} />

    {data.purposes.length > 1 && <section className="card" aria-labelledby="quota-purposes-title">
      <div className="card-head"><h2 id="quota-purposes-title">切换用途</h2><span className="card-sub">不同用途的余额与来源互不混用。</span></div>
      <div className="card-body">
        <div className="purpose-list">
          {data.purposes.map(item => <button key={item.id} type="button"
            className={`purpose-card ${item.id === purpose?.id ? 'is-current' : ''}`} aria-pressed={item.id === purpose?.id}
            onClick={() => setPurposeId(item.id)}>
            <span className="purpose-top">
              <span className="purpose-name">{item.name}</span>
              <Pill tone={item.status === 'ready' ? 'ok' : item.status === 'quota_insufficient' || item.status === 'no_quota' ? 'warn' : 'neutral'}>
                {STATUS_LABEL[item.status] ?? item.status}
              </Pill>
            </span>
            <span className="purpose-balance">{money(item.availableAmount)}<small>可用</small></span>
            <span className="purpose-meta">{item.models.filter(model => model.status === 'ready').length} 个模型可直接使用</span>
          </button>)}
        </div>
      </div>
    </section>}

    <section className="card" aria-labelledby="quota-batches-title">
      <div className="card-head">
        <h2 id="quota-batches-title">额度批次</h2>
        <span className="card-sub">剩余与到期以批次为准；预占先于结算。</span>
      </div>
      <div className="card-body tight">
        <div className="table-card is-flush">
          <div className="table-scroll">
            <table>
              <thead><tr>
                <th scope="col">来源</th>
                <th scope="col" className="num">剩余 / 原始</th>
                <th scope="col">到期</th>
                <th scope="col">模型范围</th>
                <th scope="col">状态</th>
                <th scope="col" className="col-actions">操作</th>
              </tr></thead>
              <tbody>
                {batches.slice().sort((a, b) => Number(batchState(b) === 'live') - Number(batchState(a) === 'live') || a.expiresAt.localeCompare(b.expiresAt)).map(batch => {
                  const state = batchState(batch);
                  return <tr key={batch.id}>
                    <td><div className="cell-main">{sourceName(batch)}</div><div className="cell-sub mono">{batch.id}</div></td>
                    <td className="num"><div className="amount">{money(batch.availableAmount)}</div><div className="amount-sub">{money(batch.totalAmount)}</div></td>
                    <td><span className="mono">{date(batch.expiresAt)}</span><div className="cell-sub">{state === 'expired' ? '已到期' : state === 'closed' ? '已关闭' : '按批次到期'}</div></td>
                    <td><div className="cell-sub">{batch.modelIds.map(nameOf).join('、') || '未标注模型'}</div></td>
                    <td><Pill tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Pill></td>
                    <td className="col-actions">
                      {batch.entitlementId
                        ? <button type="button" className="link-btn" onClick={() => openRequest('personal_topup', batch.entitlementId!, `申请追加 · ${sourceName(batch)}`)}>申请追加</button>
                        : purpose?.projectId
                          ? <button type="button" className="link-btn" onClick={() => openRequest('project_member_quota', purpose.projectId!, `申请项目额度 · ${purpose.name}`)}>申请追加</button>
                          : <span className="cell-sub">—</span>}
                    </td>
                  </tr>;
                })}
                {!batches.length && <tr><td className="empty" colSpan={6}>
                  <strong>当前用途还没有额度批次</strong>
                  运营开通或项目分配后，来源、余额与到期日会显示在这里。
                </td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>

    <p className="secondary">额度只用于在线使用与 API 调用，不自动迁移到其他用途；单次调用只能由单个来源批次扣费。</p>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{body}</div>
    : body}
    {requesting && !previewing && <EditorDialog title={requesting.title}
      fields={[
        { key: 'amount', label: '申请金额（元）', type: 'number', required: true, min: 0.01, step: '0.01' },
        { key: 'expiresAt', label: '期望到期日', type: 'date', required: true },
        { key: 'scenario', label: '使用场景', required: true, placeholder: '例如：日常编码与方案评审' },
        { key: 'reason', label: '申请说明', type: 'textarea', required: true },
      ]}
      initial={requesting.draft} submitLabel="提交申请" note="审批通过并执行后将写入新的额度批次。"
      onSubmit={submitRequest} onClose={() => setRequesting(null)} />}
    {dialog}
  </>;
}
