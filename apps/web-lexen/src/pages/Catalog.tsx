import { useEffect, useMemo, useState } from 'react';
import {
  catalogPriceRange, filterModelCatalog, hasPermission, METER_UNITS, MODEL_API_PATHS,
  MODEL_CAPABILITIES, MODEL_KINDS, modelCatalog, modelProviders, modelProtocols,
  type CatalogFilter, type CatalogModel, type CatalogStage, type Member,
  type ModelDefinition, type ModelKind, type ModelProtocol, type PlatformSnapshot, type TimePricing,
} from '@ai-gateway/contracts';
import { gatewayDisplayBaseUrl } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, ModelCapabilities, ModelIdentity, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { integer } from '../format';
import { referencePriceInYuan } from '../provider-onboarding';
import { ReferencePriceCard, referencePriceFields } from '../model-reference-price';

const stages: Record<CatalogStage, string> = {
  disabled: '模型已停用', unconfigured: '未配置来源', source_unavailable: '来源未就绪',
  price_unknown: '价格未确认', ready_unopened: '已就绪，未开放', open: '模型池已开放',
};
const stageTone = (stage: CatalogStage): 'ok' | 'warn' | 'neutral' | 'info' =>
  stage === 'open' ? 'ok' : stage === 'ready_unopened' ? 'info' : stage === 'disabled' ? 'neutral' : 'warn';
const fmtPrice = (n: number | null) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n.toLocaleString('zh-CN', { maximumFractionDigits: 12 }) : '未确认';
const PROTOCOL_LABELS: Record<ModelProtocol, string> = {
  chat: 'Chat',
  responses: 'Responses',
  messages: 'Messages',
};

function tokenRatesCell(rates: { inputPrice: number | null; outputPrice: number | null; cachedInputPrice: number | null }, rule?: TimePricing) {
  const line = (factor: number) => [rates.inputPrice, rates.outputPrice, rates.cachedInputPrice]
    .map(value => fmtPrice(value === null ? null : value * factor))
    .join(' / ');
  return rule
    ? <><div>高峰 {line(rule.peakMultiplier)}</div><div className="cell-sub">低谷 {line(rule.offPeakMultiplier)}</div></>
    : line(1);
}

function priceRangeText(row: CatalogModel, field: Parameters<typeof catalogPriceRange>[1]) {
  const metered = row.sources.filter(s => s.meter);
  if (metered.length) return field === 'inputPrice' ? metered.map(s => `${fmtPrice(s.meter!.price)} 元 / ${METER_UNITS[s.meter!.unit]}`).join('；') : '—';
  const range = catalogPriceRange(row, field);
  return range ? range.min === range.max ? fmtPrice(range.min) : `${fmtPrice(range.min)}–${fmtPrice(range.max)}` : '未确认';
}

