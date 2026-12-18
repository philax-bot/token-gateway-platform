import { useMemo, useRef, useState } from 'react';
import {
  MODEL_API_PATHS, MODEL_CAPABILITIES, MODEL_KINDS,
  type ModelCapability, type ModelKind, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { gatewayDisplayBaseUrl } from '../api';
import { Icon } from '../icons';
import { Select } from '../select';
import { AreaNav, EmptyState, ModelCapabilities, ModelIdentity, ModelMark, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { integer, money } from '../format';

const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};
const NON_READY_GUIDE: Record<string, string> = {
  no_quota: '当前用途没有有效额度批次，请前往「我的额度」查看或申请额度。',
  quota_insufficient: '当前用途剩余额度不足以覆盖最小预占，请前往「我的额度」追加或切换其他用途。',
  price_unconfigured: '该模型计费单价尚未确认，暂不允许调用，请联系企业运营完善计价。',
  model_unavailable: '上游服务暂未就绪或已停用，请稍后重试或切换其他模型。',
  not_open: '当前用途尚未开通此模型范围，可联系运营调整方案或项目开放范围。',
};
const MODALITY_NOTES: Partial<Record<ModelKind, string>> = {
  embeddings: '请求体传 { model, input: string | string[] }，返回向量数组与用量。',
  rerank: '请求体传 { model, query, documents }，返回按相关性降序的文档索引与分数。',
  image: '请求体传 { model, prompt, n }，支持返回图片 URL 或 Base64。',
  asr: 'multipart/form-data 上传音频文件 file（最大 19 MiB）与 model 字段。',
  tts: '请求体传 { model, input, voice, response_format }，返回二进制音频流。',
  video: '异步创建视频任务并返回任务 ID，后续可在「视频任务中心」跟踪与下载。',
};

const groupOf = (status: string): 'ready' | 'action' | 'unavailable' =>
  status === 'ready' ? 'ready' : ['no_quota', 'quota_insufficient', 'price_unconfigured'].includes(status) ? 'action' : 'unavailable';
const GROUPS: [string, string][] = [['ready', '可直接使用'], ['action', '需要处理额度或价格'], ['unavailable', '暂不可用']];

export function AvailablePage({ data, page, space, onNavigate, onUseModel, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onUseModel: (purposeId: string, modelId: string) => void;
  onRefresh?: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const purpose = data.purposes.find(item => item.id === nav.purposeId) ?? data.purposes[0];
  const models = purpose?.catalogModels ?? purpose?.models ?? [];
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [capability, setCapability] = useState('');
  const [only, setOnly] = useState('');
  const [selected, setSelected] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const definitionOf = (modelId: string) => data.definitions.find(item => item.modelId === modelId);
  const kindOf = (modelId: string): ModelKind => definitionOf(modelId)?.kind ?? 'chat';
  const needle = query.trim().toLocaleLowerCase();

  const filtered = useMemo(() => models.filter(model => {
    const item = definitionOf(model.modelId);
    if (needle && ![model.name, model.modelId, item?.vendor, item?.description].some(value => value?.toLocaleLowerCase().includes(needle))) return false;
    if (kind && kindOf(model.modelId) !== kind) return false;
    if (capability && !(item?.capabilities ?? []).includes(capability as ModelCapability)) return false;
    if (only === 'ready' && model.status !== 'ready') return false;
    return true;
  }), [models, needle, kind, capability, only, data.definitions]);

  const active = filtered.find(model => model.modelId === selected) ?? filtered.find(model => model.status === 'ready') ?? filtered[0];
  const activeId = active?.modelId ?? '';
  const activeDefinition = active ? definitionOf(active.modelId) : undefined;
  const activeKind: ModelKind = active ? kindOf(active.modelId) : 'chat';
  const filterCount = [query.trim(), kind, capability, only].filter(Boolean).length;
  const singleCallLimit = Math.max(0, ...models.map(model => model.largestBatchAmount));

  function clearFilters() {
    setQuery(''); setKind(''); setCapability(''); setOnly(''); setSelected('');
  }

  async function handleRefresh() {
    if (!onRefresh) return;
    setRefreshing(true); setRefreshError('');
    try {
      const ok = await onRefresh();
      if (!ok) setRefreshError('刷新模型列表失败，当前仍显示上次已加载数据。');
    } catch (e) {
      setRefreshError(e instanceof Error ? e.message : '刷新模型列表失败。');
    } finally {
      setRefreshing(false);
    }
  }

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

  const quotaShort = active && (active.status === 'no_quota' || active.status === 'quota_insufficient');

  const content = <div className="available">
    <PageHead icon="chip" title="可用模型" sub="按用途了解模型能力与关键参数，选择适合任务的模型开始使用。"
      actions={<>
        {onRefresh && <button type="button" className="btn" disabled={refreshing} onClick={() => void handleRefresh()}>
          <Icon name="refresh" size={15} />{refreshing ? '刷新中…' : '刷新模型'}
        </button>}
        <button type="button" className="btn" onClick={() => onNavigate('quota')}>我的额度</button>
      </>} />

    {refreshError && <div className="notice is-danger" role="alert">{refreshError}</div>}

    <section className="card" aria-label="用途与筛选">
      <div className="card-body tight">
        <div className="available-bar">
          <label className="field"><span className="label">使用用途</span>
            <Select value={purpose?.id ?? ''} onChange={value => { nav.setPurposeId(value); setSelected(''); }}
              options={data.purposes.map(item => ({ value: item.id, label: item.name }))} />
          </label>
          <label className="field"><span className="label">模型类型</span>
            <Select value={kind} onChange={value => { setKind(value); setSelected(''); }} options={[
              { value: '', label: '全部类型' },
              ...Object.entries(MODEL_KINDS).map(([value, label]) => ({ value, label })),
            ]} />
          </label>
          <label className="field"><span className="label">接入能力</span>
            <Select value={capability} onChange={value => { setCapability(value); setSelected(''); }} options={[
              { value: '', label: '全部能力' },
              ...Object.entries(MODEL_CAPABILITIES).map(([value, label]) => ({ value, label })),
            ]} />
          </label>
          <label className="field"><span className="label">使用范围</span>
            <Select value={only} onChange={value => { setOnly(value); setSelected(''); }} options={[
              { value: '', label: '全部模型' },
              { value: 'ready', label: '仅可直接使用' },
            ]} />
          </label>
          <label className="field grow"><span className="label">搜索</span>
            <input className="input" value={query} placeholder="名称、标识、厂商或说明"
              onChange={event => { setQuery(event.target.value); setSelected(''); }} />
          </label>
          <div className="available-facts">
            <span>当前用途<b>{purpose?.name ?? '未选择'}</b></span>
            <span>用途余额<b>{money(purpose?.availableAmount ?? 0)}</b></span>
            <span>单次可用上限<b>{money(singleCallLimit)}</b></span>
            <span>开放模型<b>{models.length}</b></span>
          </div>
        </div>
        <div className="filters-foot">
          <span role="status">即时筛选 · 显示 {filtered.length} / {models.length} 个模型{filterCount ? ` · 已设置 ${filterCount} 项条件` : ''}</span>
          <span className="grow" />
          <button type="button" className="btn btn-sm" disabled={!filterCount} onClick={clearFilters}>清除筛选</button>
        </div>
      </div>
    </section>

    {!filtered.length
      ? <div className="card"><EmptyState icon="chip" title={filterCount ? '没有匹配的模型' : '当前用途还没有开放模型'}
        actions={filterCount
          ? <button type="button" className="btn" onClick={clearFilters}>清除筛选</button>
          : <button type="button" className="btn" onClick={() => onNavigate('quota')}>查看我的额度</button>}>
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
                return <button type="button" key={model.modelId} role="option" aria-selected={model.modelId === activeId}
                  tabIndex={model.modelId === activeId ? 0 : -1}
                  ref={element => { if (element) rowRefs.current.set(model.modelId, element); else rowRefs.current.delete(model.modelId); }}
                  className="split-row" onClick={() => setSelected(model.modelId)}>
                  <ModelMark kind={kindOf(model.modelId)} />
                  <span className="split-row-main">
                    <span className="model-name">{model.name}</span>
                    <span className="split-sub">{model.modelId}</span>
                    {item?.capabilities?.length ? <ModelCapabilities capabilities={item.capabilities} max={3} /> : null}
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
            <div className="row detail-top" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <ModelIdentity kind={activeKind} name={active.name} modelId={active.modelId} copyable onCopied={() => onToast(`已复制模型标识：${active.modelId}`)} />
              <Pill tone={active.status === 'ready' ? 'ok' : groupOf(active.status) === 'action' ? 'warn' : 'neutral'}>
                {STATUS_LABEL[active.status] ?? active.status}
              </Pill>
            </div>
            {activeDefinition?.description && <p className="detail-desc">{activeDefinition.description}</p>}
            <div className="fact-grid">
              <span>模型类型<b>{MODEL_KINDS[activeKind] ?? activeKind}</b></span>
              <span>厂商<b>{activeDefinition?.vendor ?? '未标注'}</b></span>
              {activeKind === 'chat' ? <>
                <span>上下文<b>{activeDefinition?.contextTokens ? `${integer(activeDefinition.contextTokens)} Token` : '未标注'}</b></span>
                <span>最大输出<b>{activeDefinition?.maxOutputTokens ? `${integer(activeDefinition.maxOutputTokens)} Token` : '上游默认'}</b></span>
              </> : <>
                <span>接入方式<b>多模态工作台 / API 调用</b></span>
                <span>接口路径<b className="mono">{MODEL_API_PATHS[activeKind]}</b></span>
              </>}
              <span>本模型可用<b>{money(active.availableAmount)}</b></span>
              <span>单次可用上限<b>{money(active.largestBatchAmount)}</b></span>
            </div>
            <div className="detail-caps" style={{ marginTop: 10 }}>
              <ModelCapabilities capabilities={activeDefinition?.capabilities} />
            </div>

            {activeKind !== 'chat' && <details className="disclosure" style={{ marginTop: 12 }}>
              <summary>接入方式与参数说明</summary>
              <div className="stack" style={{ gap: 6, marginTop: 6 }}>
                <div className="cell-sub">网关请求端点：<code className="mono">POST {gatewayDisplayBaseUrl()}{MODEL_API_PATHS[activeKind]}</code></div>
                {MODALITY_NOTES[activeKind] && <p className="secondary" style={{ margin: 0 }}>{MODALITY_NOTES[activeKind]}</p>}
              </div>
            </details>}

            <div className="detail-actions">
              {active.status === 'ready' ? (
                <button type="button" className="btn btn-primary"
                  onClick={() => { if (purpose) onUseModel(purpose.id, active.modelId); }}>
                  <Icon name={activeKind === 'chat' ? 'spark' : 'image'} size={15} />
                  {activeKind === 'chat' ? '在线使用' : '前往多模态工作台'}
                </button>
              ) : quotaShort ? (
                <button type="button" className="btn btn-primary" onClick={() => onNavigate('quota')}>查看我的额度</button>
              ) : (
                <button type="button" className="btn" disabled>{STATUS_LABEL[active.status] ?? '暂不可用'}</button>
              )}
              <button type="button" className="btn" onClick={() => void copy(active.modelId)}>复制标识</button>
              {!quotaShort && <button type="button" className="btn" onClick={() => onNavigate('quota')}>查看额度</button>}
            </div>
            {active.status !== 'ready' && <p className="secondary section-note">
              {NON_READY_GUIDE[active.status] ?? '暂不可用的原因随状态显示：补齐额度或价格后即可使用。'}
            </p>}
            <p className="secondary section-note">
              同用途内的多个模型可能共享同一额度批次；接入能力标签由运营维护，实际表现以上游接口为准。
            </p>
          </div> : <div className="card-body"><p className="secondary">从左侧选择一个模型查看详情。</p></div>}
        </aside>
      </div>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
