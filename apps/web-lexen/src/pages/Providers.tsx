import { useEffect, useMemo, useState } from 'react';
import {
  hasPermission, MODEL_CAPABILITIES, MODEL_KINDS, modelProviders, OFFICIAL_MODEL_PRESETS,
  OFFICIAL_MODEL_REFERENCE_PRICES, officialModelPresetId, REFERENCE_PRICE_UNITS,
  type Member, type ModelDefinition, type ModelKind, type ModelProvider, type OfficialModelPreset,
  type PlatformSnapshot, type PublicUpstreamCredential,
} from '@ai-gateway/contracts';
import { credentialUsage, type CredentialVersionUsage } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import {
  AreaNav, CapabilityMatrix, EmptyState, Modal, PageHead, Pill, StatStrip,
  type CapabilityState,
} from '../ui';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { dateTime, integer, todayStamp } from '../format';
import { ProviderPickerModal } from '../provider-picker';
import { ProviderMark } from '../provider-mark';
import {
  COMPATIBLE_PROVIDER_ID, isBuiltinProvider, presetForDefinition,
  providerHost, referencePriceInYuan,
} from '../provider-onboarding';
import { referencePriceFields } from '../model-reference-price';

export function ProvidersPage({ data, page, space, onNavigate, onRefresh, onToast, onConnectService }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  onConnectService: (providerId?: string, definitionId?: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const canReadCred = hasPermission(actor, 'credentials.read');
  const canWriteCred = hasPermission(actor, 'credentials.write');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [query, setQuery] = useState('');
  const [connection, setConnection] = useState('');
  const [kind, setKind] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [detailProviderId, setDetailProviderId] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState('');
  const [allCredentialsOpen, setAllCredentialsOpen] = useState(false);
  const [editing, setEditing] = useState<{ existing?: ModelProvider; draft: FormValues } | null>(null);
  const [deleting, setDeleting] = useState<{ provider: ModelProvider; draft: FormValues } | null>(null);
  const [presetRegister, setPresetRegister] = useState<{
    provider: ModelProvider;
    preset: OfficialModelPreset;
    existing?: ModelDefinition;
    draft: FormValues;
  } | null>(null);
  const [credentialEdit, setCredentialEdit] = useState<{ existing?: PublicUpstreamCredential; providerId?: string; draft: FormValues } | null>(null);
  const [usageModal, setUsageModal] = useState<{
    credential: PublicUpstreamCredential;
    loading: boolean;
    error: string;
    versions: CredentialVersionUsage[];
    collectedAt?: string;
  } | null>(null);

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const detailProvider = useMemo(
    () => (detailProviderId ? providers.find(item => item.id === detailProviderId) ?? null : null),
    [detailProviderId, providers],
  );

  useEffect(() => {
    if (!nav.targetId) return;
    const hit = providers.find(p => p.id === nav.targetId);
    if (hit) {
      setDetailProviderId(hit.id);
      setStaleNotice('');
    } else {
      setStaleNotice(`未找到目标供应商（${nav.targetId}），可能已删除或不再存在。`);
    }
    nav.clearTarget();
  }, [nav.targetId, providers, nav]);

  const servicesOf = (id: string) => data.services.filter(s => (s.providerId ?? COMPATIBLE_PROVIDER_ID) === id);
  const credentialsOf = (id: string) => (data.upstreamCredentials ?? []).filter(c => !c.serviceId && c.providerId === id);
  const allCredentialsOf = (id: string) => (data.upstreamCredentials ?? []).filter(c => c.providerId === id);
  const allReusableCredentials = useMemo(() => (data.upstreamCredentials ?? []).filter(c => !c.serviceId), [data.upstreamCredentials]);
  const connectedCount = providers.filter(p => servicesOf(p.id).length > 0).length;
  const pendingVerify = data.services.filter(s => s.active && s.verification !== 'passed').length;

  const filterCount = [query.trim(), connection, kind].filter(Boolean).length;
  const filtered = useMemo(() => providers.filter(provider => {
    const services = servicesOf(provider.id);
    const needle = query.trim().toLowerCase();
    if (needle && ![provider.id, provider.name, provider.description, provider.baseUrl].some(v => v?.toLowerCase().includes(needle))) return false;
    if (kind && !provider.kinds.includes(kind as ModelKind)) return false;
    if (connection === 'connected' && !services.length) return false;
    if (connection === 'idle' && services.length) return false;
    if (connection === 'disabled' && provider.active) return false;
    return true;
  }).sort((a, b) => Number(b.active) - Number(a.active) || Number(servicesOf(b.id).length > 0) - Number(servicesOf(a.id).length > 0)), [providers, query, connection, kind, data.services]);

  const builtinFiltered = filtered.filter(provider => isBuiltinProvider(provider.id));
  const customFiltered = filtered.filter(provider => !isBuiltinProvider(provider.id));
  const customTotal = providers.filter(provider => !isBuiltinProvider(provider.id)).length;

  async function openCredentialUsage(credential: PublicUpstreamCredential) {
    setUsageModal({ credential, loading: true, error: '', versions: [] });
    try {
      const res = await credentialUsage(credential.id);
      setUsageModal({ credential, loading: false, error: '', versions: res.versions, collectedAt: res.collectedAt });
    } catch (error) {
      setUsageModal({
        credential,
        loading: false,
        error: error instanceof Error ? error.message : '加载凭据版本使用记录失败。',
        versions: [],
      });
    }
  }

  function openEditor(existing?: ModelProvider) {
    setEditing({
      existing,
      draft: existing ? {
        name: existing.name, description: existing.description ?? '', baseUrl: existing.baseUrl ?? '',
        adapter: existing.adapter ?? 'openai', kinds: existing.kinds, active: String(existing.active),
      } : {
        name: '', description: '', baseUrl: '', adapter: 'openai', kinds: ['chat'], active: 'true',
      },
    });
  }

  function openPresetRegister(provider: ModelProvider, preset: OfficialModelPreset, existing?: ModelDefinition) {
    const occupied = data.definitions.some(def => def.modelId === preset.upstreamModel);
    const qualified = `${preset.providerId}/${preset.upstreamModel}`;
    const suggestedModelId = existing?.modelId ?? (!occupied
      ? preset.upstreamModel
      : qualified.length <= 120 && !data.definitions.some(def => def.modelId === qualified)
        ? qualified
        : '');
    const rawQuote = OFFICIAL_MODEL_REFERENCE_PRICES.find(
      quote => quote.providerId === preset.providerId && quote.upstreamModel === preset.upstreamModel,
    );
    const initialQuotes = existing?.referencePrices?.length
      ? existing.referencePrices
      : rawQuote ? [rawQuote] : [];
    const refSpec = referencePriceFields(
      providers,
      initialQuotes,
      preset.upstreamModel,
      data.settings.yuanPerDollar,
      true,
    );
    const defaultProviderIds = existing
      ? (existing.providerIds ?? [])
      : [provider.id];
    setPresetRegister({
      provider,
      preset,
      existing,
      draft: {
        name: existing?.name ?? preset.name,
        modelId: suggestedModelId,
        kind: existing?.kind ?? preset.kind,
        vendor: existing?.vendor ?? provider.name,
        providerIds: defaultProviderIds,
        contextTokens: String(existing?.contextTokens ?? preset.contextTokens ?? 32768),
        maxOutputTokens: existing?.maxOutputTokens?.toString() ?? '',
        estimatedOutputTokens: existing?.estimatedOutputTokens?.toString() ?? '',
        capabilities: existing?.capabilities ?? [],
        description: existing?.description ?? '',
        active: String(existing?.active ?? true),
        ...refSpec.initial,
      },
    });
  }

  function openCredentialEditor(existing?: PublicUpstreamCredential, providerId?: string) {
    setCredentialEdit({
      existing,
      providerId: existing?.providerId ?? providerId ?? detailProviderId ?? COMPATIBLE_PROVIDER_ID,
      draft: {
        name: existing?.name ?? '',
        providerId: existing?.providerId ?? providerId ?? detailProviderId ?? COMPATIBLE_PROVIDER_ID,
        secret: '',
        active: String(existing?.active ?? true),
      },
    });
  }

  async function saveProvider(values: FormValues) {
    const existing = editing?.existing;
    setEditing({ existing, draft: values });
    const outcome = await run('save.provider', {
      id: existing?.id,
      name: String(values.name).trim(),
      description: String(values.description ?? '').trim(),
      baseUrl: String(values.baseUrl ?? '').trim(),
      adapter: values.adapter,
      kinds: Array.isArray(values.kinds) ? values.kinds : ['chat'],
      active: values.active === 'true',
    }, { success: existing ? '供应商配置已更新。' : '供应商已创建，现在可以直接接入模型服务。' });
    if (outcome.executed) setEditing(null);
  }

  async function deleteProvider(values: FormValues) {
    if (!deleting) return;
    setDeleting({ ...deleting, draft: values });
    if (String(values.confirm).trim() !== deleting.provider.name) {
      throw new Error(`请输入完整名称「${deleting.provider.name}」确认。`);
    }
    const outcome = await run('delete.provider', { id: deleting.provider.id }, {
      success: isBuiltinProvider(deleting.provider.id) ? '已恢复默认供应商配置。' : '供应商已删除。',
      danger: true,
    });
    if (outcome.executed) { setDeleting(null); setDetailProviderId(null); }
  }

  async function savePresetDefinition(values: FormValues) {
    if (!presetRegister) return;
    setPresetRegister({ ...presetRegister, draft: values });
    const { preset, existing } = presetRegister;
    const rawQuote = OFFICIAL_MODEL_REFERENCE_PRICES.find(
      quote => quote.providerId === preset.providerId && quote.upstreamModel === preset.upstreamModel,
    );
    const initialQuotes = existing?.referencePrices?.length
      ? existing.referencePrices
      : rawQuote ? [rawQuote] : [];
    const refSpec = referencePriceFields(
      providers,
      initialQuotes,
      preset.upstreamModel,
      data.settings.yuanPerDollar,
      true,
    );
    const validProviderIds = (Array.isArray(values.providerIds) ? values.providerIds : [])
      .filter(id => providers.some(p => p.id === id && p.kinds.includes(preset.kind)));
    const outcome = await run('save.definition', {
      id: existing?.id,
      name: String(values.name).trim(),
      modelId: String(values.modelId).trim(),
      kind: existing?.kind ?? preset.kind,
      vendor: String(values.vendor ?? '').trim(),
      providerIds: validProviderIds,
      officialPresetId: existing?.officialPresetId ?? officialModelPresetId(preset),
      referencePrices: refSpec.read(values),
      contextTokens: Number(values.contextTokens),
      maxOutputTokens: String(values.maxOutputTokens ?? '').trim() === '' ? null : Number(values.maxOutputTokens),
      estimatedOutputTokens: String(values.estimatedOutputTokens ?? '').trim() === '' ? null : Number(values.estimatedOutputTokens),
      capabilities: Array.isArray(values.capabilities) ? values.capabilities : [],
      description: String(values.description ?? '').trim(),
      active: values.active === 'true',
    }, {
      success: existing
        ? `已更新模型登记「${String(values.name).trim()}」。`
        : `已按预设登记「${String(values.name).trim()}」，现在可以直接点击「接入此模型」。`,
    });
    if (outcome.executed) setPresetRegister(null);
  }

  async function saveCredential(values: FormValues) {
    if (!credentialEdit) return;
    const existing = credentialEdit.existing;
    setCredentialEdit({ ...credentialEdit, draft: values });
    if (!existing && !String(values.secret ?? '').trim()) {
      throw new Error('请填写供应商凭据值。');
    }
    const outcome = await run('credential.save', {
      id: existing?.id,
      name: String(values.name).trim(),
      providerId: values.providerId,
      ...(String(values.secret ?? '').trim() ? { secret: String(values.secret) } : {}),
      active: values.active === 'true',
    }, { success: existing ? '上游凭据已更新；若已轮换版本，关联服务需重新验证。' : '托管上游凭据已保存，可在接入服务时复用。' });
    if (outcome.executed) setCredentialEdit(null);
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有供应商管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    供应商配置仅供运营管理。
  </EmptyState></div>;

  const renderProviderCard = (provider: ModelProvider) => {
    const svcs = servicesOf(provider.id);
    const verified = svcs.filter(s => s.active && s.verification === 'passed').length;
    const connectDisabled = !canWrite || !provider.active;
    const connectHint = !provider.active ? '供应商已停用，启用后才能接入服务' : !canWrite ? '需要模型配置权限' : undefined;
    return <article key={provider.id} className={`card plan-card ${provider.active ? '' : 'is-blocked'}`}>
      <div className="card-head">
        <div className="provider-card-id">
          <ProviderMark id={provider.id} name={provider.name} />
          <h2>{provider.name}</h2>
        </div>
        <div className="card-actions">
          <Pill tone={!provider.active ? 'neutral' : verified > 0 ? 'ok' : svcs.length > 0 ? 'warn' : 'info'}>
            {!provider.active ? '已停用' : svcs.length ? `${svcs.length} 服务 · ${verified} 验证` : '未接入'}
          </Pill>
        </div>
      </div>
      <div className="card-body">
        <p className="cell-sub mono" style={{ marginBottom: 10 }}>{providerHost(provider.baseUrl) || '接入服务时填写地址'}</p>
        <div className="row" style={{ gap: 6, marginBottom: 12 }}>
          <span className="tag">{isBuiltinProvider(provider.id) ? '内置模板' : '自定义'}</span>
          {provider.kinds.slice(0, 4).map(k => <span key={k} className="tag">{MODEL_KINDS[k] ?? k}</span>)}
          {provider.kinds.length > 4 && <span className="tag">+{provider.kinds.length - 4}</span>}
        </div>
        <div className="row-actions" style={{ justifyContent: 'space-between' }}>
          <div className="row-actions">
            <button type="button" className="link-btn" onClick={() => setDetailProviderId(provider.id)}>查看详情</button>
            {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(provider)}>编辑</button>}
          </div>
          <button type="button" className="btn btn-sm" disabled={connectDisabled} title={connectHint}
            onClick={() => onConnectService(provider.id)}>接入服务</button>
        </div>
      </div>
    </article>;
  };

  const detailServices = detailProvider ? servicesOf(detailProvider.id) : [];
  const detailVerifiedServices = detailServices.filter(s => s.active && s.verification === 'passed');
  const detailLastVerifiedAt = detailServices
    .map(s => s.verifiedAt)
    .filter((v): v is string => Boolean(v))
    .sort()
    .at(-1) ?? null;
  const detailCredentials = detailProvider ? credentialsOf(detailProvider.id) : [];
  const detailAllCredentials = detailProvider ? allCredentialsOf(detailProvider.id) : [];
  const detailPresets = detailProvider ? OFFICIAL_MODEL_PRESETS.filter(item => item.providerId === detailProvider.id) : [];
  const detailOverridden = detailProvider ? (data.providers ?? []).some(p => p.id === detailProvider.id) : false;
  const detailBlockers = detailProvider
    ? [
      detailServices.length ? `${detailServices.length} 个模型服务` : '',
      detailAllCredentials.length ? `${detailAllCredentials.length} 个上游凭据` : '',
    ].filter(Boolean).join('、')
    : '';
  const canDeleteOrRestore = Boolean(detailProvider && canWrite && detailOverridden);

  const capabilityStates = useMemo<Record<ModelKind, CapabilityState>>(() => {
    const verifiedKinds = new Set<ModelKind>();
    for (const s of detailVerifiedServices) {
      for (const m of s.mappings) {
        const def = data.definitions.find(d => d.id === m.definitionId);
        if (def?.active) verifiedKinds.add(def.kind ?? 'chat');
      }
    }
    const declaredKinds = new Set<ModelKind>(detailProvider?.kinds ?? []);
    const result = {} as Record<ModelKind, CapabilityState>;
    for (const k of Object.keys(MODEL_KINDS) as ModelKind[]) {
      result[k] = verifiedKinds.has(k) ? 'verified' : declaredKinds.has(k) ? 'declared' : 'unsupported';
    }
    return result;
  }, [detailProvider, detailVerifiedServices, data.definitions]);

  const subModalOpen = Boolean(editing || deleting || presetRegister || credentialEdit || usageModal || previewing || pickerOpen || allCredentialsOpen);

  const presetFields = (values: FormValues): FieldSpec[] => {
    if (!presetRegister) return [];
    const { preset, existing } = presetRegister;
    const rawQuote = OFFICIAL_MODEL_REFERENCE_PRICES.find(
      quote => quote.providerId === preset.providerId && quote.upstreamModel === preset.upstreamModel,
    );
    const initialQuotes = existing?.referencePrices?.length
      ? existing.referencePrices
      : rawQuote ? [rawQuote] : [];
    const refSpec = referencePriceFields(
      providers,
      initialQuotes,
      String(values.modelId ?? preset.upstreamModel).trim() || preset.upstreamModel,
      data.settings.yuanPerDollar,
      true,
    );
    const kindProviders = providers.filter(p => p.kinds.includes(existing?.kind ?? preset.kind));
    return [
      { key: 'name', label: '显示名称', section: '核心运行配置', required: true },
      { key: 'modelId', label: '对外模型标识', section: '核心运行配置', required: true, help: '调用方请求时使用的模型名，不能与已有模型重复。' },
      { key: 'contextTokens', label: '上下文 Token 上限', section: '核心运行配置', type: 'number', required: true, min: 1 },
      { key: 'active', label: '状态', section: '核心运行配置', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      {
        key: 'providerIds', label: '限定可关联供应商（可选）', section: '核心运行配置', type: 'multiple',
        options: kindProviders.map(p => ({ value: p.id, label: p.active ? p.name : `${p.name}（已停用）` })),
      },
      { key: 'vendor', label: '厂商（面向用户展示）', section: '展示与可选资料' },
      { key: 'maxOutputTokens', label: '最大输出 Token（选型参考）', section: '展示与可选资料', type: 'number', min: 1 },
      { key: 'estimatedOutputTokens', label: '预占预计输出 Token', section: '展示与可选资料', type: 'number', min: 1, help: '留空默认 4096。' },
      {
        key: 'capabilities', label: '已确认接入能力', section: '展示与可选资料', type: 'multiple',
        options: Object.entries(MODEL_CAPABILITIES).map(([value, label]) => ({ value, label })),
      },
      { key: 'description', label: '能力说明', section: '展示与可选资料', type: 'textarea', placeholder: '可选，介绍模型定位与适用场景' },
      ...refSpec.fields,
    ];
  };

  const content = <div className="stack">
    <PageHead icon="server" title="供应商" sub="从内置模板或自定义供应商直接接入模型服务，维护官方模型预设与可复用的托管上游凭据。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        {canWrite && <button type="button" className="btn" onClick={() => openEditor()}>创建自定义供应商</button>}
        {canWrite
          ? <button type="button" className="btn btn-primary" onClick={() => setPickerOpen(true)}>接入模型服务</button>
          : <button type="button" className="btn btn-primary" onClick={() => onNavigate('models')}>查看模型服务</button>}
      </>} />

    {staleNotice && <div className="notice is-warn" role="status">{staleNotice}</div>}

    <StatStrip cells={[
      {
        label: '供应商总数',
        value: integer(providers.length),
        note: `内置 ${providers.length - customTotal} · 自定义 ${customTotal}`,
        onClick: () => { setQuery(''); setConnection(''); setKind(''); },
      },
      {
        label: '已配置连接',
        value: integer(connectedCount),
        note: '至少有一个服务连接',
        onClick: () => setConnection(connection === 'connected' ? '' : 'connected'),
      },
      {
        label: '服务连接',
        value: integer(data.services.length),
        note: `${data.services.filter(s => s.active && s.verification === 'passed').length} 个已验证`,
        onClick: () => onNavigate('models'),
      },
      {
        label: '待验证服务',
        value: integer(pendingVerify),
        note: '未通过或尚未验证',
        tone: pendingVerify ? 'alert' : undefined,
        onClick: () => onNavigate('models'),
      },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>供应商目录</h2>
        <span className="card-sub" role="status">显示 {filtered.length} / {providers.length} 个供应商</span>
        <div className="card-actions">
          {canReadCred && <button type="button" className="btn btn-sm" onClick={() => setAllCredentialsOpen(true)}>托管凭据（{allReusableCredentials.length}）</button>}
          {filterCount > 0 && <button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setConnection(''); setKind(''); }}>清除筛选</button>}
        </div>
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索</span>
          <input className="input" value={query} placeholder="名称、说明或服务地址" onChange={e => setQuery(e.target.value)} /></label>
        <label className="field"><span className="label">接入状态</span>
          <Select value={connection} onChange={setConnection} options={[
            { value: '', label: '全部供应商' },
            { value: 'connected', label: '已接入服务' },
            { value: 'idle', label: '尚未接入' },
            { value: 'disabled', label: '已停用' },
          ]} /></label>
        <label className="field"><span className="label">支持类型</span>
          <Select value={kind} onChange={setKind} options={[
            { value: '', label: '全部类型' },
            ...Object.entries(MODEL_KINDS).map(([v, l]) => ({ value: v, label: l })),
          ]} /></label>
      </div>
      <div className="card-body stack">
        {filtered.length ? <>
          {builtinFiltered.length > 0 && <div className="stack">
            <div className="editor-section">内置模板（{builtinFiltered.length}）</div>
            <div className="plan-grid">{builtinFiltered.map(renderProviderCard)}</div>
          </div>}
          <div className="stack">
            <div className="editor-section">自定义供应商（{customFiltered.length}）</div>
            {customFiltered.length > 0
              ? <div className="plan-grid">{customFiltered.map(renderProviderCard)}</div>
              : <EmptyState icon="server" title="暂无自定义供应商"
                actions={canWrite ? <button type="button" className="btn" onClick={() => openEditor()}>创建自定义供应商</button> : undefined}>
                {customTotal === 0 ? '如需接入企业自建网关或非内置模型供应商，可创建自定义供应商模板。' : '当前筛选条件下没有匹配的自定义供应商。'}
              </EmptyState>}
          </div>
        </> : <EmptyState icon="server" title="没有符合条件的供应商"
          actions={<button type="button" className="btn" onClick={() => { setQuery(''); setConnection(''); setKind(''); }}>清除筛选</button>}>
          调整搜索或筛选条件后再看。
        </EmptyState>}
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {pickerOpen && <ProviderPickerModal
      data={data}
      onClose={() => setPickerOpen(false)}
      onPick={providerId => { setPickerOpen(false); onConnectService(providerId); }}
    />}

    {detailProvider && !subModalOpen && <Modal
      title={`供应商 · ${detailProvider.name}`}
      subtitle={detailProvider.baseUrl || '接入服务时填写地址'}
      mark={<ProviderMark id={detailProvider.id} name={detailProvider.name} />}
      wide
      onClose={() => setDetailProviderId(null)}
      footer={<>
        <span className="foot-note">
          {detailBlockers
            ? `需先迁移或停用 ${detailBlockers} 后才能${isBuiltinProvider(detailProvider.id) ? '恢复默认' : '删除'}。`
            : '点击「接入此供应商服务」会自动带入默认地址，可从兼容模型中选择。'}
        </span>
        <div className="foot-actions">
          {canDeleteOrRestore && <button type="button" className="btn btn-danger" disabled={!!detailBlockers} title={detailBlockers ? `当前仍有关联：${detailBlockers}` : undefined}
            onClick={() => setDeleting({ provider: detailProvider, draft: { confirm: '' } })}>
            {isBuiltinProvider(detailProvider.id) ? '恢复默认模板' : '删除供应商'}
          </button>}
          {canWrite && <button type="button" className="btn" onClick={() => openEditor(detailProvider)}>编辑配置</button>}
          {canWrite && <button type="button" className="btn btn-primary" disabled={!detailProvider.active}
            title={!detailProvider.active ? '供应商已停用，启用后才能接入服务' : undefined}
            onClick={() => { const id = detailProvider.id; setDetailProviderId(null); onConnectService(id); }}>
            接入此供应商服务
          </button>}
        </div>
      </>}>
      <dl className="detail-lead">
        <div><dt>已接入服务</dt><dd className="mono">{integer(detailServices.length)}</dd></div>
        <div><dt>已验证服务</dt><dd className="mono">{integer(detailVerifiedServices.length)}</dd></div>
        <div><dt>最近验证</dt><dd className="mono">{detailLastVerifiedAt ? dateTime(detailLastVerifiedAt) : '尚未验证'}</dd></div>
        <div><dt>托管凭据</dt><dd className="mono">{integer(detailCredentials.length)}</dd></div>
      </dl>

      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">基础配置</div>
          <dl className="detail-list">
            <div><dt>标识</dt><dd className="mono">{detailProvider.id}</dd></div>
            <div><dt>状态</dt><dd><Pill tone={detailProvider.active ? 'ok' : 'neutral'}>{detailProvider.active ? '启用' : '停用'}</Pill></dd></div>
            <div><dt>默认地址</dt><dd className="mono">{detailProvider.baseUrl || '未预设（接入时填写）'}</dd></div>
            <div><dt>接口适配器</dt><dd>{detailProvider.adapter}</dd></div>
            <div><dt>支持模型类型</dt><dd>{detailProvider.kinds.map(k => MODEL_KINDS[k] ?? k).join('、')}</dd></div>
            <div><dt>说明</dt><dd>{detailProvider.description || '—'}</dd></div>
          </dl>
        </section>

        <section className="detail-group">
          <div className="detail-head">支持类型能力矩阵</div>
          <div style={{ padding: '12px 14px' }}>
            <CapabilityMatrix states={capabilityStates} />
          </div>
        </section>

        {detailPresets.length > 0 && <section className="detail-group">
          <div className="detail-head">官方模型预设（{detailPresets.length}）</div>
          <div className="table-scroll"><table>
            <thead><tr><th scope="col">模型 / 官方上游标识</th><th scope="col">参考上下文</th><th scope="col">人民币参考价</th><th scope="col">登记状态</th><th scope="col" className="col-actions">操作</th></tr></thead>
            <tbody>{detailPresets.map(preset => {
              const existing = presetForDefinition(preset, data);
              const rawQuote = OFFICIAL_MODEL_REFERENCE_PRICES.find(
                item => item.providerId === detailProvider.id && item.upstreamModel === preset.upstreamModel,
              );
              const quote = rawQuote ? referencePriceInYuan(rawQuote, data.settings.yuanPerDollar) : undefined;
              const attachBlocked = !existing || !canWrite || !existing.active || !detailProvider.active
                || !detailProvider.kinds.includes(preset.kind);
              const attachHint = !existing ? undefined : !existing.active ? '模型已停用' : !detailProvider.active ? '供应商已停用'
                : !detailProvider.kinds.includes(preset.kind) ? '不支持此模型类型' : !canWrite ? '只读' : undefined;
              return <tr key={officialModelPresetId(preset)}>
                <td>
                  <div className="cell-main">{preset.name}</div>
                  <div className="cell-sub mono">{preset.upstreamModel} · {MODEL_KINDS[preset.kind]}</div>
                </td>
                <td>
                  <div className="mono">{preset.contextTokens === undefined ? '—' : `${integer(preset.contextTokens)} Token`}</div>
                  <div className="cell-sub"><a href={preset.docsUrl} target="_blank" rel="noreferrer">官方资料</a></div>
                </td>
                <td>
                  {quote ? <details>
                    <summary className="mono" style={{ cursor: 'pointer' }}>
                      {quote.unit === 'tokens'
                        ? `输入 ${quote.inputPrice} · 输出 ${quote.outputPrice} 元`
                        : `${quote.price} 元`} / {REFERENCE_PRICE_UNITS[quote.unit]}
                    </summary>
                    <div className="cell-sub" style={{ marginTop: 4 }}>
                      {quote.unit === 'tokens'
                        ? `输入 ${quote.inputPrice} · 输出 ${quote.outputPrice} · 缓存命中 ${quote.cachedInputPrice ?? '未维护'}（CNY / ${REFERENCE_PRICE_UNITS[quote.unit]}）`
                        : `单价 ${quote.price}（CNY / ${REFERENCE_PRICE_UNITS[quote.unit]}）`}
                      {quote.conditions && <div>{quote.conditions}</div>}
                      <div>{quote.checkedOn} 核对 · <a href={quote.sourceUrl} target="_blank" rel="noreferrer">官方价格来源</a></div>
                    </div>
                  </details> : <span className="muted">待核价</span>}
                </td>
                <td>{existing
                  ? <><Pill tone={existing.active ? 'ok' : 'neutral'}>{existing.active ? '已登记' : '已停用'}</Pill><div className="cell-sub mono">{existing.modelId}</div></>
                  : <Pill tone="info">未登记</Pill>}</td>
                <td className="col-actions"><div className="row-actions">
                  {!existing && canWrite && <button type="button" className="link-btn" onClick={() => openPresetRegister(detailProvider, preset)}>按预设登记</button>}
                  {existing && canWrite && <button type="button" className="link-btn" onClick={() => openPresetRegister(detailProvider, preset, existing)}>编辑登记</button>}
                  {existing && <button type="button" className="link-btn" disabled={attachBlocked} title={attachHint}
                    onClick={() => { const id = detailProvider.id; setDetailProviderId(null); onConnectService(id, existing.id); }}>接入此模型</button>}
                </div></td>
              </tr>;
            })}</tbody>
          </table></div>
        </section>}

        <section className="detail-group">
          <div className="detail-head">已接入模型服务（{detailServices.length}）</div>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">服务名称 / 映射模型</th>
              <th scope="col">状态</th>
              <th scope="col">连接验证</th>
              <th scope="col">托管凭据</th>
              <th scope="col" className="col-actions">操作</th>
            </tr></thead>
            <tbody>{detailServices.map(s => {
              const cred = (data.upstreamCredentials ?? []).find(c => c.id === s.credentialId);
              return <tr key={s.id}>
                <td>
                  <div className="cell-main">{s.name}</div>
                  <div className="cell-sub">{s.mappings.map(m => data.definitions.find(d => d.id === m.definitionId)?.name ?? m.definitionId).join('、') || '未映射模型'}</div>
                  <div className="cell-sub mono">{s.baseUrl}</div>
                </td>
                <td><Pill tone={s.active ? 'ok' : 'neutral'}>{s.active ? '启用' : '停用'}</Pill></td>
                <td>
                  <Pill tone={s.verification === 'passed' ? 'ok' : s.verification === 'failed' ? 'bad' : 'warn'}>
                    {s.verification === 'passed' ? '已通过' : s.verification === 'failed' ? '未通过' : '未验证'}
                  </Pill>
                  {s.verifiedAt && <div className="cell-sub mono">{dateTime(s.verifiedAt)}</div>}
                </td>
                <td>
                  {cred ? <><div className="cell-main">{cred.name}</div><div className="cell-sub mono">v{cred.currentVersion}</div></> : <span className="muted">服务内自定义 / 无</span>}
                </td>
                <td className="col-actions"><div className="row-actions">
                  <button type="button" className="link-btn" onClick={() => {
                    setDetailProviderId(null);
                    nav.navigate('models', { targetId: s.id });
                  }}>编辑 / 验证</button>
                </div></td>
              </tr>;
            })}
            {!detailServices.length && <tr><td className="empty" colSpan={5}>该供应商还没有接入服务。</td></tr>}
            </tbody>
          </table></div>
        </section>

        {canReadCred && <section className="detail-group">
          <div className="detail-head">
            <span>托管上游凭据（{detailCredentials.length}）</span>
            {canWriteCred && <button type="button" className="link-btn" style={{ marginLeft: 'auto' }}
              onClick={() => openCredentialEditor(undefined, detailProvider.id)}>+ 新建托管凭据</button>}
          </div>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">凭据名称</th>
              <th scope="col">版本 / 掩码</th>
              <th scope="col">状态</th>
              <th scope="col">关联服务</th>
              <th scope="col">更新时间</th>
              <th scope="col" className="col-actions">操作</th>
            </tr></thead>
            <tbody>{detailCredentials.map(item => {
              const masked = item.versions.find(v => v.version === item.currentVersion)?.masked ?? '—';
              const linked = data.services.filter(s => s.credentialId === item.id).map(s => s.name).join('、') || '尚未关联';
              return <tr key={item.id}>
                <td><div className="cell-main">{item.name}</div></td>
                <td className="mono">v{item.currentVersion} · {masked}</td>
                <td><Pill tone={item.active ? 'ok' : 'neutral'}>{item.active ? '启用' : '停用'}</Pill></td>
                <td>{linked}</td>
                <td className="mono">{dateTime(item.updatedAt)}</td>
                <td className="col-actions"><div className="row-actions">
                  <button type="button" className="link-btn" onClick={() => void openCredentialUsage(item)}>版本使用记录</button>
                  {canWriteCred && <button type="button" className="link-btn" onClick={() => openCredentialEditor(item, detailProvider.id)}>轮换 / 状态</button>}
                </div></td>
              </tr>;
            })}
            {!detailCredentials.length && <tr><td className="empty" colSpan={6}>当前供应商暂无可复用的托管凭据；服务内自定义密钥不在此列出。</td></tr>}
            </tbody>
          </table></div>
        </section>}
      </div>
    </Modal>}

    {allCredentialsOpen && !credentialEdit && !usageModal && !previewing && <Modal
      title="全部托管上游凭据"
      subtitle="托管凭据可在同供应商的多个模型服务间复用；轮换版本会要求关联服务重新验证。"
      icon="key"
      wide
      onClose={() => setAllCredentialsOpen(false)}
      footer={<div className="foot-actions">
        {canWriteCred && <button type="button" className="btn btn-primary" onClick={() => openCredentialEditor()}>新建托管凭据</button>}
        <button type="button" className="btn" onClick={() => setAllCredentialsOpen(false)}>关闭</button>
      </div>}>
      <section className="detail-group">
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">凭据 / 所属供应商</th><th scope="col">当前版本 / 掩码</th><th scope="col">状态</th><th scope="col">关联服务</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{allReusableCredentials.map(item => {
            const pName = providers.find(p => p.id === item.providerId)?.name ?? item.providerId;
            const masked = item.versions.find(v => v.version === item.currentVersion)?.masked ?? '—';
            const linked = data.services.filter(s => s.credentialId === item.id).map(s => s.name).join('、') || '尚未关联';
            return <tr key={item.id}>
              <td><div className="cell-main">{item.name}</div><div className="cell-sub">{pName}</div></td>
              <td className="mono">v{item.currentVersion} · {masked}</td>
              <td><Pill tone={item.active ? 'ok' : 'neutral'}>{item.active ? '启用' : '停用'}</Pill></td>
              <td>{linked}</td>
              <td className="col-actions"><div className="row-actions">
                <button type="button" className="link-btn" onClick={() => void openCredentialUsage(item)}>版本使用记录</button>
                {canWriteCred && <button type="button" className="link-btn" onClick={() => openCredentialEditor(item, item.providerId)}>轮换 / 状态</button>}
              </div></td>
            </tr>;
          })}
          {!allReusableCredentials.length && <tr><td className="empty" colSpan={5}>还没有托管凭据。</td></tr>}
          </tbody>
        </table></div>
      </section>
    </Modal>}

    {usageModal && <Modal
      title={`凭据版本使用记录 · ${usageModal.credential.name}`}
      subtitle={`当前版本 v${usageModal.credential.currentVersion} · 仅统计经由网关实际转发的调用`}
      icon="key"
      wide
      onClose={() => setUsageModal(null)}
      footer={<div className="foot-actions">
        <button type="button" className="btn" disabled={usageModal.loading} onClick={() => void openCredentialUsage(usageModal.credential)}>刷新</button>
        <button type="button" className="btn" onClick={() => setUsageModal(null)}>关闭</button>
      </div>}>
      {usageModal.loading && <div className="notice is-info">正在加载版本使用记录…</div>}
      {usageModal.error && <div className="notice is-danger">{usageModal.error}</div>}
      {!usageModal.loading && !usageModal.error && <section className="detail-group">
        <div className="detail-head">
          <span>各版本调用统计</span>
          {usageModal.collectedAt && <span className="cell-sub mono" style={{ marginLeft: 'auto' }}>采样于 {dateTime(usageModal.collectedAt)}</span>}
        </div>
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">版本</th><th scope="col">掩码</th><th scope="col" className="num">总调用</th><th scope="col" className="num">失败</th><th scope="col">最近使用</th></tr></thead>
          <tbody>{usageModal.versions.map(v => {
            const verMeta = usageModal.credential.versions.find(x => x.version === v.version);
            return <tr key={v.version}>
              <td className="mono">v{v.version} {v.version === usageModal.credential.currentVersion && <Pill tone="info">当前</Pill>}</td>
              <td className="mono">{verMeta?.masked ?? '—'}</td>
              <td className="num mono">{integer(v.calls)}</td>
              <td className="num mono">{integer(v.failures)}</td>
              <td className="mono">{v.lastUsedAt ? dateTime(v.lastUsedAt) : '尚无调用'}</td>
            </tr>;
          })}
          {!usageModal.versions.length && <tr><td className="empty" colSpan={5}>该凭据尚无版本调用记录。</td></tr>}
          </tbody>
        </table></div>
      </section>}
    </Modal>}

    {editing && !previewing && <EditorDialog title={editing.existing ? `编辑供应商 · ${editing.existing.name}` : '创建供应商'} wide
      fields={[
        { key: 'name', label: '供应商名称', required: true },
        { key: 'baseUrl', label: '默认服务地址', placeholder: 'https://api.example.com/v1', help: '接入服务时自动预填，已有服务地址不受模板变化影响。' },
        { key: 'adapter', label: '接口适配器', type: 'select', required: true, options: [
          { value: 'openai', label: 'OpenAI 兼容' }, { value: 'cohere', label: 'Cohere' },
          { value: 'xai', label: 'xAI' }, { value: 'volcengine', label: '火山引擎' },
        ] },
        { key: 'kinds', label: '支持的模型类型', type: 'multiple', required: true, options: Object.entries(MODEL_KINDS).map(([v, l]) => ({ value: v, label: l })) },
        { key: 'description', label: '说明', type: 'textarea' },
        { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      initial={editing.draft} submitLabel="预览并保存" onSubmit={saveProvider} onClose={() => setEditing(null)} />}

    {presetRegister && !previewing && <EditorDialog
      title={presetRegister.existing ? `编辑模型登记 · ${presetRegister.existing.name}` : `按预设登记模型 · ${presetRegister.preset.name}`}
      subtitle={`供应商：${presetRegister.provider.name} · 官方上游标识 ${presetRegister.preset.upstreamModel}`}
      icon="chip"
      wide
      fields={presetFields}
      initial={presetRegister.draft}
      submitLabel={presetRegister.existing ? '保存模型定义' : '登记模型'}
      note="登记到全平台模型目录，可维护能力标签、限定供应商及官方参考价。"
      onSubmit={savePresetDefinition}
      onClose={() => setPresetRegister(null)} />}

    {credentialEdit && !previewing && <EditorDialog
      title={credentialEdit.existing ? `轮换或调整凭据 · ${credentialEdit.existing.name}` : '新建托管上游凭据'}
      subtitle="凭据加密保存，页面与审计均不回显明文。"
      icon="key"
      fields={[
        { key: 'name', label: '凭据名称', required: true, placeholder: '例如：DeepSeek 生产账号' },
        {
          key: 'providerId', label: '所属供应商', type: 'select', required: true,
          disabled: !!credentialEdit.existing,
          options: providers.filter(p => !credentialEdit.existing || p.id === credentialEdit.existing.providerId).map(p => ({ value: p.id, label: p.name })),
        },
        {
          key: 'secret',
          label: credentialEdit.existing ? '新凭据值（留空保留当前版本）' : '供应商凭据值',
          type: 'password',
          required: !credentialEdit.existing,
          full: true,
          help: credentialEdit.existing ? '填写新值将创建新版本，关联服务需重新验证连接。' : '仅用于匹配供应商的模型服务调用。',
        },
        { key: 'active', label: '允许新调用', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      initial={credentialEdit.draft}
      submitLabel={credentialEdit.existing ? '保存凭据变更' : '保存托管凭据'}
      onSubmit={saveCredential}
      onClose={() => setCredentialEdit(null)} />}

    {deleting && !previewing && <EditorDialog title={isBuiltinProvider(deleting.provider.id) ? `恢复默认供应商 · ${deleting.provider.name}` : `删除供应商 · ${deleting.provider.name}`}
      fields={[{ key: 'confirm', label: `输入「${deleting.provider.name}」确认`, required: true }]}
      initial={deleting.draft} submitLabel={isBuiltinProvider(deleting.provider.id) ? '恢复默认' : '确认删除'} submitTone="danger"
      onSubmit={deleteProvider} onClose={() => setDeleting(null)} />}
    {dialog}
  </>;
}
