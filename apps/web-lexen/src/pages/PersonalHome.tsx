import { useEffect, useMemo, useState } from 'react';
import type { ModelDefinition, ModelKind, PlatformSnapshot } from '@ai-gateway/contracts';
import { queryCalls } from '../api';
import { Icon } from '../icons';
import { AreaNav, ModelMark, PageHead, Pill, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import {
  approvalKindLabel, dateTime, humanizeNotice, integer, isResponsibleForApproval, money, relative,
} from '../format';

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'neutral'> = {
  ready: 'ok', quota_insufficient: 'warn', no_quota: 'warn', model_unavailable: 'neutral', price_unconfigured: 'neutral', not_open: 'neutral',
};
const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};
const APPROVAL_STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'info' | 'neutral' }> = {
  pending: { label: '待审批', tone: 'warn' },
  approved: { label: '待生效', tone: 'info' },
  effective: { label: '已生效', tone: 'ok' },
  rejected: { label: '已驳回', tone: 'bad' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
  failed: { label: '执行失败', tone: 'bad' },
  closed: { label: '已关闭', tone: 'neutral' },
};

export function PersonalHome({ data, onNavigate, space, page, onUseModel }: {
  data: PlatformSnapshot; onNavigate: (page: string) => void; space: Space; page: string;
  onUseModel: (purposeId: string, modelId: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [hasCompletedCall, setHasCompletedCall] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    queryCalls({ subjectType: 'employee', subjectId: data.actor.id, outcome: 'completed', limit: 1 })
      .then(res => { if (alive) setHasCompletedCall(res.items.length > 0); })
      .catch(() => { if (alive) setHasCompletedCall(null); });
    return () => { alive = false; };
  }, [data.actor.id, data.revision]);

  const purpose = data.purposes.find(item => item.id === nav.purposeId) ?? data.purposes[0];
  const myNotifications = useMemo(() =>
    data.notifications
      .filter(notification => notification.recipientId === data.actor.id)
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  [data.notifications, data.actor.id]);
  const unread = myNotifications.filter(n => !n.readAt);

  const purposeModels = purpose?.models ?? [];
  const models = uniqueModels(data.definitions, purposeModels.map(model => model.modelId));
  const modelStatus = new Map(purposeModels.map(model => [model.modelId, model.status]));
  const ready = purposeModels.filter(model => model.status === 'ready');
  const readyChat = ready.filter(model => (data.definitions.find(d => d.modelId === model.modelId)?.kind ?? 'chat') === 'chat');
  const firstReadyChat = readyChat[0];
  const firstReadyAny = ready[0];

  const myRecentCalls = data.callLogs.filter(log => log.subjectType === 'employee' && log.subjectId === data.actor.id);
  const pendingReview = myRecentCalls.filter(log => log.billableState === 'pending_review').length;

  const myApprovals = useMemo(() =>
    data.approvals
      .filter(a => a.applicantId === data.actor.id)
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  [data.approvals, data.actor.id]);

  const inFlightApproval = purpose
    ? myApprovals.find(a =>
      ['pending', 'approved', 'failed'].includes(a.status)
      && (purpose.projectId
        ? a.objectId === purpose.projectId
        : (a.kind === 'personal_open' || a.kind === 'personal_topup')))
    : undefined;

  const incomingActionApproval = useMemo(() =>
    data.approvals.find(a => ['pending', 'approved', 'failed'].includes(a.status) && isResponsibleForApproval(data, a)),
  [data]);

  const ownedActiveApp = useMemo(() =>
    data.applications.find(app => app.ownerId === data.actor.id && app.active),
  [data.applications, data.actor.id]);

  const activePersonalKeys = data.keys.filter(k => k.ownerId === data.actor.id && k.purpose === 'personal' && k.status === 'active').length;

  const blockedByModel = Boolean(purpose && (purpose.status === 'model_unavailable' || purpose.status === 'price_unconfigured'));
  const firstTime = hasCompletedCall === false;

  function heroAction() {
    if (!purpose) return null;
    if (inFlightApproval) {
      return <button type="button" className="btn btn-on-ink" onClick={() => nav.navigate('approvals', { targetId: inFlightApproval.id })}>
        查看申请进度
      </button>;
    }
    if (purpose.status === 'ready' && firstReadyAny) {
      return <button type="button" className="btn btn-on-ink"
        onClick={() => onUseModel(purpose.id, (firstReadyChat ?? firstReadyAny).modelId)}>
        {firstReadyChat ? (firstTime ? '完成第一次在线试用' : '直接试用一次') : '打开多模态工作台'}
      </button>;
    }
    if (purpose.status === 'not_open') {
      return <button type="button" className="btn btn-on-ink" onClick={() => { nav.setPurposeId(purpose.id); onNavigate('quota'); }}>
        申请开通
      </button>;
    }
    if (purpose.status === 'no_quota' || purpose.status === 'quota_insufficient') {
      return <button type="button" className="btn btn-on-ink" onClick={() => { nav.setPurposeId(purpose.id); onNavigate('quota'); }}>
        查看并申请额度
      </button>;
    }
    if (blockedByModel) {
      return <button type="button" className="btn btn-on-ink" onClick={() => { nav.setPurposeId(purpose.id); onNavigate('available'); }}>
        查看可用模型状态
      </button>;
    }
    return <button type="button" className="btn btn-on-ink" onClick={() => onNavigate('quota')}>查看额度来源</button>;
  }

  const heroLead = !purpose
    ? ''
    : inFlightApproval
      ? `你的「${approvalKindLabel(inFlightApproval.kind)}」申请正在处理中（${APPROVAL_STATUS[inFlightApproval.status]?.label ?? inFlightApproval.status}），生效后即可使用。`
      : purpose.status === 'ready'
        ? firstTime
          ? '你已就绪，点击下方按钮即可在不创建密钥的情况下完成第一次模型调用；先预占后结算，请求编号全程可追溯。'
          : firstReadyChat
            ? '余额来自有效额度批次，先预占后结算；同一请求编号可在调用记录中追溯。'
            : '当前用途仅开放非对话类多模态模型，可前往多模态工作台提交任务。'
        : blockedByModel
          ? '当前用途已分配额度，但对应模型暂不可用或价格尚未确认，请联系企业运营完善后使用。'
          : '当前用途还没有可直接使用的模型或有效余额，前往「我的额度」即可查看来源或提交申请。';

  const content = <div className="personal-home">
    <PageHead
      icon="home"
      title={purpose ? `${data.actor.name}，你好` : '开始使用'}
      sub="你当前可用的模型与额度。在线使用不需要先创建密钥。"
      actions={<>
        <button type="button" className="btn" onClick={() => onNavigate('multimodal')}>多模态工作台</button>
        <button type="button" className="btn btn-primary" onClick={() => onNavigate('online')}><Icon name="spark" size={15} />去在线使用</button>
      </>}
    />

    {purpose && <section className="hero" aria-labelledby="personal-hero">
      <div className="hero-grid">
        <div>
          <span className="hero-eyebrow"><i aria-hidden="true" />{firstTime ? '首次上手 · 本次使用用途' : '本次使用用途'}</span>
          <h2 id="personal-hero">{purpose.name}</h2>
          <p className="hero-lead">{heroLead}</p>
          <div className="hero-num"><b>{money(purpose.availableAmount)}</b><span>可用余额</span></div>
          <p className="hero-note">{purpose.status === 'ready'
            ? `单次可用上限 ${money(purpose.models.reduce((max, model) => Math.max(max, model.largestBatchAmount), 0))} · 可用模型 ${ready.length} 个`
            : `当前状态：${STATUS_LABEL[purpose.status] ?? purpose.status}`}</p>
          <div className="hero-actions">
            {heroAction()}
            <button type="button" className="btn btn-ghost btn-hero-link" onClick={() => { nav.setPurposeId(purpose.id); onNavigate('quota'); }}>查看额度来源</button>
          </div>
        </div>
        <div className="hero-side">
          <span className="hero-side-title">当前用途</span>
          <div className="hero-kv"><span>用途</span><b>{purpose.purpose === 'personal' ? '个人额度' : '项目额度'}</b></div>
          <div className="hero-kv"><span>可用模型</span><b>{ready.length} 个</b></div>
          <div className="hero-kv"><span>我的申请</span><b>{myApprovals.length} 条</b></div>
          <div className="hero-kv"><span>未读通知</span><b>{unread.length} 条</b></div>
        </div>
      </div>
    </section>}

    {incomingActionApproval ? <section className="card">
      <div className="card-head">
        <h2>待你处理的审批</h2>
        <Pill tone="warn">优先处理</Pill>
        <div className="card-actions">
          <button type="button" className="btn btn-sm btn-primary" onClick={() => nav.navigate('approvals', { targetId: incomingActionApproval.id })}>
            前往处理 →
          </button>
        </div>
      </div>
      <div className="card-body">
        <p>「{approvalKindLabel(incomingActionApproval.kind)}」· {incomingActionApproval.proposedName || incomingActionApproval.scenario || incomingActionApproval.id} 等待你审核或执行生效。</p>
      </div>
    </section> : ownedActiveApp ? <section className="card">
      <div className="card-head">
        <h2>我负责的业务应用 · {ownedActiveApp.name}</h2>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => nav.navigate('applications', { targetId: ownedActiveApp.id })}>管理应用与密钥 →</button>
        </div>
      </div>
      <div className="card-body">
        <p className="secondary">应用采用{ownedActiveApp.billingMode === 'accounting' ? '记账模式' : '额度模式'}，可查看应用专用密钥、调用记录与额度状态。</p>
      </div>
    </section> : null}

    <StatStrip cells={[
      { label: '可用模型', value: integer(ready.length), note: '当前用途下可直接使用', onClick: () => onNavigate('available') },
      { label: '近期个人调用', value: integer(myRecentCalls.length), note: '仅统计最近快照，点击查全部', onClick: () => onNavigate('calls') },
      { label: '近期待核对', value: integer(pendingReview), note: '上游用量不完整', tone: pendingReview ? 'alert' : undefined, onClick: () => onNavigate('calls') },
      { label: '未读通知', value: integer(unread.length), note: '审批、额度与告警', onClick: () => onNavigate('notifications') },
    ]} />

    {data.purposes.length > 1 && <section className="card" aria-labelledby="purposes-title">
      <div className="card-head"><h2 id="purposes-title">切换用途</h2><span className="card-sub">不同用途的余额与来源互不混用。</span></div>
      <div className="card-body">
        <div className="purpose-list">
          {data.purposes.map(item => <button key={item.id} type="button"
            className={`purpose-card ${item.id === purpose?.id ? 'is-current' : ''}`} aria-pressed={item.id === purpose?.id}
            onClick={() => nav.setPurposeId(item.id)}>
            <span className="purpose-top">
              <span className="purpose-name">{item.name}</span>
              <Pill tone={STATUS_TONE[item.status] ?? 'neutral'}>{STATUS_LABEL[item.status] ?? item.status}</Pill>
            </span>
            <span className="purpose-balance">{money(item.availableAmount)}<small>可用</small></span>
            <span className="purpose-meta">{item.models.filter(model => model.status === 'ready').length} 个模型可直接使用</span>
          </button>)}
        </div>
      </div>
    </section>}

    <section className="card" aria-labelledby="models-title">
      <div className="card-head">
        <h2 id="models-title">可用模型</h2>
        <span className="card-sub">{ready.length} 个可直接使用</span>
        <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => onNavigate('available')}>查看全部</button></div>
      </div>
      <div className="card-body tight">
        {models.length ? models.slice(0, 6).map(model => {
          const status = modelStatus.get(model.modelId) ?? 'not_open';
          const kind: ModelKind = model.kind ?? 'chat';
          return <div key={model.modelId} className="model-row">
            <ModelMark kind={kind} />
            <span className="model-main">
              <div className="model-name">{model.name}</div>
              <div className="model-id">{model.modelId}</div>
            </span>
            <span className="model-side">
              <Pill tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_LABEL[status] ?? status}</Pill>
              <span className="tag">{kind === 'chat' ? (model.contextTokens ? `${integer(model.contextTokens)} 上下文` : '上下文未标注') : '多模态 / API'}</span>
              <button type="button" className="btn btn-sm" disabled={status !== 'ready'}
                onClick={() => purpose && onUseModel(purpose.id, model.modelId)}>
                {kind === 'chat' ? '在线使用' : '多模态工作台'}
              </button>
            </span>
          </div>;
        }) : <p className="secondary card-empty-line">当前用途还没有可用模型。可前往「我的额度」提交开通申请，或联系运营开通。</p>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>想在编程工具中使用？</h2>
        <span className="card-sub">当前已有 {activePersonalKeys} 个有效个人密钥</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => onNavigate('keys')}>前往个人密钥 →</button>
        </div>
      </div>
      <div className="card-body">
        <p className="secondary">在 Claude Code、Codex CLI、OpenAI / Anthropic SDK 或其他工具中接入企业模型网关时，只需在「个人密钥」创建一把密钥并按页面接入指引配置即可，额度与在线使用共享同一用途。</p>
      </div>
    </section>

    <details className="disclosure">
      <summary>上手引导（3 步开始使用企业模型网关）</summary>
      <ol className="stack" style={{ paddingLeft: 20, margin: '8px 0' }}>
        <li><b>核对用途与余额</b>：个人日常与各项目额度相互独立，可在上方「切换用途」或「我的额度」查看明细与到期日。</li>
        <li><b>直接在线体验</b>：对话模型走「在线使用」，生图/向量/语音/视频走「多模态工作台」，无需预先签发 API Key。</li>
        <li><b>接入编程工具与追溯</b>：需要本地 CLI/IDE 接入时到「个人密钥」签发密钥，每次调用均可在「调用记录」按请求编号核对用量与费用。</li>
      </ol>
    </details>

    {myApprovals.length > 0 && <details className="disclosure">
      <summary>最近申请与处理结果（共 {myApprovals.length} 条）</summary>
      <div className="table-scroll"><table>
        <thead><tr><th>申请类型</th><th>目标 / 场景</th><th>状态</th><th>提交时间</th><th className="col-actions">查看</th></tr></thead>
        <tbody>{myApprovals.slice(0, 5).map(a => {
          const st = APPROVAL_STATUS[a.status] ?? { label: a.status, tone: 'neutral' as const };
          return <tr key={a.id}>
            <td>{approvalKindLabel(a.kind)}</td>
            <td>{a.proposedName || a.scenario || '—'}</td>
            <td><Pill tone={st.tone}>{st.label}</Pill></td>
            <td className="mono">{dateTime(a.createdAt)}</td>
            <td className="col-actions"><button type="button" className="link-btn" onClick={() => nav.navigate('approvals', { targetId: a.id })}>详情</button></td>
          </tr>;
        })}</tbody>
      </table></div>
    </details>}

    <section className="card" aria-labelledby="personal-notice-title">
      <div className="card-head">
        <h2 id="personal-notice-title">最近通知</h2>
        <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => onNavigate('notifications')}>全部通知</button></div>
      </div>
      <div className="card-body tight">
        {myNotifications.length ? myNotifications.slice(0, 3).map(notification => (
          <button key={notification.id} type="button" className={`notice-item notice-compact is-clickable ${notification.readAt ? '' : 'is-unread'}`}
            style={{ width: '100%', textAlign: 'left', border: 'none', background: 'transparent' }}
            onClick={() => nav.openNotification(notification)}>
            <span className="notice-icon"><Icon name={notification.readAt ? 'bell' : 'info'} size={16} /></span>
            <span className="notice-main">
              <span className="notice-title">{humanizeNotice(notification.title)}{!notification.readAt && <Pill tone="info">未读</Pill>}</span>
              <span className="notice-body">{humanizeNotice(notification.body)}</span>
            </span>
            <span className="notice-time">{relative(notification.createdAt)}</span>
          </button>
        )) : <p className="secondary card-empty-line">{dateTime(new Date().toISOString())} · 没有新通知</p>}
      </div>
    </section>
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}

function uniqueModels(definitions: ModelDefinition[], allowed: string[]): ModelDefinition[] {
  if (!allowed.length) return [];
  const allowSet = new Set(allowed);
  const byId = new Map<string, ModelDefinition>();
  definitions.forEach(definition => {
    if (!definition.active) return;
    if (!allowSet.has(definition.modelId)) return;
    if (!byId.has(definition.modelId)) byId.set(definition.modelId, definition);
  });
  return [...byId.values()];
}
