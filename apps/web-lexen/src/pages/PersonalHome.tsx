import { useState } from 'react';
import type { ModelDefinition, PlatformSnapshot } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, PageHead, Pill, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { dateTime, integer, money, relative, todayStamp } from '../format';

const KIND_MARK: Record<string, string> = {
  chat: '文', embeddings: '向', embedding: '向', rerank: '排', image: '图', speech: '声',
  tts: '声', asr: '识', video: '视', recognition: '识', combined: '合', audio: '声',
};

const STATUS_TONE: Record<string, 'ok' | 'warn' | 'neutral'> = {
  ready: 'ok', quota_insufficient: 'warn', no_quota: 'warn', model_unavailable: 'neutral', price_unconfigured: 'neutral', not_open: 'neutral',
};
const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};

export function PersonalHome({ data, onNavigate, space, page, onUseModel }: {
  data: PlatformSnapshot; onNavigate: (page: string) => void; space: Space; page: string;
  onUseModel: (purposeId: string, modelId: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [purposeId, setPurposeId] = useState(data.purposes[0]?.id ?? '');
  const purpose = data.purposes.find(item => item.id === purposeId) ?? data.purposes[0];
  const unread = data.notifications.filter(notification => notification.recipientId === data.actor.id && !notification.readAt);
  const purposeModels = purpose?.models ?? [];
  const models = uniqueModels(data.definitions, purposeModels.map(model => model.modelId));
  const modelStatus = new Map(purposeModels.map(model => [model.modelId, model.status]));
  const ready = purposeModels.filter(model => model.status === 'ready');
  const myCalls = data.callLogs.filter(log => log.subjectType === 'employee' && log.subjectId === data.actor.id);
  const pending = myCalls.filter(log => log.billableState === 'pending_review').length;

  const content = <div className="personal-home">
    <PageHead
      icon="home"
      title={purpose ? `${data.actor.name}，你好` : '开始使用'}
      sub="你当前可用的模型与额度。在线使用不需要先创建密钥。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />个人空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className="btn" onClick={() => onNavigate('online')}><Icon name="spark" size={15} />去在线使用</button>}
    />

    {purpose && <section className="hero" aria-labelledby="personal-hero">
      <div className="hero-grid">
        <div>
          <span className="hero-eyebrow"><i aria-hidden="true" />本次使用用途</span>
          <h2 id="personal-hero">{purpose.name}</h2>
          <p className="hero-lead">{purpose.status === 'ready'
            ? '余额来自有效额度批次，先预占后结算；同一请求编号可在调用记录中追溯。'
            : '当前用途还没有可直接使用的模型，开通后即可在这里看到余额与上限。'}</p>
          <div className="hero-num"><b>{money(purpose.availableAmount)}</b><span>可用余额</span></div>
          <p className="hero-note">{purpose.status === 'ready'
            ? `单次可用上限 ${money(purpose.models.reduce((max, model) => Math.max(max, model.largestBatchAmount), 0))} · 可用模型 ${ready.length} 个`
            : `当前状态：${STATUS_LABEL[purpose.status] ?? purpose.status}`}</p>
          <div className="hero-actions">
            <button type="button" className="btn btn-on-ink" disabled={purpose.status !== 'ready'}
              onClick={() => { const first = ready[0]; if (first) onUseModel(purpose.id, first.modelId); else onNavigate('online'); }}>
              {purpose.status === 'ready' ? '直接试用一次' : '等待开通'}
            </button>
            <button type="button" className="btn btn-ghost btn-hero-link" onClick={() => onNavigate('quota')}>查看额度来源</button>
          </div>
        </div>
        <div className="hero-side">
          <span className="hero-side-title">当前用途</span>
          <div className="hero-kv"><span>用途</span><b>{purpose.purpose === 'personal' ? '个人额度' : '项目额度'}</b></div>
          <div className="hero-kv"><span>可用模型</span><b>{ready.length} 个</b></div>
          <div className="hero-kv"><span>未读通知</span><b>{unread.length} 条</b></div>
        </div>
      </div>
    </section>}

    <StatStrip cells={[
      { label: '可用模型', value: integer(ready.length), note: '当前用途下可直接使用' },
      { label: '我的已结束调用', value: integer(myCalls.length), note: '按本人身份统计' },
      { label: '我的待核对', value: integer(pending), note: '上游用量不完整', tone: pending ? 'alert' : undefined },
      { label: '未读通知', value: integer(unread.length), note: '审批、额度与告警' },
    ]} />

    {data.purposes.length > 1 && <section className="card" aria-labelledby="purposes-title">
      <div className="card-head"><h2 id="purposes-title">切换用途</h2><span className="card-sub">不同用途的余额与来源互不混用。</span></div>
      <div className="card-body">
        <div className="purpose-list">
          {data.purposes.map(item => <button key={item.id} type="button"
            className={`purpose-card ${item.id === purpose?.id ? 'is-current' : ''}`} aria-pressed={item.id === purpose?.id}
            onClick={() => setPurposeId(item.id)}>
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
          return <div key={model.modelId} className="model-row">
            <span className="model-mark" aria-hidden="true">{KIND_MARK[model.kind ?? 'chat'] ?? '文'}</span>
            <span className="model-main">
              <div className="model-name">{model.name}</div>
              <div className="model-id">{model.modelId}</div>
            </span>
            <span className="model-side">
              <Pill tone={STATUS_TONE[status] ?? 'neutral'}>{STATUS_LABEL[status] ?? status}</Pill>
              <span className="tag">{model.contextTokens ? `${integer(model.contextTokens)} 上下文` : '上下文未标注'}</span>
              <button type="button" className="btn btn-sm" disabled={status !== 'ready'}
                onClick={() => purpose && onUseModel(purpose.id, model.modelId)}>使用</button>
            </span>
          </div>;
        }) : <p className="secondary card-empty-line">当前用途还没有可用模型。可前往「我的额度」提交开通申请，或联系运营开通。</p>}
      </div>
    </section>

    <section className="card" aria-labelledby="personal-notice-title">
      <div className="card-head">
        <h2 id="personal-notice-title">最近通知</h2>
        <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => onNavigate('notifications')}>全部通知</button></div>
      </div>
      <div className="card-body tight">
        {unread.length || data.notifications.length ? data.notifications.filter(n => n.recipientId === data.actor.id).slice(0, 3).map(notification => <div key={notification.id} className="notice-item notice-compact">
          <span className="notice-icon"><Icon name={notification.readAt ? 'bell' : 'info'} size={16} /></span>
          <span className="notice-main">
            <span className="notice-title">{notification.title}{!notification.readAt && <Pill tone="info">未读</Pill>}</span>
            <span className="notice-body">{notification.body}</span>
          </span>
          <span className="notice-time">{relative(notification.createdAt)}</span>
        </div>) : <p className="secondary card-empty-line">{dateTime(new Date().toISOString())} · 没有新通知</p>}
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
