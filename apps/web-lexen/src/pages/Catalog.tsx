import { useMemo, useState } from 'react';
import {
  catalogPriceRange, filterModelCatalog, hasPermission, METER_UNITS, MODEL_CAPABILITIES, MODEL_KINDS,
  modelCatalog, modelProviders, type CatalogFilter, type CatalogModel, type CatalogStage, type Member,
  type ModelDefinition, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { integer, todayStamp } from '../format';

const stages: Record<CatalogStage, string> = {
  disabled: '模型已停用', unconfigured: '未配置来源', source_unavailable: '来源未就绪',
  price_unknown: '价格未确认', ready_unopened: '已就绪，未开放', open: '模型池已开放',
};
const stageTone = (stage: CatalogStage): 'ok' | 'warn' | 'neutral' | 'info' =>
  stage === 'open' ? 'ok' : stage === 'ready_unopened' ? 'info' : stage === 'disabled' ? 'neutral' : 'warn';
const fmtPrice = (n: number | null) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n.toLocaleString('zh-CN', { maximumFractionDigits: 12 }) : '未确认';

function priceRangeText(row: CatalogModel, field: Parameters<typeof catalogPriceRange>[1]) {
  const metered = row.sources.filter(s => s.meter);
  if (metered.length) return field === 'inputPrice' ? metered.map(s => `${fmtPrice(s.meter!.price)} 元 / ${METER_UNITS[s.meter!.unit]}`).join('；') : '—';
  const range = catalogPriceRange(row, field);
  return range ? range.min === range.max ? fmtPrice(range.min) : `${fmtPrice(range.min)}–${fmtPrice(range.max)}` : '未确认';
}

export function CatalogPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const canCost = hasPermission(actor, 'costs.read');
  const { run, dialog, previewing } = useCommands({ refresh: onRefresh, notify: onToast });

  const [query, setQuery] = useState('');
  const [activeFilter, setActiveFilter] = useState<'active' | 'all' | 'inactive'>('active');
  const [stage, setStage] = useState<CatalogStage | ''>('');
  const [serviceId, setServiceId] = useState('');
  const [poolId, setPoolId] = useState('');
  const [detailRow, setDetailRow] = useState<CatalogModel | null>(null);
  const [editing, setEditing] = useState<{ existing?: ModelDefinition; draft: FormValues } | null>(null);

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const all = useMemo(() => modelCatalog(data), [data]);
  const filterSpec: CatalogFilter = useMemo(() => ({
    query, active: activeFilter, stage: stage || undefined, serviceId: serviceId || undefined, poolId: poolId || undefined,
  }), [query, activeFilter, stage, serviceId, poolId]);
  const rows = useMemo(() => filterModelCatalog(all, filterSpec), [all, filterSpec]);
  const filterCount = [query.trim(), activeFilter !== 'active', stage, serviceId, poolId].filter(Boolean).length;

  const poolNames = (ids: string[]) => ids.map(id => data.pools.find(p => p.id === id)?.name ?? id).join('、') || '无';

  function openEditor(existing?: ModelDefinition) {
    setEditing({
      existing,
      draft: existing ? {
        name: existing.name, modelId: existing.modelId, kind: existing.kind ?? 'chat',
        vendor: existing.vendor ?? '', providerIds: existing.providerIds ?? [],
        contextTokens: String(existing.contextTokens), description: existing.description ?? '',
        capabilities: existing.capabilities ?? [], maxOutputTokens: existing.maxOutputTokens?.toString() ?? '',
        estimatedOutputTokens: existing.estimatedOutputTokens?.toString() ?? '',
        active: String(existing.active),
      } : {
        name: '', modelId: '', kind: 'chat', vendor: '', providerIds: [],
        contextTokens: '32768', description: '', capabilities: [], maxOutputTokens: '', estimatedOutputTokens: '', active: 'true',
      },
    });
  }

  async function saveDefinition(values: FormValues) {
    const existing = editing?.existing;
    setEditing({ existing, draft: values });
    const outcome = await run('save.definition', {
      id: existing?.id,
      name: String(values.name).trim(),
      modelId: String(values.modelId).trim(),
      kind: values.kind,
      vendor: String(values.vendor ?? '').trim(),
      providerIds: Array.isArray(values.providerIds) ? values.providerIds : [],
      contextTokens: Number(values.contextTokens),
      description: String(values.description ?? '').trim(),
      capabilities: Array.isArray(values.capabilities) ? values.capabilities : [],
      maxOutputTokens: String(values.maxOutputTokens ?? '').trim() === '' ? null : Number(values.maxOutputTokens),
      estimatedOutputTokens: String(values.estimatedOutputTokens ?? '').trim() === '' ? null : Number(values.estimatedOutputTokens),
      active: values.active === 'true',
    }, { success: existing ? '模型定义已更新。' : '模型已登记。' });
    if (outcome.executed) setEditing(null);
  }

  const fields = (values: FormValues): FieldSpec[] => [
    { key: 'name', label: '显示名称', required: true, placeholder: '例如：DeepSeek Chat' },
    { key: 'modelId', label: '对外模型标识', required: true, placeholder: '例如：deepseek-chat' },
    {
      key: 'kind', label: '模型类型', type: 'select', required: true,
      options: Object.entries(MODEL_KINDS).map(([value, label]) => ({ value, label })),
      onChange: (nextKind, current) => ({
        providerIds: (Array.isArray(current.providerIds) ? current.providerIds : [])
          .filter(id => providers.some(p => p.id === id && p.kinds.some(k => k === nextKind))),
      }),
    },
    { key: 'vendor', label: '厂商', placeholder: '面向用户展示，可选' },
    {
      key: 'providerIds', label: '关联供应商', type: 'multiple',
      options: providers.filter(p => p.kinds.some(k => k === values.kind)).map(p => ({ value: p.id, label: `${p.name}${p.active ? '' : '（停用）'}` })),
      help: '接入模型服务时可在这些供应商下选择此模型。',
    },
    { key: 'contextTokens', label: '上下文 Token 上限', type: 'number', required: true, min: 1 },
    { key: 'maxOutputTokens', label: '最大输出 Token（选型参考）', type: 'number', min: 1 },
    { key: 'estimatedOutputTokens', label: '预占预计输出 Token', type: 'number', min: 1, help: '仅用于事前预占估算，留空默认 16384。' },
    {
      key: 'capabilities', label: '已确认接入能力', type: 'multiple',
      options: Object.entries(MODEL_CAPABILITIES).map(([value, label]) => ({ value, label })),
    },
    { key: 'description', label: '能力说明', type: 'textarea', placeholder: '一两句话介绍定位与适用任务' },
    { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
  ];

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有模型管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('available')}>查看可用模型</button>}>
    模型登记目录仅供运营管理。
  </EmptyState></div>;

  const content = <div className="stack">
    <PageHead icon="chip" title="模型登记" sub="维护平台对外提供的逻辑模型，查看服务来源、计费单价和模型池开放范围。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => void onRefresh()}><Icon name="refresh" size={15} />刷新</button>
        <button type="button" className="btn" onClick={() => onNavigate('models')}>模型服务</button>
        {canWrite && <button type="button" className="btn btn-primary" onClick={() => openEditor()}>登记新模型</button>}
      </>} />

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
          <select className="select" value={activeFilter} onChange={e => setActiveFilter(e.target.value as 'active' | 'all' | 'inactive')}>
            <option value="active">启用模型</option><option value="all">含已停用</option><option value="inactive">仅已停用</option>
          </select></label>
        <label className="field"><span className="label">开放情况</span>
          <select className="select" value={stage} onChange={e => setStage(e.target.value as CatalogStage | '')}>
            <option value="">全部情况</option>
            {Object.entries(stages).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        <label className="field"><span className="label">模型服务</span>
          <select className="select" value={serviceId} onChange={e => setServiceId(e.target.value)}>
            <option value="">全部服务</option>
            {data.services.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
        <label className="field"><span className="label">模型池</span>
          <select className="select" value={poolId} onChange={e => setPoolId(e.target.value)}>
            <option value="">全部模型池</option>
            {data.pools.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select></label>
      </div>
      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">模型 / 对外标识</th><th scope="col">来源 / 验证</th>
            <th scope="col" className="num">输入 / 单位价</th><th scope="col" className="num">输出价</th>
            <th scope="col">开放状态</th><th scope="col" className="num">上下文</th><th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.definition.id} className="is-clickable" onClick={() => setDetailRow(row)}>
            <td>
              <div className="cell-main">{row.definition.name}</div>
              <div className="cell-sub mono">{row.definition.modelId} · {MODEL_KINDS[row.definition.kind ?? 'chat']}</div>
            </td>
            <td>
              <div className="cell-main">{row.sources.length} 个来源</div>
              <div className="cell-sub">{row.sources.filter(s => s.active && s.verification === 'passed').length} 个已验证</div>
            </td>
            <td className="num mono">{canCost ? priceRangeText(row, 'inputPrice') : '受限'}</td>
            <td className="num mono">{canCost ? priceRangeText(row, 'outputPrice') : '受限'}</td>
            <td>
              <Pill tone={stageTone(row.stage)}>{stages[row.stage]}</Pill>
              {row.openPoolIds.length > 0 && <div className="cell-sub">{poolNames(row.openPoolIds)}</div>}
            </td>
            <td className="num mono">{integer(row.definition.contextTokens)}</td>
            <td className="col-actions" onClick={e => e.stopPropagation()}><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="link-btn" onClick={() => setDetailRow(row)}>详情</button>
              {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(row.definition)}>编辑</button>}
            </div></td>
          </tr>)}</tbody>
        </table></div> : <EmptyState icon="chip" title="没有符合条件的模型"
          actions={filterCount > 0 ? <button type="button" className="btn" onClick={() => { setQuery(''); setActiveFilter('active'); setStage(''); setServiceId(''); setPoolId(''); }}>清除筛选</button> : undefined}>
          请调整筛选条件，或先登记模型并配置来源服务。
        </EmptyState>}
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {detailRow && <Modal title={`模型详情 · ${detailRow.definition.name}`} wide onClose={() => setDetailRow(null)}
      footer={<div className="foot-actions">
        {canWrite && <button type="button" className="btn" onClick={() => { const def = detailRow.definition; setDetailRow(null); openEditor(def); }}>编辑模型定义</button>}
        <button type="button" className="btn btn-primary" onClick={() => setDetailRow(null)}>关闭</button>
      </div>}>
      <dl className="detail-lead">
        <div><dt>开放状态</dt><dd><Pill tone={stageTone(detailRow.stage)}>{stages[detailRow.stage]}</Pill></dd></div>
        <div><dt>配置来源</dt><dd className="mono">{detailRow.sources.length}</dd></div>
        <div><dt>已验证来源</dt><dd className="mono">{detailRow.sources.filter(s => s.active && s.verification === 'passed').length}</dd></div>
        <div><dt>开放模型池</dt><dd className="mono">{detailRow.openPoolIds.length}</dd></div>
      </dl>
      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">模型定义</div>
          <dl className="detail-list">
            <div><dt>名称</dt><dd>{detailRow.definition.name}</dd></div>
            <div><dt>对外标识</dt><dd className="mono">{detailRow.definition.modelId}</dd></div>
            <div><dt>类型 / 厂商</dt><dd>{MODEL_KINDS[detailRow.definition.kind ?? 'chat']} · {detailRow.definition.vendor || '未维护'}</dd></div>
            <div><dt>上下文上限</dt><dd className="mono">{integer(detailRow.definition.contextTokens)} tokens</dd></div>
            <div><dt>说明</dt><dd>{detailRow.definition.description || '未维护'}</dd></div>
          </dl>
        </section>
        {canCost && <section className="detail-group">
          <div className="detail-head">服务来源与计价（元 / 百万 Token）</div>
          <div className="table-scroll"><table>
            <thead><tr><th scope="col">服务 / 上游标识</th><th scope="col">验证</th><th scope="col">计费单价</th><th scope="col">开放模型池</th></tr></thead>
            <tbody>{detailRow.sources.map(s => <tr key={`${s.serviceId}-${s.upstreamModel}`}>
              <td><div className="cell-main">{s.serviceName}</div><div className="cell-sub mono">{s.upstreamModel}</div></td>
              <td><Pill tone={s.verification === 'passed' ? 'ok' : s.verification === 'failed' ? 'bad' : 'warn'}>{s.verification === 'passed' ? '已通过' : s.verification === 'failed' ? '未通过' : '未验证'}</Pill></td>
              <td className="mono">{s.meter ? `${fmtPrice(s.meter.price)} / ${METER_UNITS[s.meter.unit]}` : `${fmtPrice(s.prices.inputPrice)} / ${fmtPrice(s.prices.outputPrice)} / ${fmtPrice(s.prices.cachedInputPrice)}`}</td>
              <td>{poolNames(s.openPoolIds)}</td>
            </tr>)}
            {!detailRow.sources.length && <tr><td className="empty" colSpan={4}>尚未配置服务来源。</td></tr>}
            </tbody>
          </table></div>
        </section>}
      </div>
    </Modal>}

    {editing && !previewing && <EditorDialog title={editing.existing ? `编辑模型 · ${editing.existing.name}` : '登记新模型'} wide
      fields={fields} initial={editing.draft} submitLabel={editing.existing ? '保存模型定义' : '登记模型'}
      onSubmit={saveDefinition} onClose={() => setEditing(null)} />}
    {dialog}
  </>;
}
