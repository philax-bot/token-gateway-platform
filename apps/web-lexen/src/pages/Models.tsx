import { useMemo, useState } from 'react';
import {
  hasPermission, modelProviders, summarizeVerification,
  type Member, type ModelService, type PlatformSnapshot, type VerificationRun,
} from '@ai-gateway/contracts';
import { serviceVerifications, verifyService } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { dateTime, integer, money } from '../format';

export function ModelsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const canVerify = hasPermission(actor, 'verification.run');
  const canPrice = hasPermission(actor, 'pricing.write');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [verifyNotice, setVerifyNotice] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string } | null>(null);
  const [historyModal, setHistoryModal] = useState<{ name: string; runs: VerificationRun[] } | null>(null);
  const [editing, setEditing] = useState<{ existing?: ModelService; pricesOnly?: boolean; draft: FormValues } | null>(null);

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const modelName = (id: string) => data.definitions.find(m => m.id === id)?.name ?? id;
  const pricedCount = (s: ModelService) => s.mappings.filter(m => m.meter || [m.inputPrice, m.outputPrice, m.cachedInputPrice].every(p => p !== null)).length;

  async function doVerify(service: ModelService) {
    setCheckingId(service.id); setVerifyNotice(null);
    try {
      const result = await verifyService(service.id);
      await onRefresh();
      const summary = summarizeVerification(result.verificationRun);
      if (result.verification === 'passed') {
        setVerifyNotice({ tone: 'ok', text: `${service.name} 验证通过（通过 ${summary.passed} / 失败 ${summary.failed}）。价格完整后可前往「模型池」开放。` });
      } else {
        setVerifyNotice({ tone: 'bad', text: `${service.name} 验证未通过：${result.verificationMessage || '请检查地址、凭据与上游模型标识。'}` });
      }
    } catch (cause) {
      setVerifyNotice({ tone: 'bad', text: cause instanceof Error ? cause.message : '连接验证失败' });
    } finally {
      setCheckingId(null);
    }
  }

  async function openHistory(service: ModelService) {
    try {
      const res = await serviceVerifications(service.id);
      setHistoryModal({ name: service.name, runs: res.items });
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '验证记录读取失败');
    }
  }

  function openEditor(existing?: ModelService, pricesOnly = false) {
    const providerId = existing?.providerId ?? providers[0]?.id ?? 'openai-compatible';
    const provider = providers.find(p => p.id === providerId);
    const defs = existing?.mappings.map(m => m.definitionId) ?? (data.definitions[0] ? [data.definitions[0].id] : []);
    const draft: FormValues = {
      name: existing?.name ?? '',
      providerId,
      baseUrl: existing?.baseUrl ?? provider?.baseUrl ?? '',
      credentialMode: existing?.credentialId ? 'managed' : existing?.credentialRef ? 'keep' : existing ? 'none' : 'inline',
      credentialId: existing?.credentialId ?? '',
      credentialSecret: '',
      definitionIds: defs,
      sharedCapacityId: existing?.sharedCapacityId ?? '',
      active: String(existing?.active ?? true),
    };
    for (const def of data.definitions) {
      const m = existing?.mappings.find(item => item.definitionId === def.id);
      draft[`upstream:${def.id}`] = m?.upstreamModel ?? def.modelId;
      draft[`input:${def.id}`] = m?.inputPrice?.toString() ?? '';
      draft[`output:${def.id}`] = m?.outputPrice?.toString() ?? '';
      draft[`cached:${def.id}`] = m?.cachedInputPrice?.toString() ?? '0';
      draft[`costInput:${def.id}`] = m?.costPrice?.inputPrice?.toString() ?? '0';
      draft[`costOutput:${def.id}`] = m?.costPrice?.outputPrice?.toString() ?? '0';
      draft[`costCached:${def.id}`] = m?.costPrice?.cachedInputPrice?.toString() ?? '0';
    }
    setEditing({ existing, pricesOnly, draft });
  }

  const serviceFields = (values: FormValues): FieldSpec[] => {
    const existing = editing?.existing;
    const pricesOnly = editing?.pricesOnly;
    const credentials = (data.upstreamCredentials ?? []).filter(c => !c.serviceId && c.providerId === values.providerId);
    const selectedDefs = Array.isArray(values.definitionIds) ? values.definitionIds : [];
    const list: FieldSpec[] = [];
    if (!pricesOnly) {
      list.push(
        { key: 'name', label: '服务名称', section: '基础接入与凭据', required: true, placeholder: '例如：DeepSeek 官方接口' },
        {
          key: 'providerId', label: '供应商', type: 'select', required: true,
          options: providers.map(p => ({ value: p.id, label: p.name })),
          onChange: nextProvider => ({ baseUrl: providers.find(p => p.id === nextProvider)?.baseUrl ?? '' }),
        },
        { key: 'baseUrl', label: '服务地址', required: true, placeholder: 'https://api.example.com/v1', full: true },
        {
          key: 'credentialMode', label: '身份验证方式', type: 'select', required: true,
          options: [
            ...(existing?.credentialRef ? [{ value: 'keep', label: '沿用已配置凭据' }] : []),
            { value: 'inline', label: '自定义密钥（加密保存在本服务）' },
            ...(credentials.length ? [{ value: 'managed', label: '选择已有托管凭据' }] : []),
            { value: 'none', label: '无需凭据' },
          ],
        },
        { key: 'credentialId', label: '托管凭据', type: 'select', required: true, show: v => v.credentialMode === 'managed', options: credentials.map(c => ({ value: c.id, label: `${c.name} · v${c.currentVersion}` })) },
        { key: 'credentialSecret', label: '供应商 API Key', type: 'password', show: v => v.credentialMode === 'inline', help: existing ? '留空保留原密钥；填写新值会轮换版本。' : '加密保存，仅用于此服务。' },
        {
          key: 'definitionIds', label: '提供的模型', type: 'multiple', required: true,
          options: data.definitions.filter(d => d.active || selectedDefs.includes(d.id)).map(d => ({ value: d.id, label: d.name, help: d.modelId })),
        },
        {
          key: 'sharedCapacityId', label: '绑定共享容量（可选）', type: 'select',
          options: (data.sharedCapacities ?? []).map(c => ({ value: c.id, label: `${c.name} · ${c.id}` })),
        },
        { key: 'active', label: '服务状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      );
    }
    if (canPrice || pricesOnly) {
      for (const id of selectedDefs) {
        const def = data.definitions.find(d => d.id === id);
        if (!def) continue;
        if (!pricesOnly) list.push({ key: `upstream:${id}`, label: '上游模型标识', section: `模型映射与计价 · ${def.name}`, required: true, full: true });
        list.push(
          { key: `input:${id}`, label: '输入基准价（元/百万Token）', section: pricesOnly ? `计价调整 · ${def.name}` : `模型映射与计价 · ${def.name}`, type: 'number', step: '0.000001', help: '免费填 0，未确认留空。' },
          { key: `output:${id}`, label: '输出基准价（元/百万Token）', section: pricesOnly ? `计价调整 · ${def.name}` : `模型映射与计价 · ${def.name}`, type: 'number', step: '0.000001' },
          { key: `cached:${id}`, label: '缓存输入基准价（元/百万Token）', section: pricesOnly ? `计价调整 · ${def.name}` : `模型映射与计价 · ${def.name}`, type: 'number', step: '0.000001' },
          { key: `costInput:${id}`, label: '输入成本价（必填）', section: pricesOnly ? `计价调整 · ${def.name}` : `模型映射与计价 · ${def.name}`, type: 'number', step: '0.000001', required: true },
          { key: `costOutput:${id}`, label: '输出成本价（必填）', section: pricesOnly ? `计价调整 · ${def.name}` : `模型映射与计价 · ${def.name}`, type: 'number', step: '0.000001', required: true },
          { key: `costCached:${id}`, label: '缓存输入成本价（必填）', section: pricesOnly ? `计价调整 · ${def.name}` : `模型映射与计价 · ${def.name}`, type: 'number', step: '0.000001', required: true },
        );
      }
    }
    return list;
  };

  async function saveService(values: FormValues) {
    if (!editing) return;
    setEditing({ ...editing, draft: values });
    const { existing, pricesOnly } = editing;
    const defIds = Array.isArray(values.definitionIds) ? values.definitionIds : [];
    const numOrNull = (v: unknown) => String(v ?? '').trim() === '' ? null : Number(v);
    const mappings = defIds.map(id => {
      const prev = existing?.mappings.find(m => m.definitionId === id);
      const base = {
        definitionId: id,
        upstreamModel: String(values[`upstream:${id}`] ?? prev?.upstreamModel ?? id).trim(),
        limits: prev?.limits ?? { mode: 'inherit' },
      };
      if (!canPrice && !pricesOnly) return base;
      return {
        ...base,
        inputPrice: numOrNull(values[`input:${id}`]),
        outputPrice: numOrNull(values[`output:${id}`]),
        cachedInputPrice: numOrNull(values[`cached:${id}`]),
        costPrice: {
          inputPrice: Number(values[`costInput:${id}`] ?? 0),
          outputPrice: Number(values[`costOutput:${id}`] ?? 0),
          cachedInputPrice: Number(values[`costCached:${id}`] ?? 0),
        },
        meter: prev?.meter ?? null,
      };
    });
    if (pricesOnly && existing) {
      const outcome = await run('pricing.update', { serviceId: existing.id, mappings }, { success: '模型计价已更新，仅影响后续新请求。' });
      if (outcome.executed) setEditing(null);
      return;
    }
    const payload: Record<string, unknown> = {
      id: existing?.id,
      name: String(values.name).trim(),
      providerId: values.providerId,
      baseUrl: String(values.baseUrl).trim(),
      credentialId: values.credentialMode === 'inline' ? existing?.credentialId ?? null : values.credentialMode === 'managed' ? values.credentialId || null : null,
      credentialRef: values.credentialMode === 'keep' ? existing?.credentialRef ?? null : null,
      credentialSecret: values.credentialMode === 'inline' && values.credentialSecret ? String(values.credentialSecret) : undefined,
      active: values.active === 'true',
      limits: existing?.limits ?? { mode: 'inherit' },
      sharedCapacityId: values.sharedCapacityId || null,
      mappings,
    };
    const outcome = await run('save.service', payload, { success: existing ? '模型服务已更新，请重新验证连接。' : '模型服务已保存，下一步请验证连接。' });
    if (outcome.executed) setEditing(null);
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有模型服务管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    模型服务配置仅供运营管理。
  </EmptyState></div>;

  const passedCount = data.services.filter(s => s.active && s.verification === 'passed').length;
  const pendingCount = data.services.filter(s => s.active && s.verification !== 'passed').length;
  const fullyPriced = data.services.filter(s => s.mappings.length > 0 && pricedCount(s) === s.mappings.length).length;

  const content = <div className="stack">
    <PageHead icon="server" title="模型服务" sub="接入上游服务，管理模型映射、计费与上游成本单价及连接验证。通过验证且价格完整后，前往模型池开放。"
      actions={canWrite ? <button type="button" className="btn btn-primary" onClick={() => openEditor()}>接入模型服务</button> : undefined} />

    {verifyNotice && <div className={`notice ${verifyNotice.tone === 'ok' ? 'is-ok' : verifyNotice.tone === 'bad' ? 'is-danger' : 'is-warn'}`} role="status">{verifyNotice.text}</div>}

    <StatStrip cells={[
      { label: '已接入服务', value: integer(data.services.length), note: '包含启停全部服务' },
      { label: '连接已验证', value: integer(passedCount), note: '已启用且验证通过' },
      { label: '待验证服务', value: integer(pendingCount), note: '需先通过连接验证', tone: pendingCount ? 'alert' : undefined },
      { label: '计价完整', value: integer(fullyPriced), note: '全部映射已确认单价' },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>模型服务列表</h2>
        <span className="card-sub">验证流量由平台承担内部诊断成本，不扣用户或项目额度。</span>
      </div>
      <div className="card-body tight">
        {data.services.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col">服务 / 地址 / 映射模型</th><th scope="col">连接验证</th><th scope="col">价格确认</th>
            <th scope="col">归属模型池</th><th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{data.services.map(s => {
            const pools = data.pools.filter(p => p.entries.some(e => e.serviceId === s.id));
            const priced = pricedCount(s);
            return <tr key={s.id}>
              <td>
                <div className="cell-main">{s.name}</div>
                <div className="cell-sub mono">{s.baseUrl}</div>
                <div className="cell-sub">{s.mappings.map(m => modelName(m.definitionId)).join('、') || '未映射模型'}</div>
              </td>
              <td>
                <Pill tone={!s.active ? 'neutral' : s.verification === 'passed' ? 'ok' : s.verification === 'failed' ? 'bad' : 'warn'}>
                  {!s.active ? '已停用' : s.verification === 'passed' ? '已通过' : s.verification === 'failed' ? '未通过' : '未验证'}
                </Pill>
                {s.verificationMessage && <div className="cell-sub">{s.verificationMessage}</div>}
              </td>
              <td className="mono nowrap">{priced} / {s.mappings.length} 个模型</td>
              <td>{pools.length ? pools.map(p => p.name).join('、') : <span className="cell-sub">未入池</span>}</td>
              <td className="col-actions"><div className="row-actions">
                {canVerify && s.active && <button type="button" className="link-btn" disabled={checkingId !== null} onClick={() => void doVerify(s)}>
                  {checkingId === s.id ? '验证中…' : '验证连接'}
                </button>}
                {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(s, false)}>编辑</button>}
                {canPrice && <button type="button" className="link-btn" onClick={() => openEditor(s, true)}>计价</button>}
                <button type="button" className="link-btn" onClick={() => void openHistory(s)}>记录</button>
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="server" title="还没有接入模型服务"
          actions={canWrite ? <button type="button" className="btn btn-primary" onClick={() => openEditor()}>接入第一个服务</button> : undefined}>
          请先登记模型，再接入上游模型服务并验证连接。
        </EmptyState>}
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog
      title={editing.pricesOnly ? `调整模型计价 · ${editing.existing?.name}` : editing.existing ? `编辑模型服务 · ${editing.existing.name}` : '接入模型服务'}
      wide fields={serviceFields} initial={editing.draft}
      submitLabel={editing.pricesOnly ? '预览计价变更' : '预览并保存服务'}
      note="Token 模型的输入、输出、缓存输入成本价必填（免费填 0）；变更仅影响新请求。"
      onSubmit={saveService} onClose={() => setEditing(null)} />}

    {historyModal && <Modal title={`连接验证记录 · ${historyModal.name}`} subtitle="验证流量由平台承担内部诊断成本，不扣用户或项目额度。" icon="server" wide onClose={() => setHistoryModal(null)}
      footer={<div className="foot-actions"><button type="button" className="btn" onClick={() => setHistoryModal(null)}>关闭</button></div>}>
      <section className="detail-group">
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">开始时间</th><th scope="col">运行状态</th><th scope="col">通过 / 失败</th><th scope="col">配置版本</th><th scope="col" className="num">内部诊断成本</th></tr></thead>
          <tbody>{historyModal.runs.map(r => {
            const s = summarizeVerification(r);
            return <tr key={r.id}>
              <td className="mono">{dateTime(r.startedAt)}</td>
              <td><Pill tone={r.state === 'completed' && s.failed === 0 ? 'ok' : 'warn'}>{r.state === 'completed' ? '已完成' : r.state === 'running' ? '验证中' : r.state}</Pill></td>
              <td className="mono">{s.passed} / {s.failed}</td>
              <td className="mono">v{r.configVersion}</td>
              <td className="num mono">{s.internalCost === null ? '未知' : money(s.internalCost)}</td>
            </tr>;
          })}
          {!historyModal.runs.length && <tr><td className="empty" colSpan={5}>还没有验证记录。</td></tr>}
          </tbody>
        </table></div>
      </section>
    </Modal>}
    {dialog}
  </>;
}
