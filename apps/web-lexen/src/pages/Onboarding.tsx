import { useEffect, useState } from 'react';
import type { Distribution, PlatformSnapshot, Plan } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { PersonField } from '../person-picker';
import { EditorDialog, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, money } from '../format';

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

function planModels(data: PlatformSnapshot, plan: Plan) {
  const pool = data.pools.find(item => item.id === plan.range.poolId);
  const open = new Set(pool?.entries.filter(entry => entry.open).map(entry => entry.definitionId));
  const allowed = plan.range.mode === 'follow' ? [...open] : plan.range.definitionIds.filter(id => open.has(id));
  return allowed
    .map(id => data.definitions.find(definition => definition.id === id))
    .filter((definition): definition is NonNullable<typeof definition> => !!definition && definition.active);
}

export function OnboardingPage({ data, page, space, onNavigate, onRefresh, onToast, request, onConsume }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  request?: OnboardingRequest; onConsume?: () => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const initialDraft = loadDraft();
  const [step, setStep] = useState(initialDraft?.step ?? 1);
  const [people, setPeople] = useState<string[]>(initialDraft?.people ?? []);
  const [planId, setPlanId] = useState(initialDraft?.planId ?? '');
  const [restored, setRestored] = useState(Boolean(initialDraft && initialDraft.people.length > 0 && !request));
  const [receipt, setReceipt] = useState<Distribution | null>(null);
  const [newPlanDraft, setNewPlanDraft] = useState<FormValues | null>(null);

  const plans = data.plans.filter(plan => plan.active);
  const plan = plans.find(item => item.id === planId);
  const models = plan ? planModels(data, plan) : [];
  const planReady = Boolean(plan && models.length > 0);
  const peopleReady = people.length > 0;
  const activeStep = step === 3 && (!peopleReady || !planReady) ? (peopleReady ? 2 : 1) : step;
  const memberName = (id: string) => data.members.find(member => member.id === id)?.name ?? id;
  const poolName = (id: string) => data.pools.find(pool => pool.id === id)?.name ?? '模型池已不存在';

  useEffect(() => {
    if (!request) return;
    const target = data.plans.find(item => item.id === request.planId && item.active);
    if (target && planModels(data, target).length > 0) {
      setPlanId(target.id);
      setStep(1);
      setReceipt(null);
      setRestored(false);
      if (people.length > 0) {
        onToast(`已切换为方案「${target.name}」，保留已选的 ${people.length} 人。`);
      }
    } else {
      onToast('该方案当前不可用，请重新选择可用方案。');
    }
    onConsume?.();
  }, [request?.token]);

  useEffect(() => {
    try {
      if (people.length || planId) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ step: activeStep, people, planId }));
      else sessionStorage.removeItem(DRAFT_KEY);
    } catch { /* ignore storage restrictions */ }
  }, [activeStep, people, planId]);

  function resetDraft() {
    setPeople([]);
    setPlanId('');
    setStep(1);
    setRestored(false);
    try { sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
  }

  async function submit() {
    if (!plan || !people.length) return;
    try {
      const outcome = await run('distribution.execute', {
        operation: 'open_plan', planId: plan.id, memberIds: people, scope: 'members',
      }, { success: '开通已执行，结果记录在本页。' });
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
    const outcome = await run('save.plan', {
      name: String(values.name).trim(),
      range: { poolId: values.poolId, mode: 'follow', definitionIds: [] },
      amount: Number(values.amount),
      cadence: values.cadence,
      quotaDays: Number(values.quotaDays),
      entitlementDays: Number(values.entitlementDays),
      active: true,
      limits: { mode: 'inherit' },
    }, { success: '新方案已创建并自动选中。' });
    if (outcome.executed) {
      setNewPlanDraft(null);
      if (outcome.result && typeof outcome.result === 'object' && 'id' in outcome.result) {
        setPlanId(String((outcome.result as { id: string }).id));
      }
    }
  }

  const content = <div className="stack">
    <PageHead icon="userPlus" title="为人员开通" sub="选择人员和方案，确认金额与到期日后开通。开通不创建密钥，也不迁移已有权益。" />

    {restored && <div className="notice is-info">
      已恢复上次未完成的开通进度（已选 {people.length} 人）。
      <button type="button" className="link-btn" onClick={resetDraft}>重新开始</button>
    </div>}

    <ol className="steps" aria-label="开通步骤">
      {([
        [1, '选择人员', peopleReady, true],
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
      <div className="card-head"><h2>选择人员</h2><span className="card-sub">只显示当前账号可开通的范围；停用、到期或已有有效方案权益的人员会在确认时列出跳过原因。</span></div>
      <div className="card-body">
        {plan && planReady && <div className="notice is-info">
          <b>已选方案</b>
          <span className="grow">
            {plan.name}（{poolName(plan.range.poolId)} · {plan.cadence === 'monthly' ? '每月' : '一次性'} {money(plan.amount)} · {models.length} 个可用模型）
          </span>
          <button type="button" className="link-btn" onClick={() => setStep(2)}>更换方案</button>
        </div>}
        <div className="field">
          <span className="label">开通对象<span className="req" aria-hidden="true">*</span></span>
          <PersonField id="onboarding-people" scope="onboarding" multiple value={people} onChange={setPeople} placeholder="选择一名或多名人员" />
          <span className="help">已选 {people.length} 人。开通不会创建密钥，同事需自行在线使用或另行签发。</span>
        </div>
        {people.length > 0 && <div className="person-chips">
          {people.map(id => <span key={id} className="person-chip">{memberName(id)}
            <button type="button" className="icon-btn" aria-label={`移除 ${memberName(id)}`} onClick={() => setPeople(current => current.filter(item => item !== id))}>
              <Icon name="close" size={12} />
            </button>
          </span>)}
        </div>}
        <div className="row" style={{ marginTop: 14 }}>
          <span className="grow" />
          <button type="button" className="btn btn-primary" disabled={!people.length} onClick={() => setStep(planReady ? 3 : 2)}>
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
          <button type="button" className="btn btn-sm" onClick={() => setNewPlanDraft({
            name: '', poolId: data.pools[0]?.id ?? '', amount: '100', cadence: 'monthly', quotaDays: '30', entitlementDays: '90',
          })}>新建方案</button>
        </div>
      </div>
      <div className="card-body">
        {plans.length ? <div className="plan-list" role="radiogroup" aria-label="开通方案">
          {plans.map(item => {
            const available = planModels(data, item);
            const blocked = !available.length;
            return <label key={item.id} className={`plan-option ${planId === item.id ? 'is-selected' : ''} ${blocked ? 'is-blocked' : ''}`}>
              <input type="radio" name="onboarding-plan" value={item.id} checked={planId === item.id} disabled={blocked}
                onChange={() => setPlanId(item.id)} />
              <span className="plan-main">
                <span className="plan-title">{item.name}<Pill tone={blocked ? 'warn' : 'ok'}>{blocked ? '暂不可用' : '可用'}</Pill></span>
                <span className="plan-meta">{poolName(item.range.poolId)} · {item.range.mode === 'follow' ? '跟随模型池' : '仅指定模型'} · 可用模型 {available.length} 个</span>
                <span className="plan-meta">{item.cadence === 'monthly' ? '每月发放' : '一次性'} {money(item.amount)} · 额度 {item.quotaDays} 天 · 权益最长 {item.entitlementDays} 天</span>
                {blocked && <span className="plan-blocked">模型池没有开放且可用的模型。先到开通方案修正范围，或到模型池开放模型。</span>}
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
      <div className="card-head"><h2>确认开通</h2><span className="card-sub">确认后会逐人执行；停用、到期或已有权益的人员会被跳过并写明原因。</span></div>
      <div className="card-body">
        <div className="confirm-grid">
          <div><span>开通人员</span><b>{people.length} 人</b></div>
          <div><span>方案</span><b>{plan.name}</b></div>
          <div><span>每人额度</span><b>{money(plan.amount)}</b></div>
          <div><span>发放周期</span><b>{plan.cadence === 'monthly' ? '每月，不结转' : '一次性'}</b></div>
          <div><span>额度有效期</span><b>{plan.quotaDays} 天</b></div>
          <div><span>权益有效期</span><b>{plan.entitlementDays} 天</b></div>
          <div><span>模型池</span><b>{poolName(plan.range.poolId)}</b></div>
          <div><span>可用模型</span><b>{models.map(model => model.name).join('、') || '无'}</b></div>
        </div>
        <div className="row" style={{ marginTop: 16 }}>
          <button type="button" className="btn" onClick={() => setStep(1)}>修改人员</button>
          <button type="button" className="btn" onClick={() => setStep(2)}>更换方案</button>
          <span className="grow" />
          <button type="button" className="btn btn-primary" onClick={() => void submit()}>确认开通 {people.length} 人</button>
        </div>
      </div>
    </section>}

    {receipt && <section className="card" aria-labelledby="receipt-title">
      <div className="card-head"><h2 id="receipt-title">开通回执</h2>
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
              <td><div className="cell-main">{memberName(row.memberId)}</div></td>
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

    {activeStep < 3 && <p className="secondary">开通只授予模型与额度，不创建密钥；首次使用请到「密钥与接入」或直接在线使用。</p>}
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}
    {newPlanDraft && !previewing && <EditorDialog title="新建开通方案" wide
      fields={[
        { key: 'name', label: '方案名称', required: true, placeholder: '例如：研发标准月包' },
        { key: 'poolId', label: '模型池', type: 'select', required: true, options: data.pools.map(item => ({ value: item.id, label: item.name })) },
        { key: 'amount', label: '每人额度（元）', type: 'number', required: true, min: 0, step: '0.01' },
        { key: 'cadence', label: '发放周期', type: 'select', required: true, options: [{ value: 'monthly', label: '每月发放（不结转）' }, { value: 'once', label: '一次性' }] },
        { key: 'quotaDays', label: '额度有效期（天）', type: 'number', required: true, min: 1 },
        { key: 'entitlementDays', label: '权益有效期（天）', type: 'number', required: true, min: 1 },
      ]}
      initial={newPlanDraft} submitLabel="保存并选中"
      note="保存方案不发放额度；保存后自动回到当前开通步骤并选中新方案。"
      onSubmit={createPlanInline} onClose={() => setNewPlanDraft(null)} />}
    {dialog}
  </>;
}
