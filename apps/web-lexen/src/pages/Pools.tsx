import { useEffect, useState } from 'react';
import {
  hasPermission, ROUTING_STRATEGIES,
  type CapacitySnapshot, type Member, type ModelPool, type PlatformSnapshot, type RoutingSimulation,
} from '@ai-gateway/contracts';
import { loadCapacity, simulatePool } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { integer, todayStamp } from '../format';
import {
  ROUTING_STRATEGY_GUIDE, ROUTING_STRATEGY_ORDER,
  type RoutingStrategyKey,
} from '../routing-strategy-guide';
import '../styles/service-editor.css';

const POOL_STEPS = ['基础与开放范围', '选择路由策略', '预览确认'] as const;

export function PoolsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const { run, dialog, poolReview } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [capacity, setCapacity] = useState<CapacitySnapshot | null>(null);
  const [capError, setCapError] = useState('');
  const [editing, setEditing] = useState<{ existing?: ModelPool; draft: FormValues } | null>(null);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [poolModelQuery, setPoolModelQuery] = useState('');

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
      key: 'serviceIds', label: '纳入的已验证服务', section: '基础与来源服务', type: 'multiple', required: true,
      options: eligibleServices.map(s => ({ value: s.id, label: `${s.name}（${s.mappings.length} 个模型）` })),
      help: eligibleServices.length ? '只列出通过连接验证的模型服务；纳入后可在下方批量调整开放状态。' : '暂无通过连接验证的服务，请先到「模型服务」验证。',
    },
  ];

  const renderPoolEntries = (values: FormValues, patch: (updates: Partial<FormValues>) => void) => {
    const selectedSvcs = (Array.isArray(values.serviceIds) ? values.serviceIds : [])
      .map(id => data.services.find(s => s.id === id))
      .filter((s): s is NonNullable<typeof s> => !!s);
    if (!selectedSvcs.length) return null;
    const totalModels = selectedSvcs.reduce((sum, s) => sum + s.mappings.length, 0);
    const totalOpen = selectedSvcs.reduce((sum, s) => sum + s.mappings.filter(m => values[`open:${s.id}:${m.definitionId}`] !== 'no').length, 0);
    const needle = poolModelQuery.trim().toLowerCase();
    const setAll = (openValue: 'yes' | 'no', targetSvcs = selectedSvcs) => {
      const updates: Partial<FormValues> = {};
      for (const s of targetSvcs) {
        for (const m of s.mappings) updates[`open:${s.id}:${m.definitionId}`] = openValue;
      }
      patch(updates);
    };
    return <div className="stack" style={{ gap: 10 }}>
      <div className="service-tools">
        <span className="secondary grow">
          共纳入 <b className="mono">{selectedSvcs.length}</b> 个服务 · 已开放 <b className="mono">{totalOpen} / {totalModels}</b> 条模型映射
        </span>
        {totalModels > 6 && <div className="provider-picker-search-wrap service-search-wrap">
          <Icon name="search" size={15} />
          <input className="input" type="search" aria-label="搜索池内模型" placeholder="搜索模型名称或标识"
            value={poolModelQuery} onChange={e => setPoolModelQuery(e.target.value)} />
        </div>}
        <button type="button" className="btn btn-sm" onClick={() => setAll('yes')}>全部开放</button>
        <button type="button" className="btn btn-sm" onClick={() => setAll('no')}>全部暂不开放</button>
      </div>
      {totalModels > 0 && totalOpen === 0 && (
        <div className="notice is-warn" role="status">请至少开放 1 个模型，否则开通方案、项目与应用无法选用此模型池。</div>
      )}
      {selectedSvcs.map(svc => {
        const rows = svc.mappings.filter(m => {
          if (!needle) return true;
          const def = data.definitions.find(d => d.id === m.definitionId);
          return `${def?.name ?? ''} ${def?.modelId ?? ''} ${m.upstreamModel}`.toLowerCase().includes(needle);
        });
        if (!rows.length) return null;
        const openCount = svc.mappings.filter(m => values[`open:${svc.id}:${m.definitionId}`] !== 'no').length;
        return <section key={svc.id} className="detail-group">
          <div className="detail-head">
            <span>{svc.name}（开放 {openCount} / {svc.mappings.length}）</span>
            <div className="row-actions" style={{ marginLeft: 'auto' }}>
              <button type="button" className="link-btn" onClick={() => setAll('yes', [svc])}>全开</button>
              <button type="button" className="link-btn" onClick={() => setAll('no', [svc])}>全关</button>
            </div>
          </div>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">平台模型</th>
              <th scope="col">上游模型标识</th>
              <th scope="col" style={{ width: 168 }}>开放状态</th>
            </tr></thead>
            <tbody>{rows.map(m => {
              const def = data.definitions.find(d => d.id === m.definitionId);
              const isOpen = values[`open:${svc.id}:${m.definitionId}`] !== 'no';
              return <tr key={m.definitionId}>
                <td>
                  <div className="cell-main">{def?.name ?? m.definitionId}</div>
                  <div className="cell-sub mono">{def?.modelId ?? m.definitionId}</div>
                </td>
                <td className="mono">{m.upstreamModel}</td>
                <td>
                  <label className="inline-check">
                    <input type="checkbox" checked={isOpen}
                      onChange={e => patch({ [`open:${svc.id}:${m.definitionId}`]: e.target.checked ? 'yes' : 'no' })} />
                    <Pill tone={isOpen ? 'ok' : 'neutral'}>{isOpen ? '开放使用' : '暂不开放'}</Pill>
                  </label>
                </td>
              </tr>;
            })}</tbody>
          </table></div>
        </section>;
      })}
    </div>;
  };

  function validateStepOne(values: FormValues) {
    if (!String(values.name ?? '').trim()) throw new Error('请填写模型池名称。');
    const svcIds = Array.isArray(values.serviceIds) ? values.serviceIds : [];
    const selectedSvcs = svcIds.map(id => data.services.find(s => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
    if (!selectedSvcs.length) throw new Error('请至少选择一个已验证的模型服务。');
    const entries = selectedSvcs.flatMap(svc => svc.mappings.map(m => ({
      open: values[`open:${svc.id}:${m.definitionId}`] !== 'no',
    })));
    if (entries.length && !entries.some(e => e.open)) {
      throw new Error('模型池至少需要开放一个模型，否则开通方案无法选用。');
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
        ? (Number.isInteger(rawCooldown) && rawCooldown >= 1 && rawCooldown <= 600 ? rawCooldown : 60)
        : rawCooldown;
      if (failureThreshold > 0 && (!Number.isInteger(cooldownSeconds) || cooldownSeconds < 1 || cooldownSeconds > 600)) {
        throw new Error('隔离冷却时间需为 1 到 600 秒之间的整数。');
      }

      const svcIds = Array.isArray(values.serviceIds) ? values.serviceIds : [];
      const entries = svcIds.flatMap(svcId => {
        const svc = data.services.find(s => s.id === svcId);
        if (!svc) return [];
        return svc.mappings.map(m => {
          const weight = Number(values[`weight:${svc.id}:${m.definitionId}`] ?? 1);
          const priority = Number(values[`priority:${svc.id}:${m.definitionId}`] ?? 0);
          if (!Number.isInteger(weight) || weight < 1 || weight > 1000) {
            const def = data.definitions.find(d => d.id === m.definitionId);
            throw new Error(`「${svc.name} / ${def?.name ?? m.definitionId}」的权重需为 1 到 1000 之间的整数。`);
          }
          if (!Number.isInteger(priority) || priority < 0 || priority > 100) {
            const def = data.definitions.find(d => d.id === m.definitionId);
            throw new Error(`「${svc.name} / ${def?.name ?? m.definitionId}」的优先级需为 0 到 100 之间的整数。`);
          }
          return {
            definitionId: m.definitionId,
            serviceId: svc.id,
            open: values[`open:${svc.id}:${m.definitionId}`] !== 'no',
            weight,
            priority,
          };
        });
      });

      setSaving(true);
      const outcome = await run('save.pool', {
        id: editing.existing?.id,
        name: String(values.name).trim(),
        routing: { strategy, failureThreshold, cooldownSeconds },
        limits: editing.existing?.limits ?? { mode: 'inherit' },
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
        subtitle="第一步填写模型池名称并勾选已验证来源服务与开放范围；下一步选择路由策略并查看各模式详细介绍。"
        icon="layers"
        size="xl"
        top={stepsBar}
        fields={stepOneFields}
        bottom={renderPoolEntries}
        initial={draft}
        submitLabel="下一步 · 选择路由策略"
        note="下一步将选择路由策略并查看六种模式的规则、适用场景与示例。"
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
    const selectedSvcs = (Array.isArray(draft.serviceIds) ? draft.serviceIds : [])
      .map(id => data.services.find(s => s.id === id))
      .filter((s): s is NonNullable<typeof s> => !!s);
    const sourceRows = selectedSvcs.flatMap(svc => svc.mappings.map(m => {
      const def = data.definitions.find(d => d.id === m.definitionId);
      return {
        svc,
        mapping: m,
        def,
        open: draft[`open:${svc.id}:${m.definitionId}`] !== 'no',
      };
    }));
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
    const threshold = Number(draft.failureThreshold ?? 3);
    const isolationOn = Number.isFinite(threshold) && threshold > 0;
    const poolDisplayName = String(draft.name ?? '').trim() || existing?.name || '';
    const title = poolDisplayName ? `${existing ? '调整模型池' : '创建模型池'} · ${poolDisplayName}` : baseTitle;
    const subtitle = poolReview
      ? '请核对路由策略、故障隔离与模型开放范围，确认后立即生效并写入审计。'
      : '点击左侧切换路由策略，右侧可查看该模式的调度规则、适用场景、运行示例与参数要求。';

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
                    value={String(draft.failureThreshold ?? '3')}
                    onChange={e => patchDraft({ failureThreshold: e.target.value })} />
                  <span className="field-help">仅统计已转发的上游错误、超时或部分失败；额度不足等业务拒绝不计入。填 0 关闭自动隔离。</span>
                </label>
                <label className="field">
                  <span className="label">隔离冷却时间（秒）</span>
                  <input className="input" type="number" min={1} max={600} disabled={!isolationOn}
                    value={String(draft.cooldownSeconds ?? '60')}
                    onChange={e => patchDraft({ cooldownSeconds: e.target.value })} />
                  <span className="field-help">触发隔离后在该时段内跳过该来源，冷却结束自动恢复参与路由（范围 1–600 秒）。</span>
                </label>
              </div>
            </details>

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
                    <td>
                      <div className="cell-main">{ROUTING_STRATEGIES[key]}</div>
                    </td>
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
    {editing && renderEditor(editing)}
    {!poolReview && dialog}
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
          <label className="field" style={{ margin: 0, minWidth: 240 }}><span className="label">试算模型</span>
            <Select value={modelId} onChange={setModelId} emptyText="模型池暂无模型"
              options={models.map(m => ({ value: m.modelId, label: `${m.name} · ${m.modelId}` }))} /></label>
          <label className="field" style={{ margin: 0, minWidth: 200 }}><span className="label">模拟策略</span>
            <Select value={strategy}
              onChange={value => setStrategy(value as NonNullable<ModelPool['routing']>['strategy'])}
              options={ROUTING_STRATEGY_ORDER.map(key => ({
                value: key,
                label: ROUTING_STRATEGIES[key],
                help: ROUTING_STRATEGY_GUIDE[key].summary,
              }))} /></label>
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
