import { useEffect, useState } from 'react';
import {
  hasPermission, type AutoRule, type Distribution, type Entitlement, type Member, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, EmptyState, Modal, PageHead, Pill } from '../ui';
import { PersonField } from '../person-picker';
import { Select } from '../select';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { limitFields, limitInitial, readLimits } from '../limit-fields';
import {
  availablePlanModels, canRepairTarget, memberEligible, organizationPath, planReadinessDetail, rangeProblem, readyPoolModelIds,
} from '../model-readiness';
import { date, dateTime, defaultExpiry, endOfDay, money } from '../format';

const DRAFT_KEY = 'signal-atlas.lexen.onboarding-draft';

export interface OnboardingRequest { planId: string; token: string }

interface SavedDraft { step: number; people: string[]; planId: string }

function loadDraft(): SavedDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedDraft>;
    const people = Array.isArray(parsed.people) ? parsed.people.map(String) : [];
    const planId = String(parsed.planId ?? '');
    if (!people.length && !planId) return null;
    const rawStep = Number(parsed.step) || 1;
    const step = rawStep === 3 && (!people.length || !planId) ? (people.length ? 2 : 1) : rawStep;
    return { step, people, planId };
  } catch { return null; }
}

export function OnboardingPage({ data, page, space, onNavigate, onRefresh, onToast, request, onConsume }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  request?: OnboardingRequest; onConsume?: () => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canManage = hasPermission(actor, 'administration.manage');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const initialDraft = loadDraft();

  const [step, setStep] = useState(initialDraft?.step ?? 1);
  const [scope, setScope] = useState<'members' | 'all' | 'conditions'>('members');
  const [people, setPeople] = useState<string[]>(initialDraft?.people ?? []);
  const [condOrgId, setCondOrgId] = useState('');
  const [condIncludeChildren, setCondIncludeChildren] = useState(true);
  const [condCategory, setCondCategory] = useState<'' | 'employee' | 'contractor'>('employee');
  const [condTags, setCondTags] = useState('');
  const [planId, setPlanId] = useState(initialDraft?.planId ?? '');
  const [restored, setRestored] = useState(Boolean(initialDraft && initialDraft.people.length > 0 && !request));
  const [receipt, setReceipt] = useState<Distribution | null>(null);
  const [newPlanDraft, setNewPlanDraft] = useState<FormValues | null>(null);

  /* 开通设置与记录弹窗状态 */
  const [ruleEditor, setRuleEditor] = useState<{ existing?: AutoRule; draft: FormValues } | null>(null);
  const [topupDraft, setTopupDraft] = useState<{ entitlement?: Entitlement; draft: FormValues } | null>(null);
  const [detailDist, setDetailDist] = useState<Distribution | null>(null);

  if (!canManage) {
    return <div className="card"><EmptyState icon="lock" title="没有人员开通权限"
      actions={<button type="button" className="btn" onClick={() => nav.navigate('home', { space: 'personal' })}>返回个人空间</button>}>
      为人员开通与自动开通规则仅限企业运营管理员使用。
    </EmptyState></div>;
  }

  const allPlans = data.plans.slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN'));
  const plan = allPlans.find(item => item.id === planId);
  const planDetail = plan ? planReadinessDetail(data, plan) : null;
  const models = plan ? availablePlanModels(data, plan) : [];
  const planReady = Boolean(plan && !planDetail?.blocked && models.length > 0);
  const peopleReady = scope !== 'members' || people.length > 0;
  const activeStep = step === 3 && (!peopleReady || !planReady) ? (peopleReady ? 2 : 1) : step;

  const memberName = (id: string) => data.members.find(member => member.id === id)?.name ?? id;
  const memberFull = (id: string) => {
    const m = data.members.find(member => member.id === id);
    return m ? `${m.name}（${m.directoryId}）` : id;
  };
  const poolName = (id: string) => data.pools.find(pool => pool.id === id)?.name ?? '模型池已不存在';
  const invalidSelected = people.filter(id => {
    const m = data.members.find(item => item.id === id);
    return !m || !memberEligible(data, m);
  });

  useEffect(() => {
    if (nav.targetId && data.members.some(m => m.id === nav.targetId)) {
      setScope('members');
      setPeople(prev => prev.includes(nav.targetId!) ? prev : [...prev, nav.targetId!]);
      setStep(1);
      nav.clearTarget();
    }
  }, [nav.targetId, data.members]);

  useEffect(() => {
    if (!request) return;
    const target = data.plans.find(item => item.id === request.planId);
    if (target && !planReadinessDetail(data, target).blocked) {
      setPlanId(target.id);
      setStep(1);
      setReceipt(null);
      setRestored(false);
      if (people.length > 0) onToast(`已切换为方案「${target.name}」，保留已选的 ${people.length} 人。`);
    } else {
      onToast('该方案当前不可用，请重新选择可用方案。');
    }
    onConsume?.();
  }, [request?.token]);

  useEffect(() => {
    try {
      if (people.length || planId) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ step: activeStep, people, planId }));
      else sessionStorage.removeItem(DRAFT_KEY);
    } catch { /* ignore */ }
  }, [activeStep, people, planId]);

  function resetDraft() {
    setScope('members');
    setPeople([]);
    setPlanId('');
    setStep(1);
    setRestored(false);
    try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
  }

  async function submit() {
    if (!plan || !peopleReady) return;
    const payload: Record<string, unknown> = {
      operation: 'open_plan',
      planId: plan.id,
      scope,
    };
    if (scope === 'members') payload.memberIds = people;
    else if (scope === 'conditions') {
      payload.organizationId = condOrgId || undefined;
      payload.includeChildren = condIncludeChildren;
      payload.category = condCategory || undefined;
      const tags = condTags.split(/[,，]/).map(t => t.trim()).filter(Boolean);
      if (tags.length) payload.tags = tags;
    }
    try {
      const outcome = await run('distribution.execute', payload, { success: '开通已执行，结果记录在本页。' });
      if (outcome.executed && outcome.result && typeof outcome.result === 'object' && 'results' in outcome.result) {
        setReceipt(outcome.result as Distribution);
        resetDraft();
      }
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '开通未完成');
    }
  }

  async function createPlanInline(values: FormValues) {
    setNewPlanDraft(values);
    const problem = rangeProblem(data, String(values.poolId ?? ''), String(values.mode ?? 'follow'), Array.isArray(values.definitionIds) ? values.definitionIds : []);
    if (problem) throw new Error(problem);
    const outcome = await run('save.plan', {
      name: String(values.name).trim(),
      range: {
        poolId: values.poolId,
        mode: values.mode || 'follow',
        definitionIds: values.mode === 'specific' ? values.definitionIds : [],
      },
      amount: Number(values.amount),
      cadence: values.cadence,
      quotaDays: values.cadence === 'monthly' ? 30 : Number(values.quotaDays),
      entitlementDays: Number(values.entitlementDays),
      active: true,
      limits: readLimits('plan', values),
    }, { success: '新方案已创建并自动选中。' });
    if (outcome.executed) {
      setNewPlanDraft(null);
      if (outcome.result && typeof outcome.result === 'object' && 'id' in outcome.result) {
        setPlanId(String((outcome.result as { id: string }).id));
      }
    }
  }

  function openRuleEditor(existing?: AutoRule) {
    const usablePlan = allPlans.find(p => !planReadinessDetail(data, p).blocked);
    setRuleEditor({
      existing,
      draft: existing ? {
        name: existing.name,
        planId: existing.planId,
        organizationId: existing.organizationId ?? '',
        includeChildren: existing.includeChildren ? 'true' : 'false',
        category: existing.category ?? 'employee',
        tags: (existing.tags ?? []).join(', '),
        active: existing.active ? 'true' : 'false',
      } : {
        name: '',
        planId: usablePlan?.id ?? allPlans[0]?.id ?? '',
        organizationId: '',
        includeChildren: 'true',
        category: 'employee',
        tags: '',
        active: 'true',
      },
    });
  }

  async function saveRule(values: FormValues) {
    if (!ruleEditor) return;
    setRuleEditor({ ...ruleEditor, draft: values });
    const outcome = await run('save.rule', {
      ...(ruleEditor.existing ? { id: ruleEditor.existing.id } : {}),
      name: String(values.name).trim(),
      planId: values.planId,
      organizationId: values.organizationId || null,
      includeChildren: values.includeChildren === 'true',
      category: values.category || null,
      tags: String(values.tags ?? '').split(/[,，]/).map(t => t.trim()).filter(Boolean),
      active: values.active === 'true',
    }, { success: '自动开通规则已保存。' });
    if (outcome.executed) setRuleEditor(null);
  }

  function openTopup(entitlement?: Entitlement) {
    setTopupDraft({
      entitlement,
      draft: {
        sourcePlanId: entitlement?.planId ?? allPlans[0]?.id ?? '',
        memberIds: entitlement ? [entitlement.memberId] : [],
        amount: '50',
        expiresAt: defaultExpiry(30),
      },
    });
  }

  async function submitTopup(values: FormValues) {
    if (!topupDraft) return;
    setTopupDraft({ ...topupDraft, draft: values });
    const ids = Array.isArray(values.memberIds) ? values.memberIds : [];
    const outcome = await run('distribution.execute', {
      operation: 'topup',
      sourcePlanId: values.sourcePlanId,
      scope: 'members',
      memberIds: ids,
      amount: Number(values.amount),
      expiresAt: endOfDay(String(values.expiresAt)),
    }, { success: '已为已有方案追加额度。' });
    if (outcome.executed) {
      setTopupDraft(null);
      if (outcome.result && typeof outcome.result === 'object' && 'results' in outcome.result) {
        setReceipt(outcome.result as Distribution);
      }
    }
  }

  const readyPools = data.pools.filter(p => readyPoolModelIds(data, p.id).length > 0);
  const inlinePlanFields = (values: FormValues): FieldSpec[] => {
    const modelIds = readyPoolModelIds(data, String(values.poolId ?? ''));
    const readyDefs = modelIds.map(id => data.definitions.find(d => d.id === id)).filter((d): d is NonNullable<typeof d> => Boolean(d));
    return [
      { key: 'name', label: '方案名称', required: true, placeholder: '例如：研发标准月包' },
      {
        key: 'poolId', label: '模型池', type: 'select', required: true,
        options: (readyPools.length ? readyPools : data.pools).map(item => ({ value: item.id, label: `${item.name}（${readyPoolModelIds(data, item.id).length} 个就绪模型）` })),
        onChange: () => ({ definitionIds: [] }),
      },
      {
        key: 'mode', label: '模型范围', type: 'choice', required: true,
        options: [
          { value: 'follow', label: '跟随模型池', help: `自动包含池内全部就绪模型（当前 ${readyDefs.length} 个）。` },
          { value: 'specific', label: '仅指定模型', help: '只包含勾选的模型。' },
        ],
      },
      {
        key: 'definitionIds', label: '指定模型', type: 'multiple', required: true,
        show: v => v.mode === 'specific',
        options: readyDefs.map(m => ({ value: m.id, label: m.name, help: m.modelId })),
      },
      { key: 'amount', label: '每人额度（元）', type: 'number', required: true, min: 0, step: '0.01' },
      { key: 'cadence', label: '发放周期', type: 'select', required: true, options: [{ value: 'monthly', label: '每月发放（月底到期，不结转）' }, { value: 'once', label: '一次性' }] },
      { key: 'quotaDays', label: '额度有效期（天）', type: 'number', required: true, min: 1, show: v => v.cadence !== 'monthly' },
      { key: 'entitlementDays', label: '权益有效期（天）', type: 'number', required: true, min: 1 },
      ...limitFields('plan', '方案默认保护'),
    ];
  };

  const activeEntitlements = data.entitlements.filter(e => e.status === 'active');

  const content = <div className="stack">
    <PageHead icon="userPlus" title="为人员开通" sub="选择人员范围和方案，确认金额与到期日后开通。开通不创建密钥，也不迁移已有权益。" />

    {restored && <div className="notice is-info">
      已恢复上次未完成的开通进度（已选 {people.length} 人）。
      <button type="button" className="link-btn" onClick={resetDraft}>重新开始</button>
    </div>}
    {invalidSelected.length > 0 && <div className="notice is-warn" role="alert">
      已选人员中有 {invalidSelected.length} 人当前已停用、到期或所在组织停用（{invalidSelected.map(memberName).join('、')}），确认时会被跳过或请先移除。
      <button type="button" className="link-btn" onClick={() => setPeople(cur => cur.filter(id => !invalidSelected.includes(id)))}>移除不可用人员</button>
    </div>}

    <ol className="steps" aria-label="开通步骤">
      {([
        [1, '选择人员范围', peopleReady, true],
        [2, '选择方案', planReady, activeStep > 2 || peopleReady || planReady],
        [3, '确认开通', false, peopleReady && planReady],
      ] as [number, string, boolean, boolean][]).map(([index, label, done, reachable]) => {
        const current = activeStep === index;
        return <li key={index} className={current ? 'is-current' : done ? 'is-done' : ''}>
          <button type="button" aria-current={current ? 'step' : undefined}
            onClick={() => { if (reachable && !current) setStep(index); }}
            disabled={!reachable && !current}>
            <span aria-hidden="true">{!current && done ? '✓' : index}</span>{label}
          </button>
        </li>;
      })}
    </ol>

    {activeStep === 1 && <section className="card">
      <div className="card-head">
        <h2>选择人员范围</h2>
        <span className="card-sub">支持指定人员、全体有效成员或按组织/类别/标签筛选</span>
        <div className="card-actions"><button type="button" className="link-btn" onClick={() => onNavigate('members')}>前往组织与成员</button></div>
      </div>
      <div className="card-body stack">
        {plan && planReady && <div className="notice is-info">
          <b>已选方案</b>
          <span className="grow">
            {plan.name}（{poolName(plan.range.poolId)} · {plan.cadence === 'monthly' ? '每月' : '一次性'} {money(plan.amount)} · {models.length} 个可用模型）
          </span>
          <button type="button" className="link-btn" onClick={() => setStep(2)}>更换方案</button>
        </div>}

        <div className="seg" role="radiogroup" aria-label="发放范围方式">
          <button type="button" aria-pressed={scope === 'members'} onClick={() => setScope('members')}>指定人员</button>
          <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>全体有效成员</button>
          <button type="button" aria-pressed={scope === 'conditions'} onClick={() => setScope('conditions')}>按组织 / 条件批量</button>
        </div>

        {scope === 'members' && <>
          <div className="field">
            <span className="label">开通对象<span className="req" aria-hidden="true">*</span></span>
            <PersonField id="onboarding-people" scope="onboarding" multiple value={people} onChange={setPeople} placeholder="选择一名或多名人员" />
            <span className="help">已选 {people.length} 人。开通不会创建密钥，同事需自行在线使用或另行签发。</span>
          </div>
          {people.length > 0 && <div className="person-chips">
            {people.map(id => <span key={id} className="person-chip">{memberFull(id)}
              <button type="button" className="icon-btn" aria-label={`移除 ${memberName(id)}`} onClick={() => setPeople(current => current.filter(item => item !== id))}>
                <Icon name="close" size={12} />
              </button>
            </span>)}
          </div>}
        </>}

        {scope === 'all' && <div className="notice">将按全部有效成员预览开通名单；已有该方案有效权益或停用/到期人员会自动跳过并展示原因。</div>}

        {scope === 'conditions' && <div className="editor-grid">
          <div className="field"><span className="label">所属组织</span>
            <Select value={condOrgId} onChange={setCondOrgId} options={[
              { value: '', label: '全部组织' },
              ...data.organizations.map(o => ({ value: o.id, label: organizationPath(data.organizations, o.id) })),
            ]} />
          </div>
          <div className="field"><span className="label">人员类别</span>
            <Select value={condCategory} onChange={v => setCondCategory(v as typeof condCategory)} options={[
              { value: '', label: '全部类别' },
              { value: 'employee', label: '员工' },
              { value: 'contractor', label: '外部协作' },
            ]} />
          </div>
          <label className="field"><span className="label">标签筛选（逗号分隔）</span>
            <input className="input" value={condTags} onChange={e => setCondTags(e.target.value)} placeholder="例如：研发,北京" />
          </label>
          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <label className="check-inline"><input type="checkbox" checked={condIncludeChildren} onChange={e => setCondIncludeChildren(e.target.checked)} />包含所选组织的全部下级</label>
          </div>
        </div>}

        <div className="row" style={{ marginTop: 8 }}>
          <span className="grow" />
          <button type="button" className="btn btn-primary" disabled={!peopleReady} onClick={() => setStep(planReady ? 3 : 2)}>
            {planReady ? '下一步：确认开通' : '下一步：选择方案'}
          </button>
        </div>
      </div>
    </section>}

    {activeStep === 2 && <section className="card">
      <div className="card-head">
        <h2>选择方案</h2>
        <span className="card-sub">方案决定模型池、每人额度、发放周期与权益有效期。</span>
        <div className="card-actions">
          <button type="button" className="link-btn" onClick={() => onNavigate('plans')}>管理开通方案</button>
          <button type="button" className="btn btn-sm" onClick={() => setNewPlanDraft({
            name: '', poolId: data.settings.personalDefaultPoolId ?? readyPools[0]?.id ?? data.pools[0]?.id ?? '',
            mode: 'follow', definitionIds: [], amount: '100', cadence: 'monthly', quotaDays: '30', entitlementDays: '90',
            ...limitInitial('plan'),
          })}>新建方案</button>
        </div>
      </div>
      <div className="card-body">
        {allPlans.length ? <div className="plan-list" role="radiogroup" aria-label="开通方案">
          {allPlans.map(item => {
            const detail = planReadinessDetail(data, item);
            const available = availablePlanModels(data, item);
            const blocked = detail.blocked;
            const canFix = canRepairTarget(data, detail.fix);
            return <label key={item.id} className={`plan-option ${planId === item.id ? 'is-selected' : ''} ${blocked ? 'is-blocked' : ''}`}>
              <input type="radio" name="onboarding-plan" value={item.id} checked={planId === item.id} disabled={blocked}
                onChange={() => setPlanId(item.id)} />
              <span className="plan-main">
                <span className="plan-title">{item.name}<Pill tone={!item.active ? 'neutral' : blocked ? 'warn' : 'ok'}>{!item.active ? '已停用' : blocked ? '暂不可用' : '可用'}</Pill></span>
                <span className="plan-meta">{poolName(item.range.poolId)} · {item.range.mode === 'follow' ? '跟随模型池' : '仅指定模型'} · 可用模型：{available.join('、') || '无'}</span>
                <span className="plan-meta">{item.cadence === 'monthly' ? '每月发放' : '一次性'} {money(item.amount)} · {item.cadence === 'monthly' ? '当月额度月底到期' : `额度 ${item.quotaDays} 天`} · 权益最长 {item.entitlementDays} 天</span>
                {detail.summary && <span className="plan-blocked">
                  {detail.summary}
                  {detail.fix && canFix && <button type="button" className="link-btn" style={{ marginLeft: 8 }}
                    onClick={e => { e.preventDefault(); nav.navigate(detail.fix!.page, { space: 'operations', targetId: detail.fix!.targetId }); }}>
                    {detail.fix.label} →
                  </button>}
                </span>}
              </span>
            </label>;
          })}
        </div> : <EmptyState title="还没有可用的开通方案" actions={<button type="button" className="btn" onClick={() => onNavigate('plans')}>去创建方案</button>}>
          方案在「开通方案」中创建并启用，保存方案不会发放额度。
        </EmptyState>}
        <div className="row" style={{ marginTop: 14 }}>
          <button type="button" className="btn" onClick={() => setStep(1)}>{peopleReady ? '上一步' : '返回选择人员'}</button>
          <span className="grow" />
          <button type="button" className="btn btn-primary" disabled={!planReady} onClick={() => setStep(peopleReady ? 3 : 1)}>
            {peopleReady ? '下一步：确认' : '下一步：选择人员'}
          </button>
        </div>
      </div>
    </section>}

    {activeStep === 3 && plan && <section className="card">
      <div className="card-head"><h2>确认开通</h2><span className="card-sub">确认后会先展示逐人预览名单；停用、到期或已有权益的人员会被跳过并写明原因。</span></div>
      <div className="card-body">
        <div className="confirm-grid">
          <div><span>发放范围</span><b>{scope === 'members' ? `指定 ${people.length} 人` : scope === 'all' ? '全体有效成员' : '按组织/条件匹配'}</b></div>
          <div><span>方案</span><b>{plan.name}（v{plan.version}）</b></div>
          <div><span>每人额度</span><b>{money(plan.amount)}</b></div>
          <div><span>发放周期</span><b>{plan.cadence === 'monthly' ? '每月，不结转' : '一次性'}</b></div>
          <div><span>额度有效期</span><b>{plan.cadence === 'monthly' ? '当月额度月底到期' : `${plan.quotaDays} 天`}</b></div>
          <div><span>权益有效期</span><b>{plan.entitlementDays} 天</b></div>
          <div><span>模型池</span><b>{poolName(plan.range.poolId)}</b></div>
          <div><span>可用模型</span><b>{models.join('、') || '无'}</b></div>
        </div>
        <div className="row" style={{ marginTop: 16 }}>
          <button type="button" className="btn" onClick={() => setStep(1)}>修改范围</button>
          <button type="button" className="btn" onClick={() => setStep(2)}>更换方案</button>
          <span className="grow" />
          <button type="button" className="btn btn-primary" onClick={() => void submit()}>预览并确认开通</button>
        </div>
      </div>
    </section>}

    {receipt && <section className="card" aria-labelledby="receipt-title">
      <div className="card-head"><h2 id="receipt-title">本次发放回执</h2>
        <span className="card-sub">
          成功 {receipt.results.filter(row => row.status === 'granted').length} ·
          跳过 {receipt.results.filter(row => row.status === 'skipped').length} ·
          失败 {receipt.results.filter(row => row.status === 'failed').length}
        </span>
      </div>
      <div className="card-body tight">
        <div className="table-scroll">
          <table>
            <thead><tr><th scope="col">人员</th><th scope="col">结果</th><th scope="col">金额 / 到期</th><th scope="col">原因</th></tr></thead>
            <tbody>{receipt.results.map(row => <tr key={row.memberId}>
              <td><div className="cell-main">{memberFull(row.memberId)}</div></td>
              <td><Pill tone={row.status === 'granted' ? 'ok' : row.status === 'skipped' ? 'warn' : 'bad'}>
                {row.status === 'granted' ? '已开通' : row.status === 'skipped' ? '跳过' : '失败'}
              </Pill></td>
              <td><div className="mono">{row.amount === undefined ? '—' : money(row.amount)}</div>
                <div className="cell-sub">{row.expiresAt ? date(row.expiresAt) : '—'}</div></td>
              <td><div className="cell-sub">{row.reason || '—'}</div></td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>
    </section>}

    {/* ---------- 开通设置与记录（自动开通规则 / 已有权益管理 / 发放历史） ---------- */}
    <section className="card">
      <div className="card-head">
        <h2>自动开通规则（{data.rules.length}）</h2>
        <span className="card-sub">新入职、调岗或满足组织/类别/标签条件的成员自动匹配并开通</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => openRuleEditor()}>新建规则</button>
        </div>
      </div>
      <div className="card-body tight">
        {data.rules.length ? <div className="table-scroll"><table>
          <thead><tr><th>规则名称</th><th>匹配条件</th><th>关联方案</th><th>状态</th><th className="col-actions">操作</th></tr></thead>
          <tbody>{data.rules.map(rule => {
            const p = data.plans.find(item => item.id === rule.planId);
            return <tr key={rule.id}>
              <td className="cell-main">{rule.name}</td>
              <td className="cell-sub">
                {rule.organizationId ? organizationPath(data.organizations, rule.organizationId) : '全部组织'}
                {rule.includeChildren ? '（含下级）' : ''}
                {rule.category ? ` · ${rule.category === 'employee' ? '员工' : '外部协作'}` : ''}
                {rule.tags?.length ? ` · 标签 ${rule.tags.join('/')}` : ''}
              </td>
              <td>{p?.name ?? rule.planId}</td>
              <td><Pill tone={rule.active ? 'ok' : 'neutral'}>{rule.active ? '启用' : '停用'}</Pill></td>
              <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="link-btn" onClick={() => openRuleEditor(rule)}>编辑</button>
                {rule.active && <button type="button" className="link-btn" onClick={() => void run('auto.apply', { ruleId: rule.id }, { success: `已应用规则「${rule.name}」。` })}>应用到现有成员</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="empty-note">尚未配置自动开通规则。</p>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>已有个人权益管理（{activeEntitlements.length} 条有效）</h2>
        <span className="card-sub">查看版本、停止后续周期发放、手动触发本月发放或为已有方案追加额度</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => void run('periodic.run', {}, { success: '已完成本月周期发放检查。' })}>检查本月发放</button>
          <button type="button" className="btn btn-sm" onClick={() => openTopup()}>追加已有方案额度</button>
        </div>
      </div>
      <div className="card-body tight">
        {data.entitlements.length ? <div className="table-scroll"><table>
          <thead><tr><th>成员</th><th>方案 / 版本</th><th>模型池</th><th>权益到期</th><th>周期发放状态</th><th className="col-actions">操作</th></tr></thead>
          <tbody>{data.entitlements.slice().reverse().slice(0, 100).map(e => {
            const live = e.status === 'active' && Date.parse(e.expiresAt) > Date.now();
            return <tr key={e.id}>
              <td><div className="cell-main">{memberFull(e.memberId)}</div></td>
              <td>{e.planSnapshot.name} <span className="mono muted">v{e.planVersion}</span></td>
              <td>{poolName(e.range.poolId)}</td>
              <td className="mono">{date(e.expiresAt)}</td>
              <td>
                <Pill tone={!live ? 'neutral' : e.futureGrantStatus === 'manually_stopped' ? 'warn' : 'ok'}>
                  {!live ? '已失效' : e.planSnapshot.cadence === 'once' ? '一次性' : e.futureGrantStatus === 'manually_stopped' ? '已停止后续发放' : e.futureGrantStatus === 'rule_not_matching' ? '已不匹配规则' : '正常按月发放'}
                </Pill>
              </td>
              <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                {live && <button type="button" className="link-btn" onClick={() => openTopup(e)}>追加额度</button>}
                {live && e.planSnapshot.cadence === 'monthly' && e.futureGrantStatus !== 'manually_stopped' && (
                  <button type="button" className="link-btn is-danger" onClick={() => void run('entitlement.stop', { entitlementId: e.id }, { danger: true, success: '已停止该权益的后续周期发放。' })}>停止未来发放</button>
                )}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="empty-note">尚无个人权益记录。</p>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>历史发放记录（{data.distributions.length}）</h2>
        <span className="card-sub">每次开通或追加额度均留存逐人回执</span>
      </div>
      <div className="card-body tight">
        {data.distributions.length ? <div className="table-scroll"><table>
          <thead><tr><th>时间</th><th>类型 / 方案</th><th>操作人</th><th>发放结果</th><th className="col-actions">明细</th></tr></thead>
          <tbody>{data.distributions.slice().reverse().slice(0, 50).map(d => {
            const granted = d.results.filter(r => r.status === 'granted').length;
            const skipped = d.results.filter(r => r.status === 'skipped').length;
            const failedCount = d.results.filter(r => r.status === 'failed').length;
            return <tr key={d.id}>
              <td className="mono">{dateTime(d.createdAt)}</td>
              <td><div className="cell-main">{d.kind === 'topup' ? '追加额度' : '开通方案'} · {d.planSnapshot?.name ?? (d.planId ? (data.plans.find(p => p.id === d.planId)?.name ?? d.planId) : '—')}</div>
                {d.scopeDescription && <div className="cell-sub">{d.scopeDescription}</div>}</td>
              <td>{memberName(d.actorId)}</td>
              <td className="mono">成功 {granted} · 跳过 {skipped}{failedCount ? ` · 失败 ${failedCount}` : ''}</td>
              <td className="col-actions"><button type="button" className="link-btn" onClick={() => setDetailDist(d)}>查看明细</button></td>
            </tr>;
          })}</tbody>
        </table></div> : <p className="empty-note">尚无历史发放记录。</p>}
      </div>
    </section>
  </div>;

  return <>
    {area && area.pages.length > 1
      ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
      : content}

    {newPlanDraft && !previewing && <EditorDialog title="新建开通方案" wide
      fields={inlinePlanFields}
      initial={newPlanDraft} submitLabel="保存并选中"
      note="保存方案不发放额度；保存后自动回到当前开通步骤并选中新方案。"
      onSubmit={createPlanInline} onClose={() => setNewPlanDraft(null)} />}

    {ruleEditor && !previewing && <EditorDialog title={ruleEditor.existing ? '编辑自动开通规则' : '新建自动开通规则'} wide
      initial={ruleEditor.draft}
      submitLabel="预览保存影响"
      fields={[
        { key: 'name', label: '规则名称', required: true, full: true },
        { key: 'planId', label: '目标开通方案', type: 'select', required: true, full: true, options: allPlans.map(p => ({ value: p.id, label: `${p.name}（${p.active ? '启用' : '停用'}）` })) },
        { key: 'organizationId', label: '限定组织', type: 'select', options: [{ value: '', label: '全部组织' }, ...data.organizations.map(o => ({ value: o.id, label: organizationPath(data.organizations, o.id) }))] },
        { key: 'includeChildren', label: '包含下级组织', type: 'select', options: [{ value: 'true', label: '是' }, { value: 'false', label: '否' }] },
        { key: 'category', label: '人员类别', type: 'select', options: [{ value: '', label: '全部类别' }, { value: 'employee', label: '员工' }, { value: 'contractor', label: '外部协作' }] },
        { key: 'tags', label: '匹配标签（逗号分隔，留空不限）', placeholder: '例如：研发,北京' },
        { key: 'active', label: '规则状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      onSubmit={saveRule} onClose={() => setRuleEditor(null)} />}

    {topupDraft && !previewing && <EditorDialog title="为已有方案追加额度" wide
      initial={topupDraft.draft}
      submitLabel="预览追加影响"
      fields={[
        { key: 'sourcePlanId', label: '目标已有方案', type: 'select', required: true, full: true, options: allPlans.map(p => ({ value: p.id, label: p.name })) },
        { key: 'memberIds', label: '追加对象', type: 'person', personScope: 'onboarding', multiplePeople: true, required: true },
        { key: 'amount', label: '每人追加金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01' },
        { key: 'expiresAt', label: '追加额度到期日', type: 'date', required: true, help: '不能超过原个人权益到期日。' },
      ]}
      onSubmit={submitTopup} onClose={() => setTopupDraft(null)} />}

    {detailDist && <Modal title="发放批次明细" subtitle={`批次 ${detailDist.id} · ${dateTime(detailDist.createdAt)}`} icon="list" wide onClose={() => setDetailDist(null)}
      footer={<button type="button" className="btn" onClick={() => setDetailDist(null)}>关闭</button>}>
      <div className="table-scroll"><table>
        <thead><tr><th>成员</th><th>状态</th><th className="num">金额</th><th>版本</th><th>到期日</th><th>批次 ID</th><th>说明</th></tr></thead>
        <tbody>{detailDist.results.map(r => <tr key={r.memberId}>
          <td>{memberFull(r.memberId)}</td>
          <td><Pill tone={r.status === 'granted' ? 'ok' : r.status === 'skipped' ? 'warn' : 'bad'}>{r.status === 'granted' ? '已发放' : r.status === 'skipped' ? '跳过' : '失败'}</Pill></td>
          <td className="num mono">{r.amount !== undefined ? money(r.amount) : '—'}</td>
          <td className="mono">{r.planVersion ? `v${r.planVersion}` : '—'}</td>
          <td className="mono">{r.expiresAt ? date(r.expiresAt) : '—'}</td>
          <td className="mono">{r.batchId ? r.batchId.slice(0, 12) : '—'}</td>
          <td className="cell-sub">{r.reason || '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </Modal>}
    {dialog}
  </>;
}
