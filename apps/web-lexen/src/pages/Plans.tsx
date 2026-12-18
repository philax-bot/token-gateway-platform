import { useState } from 'react';
import type { PlatformSnapshot, Plan } from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { money, todayStamp } from '../format';

export function PlansPage({ data, page, space, onNavigate, onRefresh, onToast, onUsePlan }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  onUsePlan: (planId: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const [editing, setEditing] = useState<{ plan?: Plan; draft: FormValues } | null>(null);
  const poolName = (id: string) => data.pools.find(pool => pool.id === id)?.name ?? '模型池已不存在';

  const openModels = (poolId: string) => {
    const pool = data.pools.find(item => item.id === poolId);
    return (pool?.entries ?? []).filter(entry => entry.open)
      .map(entry => data.definitions.find(definition => definition.id === entry.definitionId))
      .filter((definition): definition is NonNullable<typeof definition> => !!definition && definition.active);
  };
  const planModels = (plan: Plan) => {
    const open = new Set(openModels(plan.range.poolId).map(model => model.id));
    return plan.range.mode === 'follow' ? [...open].length : plan.range.definitionIds.filter(id => open.has(id)).length;
  };

  function openEditor(plan?: Plan) {
    const defaultPool = data.pools.find(pool => openModels(pool.id).length > 0)?.id ?? data.pools[0]?.id ?? '';
    setEditing({
      plan,
      draft: plan ? {
        name: plan.name, poolId: plan.range.poolId, mode: plan.range.mode,
        definitionIds: plan.range.definitionIds, amount: String(plan.amount),
        cadence: plan.cadence, quotaDays: String(plan.quotaDays),
        entitlementDays: String(plan.entitlementDays), active: String(plan.active),
      } : {
        name: '', poolId: defaultPool, mode: 'follow', definitionIds: [], amount: '100',
        cadence: 'monthly', quotaDays: '30', entitlementDays: '90', active: 'true',
      },
    });
  }

  async function save(values: FormValues, plan?: Plan) {
    setEditing(current => current ? { ...current, draft: values } : null);
    const models = openModels(String(values.poolId ?? ''));
    if (values.active === 'true') {
      const selected = values.mode === 'specific'
        ? (Array.isArray(values.definitionIds) ? values.definitionIds : []).filter(id => models.some(m => m.id === id))
        : models;
      if (!selected.length) throw new Error('启用方案要求所选模型池与范围内至少有一个开放且可用的模型。');
    }
    const outcome = await run('save.plan', {
      id: plan?.id,
      name: String(values.name).trim(),
      range: {
        poolId: values.poolId,
        mode: values.mode,
        definitionIds: values.mode === 'specific' ? values.definitionIds : [],
      },
      amount: Number(values.amount),
      cadence: values.cadence,
      quotaDays: Number(values.quotaDays),
      entitlementDays: Number(values.entitlementDays),
      active: values.active === 'true',
      limits: plan?.limits ?? { mode: 'inherit' },
    }, { success: plan ? '方案已更新。' : '方案已创建。' });
    if (outcome.executed) setEditing(null);
  }

  function fields(values: FormValues): FieldSpec[] {
    const models = openModels(String(values.poolId ?? ''));
    const readyPools = data.pools.filter(pool => openModels(pool.id).length > 0 || pool.id === editing?.plan?.range.poolId);
    return [
      { key: 'name', label: '方案名称', required: true, placeholder: '例如：研发标准月包' },
      {
        key: 'poolId', label: '模型池', type: 'select', required: true,
        options: (readyPools.length ? readyPools : data.pools).map(pool => {
          const count = openModels(pool.id).length;
          return { value: pool.id, label: count ? `${pool.name}（${count} 个开放模型）` : `${pool.name}（暂无开放模型）` };
        }),
        help: readyPools.length < data.pools.length ? '未开放模型的模型池未列入候选，请先到「模型池」开放模型。' : undefined,
        onChange: () => ({ definitionIds: [] }),
      },
      {
        key: 'mode', label: '模型范围', type: 'choice', required: true, options: [
          { value: 'follow', label: '跟随模型池', help: `自动包含池内开放模型，当前 ${models.length} 个。新增开放模型自动包含。` },
          { value: 'specific', label: '仅指定模型', help: '只包含勾选的模型；池内后来开放的模型不会自动加入。' },
        ],
      },
      {
        key: 'definitionIds', label: '指定模型', type: 'multiple', required: true, show: current => current.mode === 'specific',
        options: models.map(model => ({ value: model.id, label: model.name, help: `${model.modelId} · ${model.contextTokens.toLocaleString('zh-CN')} tokens` })),
        help: '只列出该池当前开放且可用的模型。',
      },
      { key: 'amount', label: '每人额度（元）', type: 'number', required: true, min: 0, step: '0.01', help: '开通时写入额度批次；追加不影响已有批次。' },
      { key: 'cadence', label: '发放周期', type: 'select', required: true, options: [{ value: 'monthly', label: '每月发放（不结转）' }, { value: 'once', label: '一次性' }] },
      { key: 'quotaDays', label: '额度有效期（天）', type: 'number', required: true, min: 1, help: '每批额度的有效天数，到期未用完即失效。' },
      { key: 'entitlementDays', label: '权益有效期（天）', type: 'number', required: true, min: 1, help: '方案权益的最长有效期，决定模型可用时间。' },
      {
        key: 'active', label: '状态', type: 'choice', required: true, options: [
          { value: 'true', label: '启用', help: '新开通可用；已有权益不受影响。' },
          { value: 'false', label: '停用', help: '不能再用于开通；已有权益保持原状。' },
        ],
      },
    ];
  }

  const hasPlans = data.plans.length > 0;
  const content = <div className="stack">
    <PageHead icon="layers" title="开通方案" sub="方案只是模板：保存不会发放额度，开通时才逐人写入权益与额度批次。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={hasPlans ? <button type="button" className="btn btn-primary" onClick={() => openEditor()}>新建方案</button> : undefined} />

    {hasPlans ? <div className="plan-grid">
      {data.plans.slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN')).map(plan => {
        const count = planModels(plan);
        const canUse = plan.active && count > 0;
        const blockedHint = !plan.active
          ? '方案已停用，无法用于开通'
          : count === 0 ? '模型池没有开放且可用的模型，暂时不能用于开通' : undefined;
        return <article className={`card plan-card ${plan.active ? '' : 'is-blocked'}`} key={plan.id}>
          <div className="card-head">
            <h2>{plan.name}</h2>
            <div className="card-actions">
              <Pill tone={!plan.active ? 'neutral' : count ? 'ok' : 'warn'}>{!plan.active ? '已停用' : count ? `${count} 个模型` : '无可用模型'}</Pill>
            </div>
          </div>
          <div className="card-body">
            <dl className="plan-facts">
              <div><dt>模型池</dt><dd>{poolName(plan.range.poolId)}</dd></div>
              <div><dt>每人额度</dt><dd className="mono">{money(plan.amount)}</dd></div>
              <div><dt>发放</dt><dd>{plan.cadence === 'monthly' ? '每月' : '一次性'}</dd></div>
              <div><dt>额度有效期</dt><dd>{plan.quotaDays} 天</dd></div>
              <div><dt>权益有效期</dt><dd>{plan.entitlementDays} 天</dd></div>
              <div><dt>版本</dt><dd className="mono">v{plan.version}</dd></div>
            </dl>
            {!count && plan.active && <p className="cell-sub" style={{ marginBottom: 10 }}>模型池没有开放且可用的模型，暂时不能用于开通。</p>}
            <div className="row-actions">
              <button type="button" className="link-btn" onClick={() => openEditor(plan)}>编辑</button>
              <button type="button" className="link-btn" disabled={!canUse} title={blockedHint} onClick={() => onUsePlan(plan.id)}>用它开通</button>
            </div>
          </div>
        </article>;
      })}
    </div> : <div className="card"><EmptyState title="还没有开通方案" actions={<button type="button" className="btn btn-primary" onClick={() => openEditor()}>新建第一个方案</button>}>
      方案决定模型池、每人额度、发放周期与权益有效期。创建后到「为人员开通」逐人发放。
    </EmptyState></div>}

    <div className="notice is-info"><b>方案变更不追溯</b> 已有权益保存的是开通时的方案快照；修改方案只影响之后的开通。需要调整已开通人员时，走追加额度或重新开通。</div>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog title={editing.plan ? `编辑 ${editing.plan.name}` : '新建开通方案'} wide
      fields={fields}
      initial={editing.draft}
      submitLabel={editing.plan ? '保存方案' : '创建方案'}
      note="保存后不会自动发放；取消影响预览可回到当前表单继续修改。"
      onSubmit={values => save(values, editing.plan)} onClose={() => setEditing(null)} />}
    {dialog}
  </>;
}
