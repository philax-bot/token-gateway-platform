import { useEffect, useMemo, useState } from 'react';
import {
  capacityKeyFor, hasPermission, ROUTING_STRATEGIES,
  type CapacitySnapshot, type Member, type ModelPool, type PlatformSnapshot,
  type PoolCapacityShare, type PoolCapacityTier, type RoutingSimulation,
} from '@ai-gateway/contracts';
import { loadCapacity, simulatePool } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, CapacityMeter, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { integer, todayStamp } from '../format';
import { formatLimitsSummary, limitInitial, readLimits } from '../limit-fields';
import { entryBlock, readyPoolModelIds, sourceReadyBlock } from '../model-readiness';
import { RoutingDecisionView } from '../diagnostics';
import {
  ROUTING_STRATEGY_GUIDE, ROUTING_STRATEGY_ORDER,
  type RoutingStrategyKey,
} from '../routing-strategy-guide';
import '../styles/service-editor.css';

const POOL_STEPS = ['基础与开放范围', '路由策略与容量保护', '预览确认'] as const;
const TIER_LABELS: Record<PoolCapacityTier, string> = {
  shared: '共享竞争（默认）',
  burst: '保底可突发（burst）',
  reserved: '严格独享保底（reserved）',
};

export function PoolsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const canSimulate = hasPermission(actor, 'routing.simulate');
  const { run, dialog, poolReview } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState('');
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null);
  const [capError, setCapError] = useState('');
  const [editing, setEditing] = useState<{ existing?: ModelPool; draft: FormValues } | null>(null);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [poolModelQuery, setPoolModelQuery] = useState('');

  useEffect(() => {
    if (!nav.targetId) return;
    const hit = data.pools.find(p => p.id === nav.targetId);
    if (hit) {
      setSelectedId(hit.id);
      setStaleNotice('');
    } else {
      setStaleNotice(`未找到目标模型池（${nav.targetId}），可能已删除或不再存在。`);
    }
    nav.clearTarget();
  }, [nav.targetId, data.pools, nav]);

  useEffect(() => {
    if (!canRead) return;
    let alive = true;
    loadCapacity()
      .then(v => { if (alive) { setCapacity(v); setCapError(v.quality === 'collected' ? '' : '容量采集未完成，占用未知'); } })
      .catch(() => { if (alive) { setCapacity(null); setCapError('无法读取实时容量'); } });
    return () => { alive = false; };
  }, [canRead, data.revision]);

  const selectedPool = selectedId ? data.pools.find(p => p.id === selectedId) : undefined;
  const eligibleServices = data.services.filter(s => s.verification === 'passed' || editing?.existing?.entries.some(e => e.serviceId === s.id));

  const costSourceLabel = (key: string) => {
    if (key.startsWith('shared:')) {
      const id = key.slice('shared:'.length);
      const cap = (data.sharedCapacities ?? []).find(c => c.id === id);
      return cap ? `共享容量 · ${cap.name}` : `共享容量 · ${id}`;
    }
    if (key.startsWith('service:')) {
      const id = key.slice('service:'.length);
      const svc = data.services.find(s => s.id === id);
      return svc ? `独立服务 · ${svc.name}` : `独立服务 · ${id}`;
    }
    return key;
  };

  function openEditor(existing?: ModelPool) {
    const serviceIds = existing ? [...new Set(existing.entries.map(e => e.serviceId))] : [];
    const draft: FormValues = {
      name: existing?.name ?? '',
      strategy: existing?.routing?.strategy ?? 'stable',
      failureThreshold: String(existing?.routing?.failureThreshold ?? 0),
      cooldownSeconds: String(existing?.routing?.cooldownSeconds ?? 30),
      serviceIds,
      ...limitInitial('pool', existing?.limits, 'none'),
    };
    for (const s of data.services) {
      const capKey = capacityKeyFor(s);
      const existingShare = existing?.capacities?.find(c => c.key === capKey);
      if (draft[`capTier:${capKey}`] === undefined) {
        draft[`capTier:${capKey}`] = existingShare?.tier ?? 'shared';
        draft[`capRpm:${capKey}`] = existingShare?.guarantee?.rpm?.toString() ?? '';
        draft[`capTpm:${capKey}`] = existingShare?.guarantee?.tpm?.toString() ?? '';
        draft[`capConc:${capKey}`] = existingShare?.guarantee?.concurrency?.toString() ?? '';
      }
      for (const m of s.mappings) {
        const entry = existing?.entries.find(e => e.serviceId === s.id && e.definitionId === m.definitionId);
        const readyBlocked = Boolean(sourceReadyBlock(data, { serviceId: s.id, definitionId: m.definitionId }));
        draft[`include:${s.id}:${m.definitionId}`] = existing ? (entry ? 'yes' : 'no') : 'yes';
        draft[`open:${s.id}:${m.definitionId}`] = entry ? (entry.open ? 'yes' : 'no') : (readyBlocked ? 'no' : 'yes');
        draft[`weight:${s.id}:${m.definitionId}`] = String(entry?.weight ?? 1);
        draft[`priority:${s.id}:${m.definitionId}`] = String(entry?.priority ?? 0);
      }
    }
    setPoolModelQuery('');
    setProblem('');
    setStep(0);
    setEditing({ existing, draft });
  }

  function patchDraft(updates: Partial<FormValues>) {
    setProblem('');
    setEditing(previous => {
      if (!previous) return null;
      const next: FormValues = { ...previous.draft };
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) next[k] = v;
      }
      return { ...previous, draft: next };
    });
  }

  const stepOneFields = (): FieldSpec[] => [
    { key: 'name', label: '模型池名称', section: '基础与来源服务', required: true, placeholder: '例如：日常办公默认池' },
    {
      key: 'serviceIds', label: '纳入的模型服务', section: '基础与来源服务', type: 'multiple', required: true,
      options: eligibleServices.map(s => ({ value: s.id, label: `${s.name}（${s.mappings.length} 个模型${s.verification !== 'passed' ? ' · 未验证' : ''}）` })),
      help: eligibleServices.length ? '纳入服务后可在下方按模型勾选纳入范围与开放状态；未就绪来源不可直接开放。' : '暂无通过连接验证的服务，请先到「模型服务」验证。',
      action: canWrite ? { label: '+ 新建模型服务', onClick: () => { setEditing(null); onNavigate('models'); } } : undefined,
      onChange: (nextVal, nextValues, prevValues) => {
        const prevIds = new Set(Array.isArray(prevValues.serviceIds) ? prevValues.serviceIds : []);
        const nextIds = Array.isArray(nextVal) ? nextVal : [];
        const updates: Partial<FormValues> = {};
        for (const id of nextIds) {
          if (prevIds.has(id)) continue;
          const svc = data.services.find(s => s.id === id);
          if (!svc) continue;
          for (const m of svc.mappings) {
            const blocked = Boolean(sourceReadyBlock(data, { serviceId: svc.id, definitionId: m.definitionId }));
            if (nextValues[`include:${svc.id}:${m.definitionId}`] === undefined || prevValues[`include:${svc.id}:${m.definitionId}`] === 'no') {
              updates[`include:${svc.id}:${m.definitionId}`] = 'yes';
            }
            updates[`open:${svc.id}:${m.definitionId}`] = blocked ? 'no' : 'yes';
          }
        }
        return updates;
      },
    },
  ];

  const renderPoolEntries = (values: FormValues, patch: (updates: Partial<FormValues>) => void) => {
    const selectedSvcs = (Array.isArray(values.serviceIds) ? values.serviceIds : [])
      .map(id => data.services.find(s => s.id === id))
      .filter((s): s is NonNullable<typeof s> => !!s);
    if (!selectedSvcs.length) return null;

    const allMappings = selectedSvcs.flatMap(svc => svc.mappings.map(m => ({
      svc,
      m,
      included: values[`include:${svc.id}:${m.definitionId}`] !== 'no',
      block: sourceReadyBlock(data, { serviceId: svc.id, definitionId: m.definitionId })?.reason ?? null,
      open: values[`include:${svc.id}:${m.definitionId}`] !== 'no' && values[`open:${svc.id}:${m.definitionId}`] === 'yes',
    })));
    const includedCount = allMappings.filter(x => x.included).length;
    const readyOpenCount = allMappings.filter(x => x.open && !x.block).length;
    const unreadyOpenCount = allMappings.filter(x => x.open && x.block).length;
    const affectedActivePlans = editing?.existing && readyOpenCount === 0
      ? data.plans.filter(p => p.active && p.range.poolId === editing.existing!.id)
      : [];

    const needle = poolModelQuery.trim().toLowerCase();
    const setOpenReady = (openValue: 'yes' | 'no', targetSvcs = selectedSvcs) => {
      const updates: Partial<FormValues> = {};
      for (const s of targetSvcs) {
        for (const m of s.mappings) {
          if (values[`include:${s.id}:${m.definitionId}`] === 'no') continue;
          if (openValue === 'yes' && sourceReadyBlock(data, { serviceId: s.id, definitionId: m.definitionId })) {
            updates[`open:${s.id}:${m.definitionId}`] = 'no';
          } else {
            updates[`open:${s.id}:${m.definitionId}`] = openValue;
          }
        }
      }
      patch(updates);
    };

    // 按逻辑模型汇总当前草稿的开放就绪度
    const modelSummary = new Map<string, { name: string; modelId: string; readyOpen: number; included: number; issues: string[] }>();
    for (const item of allMappings) {
      if (!item.included) continue;
      const def = data.definitions.find(d => d.id === item.m.definitionId);
      const cur = modelSummary.get(item.m.definitionId) ?? {
        name: def?.name ?? item.m.definitionId,
        modelId: def?.modelId ?? item.m.definitionId,
        readyOpen: 0,
        included: 0,
        issues: [],
      };
      cur.included += 1;
      if (item.open && !item.block) cur.readyOpen += 1;
      else if (item.block && !cur.issues.includes(item.block)) cur.issues.push(item.block);
      modelSummary.set(item.m.definitionId, cur);
    }

    return <div className="stack" style={{ gap: 10 }}>
      <div className="service-tools">
        <span className="secondary grow">
          纳入 <b className="mono">{includedCount}</b> 条映射 · 可用开放 <b className="mono">{readyOpenCount}</b> 条
          {unreadyOpenCount > 0 && <> · <b style={{ color: 'var(--danger)' }}>{unreadyOpenCount} 条未就绪却保持开放</b></>}
        </span>
        {allMappings.length > 6 && <div className="provider-picker-search-wrap service-search-wrap">
          <Icon name="search" size={15} />
          <input className="input" type="search" aria-label="搜索池内模型" placeholder="搜索模型名称或标识"
            value={poolModelQuery} onChange={e => setPoolModelQuery(e.target.value)} />
        </div>}
        <button type="button" className="btn btn-sm" onClick={() => setOpenReady('yes')}>就绪项全部开放</button>
        <button type="button" className="btn btn-sm" onClick={() => setOpenReady('no')}>全部暂不开放</button>
      </div>

      {affectedActivePlans.length > 0 && (
        <div className="notice is-danger" role="alert">
          关闭全部可用来源将导致正在使用本模型池的启用方案无法调用模型：{affectedActivePlans.map(p => `「${p.name}」`).join('、')}。
        </div>
      )}
      {includedCount > 0 && readyOpenCount === 0 && affectedActivePlans.length === 0 && (
        <div className="notice is-warn" role="status">当前没有就绪且开放的模型来源，方案、项目与应用将无法通过此模型池调用模型。</div>
      )}
      {unreadyOpenCount > 0 && (
        <div className="notice is-warn" role="status">检测到未就绪来源仍处于开放状态，请关闭这些来源或先完善服务验证与计价后再保存。</div>
      )}

      {selectedSvcs.map(svc => {
        const rows = svc.mappings.filter(m => {
          if (!needle) return true;
          const def = data.definitions.find(d => d.id === m.definitionId);
          return `${def?.name ?? ''} ${def?.modelId ?? ''} ${m.upstreamModel}`.toLowerCase().includes(needle);
        });
        if (!rows.length) return null;
        const incCount = svc.mappings.filter(m => values[`include:${svc.id}:${m.definitionId}`] !== 'no').length;
        const openCount = svc.mappings.filter(m => values[`include:${svc.id}:${m.definitionId}`] !== 'no' && values[`open:${svc.id}:${m.definitionId}`] === 'yes').length;
        return <section key={svc.id} className="detail-group">
          <div className="detail-head">
            <span>{svc.name}（纳入 {incCount} / {svc.mappings.length} · 开放 {openCount}）</span>
            <div className="row-actions" style={{ marginLeft: 'auto' }}>
              <button type="button" className="link-btn" onClick={() => setOpenReady('yes', [svc])}>就绪全开</button>
              <button type="button" className="link-btn" onClick={() => setOpenReady('no', [svc])}>全关</button>
            </div>
          </div>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col" style={{ width: 72 }}>纳入</th>
              <th scope="col">平台模型</th>
              <th scope="col">上游模型标识</th>
              <th scope="col">就绪检查</th>
              <th scope="col" style={{ width: 168 }}>开放状态</th>
            </tr></thead>
            <tbody>{rows.map(m => {
              const def = data.definitions.find(d => d.id === m.definitionId);
              const included = values[`include:${svc.id}:${m.definitionId}`] !== 'no';
              const block = sourceReadyBlock(data, { serviceId: svc.id, definitionId: m.definitionId })?.reason ?? null;
              const isOpen = included && values[`open:${svc.id}:${m.definitionId}`] === 'yes';
              return <tr key={m.definitionId}>
                <td>
                  <input type="checkbox" aria-label={`纳入 ${svc.name} ${def?.name ?? m.definitionId}`}
                    checked={included}
                    onChange={e => patch({
                      [`include:${svc.id}:${m.definitionId}`]: e.target.checked ? 'yes' : 'no',
                      ...(!e.target.checked ? { [`open:${svc.id}:${m.definitionId}`]: 'no' } : {}),
                    })} />
                </td>
                <td>
                  <div className="cell-main">{def?.name ?? m.definitionId}</div>
                  <div className="cell-sub mono">{def?.modelId ?? m.definitionId}</div>
                </td>
                <td className="mono">{m.upstreamModel}</td>
                <td>{block ? <Pill tone="warn">{block}</Pill> : <Pill tone="ok">已就绪</Pill>}</td>
                <td>
                  <label className="inline-check">
                    <input type="checkbox" checked={isOpen}
                      disabled={!included || (!isOpen && Boolean(block))}
                      title={block ? `不可开放：${block}` : undefined}
                      onChange={e => patch({ [`open:${svc.id}:${m.definitionId}`]: e.target.checked ? 'yes' : 'no' })} />
                    <Pill tone={isOpen ? (block ? 'bad' : 'ok') : 'neutral'}>
                      {isOpen ? (block ? '开放但未就绪' : '开放使用') : '暂不开放'}
                    </Pill>
                  </label>
                </td>
              </tr>;
            })}</tbody>
          </table></div>
        </section>;
      })}

      {modelSummary.size > 0 && <section className="detail-group">
        <div className="detail-head"><span>按逻辑模型汇总（{modelSummary.size} 个模型）</span></div>
        <div className="table-scroll"><table>
          <thead><tr><th>逻辑模型</th><th className="num">纳入来源</th><th className="num">就绪且开放</th><th>说明</th></tr></thead>
          <tbody>{[...modelSummary.entries()].map(([defId, item]) => <tr key={defId}>
            <td><div className="cell-main">{item.name}</div><div className="cell-sub mono">{item.modelId}</div></td>
            <td className="num mono">{item.included}</td>
            <td className="num mono">{item.readyOpen}</td>
            <td>{item.readyOpen > 0 ? <Pill tone="ok">可用</Pill> : <Pill tone="warn">{item.issues[0] ?? '尚未开放'}</Pill>}</td>
          </tr>)}</tbody>
        </table></div>
      </section>}
    </div>;
  };

  function collectEntries(values: FormValues) {
    const svcIds = Array.isArray(values.serviceIds) ? values.serviceIds : [];
    return svcIds.flatMap(svcId => {
      const svc = data.services.find(s => s.id === svcId);
      if (!svc) return [];
      return svc.mappings
        .filter(m => values[`include:${svc.id}:${m.definitionId}`] !== 'no')
        .map(m => ({
          svc,
          mapping: m,
          def: data.definitions.find(d => d.id === m.definitionId),
          block: sourceReadyBlock(data, { serviceId: svc.id, definitionId: m.definitionId })?.reason ?? null,
          open: values[`open:${svc.id}:${m.definitionId}`] === 'yes',
        }));
    });
  }

  function validateStepOne(values: FormValues) {
    if (!String(values.name ?? '').trim()) throw new Error('请填写模型池名称。');
    const selectedEntries = collectEntries(values);
    if (!selectedEntries.length) throw new Error('请至少纳入一个模型服务的模型映射。');
    const badOpen = selectedEntries.find(item => item.open && item.block);
    if (badOpen) {
      throw new Error(`「${badOpen.svc.name} / ${badOpen.def?.name ?? badOpen.mapping.definitionId}」${badOpen.block}，无法设为开放，请先关闭该项或修复服务。`);
    }
  }

  async function previewPool() {
    if (!editing) return;
    const values = editing.draft;
    setProblem('');
    try {
      validateStepOne(values);
      const strategy = String(values.strategy || 'stable') as RoutingStrategyKey;
      if (!Object.hasOwn(ROUTING_STRATEGIES, strategy)) throw new Error('请选择有效的路由策略。');
      const failureThreshold = Number(values.failureThreshold);
      if (!Number.isInteger(failureThreshold) || failureThreshold < 0 || failureThreshold > 20) {
        throw new Error('连续故障隔离阈值需为 0 到 20 之间的整数。');
      }
      const rawCooldown = Number(values.cooldownSeconds);
      const cooldownSeconds = failureThreshold === 0
        ? (Number.isInteger(rawCooldown) && rawCooldown >= 1 && rawCooldown <= 3600 ? rawCooldown : 30)
        : rawCooldown;
      if (failureThreshold > 0 && (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 1 || cooldownSeconds > 3600)) {
        throw new Error('隔离冷却时间需为 1 到 3600 秒之间的整数。');
      }

      const selectedEntries = collectEntries(values);
      const entries = selectedEntries.map(({ svc, mapping, def, open }) => {
        const weight = Number(values[`weight:${svc.id}:${mapping.definitionId}`] ?? 1);
        const priority = Number(values[`priority:${svc.id}:${mapping.definitionId}`] ?? 0);
        if (!Number.isInteger(weight) || weight < 1 || weight > 1000) {
          throw new Error(`「${svc.name} / ${def?.name ?? mapping.definitionId}」的权重需为 1 到 1000 之间的整数。`);
        }
        if (!Number.isInteger(priority) || priority < 0 || priority > 100) {
          throw new Error(`「${svc.name} / ${def?.name ?? mapping.definitionId}」的优先级需为 0 到 100 之间的整数。`);
        }
        return {
          definitionId: mapping.definitionId,
          serviceId: svc.id,
          open,
          weight,
          priority,
        };
      });

      // 整理成本源容量隔离配置
      const costKeys = Array.from(new Set(selectedEntries.map(item => capacityKeyFor(item.svc))));
      const capacities: PoolCapacityShare[] = [];
      for (const key of costKeys) {
        const tier = (String(values[`capTier:${key}`] ?? 'shared') as PoolCapacityTier);
        if (tier === 'shared') {
          capacities.push({ key, tier: 'shared' });
          continue;
        }
        const parseOpt = (raw: unknown, label: string) => {
          const text = String(raw ?? '').trim();
          if (!text) return undefined;
          const n = Number(text);
          if (!Number.isInteger(n) || n <= 0) throw new Error(`${costSourceLabel(key)} 的 ${label} 保底需为正整数。`);
          return n;
        };
        const rpm = parseOpt(values[`capRpm:${key}`], 'RPM');
        const tpm = parseOpt(values[`capTpm:${key}`], 'TPM');
        const concurrency = parseOpt(values[`capConc:${key}`], '并发');
        if (rpm === undefined && tpm === undefined && concurrency === undefined) {
          throw new Error(`${costSourceLabel(key)} 选择了「${TIER_LABELS[tier]}」，请至少填写一项 RPM / TPM / 并发保底额度。`);
        }
        capacities.push({ key, tier, guarantee: { rpm, tpm, concurrency } });
      }

      setSaving(true);
      const outcome = await run('save.pool', {
        id: editing.existing?.id,
        name: String(values.name).trim(),
        routing: { strategy, failureThreshold, cooldownSeconds },
        limits: readLimits('pool', values),
        capacities,
        entries,
      }, { success: editing.existing ? '模型池已更新。' : '模型池已创建。' });
      if (outcome.executed) setEditing(null);
    } catch (cause) {
      setProblem(cause instanceof Error ? cause.message : '无法生成模型池预览，请重试。');
    } finally {
      setSaving(false);
    }
  }

  function renderEditor(state: { existing?: ModelPool; draft: FormValues }) {
    const { existing, draft } = state;
    const activeStep = poolReview ? 2 : step;
    const busyNow = poolReview ? poolReview.busy : saving;
    const stepsBar = <ol className="steps in-modal" aria-label="模型池配置进度">
      {POOL_STEPS.map((label, index) => {
        const current = index === activeStep;
        const done = index < activeStep;
        const canJump = done && !busyNow;
        return <li key={label} className={current ? 'is-current' : done ? 'is-done' : undefined}>
          <button type="button" disabled={!canJump} aria-current={current ? 'step' : undefined}
            onClick={() => {
              if (!canJump) return;
              if (poolReview) poolReview.cancel();
              setProblem('');
              setStep(index);
            }}>
            <span>{done ? '✓' : index + 1}</span>{label}
          </button>
        </li>;
      })}
    </ol>;

    const baseTitle = existing ? `调整模型池 · ${existing.name}` : '创建模型池';

    if (step === 0 && !poolReview) {
      return <EditorDialog
        key="pool-step-0"
        title={values => {
          const name = String(values.name ?? '').trim();
          return existing ? `调整模型池 · ${name || existing.name}` : name ? `创建模型池 · ${name}` : '创建模型池';
        }}
        subtitle="第一步填写模型池名称并勾选服务、纳入的模型子集与开放范围；下一步配置路由策略、故障隔离与容量保护。"
        icon="layers"
        size="xl"
        top={stepsBar}
        fields={stepOneFields}
        bottom={renderPoolEntries}
        initial={draft}
        submitLabel="下一步 · 路由与容量"
        note="仅已就绪来源允许开放使用；未就绪来源可先纳入但保持暂不开放。"
        onClose={() => setEditing(null)}
        onSubmit={values => {
          validateStepOne(values);
          setEditing({ existing, draft: values });
          setProblem('');
          setStep(1);
        }} />;
    }

    const strategy = (Object.hasOwn(ROUTING_STRATEGIES, String(draft.strategy)) ? draft.strategy : 'stable') as RoutingStrategyKey;
    const guide = ROUTING_STRATEGY_GUIDE[strategy];
    const sourceRows = collectEntries(draft);
    const byModel = new Map<string, typeof sourceRows>();
    for (const row of sourceRows) {
      const list = byModel.get(row.mapping.definitionId) ?? [];
      list.push(row);
      byModel.set(row.mapping.definitionId, list);
    }
    const multiSourceModels = [...byModel.values()].filter(rows => rows.filter(r => r.open).length > 1);
    const duplicatePriorityModels = strategy === 'priority'
      ? multiSourceModels.filter(rows => {
        const priorities = rows.filter(r => r.open).map(r => String(draft[`priority:${r.svc.id}:${r.mapping.definitionId}`] ?? '0'));
        return new Set(priorities).size === 1;
      })
      : [];
    const costKeys = Array.from(new Set(sourceRows.map(row => capacityKeyFor(row.svc))));
    const threshold = Number(draft.failureThreshold ?? 0);
    const isolationOn = Number.isFinite(threshold) && threshold > 0;
    const poolLimitMode = String(draft['pool:mode'] ?? 'none');
    const poolDisplayName = String(draft.name ?? '').trim() || existing?.name || '';
    const title = poolDisplayName ? `${existing ? '调整模型池' : '创建模型池'} · ${poolDisplayName}` : baseTitle;
    const subtitle = poolReview
      ? '请核对路由策略、故障隔离、容量隔离与模型开放范围，确认后立即生效并写入审计。'
      : '选择路由策略并按需配置故障隔离、池级限流保护与成本源容量隔离。';

    const close = () => {
      if (poolReview) {
        if (!poolReview.busy) { poolReview.cancel(); setEditing(null); }
      } else if (!saving) setEditing(null);
    };

    const footer = poolReview ? (
      <>
        <span className="foot-note">返回修改会保留已填写草稿；确认后立即生效并写入审计。</span>
        <div className="foot-actions">
          <button type="button" className="btn" disabled={poolReview.busy} onClick={close}>取消</button>
          <button type="button" className="btn" disabled={poolReview.busy} onClick={poolReview.cancel}>返回修改</button>
          <button type="button" className="btn btn-primary" disabled={poolReview.busy} onClick={() => void poolReview.confirm()}>
            {poolReview.busy ? '正在保存…' : existing ? '确认保存修改' : '确认创建模型池'}
          </button>
        </div>
      </>
    ) : (
      <>
        <span className="foot-note">
          当前策略：<b>{ROUTING_STRATEGIES[strategy]}</b>
          {isolationOn ? ` · 连续 ${threshold} 次失败隔离 ${draft.cooldownSeconds} 秒` : ' · 故障隔离已关闭'}
        </span>
        <div className="foot-actions">
          <button type="button" className="btn" disabled={saving} onClick={close}>取消</button>
          <button type="button" className="btn" disabled={saving} onClick={() => { setProblem(''); setStep(0); }}>上一步</button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void previewPool()}>
            {saving ? '正在预览…' : '预览并保存'}
          </button>
        </div>
      </>
    );

    return <Modal title={title} subtitle={subtitle} icon="layers" size="xl" footer={footer} onClose={close}>
      <div className="service-editor stack">
        {stepsBar}
        {poolReview ? (
          <section className="stack">{poolReview.content}</section>
        ) : (
          <fieldset className="service-body stack" disabled={saving}>
            <div className="pool-strategy-split">
              <div className="pool-strategy-list" role="radiogroup" aria-label="选择路由策略">
                {ROUTING_STRATEGY_ORDER.map(key => {
                  const item = ROUTING_STRATEGY_GUIDE[key];
                  const selected = strategy === key;
                  return <label key={key} className={`choice-row pool-strategy-choice ${selected ? 'is-selected' : ''}`}>
                    <input
                      type="radio"
                      name="pool-routing-strategy"
                      value={key}
                      checked={selected}
                      onChange={() => patchDraft({ strategy: key })}
                    />
                    <div className="pool-strategy-choice-body">
                      <div className="pool-strategy-choice-head">
                        <b>{ROUTING_STRATEGIES[key]}</b>
                        <Pill tone={item.tagTone}>{item.tag}</Pill>
                      </div>
                      <small>{item.summary}</small>
                    </div>
                  </label>;
                })}
              </div>

              <div className="pool-strategy-detail stack" aria-live="polite">
                <section className="detail-group">
                  <div className="detail-head">
                    <span>{ROUTING_STRATEGIES[strategy]} · 模式详解</span>
                    <span className="detail-head-sub">{guide.basis}</span>
                  </div>
                  <dl className="detail-list">
                    <div><dt>调度规则</dt><dd>{guide.rule}</dd></div>
                    <div><dt>适用场景</dt><dd>{guide.scenario}</dd></div>
                    <div><dt>运行示例</dt><dd>{guide.example}</dd></div>
                    <div><dt>参数与前提</dt><dd>{guide.prerequisite}</dd></div>
                  </dl>
                </section>

                {multiSourceModels.length === 0 && (
                  <div className="notice">
                    当前没有同一模型对应多个开放来源；路由策略差异会在同一模型接入 2 个及以上开放来源后生效。
                  </div>
                )}

                {guide.rankedBy ? (
                  <section className="detail-group">
                    <div className="detail-head">
                      <span>{guide.rankedBy === 'priority' ? '主备优先级与同级权重配置' : '来源权重配置'}</span>
                      <span className="detail-head-sub">
                        {guide.rankedBy === 'priority' ? '优先级 0–100（数值越小越优先），同级按权重分配' : '权重 1–1000（数值越大越优先）'}
                      </span>
                    </div>
                    <div className="table-scroll"><table>
                      <thead><tr>
                        <th scope="col">平台模型</th>
                        <th scope="col">来源服务</th>
                        <th scope="col">状态</th>
                        {guide.rankedBy === 'priority' && <th scope="col" className="num" style={{ width: 108 }}>优先级</th>}
                        <th scope="col" className="num" style={{ width: 108 }}>{guide.rankedBy === 'priority' ? '同级权重' : '权重'}</th>
                      </tr></thead>
                      <tbody>{sourceRows.map(row => {
                        const wKey = `weight:${row.svc.id}:${row.mapping.definitionId}`;
                        const pKey = `priority:${row.svc.id}:${row.mapping.definitionId}`;
                        const modelLabel = row.def?.name ?? row.mapping.definitionId;
                        return <tr key={`${row.svc.id}:${row.mapping.definitionId}`}>
                          <td>
                            <div className="cell-main">{modelLabel}</div>
                            <div className="cell-sub mono">{row.def?.modelId ?? row.mapping.upstreamModel}</div>
                          </td>
                          <td>{row.svc.name}</td>
                          <td><Pill tone={row.open ? 'ok' : 'neutral'}>{row.open ? '开放' : '未开放'}</Pill></td>
                          {guide.rankedBy === 'priority' && (
                            <td className="num">
                              <input className="input pool-num-input" type="number" min={0} max={100}
                                aria-label={`${row.svc.name} ${modelLabel} 优先级`}
                                value={String(draft[pKey] ?? '0')}
                                onChange={e => patchDraft({ [pKey]: e.target.value })} />
                            </td>
                          )}
                          <td className="num">
                            <input className="input pool-num-input" type="number" min={1} max={1000}
                              aria-label={`${row.svc.name} ${modelLabel} 权重`}
                              value={String(draft[wKey] ?? '1')}
                              onChange={e => patchDraft({ [wKey]: e.target.value })} />
                          </td>
                        </tr>;
                      })}</tbody>
                    </table></div>
                  </section>
                ) : (
                  <div className="notice is-info">
                    「{ROUTING_STRATEGIES[strategy]}」无需手动设置来源权重或优先级，系统将按上述规则自动选择最优候选。
                  </div>
                )}

                {duplicatePriorityModels.length > 0 && (
                  <div className="notice is-warn" role="status">
                    模型 {duplicatePriorityModels.map(rows => `「${rows[0].def?.name ?? rows[0].mapping.definitionId}」`).join('、')} 的多个开放来源优先级相同，请设置不同数字（如主用 0、备用 10）才能区分主备。
                  </div>
                )}
              </div>
            </div>

            <details className="disclosure">
              <summary>
                故障隔离保护（当前：{isolationOn ? `连续 ${threshold} 次失败隔离 ${draft.cooldownSeconds} 秒` : '已关闭'}）
              </summary>
              <div className="editor-grid">
                <label className="field">
                  <span className="label">连续故障隔离阈值（0 关闭）</span>
                  <input className="input" type="number" min={0} max={20}
                    value={String(draft.failureThreshold ?? '0')}
                    onChange={e => patchDraft({ failureThreshold: e.target.value })} />
                  <span className="help">仅统计已转发的上游错误、超时或部分失败；额度不足等业务拒绝不计入。填 0 关闭自动隔离。</span>
                </label>
                <label className="field">
                  <span className="label">隔离冷却时间（秒）</span>
                  <input className="input" type="number" min={1} max={3600} disabled={!isolationOn}
                    value={String(draft.cooldownSeconds ?? '30')}
                    onChange={e => patchDraft({ cooldownSeconds: e.target.value })} />
                  <span className="help">触发隔离后在该时段内跳过该来源，冷却结束自动恢复参与路由（范围 1–3600 秒）。</span>
                </label>
              </div>
            </details>

            <details className="disclosure">
              <summary>模型池级限流保护（当前：{poolLimitMode === 'custom' ? '自定义上限' : poolLimitMode === 'inherit' ? '继承企业默认' : '本级不额外限制'}）</summary>
              <div className="editor-grid">
                <label className="field full">
                  <span className="label">保护方式</span>
                  <Select searchable={false} value={poolLimitMode}
                    options={[
                      { value: 'none', label: '本级不额外限制' },
                      { value: 'inherit', label: '继承企业默认' },
                      { value: 'custom', label: '自定义本级数值上限' },
                    ]}
                    onChange={v => patchDraft({ 'pool:mode': v })} />
                </label>
                {poolLimitMode === 'custom' && <>
                  <label className="field"><span className="label">每分钟请求数（RPM）</span>
                    <input className="input" type="number" min={1} value={String(draft['pool:rpm'] ?? '')} onChange={e => patchDraft({ 'pool:rpm': e.target.value })} /></label>
                  <label className="field"><span className="label">每分钟 Token（TPM）</span>
                    <input className="input" type="number" min={1} value={String(draft['pool:tpm'] ?? '')} onChange={e => patchDraft({ 'pool:tpm': e.target.value })} /></label>
                  <label className="field"><span className="label">最大并发数</span>
                    <input className="input" type="number" min={1} value={String(draft['pool:concurrency'] ?? '')} onChange={e => patchDraft({ 'pool:concurrency': e.target.value })} /></label>
                  <label className="field"><span className="label">单次最大输出 Token</span>
                    <input className="input" type="number" min={1} value={String(draft['pool:maxOutputTokens'] ?? '')} onChange={e => patchDraft({ 'pool:maxOutputTokens': e.target.value })} /></label>
                </>}
              </div>
            </details>

            {costKeys.length > 0 && <details className="disclosure">
              <summary>成本源容量隔离与保底（共 {costKeys.length} 个底层成本源）</summary>
              <div className="stack" style={{ gap: 10 }}>
                <p className="secondary">当多个模型池共用同一底层服务或共享容量时，可按成本源设置「共享竞争」「保底可突发」或「严格独享保底」隔离策略。</p>
                {costKeys.map(key => {
                  const tier = String(draft[`capTier:${key}`] ?? 'shared') as PoolCapacityTier;
                  return <div key={key} className="detail-group" style={{ padding: '10px 12px' }}>
                    <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                      <div className="grow">
                        <div className="cell-main">{costSourceLabel(key)}</div>
                        <div className="cell-sub mono">{key}</div>
                      </div>
                      <label className="field" style={{ margin: 0, minWidth: 210 }}>
                        <span className="label">隔离模式</span>
                        <Select compact searchable={false} value={tier}
                          options={Object.entries(TIER_LABELS).map(([v, l]) => ({ value: v, label: l }))}
                          onChange={v => patchDraft({ [`capTier:${key}`]: v })} />
                      </label>
                      {tier !== 'shared' && <>
                        <label className="field" style={{ margin: 0, width: 110 }}><span className="label">保底 RPM</span>
                          <input className="input" type="number" min={1} value={String(draft[`capRpm:${key}`] ?? '')}
                            onChange={e => patchDraft({ [`capRpm:${key}`]: e.target.value })} /></label>
                        <label className="field" style={{ margin: 0, width: 125 }}><span className="label">保底 TPM</span>
                          <input className="input" type="number" min={1} value={String(draft[`capTpm:${key}`] ?? '')}
                            onChange={e => patchDraft({ [`capTpm:${key}`]: e.target.value })} /></label>
                        <label className="field" style={{ margin: 0, width: 100 }}><span className="label">保底并发</span>
                          <input className="input" type="number" min={1} value={String(draft[`capConc:${key}`] ?? '')}
                            onChange={e => patchDraft({ [`capConc:${key}`]: e.target.value })} /></label>
                      </>}
                    </div>
                  </div>;
                })}
              </div>
            </details>}

            <details className="disclosure">
              <summary>六种路由模式一览对比</summary>
              <div className="table-scroll"><table className="pool-compare-table">
                <thead><tr>
                  <th scope="col">路由模式</th>
                  <th scope="col">核心排序依据</th>
                  <th scope="col">需配置参数</th>
                  <th scope="col">最适合的场景</th>
                  <th scope="col" className="col-actions">选用</th>
                </tr></thead>
                <tbody>{ROUTING_STRATEGY_ORDER.map(key => {
                  const item = ROUTING_STRATEGY_GUIDE[key];
                  const active = strategy === key;
                  return <tr key={key} className={active ? 'is-row-selected' : undefined}>
                    <td><div className="cell-main">{ROUTING_STRATEGIES[key]}</div></td>
                    <td>{item.basis}</td>
                    <td><Pill tone={item.tagTone}>{item.paramLabel}</Pill></td>
                    <td>{item.scenario}</td>
                    <td className="col-actions">
                      {active
                        ? <Pill tone="ok">当前已选</Pill>
                        : <button type="button" className="link-btn" onClick={() => patchDraft({ strategy: key })}>切换此模式</button>}
                    </td>
                  </tr>;
                })}</tbody>
              </table></div>
            </details>

            {problem && <div className="notice is-danger" role="alert">{problem}</div>}
          </fieldset>
        )}
      </div>
    </Modal>;
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有模型池管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    模型池配置仅供运营管理。
  </EmptyState></div>;

  const personalDefault = data.pools.find(p => p.id === data.settings.personalDefaultPoolId);
  const projectDefault = data.pools.find(p => p.id === data.settings.projectDefaultPoolId);
  const pendingUnreadyEntries = data.pools.reduce((sum, pool) =>
    sum + pool.entries.filter(e => e.open && Boolean(entryBlock(data, e))).length, 0);
  const readyOpenModelIds = new Set(data.pools.flatMap(p => readyPoolModelIds(data, p.id)));

  const poolPeakWater = (poolId: string) => {
    const row = capacity?.rows.find(r => r.kind === 'pool' && r.resourceId === poolId);
    if (!row) return null;
    const vals = [row.rpm.percent, row.tpm.percent, row.concurrency.percent].filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  };

  const listView = <div className="stack">
    <PageHead icon="layers" title="模型池" sub="组合已验证模型服务并控制开放范围；详情页支持路由试算，解释候选排序与跳过原因。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => onNavigate('models')}>模型服务</button>
        {canWrite && <button type="button" className="btn btn-primary" onClick={() => openEditor()}>创建模型池</button>}
      </>} />

    {staleNotice && <div className="notice is-warn" role="status">{staleNotice}</div>}

    <StatStrip cells={[
      { label: '模型池', value: integer(data.pools.length), note: `个人默认：${personalDefault?.name ?? '未设'} · 项目默认：${projectDefault?.name ?? '未设'}` },
      { label: '就绪开放模型', value: integer(readyOpenModelIds.size), note: '按逻辑模型去重' },
      { label: '待处理开放项', value: integer(pendingUnreadyEntries), note: '已开放但来源未就绪', tone: pendingUnreadyEntries > 0 ? 'alert' : undefined },
      { label: '实时容量', value: capError ? '未知' : '已采集', note: capError || '来自监控采集', tone: capError ? 'alert' : undefined, isText: true },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>模型池列表</h2>
        <span className="card-sub">同一服务可供多个模型池使用；跟随模式的方案会自动同步开放范围。</span>
        {canWrite && <div className="card-actions">
          <button type="button" className="link-btn" onClick={() => onNavigate('models')}>+ 新建模型服务</button>
        </div>}
      </div>
      <div className="card-body tight">
        {data.pools.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">模型池</th>
            <th scope="col">路由策略 / 故障隔离</th>
            <th scope="col">开放与就绪</th>
            <th scope="col">容量水位</th>
            <th scope="col">默认池</th>
            <th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{data.pools.map(pool => {
            const readyIds = readyPoolModelIds(data, pool.id);
            const totalModels = new Set(pool.entries.map(e => e.definitionId)).size;
            const unreadyOpen = pool.entries.filter(e => e.open && Boolean(entryBlock(data, e))).length;
            const defaults = [data.settings.personalDefaultPoolId === pool.id ? '个人' : '', data.settings.projectDefaultPoolId === pool.id ? '项目' : ''].filter(Boolean).join(' · ');
            const peak = poolPeakWater(pool.id);
            return <tr key={pool.id} className="is-clickable" onClick={() => setSelectedId(pool.id)}>
              <td><div className="cell-main">{pool.name}</div><div className="cell-sub">{pool.entries.length} 条来源配置</div></td>
              <td>
                <div className="cell-main">{ROUTING_STRATEGIES[pool.routing?.strategy ?? 'stable']}</div>
                <div className="cell-sub">{pool.routing?.failureThreshold ? `连续 ${pool.routing.failureThreshold} 次失败隔离 ${pool.routing.cooldownSeconds} 秒` : '故障隔离关闭'}</div>
              </td>
              <td>
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  <Pill tone={readyIds.length > 0 ? 'ok' : 'warn'}>{readyIds.length} / {totalModels} 就绪开放</Pill>
                  {unreadyOpen > 0 && <Pill tone="bad">{unreadyOpen} 待处理</Pill>}
                </div>
              </td>
              <td className="mono">{peak === null ? <span className="muted">—</span> : <Pill tone={peak >= 90 ? 'bad' : peak >= 75 ? 'warn' : 'info'}>{peak.toFixed(1)}%</Pill>}</td>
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

    <div className="row" style={{ gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('catalog')}>前往模型登记</button>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('models')}>前往模型服务</button>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('capacity')}>前往容量与保护</button>
    </div>
  </div>;

  const main = selectedPool
    ? <PoolDetailView pool={selectedPool} data={data} canWrite={canWrite} canSimulate={canSimulate} capacity={capacity} capError={capError}
      onBack={() => setSelectedId(null)} onEdit={() => openEditor(selectedPool)} onNavigate={onNavigate} />
    : listView;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{main}</div></div>
    : main}
    {editing && renderEditor(editing)}
    {!poolReview && dialog}
  </>;
}

function PoolDetailView({ pool, data, canWrite, canSimulate, capacity, capError, onBack, onEdit, onNavigate }: {
  pool: ModelPool; data: PlatformSnapshot; canWrite: boolean; canSimulate: boolean;
  capacity: CapacitySnapshot | null; capError: string;
  onBack: () => void; onEdit: () => void; onNavigate: (page: string) => void;
}) {
  const nav = useNav();
  const models = useMemo(() => data.definitions.filter(d => pool.entries.some(e => e.definitionId === d.id)), [data.definitions, pool.entries]);
  const [modelId, setModelId] = useState(models[0]?.modelId ?? '');
  const [strategy, setStrategy] = useState(pool.routing?.strategy ?? 'stable');
  const [simRequestId, setSimRequestId] = useState<string>(() => crypto.randomUUID());
  const [estimatedInputTokens, setEstimatedInputTokens] = useState('1000');
  const [maxOutputTokens, setMaxOutputTokens] = useState('1024');
  const [trialOverrides, setTrialOverrides] = useState<Record<string, { weight: string; priority: string }>>({});
  const [simResult, setSimResult] = useState<RoutingSimulation | null>(null);
  const [simBusy, setSimBusy] = useState(false);
  const [simError, setSimError] = useState('');

  useEffect(() => {
    if (!models.some(m => m.modelId === modelId)) {
      setModelId(models[0]?.modelId ?? '');
    }
  }, [models, modelId]);

  const modelName = (id: string) => data.definitions.find(d => d.id === id)?.name ?? id;
  const serviceName = (id: string) => data.services.find(s => s.id === id)?.name ?? id;
  const poolCap = capacity?.rows.find(r => r.kind === 'pool' && r.resourceId === pool.id);
  const currentDef = models.find(m => m.modelId === modelId);
  const simEntries = useMemo(() => pool.entries.filter(e => e.definitionId === currentDef?.id), [pool.entries, currentDef?.id]);

  // 聚合开放模型视图
  const openModelsTable = useMemo(() => {
    const grouped = new Map<string, { defId: string; readyCount: number; blockedReasons: string[]; openServices: string[] }>();
    for (const entry of pool.entries) {
      if (!entry.open) continue;
      const cur = grouped.get(entry.definitionId) ?? { defId: entry.definitionId, readyCount: 0, blockedReasons: [], openServices: [] };
      const reason = entryBlock(data, entry)?.reason ?? null;
      if (!reason) {
        cur.readyCount += 1;
        cur.openServices.push(serviceName(entry.serviceId));
      } else if (!cur.blockedReasons.includes(reason)) {
        cur.blockedReasons.push(reason);
      }
      grouped.set(entry.definitionId, cur);
    }
    return [...grouped.values()];
  }, [pool.entries, data]);

  function resetSimulation() {
    setStrategy(pool.routing?.strategy ?? 'stable');
    setSimRequestId(crypto.randomUUID());
    setEstimatedInputTokens('1000');
    setMaxOutputTokens('1024');
    setTrialOverrides({});
    setSimResult(null);
    setSimError('');
  }

  async function runSimulation() {
    if (!modelId || !canSimulate) return;
    setSimBusy(true); setSimError(''); setSimResult(null);
    try {
      const reqId = simRequestId.trim() || crypto.randomUUID();
      const res = await simulatePool(pool.id, {
        modelId,
        requestId: reqId,
        estimatedInputTokens: Math.max(1, Number(estimatedInputTokens) || 1000),
        ...(maxOutputTokens.trim() ? { maxOutputTokens: Math.max(1, Number(maxOutputTokens) || 1024) } : {}),
        routing: { strategy, failureThreshold: pool.routing?.failureThreshold ?? 0, cooldownSeconds: pool.routing?.cooldownSeconds ?? 30 },
        entries: simEntries.map(e => {
          const ov = trialOverrides[e.serviceId];
          return {
            serviceId: e.serviceId,
            weight: ov?.weight ? Number(ov.weight) : (e.weight ?? 1),
            priority: ov?.priority ? Number(ov.priority) : (e.priority ?? 0),
          };
        }),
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

    <section className="card">
      <div className="card-head">
        <h2>池级容量水位与限流保护</h2>
        <span className="card-sub">当前池级保护：{formatLimitsSummary(pool.limits)}</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => onNavigate('capacity')}>前往容量与保护</button>
        </div>
      </div>
      <div className="card-body">
        <CapacityMeter
          rpm={poolCap?.rpm}
          tpm={poolCap?.tpm}
          concurrency={poolCap?.concurrency}
          collectedAt={capacity?.collectedAt}
          error={capError}
        />
      </div>
    </section>

    <section className="card">
      <div className="card-head"><h2>开放模型汇总（{openModelsTable.length}）</h2><span className="card-sub">按逻辑模型汇总当前开放且就绪的来源。</span></div>
      <div className="card-body tight">
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">逻辑模型</th><th scope="col">就绪状态</th><th scope="col">可用来源服务</th></tr></thead>
          <tbody>{openModelsTable.map(row => {
            const def = data.definitions.find(d => d.id === row.defId);
            return <tr key={row.defId}>
              <td><div className="cell-main">{def?.name ?? row.defId}</div><div className="cell-sub mono">{def?.modelId ?? row.defId}</div></td>
              <td>{row.readyCount > 0 ? <Pill tone="ok">{row.readyCount} 个来源就绪</Pill> : <Pill tone="warn">{row.blockedReasons[0] ?? '来源未就绪'}</Pill>}</td>
              <td>{row.openServices.join('、') || <span className="muted">无可用来源</span>}</td>
            </tr>;
          })}
          {!openModelsTable.length && <tr><td className="empty" colSpan={3}>当前模型池没有开放任何模型。</td></tr>}
          </tbody>
        </table></div>
      </div>
    </section>

    <section className="card">
      <div className="card-head"><h2>来源明细与就绪状态</h2></div>
      <div className="card-body tight">
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">逻辑模型</th><th scope="col">模型服务</th><th scope="col">开放状态</th><th scope="col">就绪检查</th><th scope="col" className="num">权重 / 优先级</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{pool.entries.map(e => {
            const block = entryBlock(data, e)?.reason ?? null;
            return <tr key={`${e.serviceId}-${e.definitionId}`}>
              <td><div className="cell-main">{modelName(e.definitionId)}</div></td>
              <td>{serviceName(e.serviceId)}</td>
              <td><Pill tone={e.open ? (block ? 'bad' : 'ok') : 'neutral'}>{e.open ? (block ? '开放但未就绪' : '开放使用') : '暂不开放'}</Pill></td>
              <td>{block ? <Pill tone="warn">{block}</Pill> : <Pill tone="ok">已就绪</Pill>}</td>
              <td className="num mono">{e.weight ?? 1} / {e.priority ?? 0}</td>
              <td className="col-actions"><button type="button" className="link-btn" onClick={() => nav.navigate('models', { targetId: e.serviceId })}>查看服务</button></td>
            </tr>;
          })}</tbody>
        </table></div>
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>路由排序试算</h2>
        <span className="card-sub">在不真实调用上游的情况下解释候选服务排序与跳过原因。</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={resetSimulation}>重置参数</button>
        </div>
      </div>
      <div className="card-body stack">
        {!canSimulate && <div className="notice is-info">当前职责不含路由试算权限（`routing.simulate`），仅可查看模型池配置。</div>}
        <div className="editor-grid">
          <label className="field"><span className="label">试算模型</span>
            <Select value={modelId} onChange={v => { setModelId(v); setTrialOverrides({}); setSimResult(null); }} emptyText="模型池暂无模型"
              options={models.map(m => ({ value: m.modelId, label: `${m.name} · ${m.modelId}` }))} /></label>
          <label className="field"><span className="label">模拟策略</span>
            <Select value={strategy}
              onChange={value => setStrategy(value as NonNullable<ModelPool['routing']>['strategy'])}
              options={ROUTING_STRATEGY_ORDER.map(key => ({
                value: key,
                label: ROUTING_STRATEGIES[key],
                help: ROUTING_STRATEGY_GUIDE[key].summary,
              }))} /></label>
          <label className="field"><span className="label">试算请求 ID（影响一致性哈希）</span>
            <input className="input mono" value={simRequestId} onChange={e => setSimRequestId(e.target.value)} /></label>
          <label className="field"><span className="label">预估输入 Token</span>
            <input className="input" type="number" min={1} value={estimatedInputTokens} onChange={e => setEstimatedInputTokens(e.target.value)} /></label>
          <label className="field"><span className="label">最大输出 Token（可选）</span>
            <input className="input" type="number" min={1} value={maxOutputTokens} onChange={e => setMaxOutputTokens(e.target.value)} /></label>
        </div>

        {simEntries.length > 0 && <details className="disclosure">
          <summary>试算临时权重 / 优先级覆盖（不保存配置）</summary>
          <div className="table-scroll"><table>
            <thead><tr><th>来源服务</th><th className="num">临时权重</th><th className="num">临时优先级</th></tr></thead>
            <tbody>{simEntries.map(e => {
              const ov = trialOverrides[e.serviceId] ?? { weight: String(e.weight ?? 1), priority: String(e.priority ?? 0) };
              return <tr key={e.serviceId}>
                <td>{serviceName(e.serviceId)}</td>
                <td className="num"><input className="input pool-num-input" type="number" min={1} max={1000} value={ov.weight}
                  onChange={ev => setTrialOverrides(prev => ({ ...prev, [e.serviceId]: { ...ov, weight: ev.target.value } }))} /></td>
                <td className="num"><input className="input pool-num-input" type="number" min={0} max={100} value={ov.priority}
                  onChange={ev => setTrialOverrides(prev => ({ ...prev, [e.serviceId]: { ...ov, priority: ev.target.value } }))} /></td>
              </tr>;
            })}</tbody>
          </table></div>
        </details>}

        <div className="row">
          <button type="button" className="btn btn-primary" disabled={!canSimulate || simBusy || !modelId} onClick={() => void runSimulation()}>
            <Icon name="play" size={14} />{simBusy ? '试算中…' : '运行路由试算'}
          </button>
        </div>

        {simError && <div className="notice is-danger" role="alert">{simError}</div>}
        {simResult && <div className="stack">
          {simResult.notice && <div className="notice is-info">{simResult.notice}</div>}
          <RoutingDecisionView decision={simResult.decision} data={data} />
        </div>}
      </div>
    </section>
  </div>;
}
