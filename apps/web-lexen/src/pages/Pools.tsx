import { useEffect, useState } from 'react';
import {
  hasPermission, ROUTING_STRATEGIES,
  type CapacitySnapshot, type Member, type ModelPool, type PlatformSnapshot, type RoutingSimulation,
} from '@ai-gateway/contracts';
import { loadCapacity, simulatePool } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { integer, todayStamp } from '../format';

export function PoolsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null);
  const [capError, setCapError] = useState('');
  const [editing, setEditing] = useState<{ existing?: ModelPool; draft: FormValues } | null>(null);

  useEffect(() => {
    if (!canRead) return;
    let alive = true;
    loadCapacity()
      .then(v => { if (alive) { setCapacity(v); setCapError(v.quality === 'collected' ? '' : '容量采集未完成，占用未知'); } })
      .catch(() => { if (alive) { setCapacity(null); setCapError('无法读取实时容量'); } });
    return () => { alive = false; };
  }, [canRead, data.revision]);

  const selectedPool = selectedId ? data.pools.find(p => p.id === selectedId) : undefined;
  const openModelsCount = (pool: ModelPool) => new Set(pool.entries.filter(e => e.open).map(e => e.definitionId)).size;
  const eligibleServices = data.services.filter(s => s.verification === 'passed' || editing?.existing?.entries.some(e => e.serviceId === s.id));

  function openEditor(existing?: ModelPool) {
    const serviceIds = existing ? [...new Set(existing.entries.map(e => e.serviceId))] : [];
    const draft: FormValues = {
      name: existing?.name ?? '',
      strategy: existing?.routing?.strategy ?? 'stable',
      failureThreshold: String(existing?.routing?.failureThreshold ?? 3),
      cooldownSeconds: String(existing?.routing?.cooldownSeconds ?? 60),
      serviceIds,
    };
    for (const s of data.services) {
      for (const m of s.mappings) {
        const entry = existing?.entries.find(e => e.serviceId === s.id && e.definitionId === m.definitionId);
        draft[`open:${s.id}:${m.definitionId}`] = (entry ? entry.open : true) ? 'yes' : 'no';
        draft[`weight:${s.id}:${m.definitionId}`] = String(entry?.weight ?? 1);
        draft[`priority:${s.id}:${m.definitionId}`] = String(entry?.priority ?? 0);
      }
    }
    setEditing({ existing, draft });
  }

  const poolFields = (values: FormValues): FieldSpec[] => {
    const selectedSvcs = Array.isArray(values.serviceIds) ? values.serviceIds : [];
    const list: FieldSpec[] = [
      { key: 'name', label: '模型池名称', required: true, placeholder: '例如：日常办公默认池' },
      { key: 'strategy', label: '路由策略', type: 'select', required: true, options: Object.entries(ROUTING_STRATEGIES).map(([v, l]) => ({ value: v, label: l })) },
      { key: 'failureThreshold', label: '连续故障隔离阈值（0 关闭）', type: 'number', required: true, min: 0 },
      { key: 'cooldownSeconds', label: '隔离冷却时间（秒）', type: 'number', required: true, min: 0 },
      {
        key: 'serviceIds', label: '纳入的已验证服务', type: 'multiple', required: true,
        options: eligibleServices.map(s => ({ value: s.id, label: `${s.name}（${s.mappings.length} 个模型）` })),
        help: eligibleServices.length ? '只列出通过连接验证的模型服务。' : '暂无通过连接验证的服务，请先到「模型服务」验证。',
      },
    ];
    for (const svcId of selectedSvcs) {
      const svc = data.services.find(s => s.id === svcId);
      if (!svc) continue;
      for (const m of svc.mappings) {
        const defName = data.definitions.find(d => d.id === m.definitionId)?.name ?? m.definitionId;
        list.push({
          key: `open:${svc.id}:${m.definitionId}`,
          label: `开放状态 · ${svc.name} / ${defName}`,
          type: 'select',
          options: [{ value: 'yes', label: '开放使用' }, { value: 'no', label: '暂不开放' }],
        });
      }
    }
    return list;
  };

  async function savePool(values: FormValues) {
    if (!editing) return;
    setEditing({ ...editing, draft: values });
    const svcIds = Array.isArray(values.serviceIds) ? values.serviceIds : [];
    const entries = svcIds.flatMap(svcId => {
      const svc = data.services.find(s => s.id === svcId);
      if (!svc) return [];
      return svc.mappings.map(m => ({
        definitionId: m.definitionId,
        serviceId: svc.id,
        open: values[`open:${svc.id}:${m.definitionId}`] !== 'no',
        weight: Number(values[`weight:${svc.id}:${m.definitionId}`] ?? 1),
        priority: Number(values[`priority:${svc.id}:${m.definitionId}`] ?? 0),
      }));
    });
    if (entries.length && !entries.some(e => e.open)) {
      throw new Error('模型池至少需要开放一个模型，否则开通方案无法选用。');
    }
    const outcome = await run('save.pool', {
      id: editing.existing?.id,
      name: String(values.name).trim(),
      routing: {
        strategy: values.strategy,
        failureThreshold: Number(values.failureThreshold),
        cooldownSeconds: Number(values.cooldownSeconds),
      },
      limits: editing.existing?.limits ?? { mode: 'inherit' },
      entries,
    }, { success: editing.existing ? '模型池已更新。' : '模型池已创建。' });
    if (outcome.executed) setEditing(null);
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有模型池管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    模型池配置仅供运营管理。
  </EmptyState></div>;

  const listView = <div className="stack">
    <PageHead icon="layers" title="模型池" sub="组合已验证模型服务并控制开放范围；详情页支持路由试算，解释候选排序与跳过原因。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => onNavigate('models')}>模型服务</button>
        {canWrite && <button type="button" className="btn btn-primary" onClick={() => openEditor()}>创建模型池</button>}
      </>} />

    <StatStrip cells={[
      { label: '模型池', value: integer(data.pools.length), note: `默认池 ${[data.settings.personalDefaultPoolId, data.settings.projectDefaultPoolId].filter(Boolean).length} 个` },
      { label: '已开放模型', value: integer(new Set(data.pools.flatMap(p => p.entries.filter(e => e.open).map(e => e.definitionId))).size), note: '按逻辑模型去重' },
      { label: '来源服务', value: integer(new Set(data.pools.flatMap(p => p.entries.map(e => e.serviceId))).size), note: '已纳入模型池' },
      { label: '实时容量', value: capError ? '未知' : '已采集', note: capError || '来自监控采集', tone: capError ? 'alert' : undefined, isText: true },
    ]} />

    <section className="card">
      <div className="card-head"><h2>模型池列表</h2><span className="card-sub">同一服务可供多个模型池使用；跟随模式的方案会自动同步开放范围。</span></div>
      <div className="card-body tight">
        {data.pools.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">模型池</th><th scope="col">路由策略 / 故障隔离</th><th scope="col">来源 / 开放模型</th><th scope="col">默认池</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{data.pools.map(pool => {
            const openCount = openModelsCount(pool);
            const totalModels = new Set(pool.entries.map(e => e.definitionId)).size;
            const defaults = [data.settings.personalDefaultPoolId === pool.id ? '个人' : '', data.settings.projectDefaultPoolId === pool.id ? '项目' : ''].filter(Boolean).join(' · ');
            return <tr key={pool.id} className="is-clickable" onClick={() => setSelectedId(pool.id)}>
              <td><div className="cell-main">{pool.name}</div><div className="cell-sub">{pool.entries.length} 条来源配置</div></td>
              <td>
                <div className="cell-main">{ROUTING_STRATEGIES[pool.routing?.strategy ?? 'stable']}</div>
                <div className="cell-sub">{pool.routing?.failureThreshold ? `连续 ${pool.routing.failureThreshold} 次失败隔离 ${pool.routing.cooldownSeconds} 秒` : '故障隔离关闭'}</div>
              </td>
              <td>
                <Pill tone={openCount > 0 ? 'ok' : 'warn'}>{openCount} / {totalModels} 个开放</Pill>
              </td>
              <td>{defaults || <span className="cell-sub">—</span>}</td>
              <td className="col-actions" onClick={e => e.stopPropagation()}><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="link-btn" onClick={() => setSelectedId(pool.id)}>详情与试算</button>
                {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(pool)}>调整</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="layers" title="还没有模型池"
          actions={canWrite ? <button type="button" className="btn btn-primary" onClick={() => openEditor()}>创建模型池</button> : undefined}>
          创建模型池并纳入已验证的模型服务，开放后可供方案、项目与应用使用。
        </EmptyState>}
      </div>
    </section>
  </div>;

  const main = selectedPool
    ? <PoolDetailView pool={selectedPool} data={data} canWrite={canWrite} capacity={capacity}
      onBack={() => setSelectedId(null)} onEdit={() => openEditor(selectedPool)} />
    : listView;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{main}</div></div>
    : main}
    {editing && !previewing && <EditorDialog title={editing.existing ? `调整模型池 · ${editing.existing.name}` : '创建模型池'} wide
      fields={poolFields} initial={editing.draft} submitLabel="预览并保存" onSubmit={savePool} onClose={() => setEditing(null)} />}
    {dialog}
  </>;
}

