import { useMemo, useRef, useState } from 'react';
import { MODEL_CAPABILITIES, MODEL_KINDS, type ModelCapability, type ModelKind, type PlatformSnapshot } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { integer, money, todayStamp } from '../format';

const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};
const KIND_MARK: Record<string, string> = {
  chat: '文', embeddings: '向', rerank: '排', image: '图', asr: '识', tts: '声', video: '视',
};
const groupOf = (status: string): 'ready' | 'action' | 'unavailable' =>
  status === 'ready' ? 'ready' : ['no_quota', 'quota_insufficient', 'price_unconfigured'].includes(status) ? 'action' : 'unavailable';
const GROUPS: [string, string][] = [['ready', '可直接使用'], ['action', '需要处理额度或价格'], ['unavailable', '暂不可用']];

export function AvailablePage({ data, page, space, onNavigate, onUseModel, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onUseModel: (purposeId: string, modelId: string) => void;
  onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [purposeId, setPurposeId] = useState(data.purposes[0]?.id ?? '');
  const purpose = data.purposes.find(item => item.id === purposeId) ?? data.purposes[0];
  const models = purpose?.catalogModels ?? purpose?.models ?? [];
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [only, setOnly] = useState('');
  const [selected, setSelected] = useState('');
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const definitionOf = (modelId: string) => data.definitions.find(item => item.modelId === modelId);
  const kindOf = (modelId: string): ModelKind => definitionOf(modelId)?.kind ?? 'chat';
  const needle = query.trim().toLocaleLowerCase();

  const filtered = useMemo(() => models.filter(model => {
    const item = definitionOf(model.modelId);
    if (needle && ![model.name, model.modelId, item?.vendor, item?.description].some(value => value?.toLocaleLowerCase().includes(needle))) return false;
    if (kind && kindOf(model.modelId) !== kind) return false;
    if (only === 'ready' && model.status !== 'ready') return false;
    return true;
  }), [models, needle, kind, only, data.definitions]);

  const active = filtered.find(model => model.modelId === selected) ?? filtered.find(model => model.status === 'ready') ?? filtered[0];
  const activeId = active?.modelId ?? '';
  const activeDefinition = active ? definitionOf(active.modelId) : undefined;
  const filterCount = [query.trim(), kind, only].filter(Boolean).length;
  const singleCallLimit = Math.max(0, ...models.map(model => model.largestBatchAmount));

  function move(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!filtered.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = filtered.findIndex(model => model.modelId === activeId);
    const target = filtered[event.key === 'Home' ? 0 : event.key === 'End' ? filtered.length - 1 : Math.min(filtered.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (target) { setSelected(target.modelId); rowRefs.current.get(target.modelId)?.focus(); }
  }

  async function copy(modelId: string) {
    try { await navigator.clipboard.writeText(modelId); onToast(`已复制模型标识：${modelId}`); }
    catch { onToast('复制失败，请在详情中手动选择模型标识。'); }
  }

  const content = <div className="available">
    <PageHead icon="chip" title="可用模型" sub="按用途了解模型能力与关键参数，选择适合任务的模型开始使用。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />个人空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className="btn" onClick={() => onNavigate('online')}><Icon name="spark" size={15} />在线使用</button>} />

    <section className="card" aria-label="用途与筛选">
      <div className="card-body tight">
        <div className="available-bar">
          <label className="field"><span className="label">使用用途</span>
            <select className="select" value={purpose?.id ?? ''} onChange={event => { setPurposeId(event.target.value); setSelected(''); }}>
              {data.purposes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="field"><span className="label">模型类型</span>
            <select className="select" value={kind} onChange={event => { setKind(event.target.value); setSelected(''); }}>
              <option value="">全部类型</option>
              {Object.entries(MODEL_KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="field"><span className="label">使用范围</span>
            <select className="select" value={only} onChange={event => { setOnly(event.target.value); setSelected(''); }}>
              <option value="">全部模型</option>
              <option value="ready">仅可直接使用</option>
            </select>
          </label>
          <label className="field grow"><span className="label">搜索</span>
            <input className="input" value={query} placeholder="名称、标识、厂商或说明"
              onChange={event => { setQuery(event.target.value); setSelected(''); }} />
          </label>
          <div className="available-facts">
            <span>用途余额<b>{money(purpose?.availableAmount ?? 0)}</b></span>
            <span>单次可用上限<b>{money(singleCallLimit)}</b></span>
            <span>开放模型<b>{models.length}</b></span>
          </div>
        </div>
        <div className="filters-foot">
          <span role="status">即时筛选 · 显示 {filtered.length} / {models.length} 个模型{filterCount ? ` · 已设置 ${filterCount} 项条件` : ''}</span>
          <span className="grow" />
          <button type="button" className="btn btn-sm" disabled={!filterCount}
            onClick={() => { setQuery(''); setKind(''); setOnly(''); setSelected(''); }}>清除筛选</button>
        </div>
      </div>
    </section>

    {!filtered.length
      ? <div className="card"><EmptyState icon="chip" title={filterCount ? '没有匹配的模型' : '当前用途还没有开放模型'}>
        {filterCount ? '放宽搜索条件，或清除筛选后再看。' : '运营开放模型后，这里会列出可用模型与关键参数。'}
      </EmptyState></div>
      : <div className="split-pane">
        <div className="split-list" role="listbox" aria-label="当前用途的可用模型" onKeyDown={move}>
          {GROUPS.map(([key, label]) => {
            const items = filtered.filter(model => groupOf(model.status) === key);
            if (!items.length) return null;
            return <div className="split-group" key={key}>
              <h3>{label}<span>{items.length}</span></h3>
              {items.map(model => {
                const item = definitionOf(model.modelId);
                const capabilities = (item?.capabilities ?? []).slice(0, 3).map(value => MODEL_CAPABILITIES[value as ModelCapability]);
                return <button type="button" key={model.modelId} role="option" aria-selected={model.modelId === activeId}
                  tabIndex={model.modelId === activeId ? 0 : -1}
                  ref={element => { if (element) rowRefs.current.set(model.modelId, element); else rowRefs.current.delete(model.modelId); }}
                  className="split-row" onClick={() => setSelected(model.modelId)}>
                  <span className="model-mark" aria-hidden="true">{KIND_MARK[kindOf(model.modelId)] ?? '文'}</span>
                  <span className="split-row-main">
                    <span className="model-name">{model.name}</span>
                    <span className="split-sub">{model.modelId}{capabilities.length ? ` · ${capabilities.join(' · ')}` : ''}</span>
                  </span>
                  <Pill tone={model.status === 'ready' ? 'ok' : groupOf(model.status) === 'action' ? 'warn' : 'neutral'}>
                    {STATUS_LABEL[model.status] ?? model.status}
                  </Pill>
                </button>;
              })}
            </div>;
          })}
        </div>
        <aside className="card split-detail" aria-label="模型详情">
          {active ? <div className="card-body">
            <div className="row detail-top">
              <span className="model-mark" aria-hidden="true">{KIND_MARK[kindOf(active.modelId)] ?? '文'}</span>
              <Pill tone={active.status === 'ready' ? 'ok' : groupOf(active.status) === 'action' ? 'warn' : 'neutral'}>
                {STATUS_LABEL[active.status] ?? active.status}
              </Pill>
            </div>
            <div className="detail-name">{active.name}</div>
            <div className="detail-id">{active.modelId}</div>
            {activeDefinition?.description && <p className="detail-desc">{activeDefinition.description}</p>}
            <div className="fact-grid">
              <span>模型类型<b>{MODEL_KINDS[kindOf(active.modelId)] ?? kindOf(active.modelId)}</b></span>
              <span>厂商<b>{activeDefinition?.vendor ?? '未标注'}</b></span>
              <span>上下文<b>{activeDefinition?.contextTokens ? `${integer(activeDefinition.contextTokens)} Token` : '未标注'}</b></span>
              <span>最大输出<b>{activeDefinition?.maxOutputTokens ? `${integer(activeDefinition.maxOutputTokens)} Token` : '上游默认'}</b></span>
              <span>本模型可用<b>{money(active.availableAmount)}</b></span>
              <span>单次可用上限<b>{money(active.largestBatchAmount)}</b></span>
            </div>
            {activeDefinition?.capabilities?.length ? <div className="card-sub detail-caps">
              接入能力：{activeDefinition.capabilities.map(value => MODEL_CAPABILITIES[value as ModelCapability]).join(' · ')}
            </div> : null}
            <div className="detail-actions">
              <button type="button" className="btn btn-primary" disabled={active.status !== 'ready'}
                onClick={() => { if (purpose) onUseModel(purpose.id, active.modelId); }}>
                <Icon name="spark" size={15} />在线使用
              </button>
              <button type="button" className="btn" onClick={() => void copy(active.modelId)}>复制标识</button>
              <button type="button" className="btn" onClick={() => onNavigate('quota')}>查看额度</button>
            </div>
            {active.status !== 'ready' && <p className="secondary section-note">暂不可用的原因随状态显示：补齐额度或价格后即可使用。</p>}
          </div> : <div className="card-body"><p className="secondary">从左侧选择一个模型查看详情。</p></div>}
        </aside>
      </div>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