export function CatalogPage({ data, page, space, onNavigate, onRefresh, onToast, onConnectService }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  onConnectService?: (providerId?: string, definitionId?: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const canCost = hasPermission(actor, 'costs.read');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [query, setQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<'active' | 'all' | 'inactive'>('active');
  const [stage, setStage] = useState<CatalogStage | ''>('');
  const [serviceId, setServiceId] = useState('');
  const [poolId, setPoolId] = useState('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ existing?: ModelDefinition; draft: FormValues } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const [staleNotice, setStaleNotice] = useState('');

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const all = useMemo(() => modelCatalog(data), [data]);
  const detailRow = useMemo(() => (detailId ? all.find(r => r.definition.id === detailId) ?? null : null), [all, detailId]);

  useEffect(() => {
    if (!nav.targetId) return;
    const hit = all.find(r => r.definition.id === nav.targetId || r.definition.modelId === nav.targetId);
    if (hit) {
      setDetailId(hit.definition.id);
      setStaleNotice('');
    } else {
      setStaleNotice(`未找到目标模型（${nav.targetId}），可能已被移除或不在当前目录中。`);
    }
    nav.clearTarget();
  }, [nav.targetId, all, nav]);

  const filterSpec: CatalogFilter = useMemo(() => ({
    query, active: activeFilter, stage: stage || undefined, serviceId: serviceId || undefined, poolId: poolId || undefined,
  }), [query, activeFilter, stage, serviceId, poolId]);
  const rows = useMemo(() => filterModelCatalog(all, filterSpec), [all, filterSpec]);
  const filterCount = [query.trim(), activeFilter !== 'active', stage, serviceId, poolId].filter(Boolean).length;

  const poolNames = (ids: string[]) => ids.map(id => data.pools.find(p => p.id === id)?.name ?? id).join('、') || '无';
  const providerName = (id: string) => providers.find(p => p.id === id)?.name ?? id;

  async function handleRefresh() {
    setRefreshing(true);
    setRefreshError('');
    try {
      const ok = await onRefresh();
      if (!ok) setRefreshError('刷新模型目录失败，当前仍显示上次已加载的数据。');
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : '刷新模型目录失败。');
    } finally {
      setRefreshing(false);
    }
  }

  function openEditor(existing?: ModelDefinition) {
    const refSpec = referencePriceFields(
      providers,
      existing?.referencePrices ?? [],
      existing?.modelId ?? '',
      data.settings.yuanPerDollar,
      true,
    );
    setEditing({
      existing,
      draft: {
        ...(existing ? {
          name: existing.name,
          modelId: existing.modelId,
          kind: existing.kind ?? 'chat',
          vendor: existing.vendor ?? '',
          providerIds: existing.providerIds ?? [],
          contextTokens: String(existing.contextTokens),
          description: existing.description ?? '',
          capabilities: existing.capabilities ?? [],
          maxOutputTokens: existing.maxOutputTokens?.toString() ?? '',
          estimatedOutputTokens: existing.estimatedOutputTokens?.toString() ?? '',
          active: String(existing.active),
        } : {
          name: '',
          modelId: '',
          kind: 'chat',
          vendor: '',
          providerIds: [],
          contextTokens: '32768',
          description: '',
          capabilities: [],
          maxOutputTokens: '',
          estimatedOutputTokens: '',
          active: 'true',
        }),
        ...refSpec.initial,
      },
    });
  }

  async function saveDefinition(values: FormValues) {
    const existing = editing?.existing;
    setEditing({ existing, draft: values });
    const refSpec = referencePriceFields(
      providers,
      existing?.referencePrices ?? [],
      String(values.modelId ?? '').trim(),
      data.settings.yuanPerDollar,
      true,
    );
    const selectedKind = (values.kind as ModelKind) || 'chat';
    const validProviderIds = (Array.isArray(values.providerIds) ? values.providerIds : [])
      .filter(id => providers.some(p => p.id === id && p.kinds.includes(selectedKind)));
    const outcome = await run('save.definition', {
      id: existing?.id,
      name: String(values.name).trim(),
      modelId: String(values.modelId).trim(),
      kind: selectedKind,
      vendor: String(values.vendor ?? '').trim(),
      providerIds: validProviderIds,
      referencePrices: refSpec.read(values),
      contextTokens: Number(values.contextTokens),
      description: String(values.description ?? '').trim(),
      capabilities: Array.isArray(values.capabilities) ? values.capabilities : [],
      maxOutputTokens: String(values.maxOutputTokens ?? '').trim() === '' ? null : Number(values.maxOutputTokens),
      estimatedOutputTokens: String(values.estimatedOutputTokens ?? '').trim() === '' ? null : Number(values.estimatedOutputTokens),
      active: values.active === 'true',
    }, { success: existing ? '模型定义已更新。' : '模型已登记。' });
    if (outcome.executed) setEditing(null);
  }

  const fields = (values: FormValues): FieldSpec[] => {
    const selectedKind = (values.kind as ModelKind) || 'chat';
    const kindProviders = providers.filter(p => p.kinds.includes(selectedKind));
    const refSpec = referencePriceFields(
      providers,
      editing?.existing?.referencePrices ?? [],
      String(values.modelId ?? '').trim(),
      data.settings.yuanPerDollar,
      true,
    );
    return [
      { key: 'name', label: '显示名称', section: '核心运行配置', required: true, placeholder: '例如：DeepSeek Chat' },
      { key: 'modelId', label: '对外模型标识', section: '核心运行配置', required: true, placeholder: '例如：deepseek-chat' },
      {
        key: 'kind', label: '模型类型', section: '核心运行配置', type: 'select', required: true,
        options: Object.entries(MODEL_KINDS).map(([value, label]) => ({ value, label })),
        onChange: (nextKind, nextValues) => {
          const k = String(nextKind) as ModelKind;
          const allowed = new Set(providers.filter(p => p.kinds.includes(k)).map(p => p.id));
          const currentIds = Array.isArray(nextValues.providerIds) ? nextValues.providerIds : [];
          return { providerIds: currentIds.filter(id => allowed.has(id)) };
        },
      },
      { key: 'contextTokens', label: '上下文 Token 上限', section: '核心运行配置', type: 'number', required: true, min: 1 },
      { key: 'active', label: '状态', section: '核心运行配置', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      {
        key: 'providerIds', label: '限定可关联供应商（可选）', section: '核心运行配置', type: 'multiple',
        options: kindProviders.map(p => ({ value: p.id, label: p.active ? p.name : `${p.name}（已停用）` })),
        help: '留空表示不限供应商；选定后接入服务时仅在对应供应商下显示此模型，并可维护各供应商官方参考价。',
      },
      { key: 'vendor', label: '原厂（可选）', section: '展示与可选资料', placeholder: '仅用于展示和搜索，可选' },
      { key: 'maxOutputTokens', label: '最大输出 Token（选型参考）', section: '展示与可选资料', type: 'number', min: 1 },
      { key: 'estimatedOutputTokens', label: '预占预计输出 Token', section: '展示与可选资料', type: 'number', min: 1, help: '仅用于事前预占估算，留空默认 4096。' },
      {
        key: 'capabilities', label: '已确认接入能力', section: '展示与可选资料', type: 'multiple',
        options: Object.entries(MODEL_CAPABILITIES).map(([value, label]) => ({ value, label })),
      },
      { key: 'description', label: '能力说明', section: '展示与可选资料', type: 'textarea', placeholder: '一两句话介绍定位与适用任务' },
      ...refSpec.fields,
    ];
  };

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有模型管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('available')}>查看可用模型</button>}>
    模型登记目录仅供运营管理。
  </EmptyState></div>;

  const content = <div className="stack">
    <PageHead icon="chip" title="模型登记" sub="维护平台对外提供的逻辑模型，查看服务来源、计费单价和模型池开放范围。"
      actions={<>
        <button type="button" className="btn" onClick={() => onNavigate('models')}>模型服务</button>
        <button type="button" className="btn" disabled={refreshing} onClick={() => void handleRefresh()}>
          <Icon name="refresh" size={15} />{refreshing ? '刷新中…' : '刷新'}
        </button>
        {canWrite && <button type="button" className="btn btn-primary" onClick={() => openEditor()}>登记新模型</button>}
      </>} />

    {staleNotice && <div className="notice is-warn" role="status">{staleNotice}</div>}
    {refreshError && <div className="notice is-danger" role="alert">{refreshError}</div>}
    {!canCost && <div className="notice is-info">当前职责不含计价与成本权限（计价资料受限），列表与详情将隐藏计费单价与上游成本列。</div>}

    <StatStrip cells={[
      { label: '当前筛选模型', value: integer(rows.length), note: `总计已登记 ${all.length} 个` },
      { label: '已配置来源', value: integer(rows.filter(r => r.sources.length > 0).length), note: '至少映射到一个服务' },
      { label: '有已验证来源', value: integer(rows.filter(r => r.verified).length), note: '已保存配置通过验证' },
      { label: '模型池已开放', value: integer(rows.filter(r => r.stage === 'open').length), note: '可供方案/项目选用' },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>逻辑模型目录</h2>
        <span className="card-sub" role="status">即时筛选 · 显示 {rows.length} / {all.length} 个模型</span>
        {filterCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setActiveFilter('active'); setStage(''); setServiceId(''); setPoolId(''); }}>清除筛选</button></div>}
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索模型</span>
          <input className="input" value={query} placeholder="名称、对外标识、说明或来源" onChange={e => setQuery(e.target.value)} /></label>
        <label className="field"><span className="label">状态</span>
          <Select value={activeFilter} onChange={value => setActiveFilter(value as 'active' | 'all' | 'inactive')} options={[
            { value: 'active', label: '启用模型' },
            { value: 'all', label: '含已停用' },
            { value: 'inactive', label: '仅已停用' },
          ]} /></label>
        <label className="field"><span className="label">开放情况</span>
          <Select value={stage} onChange={value => setStage(value as CatalogStage | '')} options={[
            { value: '', label: '全部情况' },
            ...Object.entries(stages).map(([id, label]) => ({ value: id, label })),
          ]} /></label>
        <label className="field"><span className="label">模型服务</span>
          <Select value={serviceId} onChange={setServiceId} options={[
            { value: '', label: '全部服务' },
            ...data.services.map(s => ({ value: s.id, label: s.active ? s.name : `${s.name}（已停用）` })),
          ]} /></label>
        <label className="field"><span className="label">模型池</span>
          <Select value={poolId} onChange={setPoolId} options={[
            { value: '', label: '全部模型池' },
            ...data.pools.map(p => ({ value: p.id, label: p.name })),
          ]} /></label>
      </div>
      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">模型 / 对外标识</th>
            <th scope="col">来源 / 验证</th>
            {canCost && <th scope="col" className="num">输入 / 单位价</th>}
            {canCost && <th scope="col" className="num">输出价</th>}
            {canCost && <th scope="col" className="num">缓存输入计费价</th>}
            <th scope="col">开放状态</th>
            <th scope="col" className="num">上下文</th>
            <th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{rows.map(row => {
            const hasUnpriced = row.sources.some(s => !s.priced);
            return <tr key={row.definition.id} className="is-clickable" onClick={() => setDetailId(row.definition.id)}>
              <td>
                <ModelIdentity kind={row.definition.kind ?? 'chat'} name={row.definition.name} modelId={row.definition.modelId} />
              </td>
              <td>
                <div className="cell-main">{row.sources.length} 个来源</div>
                <div className="cell-sub">{row.sources.filter(s => s.active && s.verification === 'passed').length} 个已验证</div>
              </td>
              {canCost && <td className="num mono">{priceRangeText(row, 'inputPrice')}</td>}
              {canCost && <td className="num mono">{priceRangeText(row, 'outputPrice')}</td>}
              {canCost && <td className="num mono">{priceRangeText(row, 'cachedInputPrice')}</td>}
              <td>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Pill tone={stageTone(row.stage)}>{stages[row.stage]}</Pill>
                  {canCost && hasUnpriced && row.stage !== 'price_unknown' && <Pill tone="warn">存在未确认价格</Pill>}
                </div>
                {row.openPoolIds.length > 0 && <div className="cell-sub">{poolNames(row.openPoolIds)}</div>}
              </td>
              <td className="num mono">{integer(row.definition.contextTokens)}</td>
              <td className="col-actions" onClick={e => e.stopPropagation()}><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="link-btn" onClick={() => setDetailId(row.definition.id)}>详情</button>
                {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(row.definition)}>编辑</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="chip" title="没有符合条件的模型"
          actions={filterCount > 0 ? <button type="button" className="btn" onClick={() => { setQuery(''); setActiveFilter('active'); setStage(''); setServiceId(''); setPoolId(''); }}>清除筛选</button> : undefined}>
          请调整筛选条件，或先登记模型并配置来源服务。
        </EmptyState>}
      </div>
    </section>
  </div>;

  const detailDef = detailRow?.definition;
  const detailKind: ModelKind = detailDef?.kind ?? 'chat';
  const baseUrl = gatewayDisplayBaseUrl();
  const refQuotes = (detailDef?.referencePrices ?? []).map(q => ({
    raw: q,
    yuan: referencePriceInYuan(q, data.settings.yuanPerDollar),
  }));

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {detailRow && detailDef && <Modal title={`模型详情 · ${detailDef.name}`} subtitle={`对外标识 ${detailDef.modelId}`} icon="layers" wide onClose={() => setDetailId(null)}
      footer={<div className="foot-actions">
        {canWrite && <button type="button" className="btn" onClick={() => { const def = detailDef; setDetailId(null); openEditor(def); }}>编辑模型定义</button>}
        {canWrite && onConnectService && detailDef.active && <button type="button" className="btn btn-primary" onClick={() => {
          const def = detailDef;
          setDetailId(null);
          onConnectService(undefined, def.id);
        }}>接入模型服务</button>}
        <button type="button" className="btn" onClick={() => setDetailId(null)}>关闭</button>
      </div>}>
      <dl className="detail-lead">
        <div><dt>开放状态</dt><dd><Pill tone={stageTone(detailRow.stage)}>{stages[detailRow.stage]}</Pill></dd></div>
        <div><dt>配置来源</dt><dd className="mono">{detailRow.sources.length}</dd></div>
        <div><dt>已验证来源</dt><dd className="mono">{detailRow.sources.filter(s => s.active && s.verification === 'passed').length}</dd></div>
        <div><dt>实际开放模型池</dt><dd className="mono">{detailRow.openPoolIds.length}</dd></div>
      </dl>
      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">模型定义与能力声明</div>
          <dl className="detail-list">
            <div><dt>名称 / 标识</dt><dd><ModelIdentity kind={detailKind} name={detailDef.name} modelId={detailDef.modelId} copyable onCopied={() => onToast('已复制模型标识')} /></dd></div>
            <div><dt>类型 / 厂商</dt><dd>{MODEL_KINDS[detailKind]} · {detailDef.vendor || '未维护'}</dd></div>
            <div><dt>上下文上限</dt><dd className="mono">{integer(detailDef.contextTokens)} tokens</dd></div>
            <div><dt>最大输出 / 预占估算</dt><dd className="mono">{detailDef.maxOutputTokens ? integer(detailDef.maxOutputTokens) : '未维护'} / {integer(detailDef.estimatedOutputTokens ?? 4096)} tokens</dd></div>
            <div><dt>已确认接入能力</dt><dd><ModelCapabilities capabilities={detailDef.capabilities} /></dd></div>
            <div><dt>限定关联供应商</dt><dd>{detailDef.providerIds?.length ? detailDef.providerIds.map(providerName).join('、') : '不限供应商'}</dd></div>
            <div><dt>实际开放模型池</dt><dd>{poolNames(detailRow.openPoolIds)}</dd></div>
            <div><dt>说明</dt><dd>{detailDef.description || '未维护'}</dd></div>
          </dl>
          <div className="detail-subnote">
            网关接入端点：<code className="mono">POST {baseUrl}{MODEL_API_PATHS[detailKind]}</code>
            {detailKind === 'chat' && <> · 兼容 <code className="mono">/v1/responses</code> 与 <code className="mono">/v1/messages</code></>}
            。能力标签由运维维护，实际能力以上游模型接口为准。
          </div>
        </section>

        {refQuotes.length > 0 && <section className="detail-group">
          <div className="detail-head">官方参考价（{refQuotes.length}）</div>
          <div className="stack" style={{ padding: '10px 14px' }}>
            {refQuotes.map(({ raw, yuan }, index) => yuan
              ? <ReferencePriceCard key={`${raw.providerId}-${raw.upstreamModel}-${index}`} quote={yuan} providerName={providerName(raw.providerId)} />
              : <div key={`${raw.providerId}-${raw.upstreamModel}-${index}`} className="notice is-warn">
                {providerName(raw.providerId)}（<span className="mono">{raw.upstreamModel}</span>）的官方参考价以 {raw.currency} 录入，尚未配置结算汇率无法换算人民币。
              </div>)}
          </div>
        </section>}

        <section className="detail-group">
          <div className="detail-head">
            <span>服务来源{canCost ? '与计价（元 / 百万 Token，输入 / 输出 / 缓存输入）' : ''}</span>
          </div>
          {!canCost && <div className="notice is-info" style={{ margin: '10px 14px 0' }}>当前职责不显示计价与上游成本资料。</div>}
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">服务 / 上游标识</th>
              <th scope="col">服务状态</th>
              <th scope="col">验证 / 协议支持</th>
              {canCost && <th scope="col">计费单价</th>}
              {canCost && <th scope="col">上游成本</th>}
              <th scope="col">关联模型池 / 实际开放</th>
            </tr></thead>
            <tbody>{detailRow.sources.map(s => {
              const mapping = data.services.find(svc => svc.id === s.serviceId)?.mappings.find(m => m.definitionId === detailDef.id);
              const costCell = mapping?.meter
                ? (mapping.meter.costPrice == null ? '未知（未配置）' : `${fmtPrice(mapping.meter.costPrice)} / ${METER_UNITS[mapping.meter.unit]}`)
                : mapping?.costPrice
                  ? tokenRatesCell(mapping.costPrice, s.timePricing?.cost)
                  : '未知（未配置）';
              return <tr key={`${s.serviceId}-${s.upstreamModel}`}>
                <td><div className="cell-main">{s.serviceName}</div><div className="cell-sub mono">{s.upstreamModel}</div></td>
                <td><Pill tone={s.active ? 'ok' : 'neutral'}>{s.active ? '启用' : '停用'}</Pill></td>
                <td>
                  <Pill tone={s.verification === 'passed' ? 'ok' : s.verification === 'failed' ? 'bad' : 'warn'}>
                    {s.verification === 'passed' ? '已通过' : s.verification === 'failed' ? '未通过' : '未验证'}
                  </Pill>
                  {s.protocols && <div className="cell-sub" style={{ marginTop: 4 }}>
                    {modelProtocols.map(proto => {
                      const st = s.protocols?.[proto]?.status;
                      if (!st) return null;
                      return `${PROTOCOL_LABELS[proto]}:${st === 'supported' ? '原生' : st === 'unsupported' ? '转译' : '未知'}`;
                    }).filter(Boolean).join(' · ') || '—'}
                  </div>}
                </td>
                {canCost && <td className="mono">{s.meter ? `${fmtPrice(s.meter.price)} / ${METER_UNITS[s.meter.unit]}` : tokenRatesCell(s.prices, s.timePricing?.baseline)}</td>}
                {canCost && <td className="mono">{costCell}</td>}
                <td>
                  <div className="cell-main">关联：{poolNames(s.poolIds)}</div>
                  <div className="cell-sub">实际开放：{poolNames(s.openPoolIds)}</div>
                </td>
              </tr>;
            })}
            {!detailRow.sources.length && <tr><td className="empty" colSpan={canCost ? 6 : 4}>尚未配置服务来源。</td></tr>}
            </tbody>
          </table></div>
          {canCost && <div className="detail-subnote">价格区间汇总所有价格完整的配置来源和计价时段；实际调用按模型池选定来源与当刻时段锁定价格。</div>}
        </section>
      </div>
    </Modal>}

    {editing && !previewing && <EditorDialog title={editing.existing ? `编辑模型 · ${editing.existing.name}` : '登记新模型'} wide
      fields={fields} initial={editing.draft} submitLabel={editing.existing ? '保存模型定义' : '登记模型'}
      onSubmit={saveDefinition} onClose={() => setEditing(null)} />}
    {dialog}
  </>;
}