function PoolDetailView({ pool, data, canWrite, capacity, onBack, onEdit }: {
  pool: ModelPool; data: PlatformSnapshot; canWrite: boolean; capacity: CapacitySnapshot | null;
  onBack: () => void; onEdit: () => void;
}) {
  const models = data.definitions.filter(d => pool.entries.some(e => e.definitionId === d.id));
  const [modelId, setModelId] = useState(models[0]?.modelId ?? '');
  const [strategy, setStrategy] = useState(pool.routing?.strategy ?? 'stable');
  const [simResult, setSimResult] = useState<RoutingSimulation | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState('');

  const modelName = (id: string) => data.definitions.find(d => d.id === id)?.name ?? id;
  const serviceName = (id: string) => data.services.find(s => s.id === id)?.name ?? id;
  const poolCap = capacity?.rows.find(r => r.kind === 'pool' && r.resourceId === pool.id);

  async function runSimulation() {
    if (!modelId) return;
    setSimBusy(true); setSimError(''); setSimResult(null);
    try {
      const def = models.find(m => m.modelId === modelId);
      const entries = pool.entries.filter(e => e.definitionId === def?.id);
      const res = await simulatePool(pool.id, {
        modelId, requestId: crypto.randomUUID(), estimatedInputTokens: 1000,
        routing: { strategy, failureThreshold: pool.routing?.failureThreshold ?? 0, cooldownSeconds: pool.routing?.cooldownSeconds ?? 30 },
        entries: entries.map(e => ({ serviceId: e.serviceId, weight: e.weight ?? 1, priority: e.priority ?? 0 })),
      });
      setSimResult(res);
    } catch (cause) {
      setSimError(cause instanceof Error ? cause.message : '路由试算失败');
    } finally {
      setSimBusy(false);
    }
  }

  return <div className="stack">
    <div><button type="button" className="link-btn" onClick={onBack}>← 返回模型池列表</button></div>
    <PageHead icon="layers" title={pool.name} sub={`路由策略：${ROUTING_STRATEGIES[pool.routing?.strategy ?? 'stable']} · 共 ${pool.entries.length} 条来源配置`}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间 · 模型池详情<span className="meta-right">{todayStamp()}</span></div>}
      actions={canWrite ? <button type="button" className="btn btn-primary" onClick={onEdit}>调整并预览</button> : undefined} />

    {poolCap && <StatStrip cells={[
      { label: 'RPM 占用', value: poolCap.rpm.percent === null ? '—' : `${poolCap.rpm.percent.toFixed(1)}%`, note: '池级保护水位' },
      { label: 'TPM 占用', value: poolCap.tpm.percent === null ? '—' : `${poolCap.tpm.percent.toFixed(1)}%`, note: '池级保护水位' },
      { label: '并发占用', value: poolCap.concurrency.percent === null ? '—' : `${poolCap.concurrency.percent.toFixed(1)}%`, note: '当前在途请求' },
    ]} />}

    <section className="card">
      <div className="card-head"><h2>来源与开放范围</h2></div>
      <div className="card-body tight">
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">逻辑模型</th><th scope="col">模型服务</th><th scope="col">开放状态</th><th scope="col" className="num">权重 / 优先级</th></tr></thead>
          <tbody>{pool.entries.map(e => <tr key={`${e.serviceId}-${e.definitionId}`}>
            <td><div className="cell-main">{modelName(e.definitionId)}</div></td>
            <td>{serviceName(e.serviceId)}</td>
            <td><Pill tone={e.open ? 'ok' : 'neutral'}>{e.open ? '开放使用' : '暂不开放'}</Pill></td>
            <td className="num mono">{e.weight ?? 1} / {e.priority ?? 0}</td>
          </tr>)}</tbody>
        </table></div>
      </div>
    </section>

    <section className="card">
      <div className="card-head"><h2>路由排序试算</h2><span className="card-sub">在不真实调用上游的情况下解释候选服务排序与跳过原因。</span></div>
      <div className="card-body">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ margin: 0, minWidth: 220 }}><span className="label">试算模型</span>
            <select className="select" value={modelId} onChange={e => setModelId(e.target.value)}>
              {models.map(m => <option key={m.id} value={m.modelId}>{m.name} · {m.modelId}</option>)}
            </select></label>
          <label className="field" style={{ margin: 0, minWidth: 200 }}><span className="label">模拟策略</span>
            <select className="select" value={strategy} onChange={e => setStrategy(e.target.value as NonNullable<ModelPool['routing']>['strategy'])}>
              {Object.entries(ROUTING_STRATEGIES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select></label>
          <button type="button" className="btn btn-primary" disabled={simBusy || !modelId} onClick={() => void runSimulation()}>
            <Icon name="play" size={14} />{simBusy ? '试算中…' : '运行路由试算'}
          </button>
        </div>
        {simError && <div className="notice is-danger" style={{ marginTop: 12 }} role="alert">{simError}</div>}
        {simResult && (() => {
          const candidates = simResult.decision.candidates ?? [];
          const picked = candidates.find(c => c.status === 'selected');
          return <div className="stack" style={{ marginTop: 14 }}>
            <div className="notice is-info">
              选定服务：<b>{picked ? picked.serviceName : '无可用候选'}</b>
              {' · '}共评估 {simResult.decision.candidateCount} 个候选（策略：{ROUTING_STRATEGIES[simResult.decision.strategy]}）
            </div>
            {candidates.length > 0 && <div className="table-scroll"><table>
              <thead><tr><th scope="col">候选服务</th><th scope="col">状态</th><th scope="col" className="num">排序 / 分数</th><th scope="col">原因 / 说明</th></tr></thead>
              <tbody>{candidates.map((c, idx) => <tr key={`${c.serviceId}-${idx}`}>
                <td>{c.serviceName}</td>
                <td><Pill tone={c.status === 'selected' ? 'ok' : c.status === 'eligible' ? 'info' : 'warn'}>{c.status === 'selected' ? '本次选中' : c.status === 'eligible' ? '备选' : c.status === 'not_selected' ? '未选中' : '跳过'}</Pill></td>
                <td className="num mono">{c.rank ?? '—'} / {c.score === null ? '—' : c.score.toFixed(4)}</td>
                <td>{c.reason ?? '—'}</td>
              </tr>)}</tbody>
            </table></div>}
          </div>;
        })()}
      </div>
    </section>
  </div>;
}
