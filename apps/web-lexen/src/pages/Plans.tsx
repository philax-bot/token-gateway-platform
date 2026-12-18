import { useState } from 'react';
import type { Entitlement, PlatformSnapshot, Plan } from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, money, todayStamp } from '../format';

const MAX_MIGRATION_BATCH = 200;

export function PlansPage({ data, page, space, onNavigate, onRefresh, onToast, onUsePlan }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  onUsePlan: (planId: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const [editing, setEditing] = useState<{ plan?: Plan; draft: FormValues } | null>(null);
  const [migrating, setMigrating] = useState<{ plan: Plan; draft: FormValues } | null>(null);
  const poolName = (id: string) => data.pools.find(pool => pool.id === id)?.name ?? '模型池已不存在';
  const memberLabel = (id: string) => {
    const member = data.members.find(item => item.id === id);
    return member ? `${member.name}（${member.directoryId}）` : id;
  };
  const nowMs = Date.now();
  const activeEntitlementsOf = (planId: string): Entitlement[] =>
    data.entitlements.filter(e => e.planId === planId && e.status === 'active' && Date.parse(e.expiresAt) > nowMs);
  const entitlementBalance = (entitlementId: string) =>
    data.quotaBatches
      .filter(b => b.entitlementId === entitlementId && !b.closedAt && Date.parse(b.expiresAt) > nowMs)
      .reduce((sum, b) => sum + b.availableAmount, 0);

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
        existingSync: 'new_only', migrationReason: '',
      } : {
        name: '', poolId: defaultPool, mode: 'follow', definitionIds: [], amount: '100',
        cadence: 'monthly', quotaDays: '30', entitlementDays: '90', active: 'true',
        existingSync: 'new_only', migrationReason: '',
      },
    });
  }

  function openMigration(plan: Plan) {
    const eligible = activeEntitlementsOf(plan.id)
      .filter(e => e.planVersion < plan.version && e.planSnapshot.cadence === plan.cadence);
    setMigrating({
      plan,
      draft: {
        entitlementIds: eligible.slice(0, MAX_MIGRATION_BATCH).map(e => e.id),
        reason: '',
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
    const wantsSync = Boolean(plan && values.existingSync === 'sync_after_save');
    const syncEntitlements = wantsSync && plan
      ? activeEntitlementsOf(plan.id).filter(e => e.planSnapshot.cadence === values.cadence)
      : [];
    const migrationReason = String(values.migrationReason ?? '').trim();
    if (wantsSync) {
      if (values.active !== 'true') throw new Error('方案设为停用后不能同步迁移存量权益。');
      if (!syncEntitlements.length) throw new Error('当前没有同周期的有效存量权益可同步迁移。');
      if (syncEntitlements.length > MAX_MIGRATION_BATCH) {
        throw new Error(`同周期存量权益共 ${syncEntitlements.length} 条，超过单次迁移上限 ${MAX_MIGRATION_BATCH} 条；请先保存方案再分批迁移。`);
      }
      if (!migrationReason) throw new Error('请填写存量迁移依据。');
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
    }, {
      success: wantsSync
        ? '方案已保存为新版本，请核对存量权益迁移预览。'
        : plan ? '方案已更新。' : '方案已创建。',
    });
    if (!outcome.executed) return;
    setEditing(null);
    if (plan && wantsSync && syncEntitlements.length > 0) {
      try {
        const migrationOutcome = await run('entitlements.migrate', {
          planId: plan.id,
          entitlementIds: syncEntitlements.map(e => e.id),
          reason: migrationReason,
        }, { success: `已将 ${syncEntitlements.length} 条存量权益同步至最新方案版本。` });
        if (!migrationOutcome.executed) {
          onToast('方案新版本已保存；存量权益暂未迁移，可随时在方案卡片上发起迁移。');
        }
      } catch (cause) {
        onToast(cause instanceof Error ? `方案已保存，但打开存量迁移预览失败：${cause.message}` : '方案已保存，但打开存量迁移预览失败，可在方案卡片上重试。');
      }
    }
  }

  async function submitMigration(values: FormValues, plan: Plan) {
    setMigrating(current => current ? { ...current, draft: values } : null);
    const ids = Array.isArray(values.entitlementIds) ? values.entitlementIds : [];
    const reason = String(values.reason ?? '').trim();
    if (!ids.length) throw new Error('请至少选择一条需要迁移的有效权益。');
    if (ids.length > MAX_MIGRATION_BATCH) throw new Error(`单次最多迁移 ${MAX_MIGRATION_BATCH} 条权益，请分批选择。`);
    if (!reason) throw new Error('请填写迁移依据。');
    const outcome = await run('entitlements.migrate', {
      planId: plan.id,
      entitlementIds: ids,
      reason,
    }, { success: `已将所选存量权益迁移至 ${plan.name} v${plan.version}。` });
    if (outcome.executed) setMigrating(null);
  }

  function syncDisabledReasonFor(plan: Plan | undefined, cadence: string, active: string) {
    if (!plan) return '';
    const activeList = activeEntitlementsOf(plan.id);
    if (!activeList.length) return '';
    if (active !== 'true') return '方案设为停用后不能迁入存量权益。';
    const sameCadence = activeList.filter(e => e.planSnapshot.cadence === cadence);
    if (!sameCadence.length) return `切换一次性 / 月度发放周期后，原有 ${activeList.length} 条异周期存量权益不能直接迁移。`;
    if (sameCadence.length > MAX_MIGRATION_BATCH) {
      return `同周期存量权益共 ${sameCadence.length} 条（单次上限 ${MAX_MIGRATION_BATCH} 条），请保存后通过方案卡片分批迁移。`;
    }
    return '';
  }

  function fields(values: FormValues): FieldSpec[] {
    const models = openModels(String(values.poolId ?? ''));
    const plan = editing?.plan;
    const readyPools = data.pools.filter(pool => openModels(pool.id).length > 0 || pool.id === plan?.range.poolId);
    const activeList = plan ? activeEntitlementsOf(plan.id) : [];
    const sameCadence = activeList.filter(e => e.planSnapshot.cadence === String(values.cadence ?? ''));
    const crossCadenceCount = activeList.length - sameCadence.length;
    const syncDisabledReason = syncDisabledReasonFor(plan, String(values.cadence ?? ''), String(values.active ?? 'true'));
    const syncResetIfNeeded = (nextCadence: string, nextActive: string): Partial<FormValues> | undefined =>
      syncDisabledReasonFor(plan, nextCadence, nextActive) ? { existingSync: 'new_only' } : undefined;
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
      {
        key: 'cadence', label: '发放周期', type: 'select', required: true,
        options: [{ value: 'monthly', label: '每月发放（不结转）' }, { value: 'once', label: '一次性' }],
        onChange: (value, next) => syncResetIfNeeded(String(value), String(next.active ?? 'true')),
      },
      { key: 'quotaDays', label: '额度有效期（天）', type: 'number', required: true, min: 1, help: '每批额度的有效天数，到期未用完即失效。' },
      { key: 'entitlementDays', label: '权益有效期（天）', type: 'number', required: true, min: 1, help: '方案权益的最长有效期，决定模型可用时间。' },
      {
        key: 'active', label: '状态', type: 'choice', required: true, options: [
          { value: 'true', label: '启用', help: '新开通可用；已有权益不受影响。' },
          { value: 'false', label: '停用', help: '不能再用于开通；已有权益保持原状。' },
        ],
        onChange: (value, next) => syncResetIfNeeded(String(next.cadence ?? ''), String(value)),
      },
      ...(plan && activeList.length > 0 ? [
        {
          key: 'existingSync', label: '存量有效权益处理', section: '存量权益同步', type: 'choice' as const, required: true,
          options: [
            {
              value: 'new_only',
              label: '仅对后续新开通生效（默认）',
              help: `保留当前 ${activeList.length} 条存量有效权益在各自原版本，稍后也可随时在方案卡片上批量迁移。`,
            },
            {
              value: 'sync_after_save',
              label: `保存后立即预览并同步同周期存量权益（${sameCadence.length} 条）`,
              disabled: Boolean(syncDisabledReason),
              help: syncDisabledReason || (crossCadenceCount > 0
                ? `保存新版本后自动进入 ${sameCadence.length} 条同周期存量权益的迁移预览（另 ${crossCadenceCount} 条异周期权益保持原版本）；不补发或扣回已发余额，原密钥直接生效。`
                : `保存新版本后自动进入 ${sameCadence.length} 条存量权益的迁移预览，逐人确认模型与限流变化；不补发或扣回已发余额，原密钥直接生效。`),
            },
          ],
        },
        {
          key: 'migrationReason', label: '存量迁移依据', type: 'textarea' as const, required: true,
          show: (current: FormValues) => current.existingSync === 'sync_after_save' && !syncDisabledReason,
          placeholder: '例如：已切换默认模型池，同步存量账号至最新方案版本',
          help: '必填；确认迁移后写入每条存量权益的审计记录。',
        },
      ] : []),
    ];
  }

  function migrationFields(plan: Plan): FieldSpec[] {
    const eligible = activeEntitlementsOf(plan.id)
      .filter(e => e.planVersion < plan.version && e.planSnapshot.cadence === plan.cadence);
    return [
      {
        key: 'entitlementIds',
        label: '要迁移的旧版本有效权益',
        type: 'multiple',
        required: true,
        emptyText: '当前没有可迁移的同周期旧版本权益',
        options: eligible.map(e => ({
          value: e.id,
          label: memberLabel(e.memberId),
          help: `v${e.planVersion} → v${plan.version} · ${poolName(e.range.poolId)} · 余额 ${money(entitlementBalance(e.id))} · ${date(e.expiresAt)} 到期`,
        })),
        help: eligible.length > MAX_MIGRATION_BATCH
          ? `共有 ${eligible.length} 条可迁移权益，单次上限 ${MAX_MIGRATION_BATCH} 条；已默认勾选前 ${MAX_MIGRATION_BATCH} 条，执行后可继续迁移剩余条目。`
          : `仅列出当前方案同周期（${plan.cadence === 'monthly' ? '每月发放' : '一次性'}）且版本低于 v${plan.version} 的有效权益。`,
      },
      {
        key: 'reason',
        label: '迁移依据',
        type: 'textarea',
        required: true,
        placeholder: '例如：方案已切换模型池，将旧版本存量账号统一迁移至最新版本',
        help: '必填；执行后逐条写入存量权益迁移审计记录。',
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
        const activeList = activeEntitlementsOf(plan.id);
        const laggingAll = activeList.filter(e => e.planVersion < plan.version);
        const laggingEligible = laggingAll.filter(e => e.planSnapshot.cadence === plan.cadence);
        const laggingCrossCadence = laggingAll.filter(e => e.planSnapshot.cadence !== plan.cadence);
        const laggingVersions = [...new Set(laggingEligible.map(e => e.planVersion))].sort((a, b) => a - b).map(v => `v${v}`).join('、');
        return <article className={`card plan-card ${plan.active ? '' : 'is-blocked'}`} key={plan.id}>
          <div className="card-head">
            <h2>{plan.name}</h2>
            <div className="card-actions">
              {laggingEligible.length > 0 && <Pill tone="warn">{laggingEligible.length} 条待迁移</Pill>}
              {laggingEligible.length === 0 && laggingCrossCadence.length > 0 && <Pill tone="neutral">{laggingCrossCadence.length} 条异周期</Pill>}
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
              <div><dt>版本</dt><dd className="mono">v{plan.version}{activeList.length > 0 ? ` · ${activeList.length} 人有效` : ''}</dd></div>
            </dl>
            {!count && plan.active && <p className="cell-sub" style={{ marginBottom: 10 }}>模型池没有开放且可用的模型，暂时不能用于开通。</p>}
            {laggingEligible.length > 0 && <p className="cell-sub" style={{ marginBottom: 10 }}>
              {plan.active
                ? `有 ${laggingEligible.length} 条有效存量权益仍为旧版本（${laggingVersions}），可迁移到 v${plan.version}；不补发或扣回已发余额。`
                : `有 ${laggingEligible.length} 条旧版本存量权益（${laggingVersions}）；方案停用期间不能迁移，请先启用方案。`}
            </p>}
            {laggingEligible.length === 0 && laggingCrossCadence.length > 0 && <p className="cell-sub" style={{ marginBottom: 10 }}>
              有 {laggingCrossCadence.length} 条旧版本权益属于不同发放周期（一次性 / 月度不可互转），保持原版本运行。
            </p>}
            <div className="row-actions">
              <button type="button" className="link-btn" onClick={() => openEditor(plan)}>编辑</button>
              <button type="button" className="link-btn" disabled={!canUse} title={blockedHint} onClick={() => onUsePlan(plan.id)}>用它开通</button>
              {laggingEligible.length > 0 && <button type="button" className="link-btn" disabled={!plan.active}
                title={!plan.active ? '请先启用方案后再迁移存量权益' : undefined}
                onClick={() => openMigration(plan)}>迁移旧版本（{laggingEligible.length}）</button>}
            </div>
          </div>
        </article>;
      })}
    </div> : <div className="card"><EmptyState title="还没有开通方案" actions={<button type="button" className="btn btn-primary" onClick={() => openEditor()}>新建第一个方案</button>}>
      方案决定模型池、每人额度、发放周期与权益有效期。创建后到「为人员开通」逐人发放。
    </EmptyState></div>}

    <div className="notice is-info"><b>方案变更默认不追溯</b> 已有权益保存的是开通时的方案快照，修改方案默认仅影响后续新开通；编辑方案时可显式勾选保存后同步同周期存量权益，也可随时通过方案卡片的「迁移旧版本」批量迁移（不补发或扣回已发余额）。</div>
  </div>;

  const migratingPlan = migrating ? (data.plans.find(item => item.id === migrating.plan.id) ?? migrating.plan) : null;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog title={editing.plan ? `编辑 ${editing.plan.name}` : '新建开通方案'} wide
      fields={fields}
      initial={editing.draft}
      submitLabel={editing.plan ? '保存方案' : '创建方案'}
      note="保存方案不会发放额度；勾选同步存量时会在保存后进入逐人迁移预览。"
      onSubmit={values => save(values, editing.plan)} onClose={() => setEditing(null)} />}
    {migrating && migratingPlan && !previewing && <EditorDialog title={`迁移旧版本权益 · ${migratingPlan.name} v${migratingPlan.version}`} wide
      fields={() => migrationFields(migratingPlan)}
      initial={migrating.draft}
      submitLabel="预览迁移影响"
      note="仅更新版本、快照与模型范围，不补发或扣回已发余额，原密钥继续有效。"
      onSubmit={values => submitMigration(values, migratingPlan)} onClose={() => setMigrating(null)} />}
    {dialog}
  </>;
}
