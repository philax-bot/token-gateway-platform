import { useEffect, useMemo, useRef, useState } from 'react';
import {
  hasPermission, METER_UNITS, MODEL_KINDS, modelProviders, OFFICIAL_MODEL_PRESETS,
  OFFICIAL_MODEL_REFERENCE_PRICES, officialModelPresetId, summarizeVerification,
  type Member, type ModelDefinition, type ModelKind, type ModelService, type PlatformSnapshot,
  type UsageLimits, type VerificationRun,
} from '@ai-gateway/contracts';
import { serviceVerifications, verifyService } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { dateTime, integer, money } from '../format';
import { limitFields, limitInitial, readLimits } from '../limit-fields';
import { ModelAcceptanceModal } from '../diagnostics';
import { ProviderPickerModal } from '../provider-picker';
import { ProviderMark } from '../provider-mark';
import { ModelDiscovery, type CatalogItem } from '../ModelDiscovery';
import {
  COMPATIBLE_PROVIDER_ID, defaultUpstreamModel, eligibleModelsForProvider, referencePriceInYuan,
  type ServiceOnboardingRequest,
} from '../provider-onboarding';
import { ServicePricing, defaultUnitForKind, incomplete } from '../ServicePricing';
import { readTimePricing, timePricingInitial, timePricingProblem } from '../time-pricing';
import '../styles/service-editor.css';

const NON_CHAT_KINDS: ModelKind[] = ['embeddings', 'rerank', 'image', 'asr', 'tts', 'video'];
const PROTOCOL_NAMES: Record<string, string> = { chat: 'Chat', responses: 'Responses', messages: 'Messages' };
const SUPPORT_LABELS: Record<string, string> = { supported: '原生支持', unsupported: '需网关转译', unknown: '未知' };

function readMappingLimits(values: FormValues, id: string): UsageLimits {
  const mode = String(values[`mapLimitMode:${id}`] ?? 'none') as UsageLimits['mode'];
  if (mode !== 'custom') return { mode };
  const num = (key: string) => {
    const raw = String(values[`${key}:${id}`] ?? '').trim();
    return raw === '' ? undefined : Number(raw);
  };
  return {
    mode: 'custom',
    rpm: num('mapLimitRpm'),
    tpm: num('mapLimitTpm'),
    concurrency: num('mapLimitConcurrency'),
    maxOutputTokens: num('mapLimitMaxOut'),
  };
}

export function ModelsPage({ data, page, space, onNavigate, onRefresh, onToast, onboardingRequest, onConsumeOnboarding }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
  onboardingRequest?: ServiceOnboardingRequest; onConsumeOnboarding?: () => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const canVerify = hasPermission(actor, 'verification.run');
  const canPrice = hasPermission(actor, 'pricing.write');
  const canCost = hasPermission(actor, 'costs.read');
  const canWriteCred = hasPermission(actor, 'credentials.write');
  const { run, dialog, previewing, serviceReview } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [verifyNotice, setVerifyNotice] = useState<{ tone: 'ok' | 'warn' | 'bad'; text: string; serviceId?: string } | null>(null);
  const [postVerify, setPostVerify] = useState<{
    service: ModelService;
    busy: boolean;
    tone?: 'ok' | 'warn' | 'bad';
    message?: string;
    run?: VerificationRun;
  } | null>(null);
  const [historyModal, setHistoryModal] = useState<{ serviceId: string; name: string; runs: VerificationRun[]; selectedRunId: string | null } | null>(null);
  const [acceptanceService, setAcceptanceService] = useState<ModelService | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pendingDefinitionId, setPendingDefinitionId] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<{ existing?: ModelService; pricesOnly?: boolean; draft: FormValues } | null>(null);
  const [step, setStep] = useState(0);
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [problem, setProblem] = useState('');
  const [priceAttempted, setPriceAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const pricingHostRef = useRef<HTMLDivElement>(null);
  const verifyOnSave = useRef(false);
  const [verifyAfter, setVerifyAfter] = useState(false);
  const [quickDef, setQuickDef] = useState<{ providerId: string; draft: FormValues; upstreamId?: string } | null>(null);
  const [quickCred, setQuickCred] = useState<{ providerId: string; draft: FormValues } | null>(null);

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const providerName = (id?: string | null) => providers.find(p => p.id === (id ?? COMPATIBLE_PROVIDER_ID))?.name ?? id ?? 'OpenAI 兼容服务';
  const modelName = (id: string) => data.definitions.find(m => m.id === id)?.name ?? id;
  const pricedCount = (s: ModelService) => s.mappings.filter(m => m.meter || [m.inputPrice, m.outputPrice, m.cachedInputPrice].every(p => p !== null)).length;

  useEffect(() => {
    if (!nav.targetId) return;
    const hit = data.services.find(s => s.id === nav.targetId);
    if (hit) {
      setHighlightId(hit.id);
      setStaleNotice('');
      if (canWrite) openEditor(hit, false);
    } else {
      setStaleNotice(`未找到目标模型服务（${nav.targetId}），可能已删除或不再存在。`);
    }
    nav.clearTarget();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav.targetId]);

  function buildServiceDraft(existing?: ModelService, initialProviderId?: string, initialDefinitionId?: string): FormValues {
    const providerId = existing
      ? (existing.providerId ?? COMPATIBLE_PROVIDER_ID)
      : (initialProviderId ?? providers[0]?.id ?? COMPATIBLE_PROVIDER_ID);
    const provider = providers.find(p => p.id === providerId);
    const eligible = eligibleModelsForProvider(data, providerId, existing);
    const scoped = (data.upstreamCredentials ?? []).find(item => item.serviceId && item.id === existing?.credentialId);

    let defs: string[];
    if (existing) {
      defs = existing.mappings.map(m => m.definitionId);
    } else if (initialDefinitionId && eligible.some(d => d.id === initialDefinitionId)) {
      defs = [initialDefinitionId];
    } else {
      defs = [];
    }

    const draft: FormValues = {
      name: existing?.name ?? '',
      providerId,
      baseUrl: existing?.baseUrl ?? provider?.baseUrl ?? '',
      credentialMode: scoped ? 'inline' : existing?.credentialId ? 'managed' : existing?.credentialRef ? 'keep' : existing ? 'none' : 'inline',
      credentialId: existing?.credentialId ?? '',
      credentialSecret: '',
      definitionIds: defs,
      sharedCapacityId: existing?.sharedCapacityId ?? '',
      active: String(existing?.active ?? true),
      protocolResponses: existing?.protocolPaths?.responses ?? '',
      protocolMessages: existing?.protocolPaths?.messages ?? '',
      videoCancelPath: existing?.videoCancellation?.path ?? '',
      videoCancelMethod: existing?.videoCancellation?.method ?? 'POST',
      $pricingTrial: '',
      ...limitInitial('service', existing?.limits, 'none'),
    };
    for (const kind of NON_CHAT_KINDS) {
      draft[`modalityPath:${kind}`] = existing?.modalityPaths?.[kind] ?? '';
    }
    for (const def of data.definitions) {
      const m = existing?.mappings.find(item => item.definitionId === def.id);
      const kind = def.kind ?? 'chat';
      draft[`upstream:${def.id}`] = m?.upstreamModel ?? defaultUpstreamModel(def, providerId);
      draft[`unit:${def.id}`] = m?.meter?.unit ?? defaultUnitForKind(kind);
      draft[`input:${def.id}`] = m?.inputPrice?.toString() ?? '';
      draft[`output:${def.id}`] = m?.outputPrice?.toString() ?? '';
      draft[`cached:${def.id}`] = m?.cachedInputPrice?.toString() ?? '';
      draft[`costInput:${def.id}`] = m?.costPrice?.inputPrice?.toString() ?? '';
      draft[`costOutput:${def.id}`] = m?.costPrice?.outputPrice?.toString() ?? '';
      draft[`costCached:${def.id}`] = m?.costPrice?.cachedInputPrice?.toString() ?? '';
      draft[`meterPrice:${def.id}`] = m?.meter?.price?.toString() ?? '';
      draft[`meterCost:${def.id}`] = m?.meter?.costPrice?.toString() ?? '';
      draft[`meterEst:${def.id}`] = m?.meter?.estimatedUnits?.toString() ?? '1';
      draft[`meterMax:${def.id}`] = m?.meter?.maxUnits?.toString() ?? '1000';
      draft[`mapLimitMode:${def.id}`] = m?.limits?.mode ?? 'none';
      draft[`mapLimitRpm:${def.id}`] = m?.limits?.rpm?.toString() ?? '';
      draft[`mapLimitTpm:${def.id}`] = m?.limits?.tpm?.toString() ?? '';
      draft[`mapLimitConcurrency:${def.id}`] = m?.limits?.concurrency?.toString() ?? '';
      draft[`mapLimitMaxOut:${def.id}`] = m?.limits?.maxOutputTokens?.toString() ?? '';
      Object.assign(draft, timePricingInitial(def.id, m?.timePricing));
    }
    return draft;
  }

  function openEditor(existing?: ModelService, pricesOnly = false, initialProviderId?: string, initialDefinitionId?: string) {
    setStep(pricesOnly ? 2 : 0);
    setItems([]);
    setProblem('');
    setPriceAttempted(false);
    setVerifyAfter(false);
    setEditing({ existing, pricesOnly, draft: buildServiceDraft(existing, initialProviderId, initialDefinitionId) });
  }

  function startNewService(definitionId?: string) {
    setPendingDefinitionId(definitionId);
    setPickerOpen(true);
  }

  useEffect(() => {
    if (!onboardingRequest || !canWrite) return;
    onConsumeOnboarding?.();
    if (onboardingRequest.providerId) {
      setPickerOpen(false);
      setPendingDefinitionId(undefined);
      openEditor(undefined, false, onboardingRequest.providerId, onboardingRequest.definitionId);
    } else {
      startNewService(onboardingRequest.definitionId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onboardingRequest?.token]);

  async function doVerify(service: ModelService, interactive = false) {
    setCheckingId(service.id);
    if (!interactive) setVerifyNotice(null);
    if (interactive) setPostVerify({ service, busy: true });
    try {
      const result = await verifyService(service.id, service.configVersion);
      await onRefresh();
      const summary = summarizeVerification(result.verificationRun);
      if (result.verificationApplied === false) {
        const msg = `${service.name} 验证期间配置已变更（v${service.configVersion}），本次结果未覆盖当前配置，请基于最新配置重新验证。`;
        if (interactive) setPostVerify({ service, busy: false, tone: 'warn', message: msg, run: result.verificationRun });
        else setVerifyNotice({ tone: 'warn', text: msg, serviceId: service.id });
      } else if (result.verification === 'passed') {
        const msg = `${service.name} 验证通过（通过 ${summary.passed} / 失败 ${summary.failed}）。价格完整后可前往「模型池」开放。`;
        if (interactive) setPostVerify({ service, busy: false, tone: 'ok', message: msg, run: result.verificationRun });
        else setVerifyNotice({ tone: 'ok', text: msg, serviceId: service.id });
      } else {
        const msg = `${service.name} 验证未通过：${result.verificationMessage || '请检查地址、凭据与上游模型标识。'}`;
        if (interactive) setPostVerify({ service, busy: false, tone: 'bad', message: msg, run: result.verificationRun });
        else setVerifyNotice({ tone: 'bad', text: msg, serviceId: service.id });
      }
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '连接验证失败';
      if (interactive) setPostVerify({ service, busy: false, tone: 'bad', message: msg });
      else setVerifyNotice({ tone: 'bad', text: msg, serviceId: service.id });
    } finally {
      setCheckingId(null);
    }
  }

  async function openHistory(service: ModelService, focusRunId?: string) {
    try {
      const res = await serviceVerifications(service.id);
      setHistoryModal({
        serviceId: service.id,
        name: service.name,
        runs: res.items,
        selectedRunId: focusRunId ?? res.items[0]?.id ?? null,
      });
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '验证记录读取失败');
    }
  }

  function openQuickDefinition(currentValues: FormValues, item?: CatalogItem) {
    const providerId = String(currentValues.providerId || COMPATIBLE_PROVIDER_ID);
    const provider = providers.find(p => p.id === providerId);
    const defaultKind = provider?.kinds.includes('chat') ? 'chat' : provider?.kinds[0] ?? 'chat';
    if (editing) setEditing({ ...editing, draft: currentValues });
    const preset = OFFICIAL_MODEL_PRESETS.find(p => p.providerId === providerId && p.upstreamModel === item?.id);
    setQuickDef({
      providerId,
      upstreamId: item?.id,
      draft: {
        name: item?.name || preset?.name || item?.id || '',
        modelId: item?.id ?? '',
        kind: preset?.kind ?? defaultKind,
        vendor: preset ? provider?.name ?? '' : '',
        contextTokens: String(item?.contextTokens ?? preset?.contextTokens ?? 32768),
        description: '',
        active: 'true',
      },
    });
  }

  function openQuickCredential(currentValues: FormValues) {
    const providerId = String(currentValues.providerId || COMPATIBLE_PROVIDER_ID);
    if (editing) setEditing({ ...editing, draft: currentValues });
    setItems([]);
    setQuickCred({
      providerId,
      draft: {
        name: '',
        providerId,
        secret: '',
        active: 'true',
      },
    });
  }

  async function saveQuickDefinition(values: FormValues) {
    if (!quickDef) return;
    setQuickDef({ ...quickDef, draft: values });
    const preset = quickDef.upstreamId
      ? OFFICIAL_MODEL_PRESETS.find(p => p.providerId === quickDef.providerId && p.upstreamModel === quickDef.upstreamId && p.kind === values.kind)
      : undefined;
    const rawQuote = preset
      ? OFFICIAL_MODEL_REFERENCE_PRICES.find(q => q.providerId === preset.providerId && q.upstreamModel === preset.upstreamModel)
      : undefined;
    const convertedQuote = rawQuote ? referencePriceInYuan(rawQuote, data.settings.yuanPerDollar) : undefined;
    const outcome = await run('save.definition', {
      name: String(values.name).trim(),
      modelId: String(values.modelId).trim(),
      kind: values.kind,
      vendor: String(values.vendor ?? '').trim(),
      ...(preset && !data.definitions.some(d => d.officialPresetId === officialModelPresetId(preset))
        ? { officialPresetId: officialModelPresetId(preset) }
        : {}),
      ...(convertedQuote ? { referencePrices: [convertedQuote] } : {}),
      contextTokens: Number(values.contextTokens),
      description: String(values.description ?? '').trim(),
      active: values.active === 'true',
    }, { confirm: false, success: values.active === 'true' ? '模型已登记并选入当前服务。' : '模型已登记，启用后可选用。' });
    if (outcome.executed) {
      const created = outcome.result as ModelDefinition | undefined;
      if (created?.id && editing) {
        const prevDefs = Array.isArray(editing.draft.definitionIds) ? editing.draft.definitionIds : [];
        const kind = created.kind ?? 'chat';
        setEditing({
          ...editing,
          draft: {
            ...editing.draft,
            definitionIds: created.active ? [...new Set([...prevDefs, created.id])] : prevDefs,
            [`upstream:${created.id}`]: quickDef.upstreamId ?? created.modelId,
            [`unit:${created.id}`]: defaultUnitForKind(kind),
            [`input:${created.id}`]: '',
            [`output:${created.id}`]: '',
            [`cached:${created.id}`]: '',
            [`costInput:${created.id}`]: '',
            [`costOutput:${created.id}`]: '',
            [`costCached:${created.id}`]: '',
            [`meterPrice:${created.id}`]: '',
            [`meterCost:${created.id}`]: '',
            [`meterEst:${created.id}`]: '1',
            [`meterMax:${created.id}`]: '1000',
            [`mapLimitMode:${created.id}`]: 'none',
            [`mapLimitRpm:${created.id}`]: '',
            [`mapLimitTpm:${created.id}`]: '',
            [`mapLimitConcurrency:${created.id}`]: '',
            [`mapLimitMaxOut:${created.id}`]: '',
            ...timePricingInitial(created.id),
          },
        });
      }
      setQuickDef(null);
    }
  }

  async function batchQuickRegister(catalogItems: CatalogItem[]) {
    if (!editing || !catalogItems.length) return;
    const providerId = String(editing.draft.providerId || COMPATIBLE_PROVIDER_ID);
    const provider = providers.find(p => p.id === providerId);
    const defaultKind = provider?.kinds.includes('chat') ? 'chat' : provider?.kinds[0] ?? 'chat';
    const existingModelIds = new Set(data.definitions.map(d => d.modelId));
    const existingPresetIds = new Set(data.definitions.map(d => d.officialPresetId).filter(Boolean));
    const addedIds: string[] = [];
    const draftPatch: FormValues = {};
    let failedCount = 0;

    for (const item of catalogItems) {
      const preset = OFFICIAL_MODEL_PRESETS.find(p => p.providerId === providerId && p.upstreamModel === item.id);
      const kind = preset?.kind ?? defaultKind;
      const candidateId = !existingModelIds.has(item.id)
        ? item.id
        : `${providerId}/${item.id}`.slice(0, 120);
      if (existingModelIds.has(candidateId)) { failedCount++; continue; }
      const rawQuote = preset
        ? OFFICIAL_MODEL_REFERENCE_PRICES.find(q => q.providerId === preset.providerId && q.upstreamModel === preset.upstreamModel)
        : undefined;
      const convertedQuote = rawQuote ? referencePriceInYuan(rawQuote, data.settings.yuanPerDollar) : undefined;
      const presetKey = preset ? officialModelPresetId(preset) : undefined;
      try {
        const outcome = await run('save.definition', {
          name: (item.name || preset?.name || item.id).slice(0, 100),
          modelId: candidateId,
          kind,
          vendor: preset ? (provider?.name ?? '') : '',
          ...(presetKey && !existingPresetIds.has(presetKey) ? { officialPresetId: presetKey } : {}),
          ...(convertedQuote ? { referencePrices: [convertedQuote] } : {}),
          contextTokens: item.contextTokens ?? preset?.contextTokens ?? 32768,
          description: '',
          active: true,
        }, { confirm: false });
        if (outcome.executed) {
          const created = outcome.result as ModelDefinition | undefined;
          if (created?.id) {
            existingModelIds.add(created.modelId);
            if (presetKey) existingPresetIds.add(presetKey);
            addedIds.push(created.id);
            draftPatch[`upstream:${created.id}`] = item.id;
            draftPatch[`unit:${created.id}`] = defaultUnitForKind(created.kind ?? kind);
            draftPatch[`input:${created.id}`] = '';
            draftPatch[`output:${created.id}`] = '';
            draftPatch[`cached:${created.id}`] = '';
            draftPatch[`costInput:${created.id}`] = '';
            draftPatch[`costOutput:${created.id}`] = '';
            draftPatch[`costCached:${created.id}`] = '';
            draftPatch[`meterPrice:${created.id}`] = '';
            draftPatch[`meterCost:${created.id}`] = '';
            draftPatch[`meterEst:${created.id}`] = '1';
            draftPatch[`meterMax:${created.id}`] = '1000';
            draftPatch[`mapLimitMode:${created.id}`] = 'none';
            draftPatch[`mapLimitRpm:${created.id}`] = '';
            draftPatch[`mapLimitTpm:${created.id}`] = '';
            draftPatch[`mapLimitConcurrency:${created.id}`] = '';
            draftPatch[`mapLimitMaxOut:${created.id}`] = '';
            Object.assign(draftPatch, timePricingInitial(created.id));
          }
        }
      } catch {
        failedCount++;
      }
    }

    if (addedIds.length) {
      setEditing(prev => {
        if (!prev) return prev;
        const prevDefs = Array.isArray(prev.draft.definitionIds) ? prev.draft.definitionIds : [];
        return {
          ...prev,
          draft: {
            ...prev.draft,
            ...draftPatch,
            definitionIds: [...new Set([...prevDefs, ...addedIds])],
          },
        };
      });
      onToast(failedCount
        ? `已快捷登记并选入 ${addedIds.length} 个模型，另有 ${failedCount} 个因标识冲突跳过。`
        : `已快捷登记并选入 ${addedIds.length} 个模型。`);
    } else if (failedCount) {
      throw new Error(`选中的 ${failedCount} 个模型标识已存在或登记失败，请改用单行「自定义登记」。`);
    }
  }

  async function saveQuickCredential(values: FormValues) {
    if (!quickCred) return;
    setQuickCred({ ...quickCred, draft: values });
    const outcome = await run('credential.save', {
      name: String(values.name).trim(),
      providerId: quickCred.providerId,
      secret: String(values.secret),
      active: values.active === 'true',
    }, { success: '托管凭据已创建，已自动选入当前服务。' });
    if (outcome.executed) {
      const created = outcome.result as { id?: string } | undefined;
      if (created?.id && editing) {
        setEditing({
          ...editing,
          draft: {
            ...editing.draft,
            credentialMode: 'managed',
            credentialId: created.id,
          },
        });
      }
      setQuickCred(null);
    }
  }

  const serviceFields = (values: FormValues): FieldSpec[] => {
    const existing = editing?.existing;
    const pricesOnly = editing?.pricesOnly;
    const currentProviderId = String(values.providerId || COMPATIBLE_PROVIDER_ID);
    const currentProvider = providers.find(p => p.id === currentProviderId);
    const existingProviderId = existing?.providerId ?? COMPATIBLE_PROVIDER_ID;
    const retainedCredentialRef = currentProviderId === existingProviderId ? existing?.credentialRef ?? null : null;
    const scoped = (data.upstreamCredentials ?? []).find(item => item.serviceId && item.active && item.id === existing?.credentialId && item.providerId === currentProviderId);
    const reusableCredentials = (data.upstreamCredentials ?? []).filter(c =>
      !c.serviceId && c.providerId === currentProviderId && (c.active || c.id === existing?.credentialId),
    );
    const registeredCaps = data.sharedCapacities ?? [];
    const currentSharedId = String(values.sharedCapacityId ?? '').trim();
    const unregisteredSharedOption = currentSharedId && !registeredCaps.some(c => c.id === currentSharedId)
      ? [{ value: currentSharedId, label: `${currentSharedId}（未登记历史标识）` }]
      : [];

    const list: FieldSpec[] = [];
    if (!pricesOnly) {
      list.push(
        { key: 'name', label: '服务名称', section: '基础接入与凭据', required: true, placeholder: `例如：${providerName(currentProviderId)} 生产接口` },
        {
          key: 'providerId', label: '供应商', type: 'select', required: true,
          options: providers.map(p => ({ value: p.id, label: `${p.name}${p.active ? '' : '（停用）'}` })),
          action: !existing ? { label: '切换模板卡片', onClick: () => { setEditing(null); startNewService(); } } : undefined,
          onChange: (nextValue, _next, previous) => {
            const nextProviderId = String(nextValue || COMPATIBLE_PROVIDER_ID);
            const prevProviderId = String(previous.providerId || COMPATIBLE_PROVIDER_ID);
            const prevDefaultUrl = providers.find(p => p.id === prevProviderId)?.baseUrl ?? '';
            const nextDefaultUrl = providers.find(p => p.id === nextProviderId)?.baseUrl ?? '';
            const eligibleNext = new Set(eligibleModelsForProvider(data, nextProviderId, existing).map(d => d.id));
            const nextCreds = (data.upstreamCredentials ?? []).filter(c => !c.serviceId && c.providerId === nextProviderId && (c.active || c.id === existing?.credentialId));
            const prevSelected = Array.isArray(previous.definitionIds) ? previous.definitionIds : [];
            const nextDefs = prevSelected.filter(id => eligibleNext.has(id));
            const nextKeepRef = nextProviderId === existingProviderId ? existing?.credentialRef ?? null : null;

            const updates: Partial<FormValues> = {
              baseUrl: !String(previous.baseUrl ?? '').trim() || previous.baseUrl === prevDefaultUrl ? nextDefaultUrl : String(previous.baseUrl),
              definitionIds: nextDefs,
              credentialId: nextCreds.some(c => c.id === previous.credentialId) ? previous.credentialId : '',
              credentialSecret: '',
            };
            if (previous.credentialMode === 'keep' && !nextKeepRef) updates.credentialMode = 'inline';
            if (previous.credentialMode === 'managed' && !nextCreds.length) updates.credentialMode = 'inline';
            for (const def of data.definitions) {
              const key = `upstream:${def.id}`;
              if (!existing?.mappings.some(m => m.definitionId === def.id) && previous[key] === defaultUpstreamModel(def, prevProviderId)) {
                updates[key] = defaultUpstreamModel(def, nextProviderId);
              }
            }
            return updates;
          },
        },
        { key: 'baseUrl', label: '服务地址', required: true, placeholder: 'https://api.example.com/v1', full: true, help: 'HTTP(S) 地址，不含账号密码或查询参数。' },
        {
          key: 'credentialMode', label: '身份验证方式', type: 'select', required: true,
          options: [
            ...(retainedCredentialRef ? [{ value: 'keep', label: '沿用已配置凭据' }] : []),
            { value: 'inline', label: '自定义密钥（加密保存在本服务）' },
            ...(reusableCredentials.length || canWriteCred ? [{ value: 'managed', label: '选择已有托管凭据' }] : []),
            { value: 'none', label: '无需凭据' },
          ],
        },
        {
          key: 'credentialId', label: '托管凭据', type: 'select', required: true,
          show: v => v.credentialMode === 'managed',
          options: reusableCredentials.map(c => ({ value: c.id, label: `${c.name} · v${c.currentVersion}${c.active ? '' : ' · 已停用'}` })),
          help: reusableCredentials.length ? '仅显示当前供应商的可复用托管凭据。' : '当前供应商暂无托管凭据，请先新建或改用自定义密钥。',
          action: canWriteCred ? { label: '+ 新建托管凭据', onClick: openQuickCredential } : undefined,
        },
        {
          key: 'credentialSecret', label: '供应商 API Key', type: 'password',
          show: v => v.credentialMode === 'inline',
          required: !scoped,
          help: scoped ? `当前已保存 v${scoped.currentVersion}。同供应商留空保留原密钥，填写新值会轮换版本。` : '加密保存，仅用于此服务。',
        },
        {
          key: 'sharedCapacityId', label: '绑定共享容量（可选）', type: 'select',
          options: [
            { value: '', label: '独立服务（不绑定共享容量）' },
            ...unregisteredSharedOption,
            ...registeredCaps.map(c => ({ value: c.id, label: `${c.name} · ${c.id}${c.active ? '' : '（已停用）'}` })),
          ],
        },
        { key: 'active', label: '服务状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },

        // 服务级容量与保护
        ...limitFields('service', '服务级保护方式', { section: '服务级容量与限流保护' }),

        // 高级协议与多模态相对路径覆盖
        {
          key: 'protocolResponses',
          label: 'Responses 协议路径覆盖（可选）',
          section: '高级接口路径覆盖（留空使用供应商默认路径）',
          placeholder: '/v1/responses',
          help: '以 / 开头的相对路径，例如 /v1/responses；留空按供应商默认规则拼接。',
        },
        {
          key: 'protocolMessages',
          label: 'Anthropic Messages 路径覆盖（可选）',
          section: '高级接口路径覆盖（留空使用供应商默认路径）',
          placeholder: '/anthropic/v1/messages',
          help: '以 / 开头的相对路径，例如 /anthropic/v1/messages。',
        },
        ...NON_CHAT_KINDS.filter(k => !currentProvider || currentProvider.kinds.includes(k) || Boolean(values[`modalityPath:${k}`])).map((k): FieldSpec => ({
          key: `modalityPath:${k}`,
          label: `${MODEL_KINDS[k]}路径覆盖（可选）`,
          section: '高级接口路径覆盖（留空使用供应商默认路径）',
          placeholder: `/v1/${k}`,
        })),
        ...(!currentProvider || currentProvider.kinds.includes('video') || Boolean(values.videoCancelPath) ? [
          {
            key: 'videoCancelPath',
            label: '视频任务取消路径（可选）',
            section: '高级接口路径覆盖（留空使用供应商默认路径）',
            placeholder: '/v1/videos/{id}/cancel',
            help: '支持 {id} 占位符；留空则使用默认适配器取消行为。',
          } as FieldSpec,
          {
            key: 'videoCancelMethod',
            label: '视频取消 HTTP 方法',
            section: '高级接口路径覆盖（留空使用供应商默认路径）',
            type: 'select',
            show: v => Boolean(String(v.videoCancelPath ?? '').trim()),
            options: [{ value: 'POST', label: 'POST' }, { value: 'DELETE', label: 'DELETE' }],
          } as FieldSpec,
        ] : []),
      );
    }

    return list;
  };

  async function saveService(values: FormValues) {
    if (!editing) return;
    setEditing({ ...editing, draft: values });
    const { existing, pricesOnly } = editing;
    const providerId = String(values.providerId || COMPATIBLE_PROVIDER_ID);
    const defIds = Array.isArray(values.definitionIds) ? values.definitionIds : [];

    if (!pricesOnly) {
      const eligibleIds = new Set(eligibleModelsForProvider(data, providerId, existing).map(d => d.id));
      if (defIds.some(id => !eligibleIds.has(id))) {
        throw new Error('模型已停用或与当前供应商不兼容，请重新选择。');
      }
      if (values.credentialMode === 'managed') {
        const valid = (data.upstreamCredentials ?? []).some(
          c => !c.serviceId && c.id === values.credentialId && c.providerId === providerId && c.active,
        );
        if (!valid) throw new Error('请选择当前供应商有效的托管凭据，或新建上游凭据后继续。');
      }
      const hasScoped = (data.upstreamCredentials ?? []).some(
        c => c.serviceId && c.active && c.id === existing?.credentialId && c.providerId === providerId,
      );
      if (values.credentialMode === 'inline' && !String(values.credentialSecret ?? '').trim() && !hasScoped) {
        throw new Error('请填写供应商 API Key，或改用托管凭据。');
      }
    }

    const rawTrial = String(values.$pricingTrial ?? '').trim();
    const pricingTrial = rawTrial ? new Date(rawTrial.replace(' ', 'T')).toISOString() : undefined;
    const numOrNull = (v: unknown) => String(v ?? '').trim() === '' ? null : Number(v);
    const mappings = defIds.map(id => {
      const def = data.definitions.find(d => d.id === id);
      const prev = existing?.mappings.find(m => m.definitionId === id);
      const unit = String(values[`unit:${id}`] || defaultUnitForKind(def?.kind ?? 'chat'));
      const metered = unit !== 'tokens';
      const base = {
        definitionId: id,
        upstreamModel: String(values[`upstream:${id}`] ?? prev?.upstreamModel ?? id).trim(),
        limits: pricesOnly ? (prev?.limits ?? { mode: 'none' }) : readMappingLimits(values, id),
      };
      if (!canPrice && !pricesOnly) return base;
      if (metered) {
        return {
          ...base,
          inputPrice: null,
          outputPrice: null,
          cachedInputPrice: null,
          costPrice: null,
          meter: {
            unit,
            price: Number(values[`meterPrice:${id}`]),
            costPrice: numOrNull(values[`meterCost:${id}`]),
            estimatedUnits: Number(values[`meterEst:${id}`] ?? 1),
            maxUnits: Number(values[`meterMax:${id}`] ?? 1000),
          },
        };
      }
      const timePricing = readTimePricing(values, id);
      const includeTimePricing = Boolean(timePricing.baseline || timePricing.cost || prev?.timePricing);
      return {
        ...base,
        ...(includeTimePricing ? { timePricing } : {}),
        inputPrice: numOrNull(values[`input:${id}`]),
        outputPrice: numOrNull(values[`output:${id}`]),
        cachedInputPrice: numOrNull(values[`cached:${id}`]),
        costPrice: {
          inputPrice: Number(values[`costInput:${id}`] ?? 0),
          outputPrice: Number(values[`costOutput:${id}`] ?? 0),
          cachedInputPrice: Number(values[`costCached:${id}`] ?? 0),
        },
        meter: null,
      };
    });

    if (pricesOnly && existing) {
      const outcome = await run('pricing.update', { serviceId: existing.id, ...(pricingTrial ? { pricingTrial } : {}), mappings }, { success: '模型计价已更新，仅影响后续新请求。' });
      if (outcome.executed) setEditing(null);
      return;
    }

    const protocolPaths: Record<string, string> = {};
    if (String(values.protocolResponses ?? '').trim()) protocolPaths.responses = String(values.protocolResponses).trim();
    if (String(values.protocolMessages ?? '').trim()) protocolPaths.messages = String(values.protocolMessages).trim();

    const modalityPaths: Record<string, string> = {};
    for (const k of NON_CHAT_KINDS) {
      const path = String(values[`modalityPath:${k}`] ?? '').trim();
      if (path) modalityPaths[k] = path;
    }

    const videoCancelPath = String(values.videoCancelPath ?? '').trim();
    const videoCancellation = videoCancelPath
      ? { path: videoCancelPath, method: (values.videoCancelMethod === 'DELETE' ? 'DELETE' : 'POST') as 'POST' | 'DELETE' }
      : null;

    const existingProviderId = existing?.providerId ?? COMPATIBLE_PROVIDER_ID;
    const retainedRef = providerId === existingProviderId ? existing?.credentialRef ?? null : null;
    const payload: Record<string, unknown> = {
      id: existing?.id,
      name: String(values.name).trim(),
      providerId,
      baseUrl: String(values.baseUrl).trim(),
      credentialId: values.credentialMode === 'inline' ? existing?.credentialId ?? null : values.credentialMode === 'managed' ? values.credentialId || null : null,
      credentialRef: values.credentialMode === 'keep' ? retainedRef : null,
      credentialSecret: values.credentialMode === 'inline' && String(values.credentialSecret ?? '').trim() ? String(values.credentialSecret) : undefined,
      active: values.active === 'true',
      limits: readLimits('service', values),
      sharedCapacityId: values.sharedCapacityId || null,
      protocolPaths: Object.keys(protocolPaths).length ? protocolPaths : null,
      modalityPaths: Object.keys(modalityPaths).length ? modalityPaths : null,
      videoCancellation,
      ...(pricingTrial ? { pricingTrial } : {}),
      mappings,
    };
    const outcome = await run('save.service', payload, { success: existing ? '模型服务已更新，请重新验证连接。' : '模型服务已保存，下一步请验证连接。' });
    if (outcome.executed) {
      setEditing(null);
      const service = outcome.result as ModelService | undefined;
      if (verifyOnSave.current && canVerify && service?.active) {
        await doVerify(service, true);
      }
    }
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有模型服务管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    模型服务配置仅供运营管理。
  </EmptyState></div>;

  const passedCount = data.services.filter(s => s.active && s.verification === 'passed').length;
  const pendingCount = data.services.filter(s => s.active && s.verification !== 'passed').length;
  const fullyPriced = data.services.filter(s => s.mappings.length > 0 && pricedCount(s) === s.mappings.length).length;

  const content = <div className="stack">
    <PageHead icon="server" title="模型服务" sub="按供应商模板接入上游服务，管理模型映射、计费与上游成本单价及连接验证。通过验证且价格完整后，前往模型池开放。"
      actions={<>
        <button type="button" className="btn" onClick={() => onNavigate('providers')}>供应商目录</button>
        {canWrite && <button type="button" className="btn btn-primary" onClick={() => startNewService()}>接入模型服务</button>}
      </>} />

    {staleNotice && <div className="notice is-warn" role="status">{staleNotice}</div>}
    {!canPrice && <div className="notice is-info">当前职责不含调价权限（仅可维护服务连接与模型映射）；计费单价与上游成本需由计价权限角色完善。</div>}

    {passedCount === 0 && <section className="hero-card">
      <div className="hero-main">
        <div className="eyebrow">接入引导 · 就绪准备</div>
        <h2>{data.services.length === 0 ? '接入第一条模型服务，开启企业模型网关' : '完成连接验证后即可在模型池开放使用'}</h2>
        <p className="hero-sub">
          {data.services.length === 0
            ? '选择一个供应商模板并填入上游凭据，拉取模型并完成单价配置，验证通过后即可纳入模型池开放。'
            : `当前已配置 ${data.services.length} 条服务，尚无已验证通过的启用服务。请点击下方「验证连接」确认上游可用。`}
        </p>
        <div className="hero-actions">
          {data.services.length === 0 && canWrite && <button type="button" className="btn btn-primary" onClick={() => startNewService()}>选择供应商接入服务</button>}
          {data.services.length > 0 && canVerify && (() => {
            const firstPending = data.services.find(s => s.active && s.verification !== 'passed');
            return firstPending ? <button type="button" className="btn btn-primary" disabled={checkingId !== null} onClick={() => void doVerify(firstPending)}>
              验证 {firstPending.name}
            </button> : null;
          })()}
          <button type="button" className="btn" onClick={() => onNavigate('catalog')}>查看模型登记</button>
        </div>
      </div>
    </section>}

    {verifyNotice && <div className={`notice ${verifyNotice.tone === 'ok' ? 'is-ok' : verifyNotice.tone === 'bad' ? 'is-danger' : 'is-warn'}`} role="status">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <span>{verifyNotice.text}</span>
        {verifyNotice.tone !== 'ok' && verifyNotice.serviceId && canWrite && (() => {
          const target = data.services.find(s => s.id === verifyNotice.serviceId);
          return target ? <button type="button" className="btn btn-sm" onClick={() => openEditor(target, false)}>修改本次服务配置</button> : null;
        })()}
      </div>
    </div>}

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
            <th scope="col">服务 / 供应商 / 映射模型</th><th scope="col">连接验证与协议</th><th scope="col">价格确认</th>
            <th scope="col">归属模型池</th><th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{data.services.map(s => {
            const pools = data.pools.filter(p => p.entries.some(e => e.serviceId === s.id));
            const priced = pricedCount(s);
            const capMap = s.protocolCapabilities?.configVersion === s.configVersion ? s.protocolCapabilities.mappings : undefined;
            const responsesNative = capMap ? Object.values(capMap).filter(m => m?.responses?.status === 'supported').length : 0;
            const messagesNative = capMap ? Object.values(capMap).filter(m => m?.messages?.status === 'supported').length : 0;
            const needsVerify = s.active && s.verification !== 'passed';
            const needsPrice = s.active && s.verification === 'passed' && priced < s.mappings.length;
            return <tr key={s.id} className={highlightId === s.id ? 'is-row-selected' : undefined}>
              <td>
                <div className="row" style={{ gap: 8 }}>
                  <span className="cell-main">{s.name}</span>
                  <span className="tag provider-tag">
                    <ProviderMark id={s.providerId ?? COMPATIBLE_PROVIDER_ID} name={providerName(s.providerId)} size="sm" />
                    {providerName(s.providerId)}
                  </span>
                </div>
                <div className="cell-sub mono">{s.baseUrl}</div>
                <div className="cell-sub">{s.mappings.map(m => modelName(m.definitionId)).join('、') || '未映射模型'}</div>
              </td>
              <td>
                <Pill tone={!s.active ? 'neutral' : s.verification === 'passed' ? 'ok' : s.verification === 'failed' ? 'bad' : 'warn'}>
                  {!s.active ? '已停用' : s.verification === 'passed' ? '已通过' : s.verification === 'failed' ? '未通过' : '未验证'}
                </Pill>
                {s.verifiedAt && <div className="cell-sub mono">{dateTime(s.verifiedAt)}</div>}
                {(responsesNative > 0 || messagesNative > 0) && <div className="row" style={{ gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                  {responsesNative > 0 && <span className="tag">Responses 原生 {responsesNative}</span>}
                  {messagesNative > 0 && <span className="tag">Messages 原生 {messagesNative}</span>}
                </div>}
                {s.verificationMessage && <div className="cell-sub">{s.verificationMessage}</div>}
              </td>
              <td className="mono nowrap">
                {priced} / {s.mappings.length} 个模型
                {s.mappings.some(m => m.timePricing?.baseline || m.timePricing?.cost) && <div style={{ marginTop: 4 }}><Pill tone="info">含峰谷计价</Pill></div>}
              </td>
              <td>
                {pools.length ? <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {pools.map(p => <button key={p.id} type="button" className="link-btn" onClick={() => nav.navigate('pools', { targetId: p.id })}>{p.name}</button>)}
                </div> : <span className="cell-sub">未入池</span>}
              </td>
              <td className="col-actions"><div className="row-actions">
                {canVerify && s.active && <button type="button" className={needsVerify ? 'btn btn-sm btn-primary' : 'link-btn'} disabled={checkingId !== null} onClick={() => void doVerify(s)}>
                  {checkingId === s.id ? '验证中…' : '验证连接'}
                </button>}
                {canVerify && s.active && s.verification === 'passed' && <button type="button" className="link-btn" onClick={() => setAcceptanceService(s)}>实际接入验收</button>}
                {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(s, false)}>编辑</button>}
                {canPrice && <button type="button" className={needsPrice ? 'btn btn-sm btn-primary' : 'link-btn'} onClick={() => openEditor(s, true)}>调价</button>}
                <button type="button" className="link-btn" onClick={() => void openHistory(s)}>记录</button>
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="server" title="还没有接入模型服务"
          actions={canWrite ? <button type="button" className="btn btn-primary" onClick={() => startNewService()}>选择供应商接入服务</button> : undefined}>
          先选择供应商模板，填写服务地址与凭据，再映射模型并验证连接。
        </EmptyState>}
      </div>
    </section>

    <div className="row" style={{ gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('catalog')}>前往模型登记</button>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('pools')}>前往模型池开放</button>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('capacity')}>前往容量与保护</button>
    </div>
  </div>;

  function renderEditor(session: NonNullable<typeof editing>) {
    const { draft, existing, pricesOnly } = session;
    const providerId = String(draft.providerId);
    const selected = Array.isArray(draft.definitionIds) ? draft.definitionIds : [];
    const byId = new Map(data.definitions.map(d => [d.id, d]));
    const definitions = selected.map(id => byId.get(id)).filter((d): d is ModelDefinition => !!d);
    const patch = (updates: FormValues) => {
      setProblem('');
      setEditing(prev => prev && ({ ...prev, draft: { ...prev.draft, ...updates } }));
    };
    const current = serviceReview ? 3 : step;
    const canSubmit = definitions.length > 0 && definitions.length === selected.length;
    const canCheck = !pricesOnly && canVerify && draft.active === 'true';

    const wizardSteps: Array<{ target: number; label: string }> = pricesOnly
      ? [{ target: 2, label: '调整计价' }, { target: 3, label: '确认变更' }]
      : [
        { target: 0, label: '服务连接' },
        { target: 1, label: '选择模型' },
        { target: 2, label: canPrice ? '映射与计价' : '模型映射' },
        { target: 3, label: '确认变更' },
      ];
    const activeIndex = wizardSteps.findIndex(item => item.target === current);
    const busyNow = serviceReview ? serviceReview.busy : saving;
    const stepsBar = <ol className="steps in-modal" aria-label={pricesOnly ? '调价步骤' : '接入步骤'}>
      {wizardSteps.map((item, idx) => {
        const done = idx < activeIndex;
        const isCurrent = idx === activeIndex;
        const canJump = done && !busyNow;
        return <li key={item.target} className={isCurrent ? 'is-current' : done ? 'is-done' : ''}>
          <button type="button" disabled={!canJump} onClick={() => {
            if (!canJump) return;
            setProblem('');
            if (serviceReview) serviceReview.cancel();
            setStep(item.target);
          }}>
            <span aria-hidden="true">{done ? '✓' : idx + 1}</span>{item.label}
          </button>
        </li>;
      })}
    </ol>;

    async function preview() {
      if (!canSubmit || definitions.some(d => incomplete(draft, d.id, canPrice))) {
        setPriceAttempted(true);
        const tpIssue = canPrice ? definitions.map(d => {
          const msg = timePricingProblem(draft, d.id);
          return msg ? `${d.name}：${msg}` : '';
        }).find(Boolean) : '';
        setProblem(tpIssue || '请补齐高亮的必填项（上游标识与必填价格须为非负数，最多六位小数，预占量不高于单次上限）。');
        requestAnimationFrame(() => {
          const invalidNode = pricingHostRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
          invalidNode?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          invalidNode?.focus();
        });
        return;
      }
      setSaving(true);
      setProblem('');
      try { await saveService(draft); }
      catch (e) { setProblem(e instanceof Error ? e.message : '预览失败，请重试。'); }
      finally { setSaving(false); }
    }

    const phase = wizardSteps[activeIndex]?.label ?? '确认变更';
    const subtitle = pricesOnly
      ? `调整已映射模型的计费基准价与上游成本价 · 仅影响后续新请求`
      : `当前阶段：${phase} · 草稿在各步间自动保留`;

    if (step === 0) return <EditorDialog
      title={values => `${existing ? '编辑模型服务' : '接入模型服务'} · ${String(values.name || '').trim() || providerName(String(values.providerId || providerId))}`}
      subtitle={subtitle}
      mark={values => <ProviderMark id={String(values.providerId || providerId)} name={providerName(String(values.providerId || providerId))} />}
      size="xl"
      top={stepsBar}
      note="下一步可拉取上游模型目录或从平台目录勾选模型。"
      fields={serviceFields}
      initial={draft}
      submitLabel="下一步 · 选择模型"
      onClose={() => setEditing(null)}
      onSubmit={values => {
        if (!String(values.name).trim()) throw new Error('请输入服务名称。');
        let url;
        try { url = new URL(String(values.baseUrl)); } catch { throw new Error('请输入有效的服务地址。'); }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
          throw new Error('请填写不含凭据、参数或片段的 HTTP(S) 地址。');
        }
        for (const [label, rawPath] of [
          ['Responses 协议路径', values.protocolResponses],
          ['Anthropic Messages 路径', values.protocolMessages],
          ...NON_CHAT_KINDS.map(k => [`${MODEL_KINDS[k]}路径`, values[`modalityPath:${k}`]] as const),
        ]) {
          const p = String(rawPath ?? '').trim();
          if (p && (!p.startsWith('/') || p.startsWith('//') || p.includes('..') || /\s|\?|#/.test(p))) {
            throw new Error(`${label}必须是以单个 / 开头的合法相对路径。`);
          }
        }
        const nextPid = String(values.providerId || COMPATIBLE_PROVIDER_ID);
        if (values.credentialMode === 'managed') {
          const validCred = (data.upstreamCredentials ?? []).some(
            c => !c.serviceId && c.id === values.credentialId && c.providerId === nextPid && c.active,
          );
          if (!validCred) throw new Error('请选择当前供应商有效的托管凭据，或点击「+ 新建托管凭据」。');
        }
        const hasScoped = (data.upstreamCredentials ?? []).some(
          c => c.serviceId && c.active && c.id === existing?.credentialId && c.providerId === nextPid,
        );
        if (values.credentialMode === 'inline' && !String(values.credentialSecret ?? '').trim() && !hasScoped) {
          throw new Error('请填写供应商 API Key，或切换其他身份验证方式。');
        }
        if (['baseUrl', 'providerId', 'credentialId', 'credentialMode', 'credentialSecret'].some(k => values[k] !== draft[k])) setItems([]);
        patch(values);
        setStep(1);
      }} />;

    const title = `${pricesOnly ? '调整计价' : existing ? '编辑模型服务' : '接入模型服务'} · ${draft.name || providerName(providerId)}`;
    const mark = <ProviderMark id={providerId} name={providerName(providerId)} />;
    const close = () => {
      if (serviceReview) {
        if (!serviceReview.busy) { serviceReview.cancel(); setEditing(null); }
      } else if (!saving) setEditing(null);
    };
    const footer = serviceReview ? (
      <>
        {canCheck ? <label className="foot-check">
          <input type="checkbox" checked={verifyAfter} onChange={e => setVerifyAfter(e.target.checked)} disabled={serviceReview.busy} />
          <span><b>保存后立即验证连接</b><small>（可能产生少量上游诊断费用）</small></span>
        </label> : <span className="foot-note">返回修改会保留已填写草稿；确认后立即生效并写入审计。</span>}
        <div className="foot-actions">
          <button type="button" className="btn" disabled={serviceReview.busy} onClick={close}>取消</button>
          <button type="button" className="btn" disabled={serviceReview.busy} onClick={serviceReview.cancel}>返回修改</button>
          <button type="button" className="btn btn-primary" disabled={serviceReview.busy} onClick={() => {
            verifyOnSave.current = canCheck && verifyAfter;
            void serviceReview.confirm();
          }}>{serviceReview.busy ? '保存中…' : canCheck && verifyAfter ? '确认保存并验证' : '确认保存'}</button>
        </div>
      </>
    ) : (
      <>
        <span className="foot-note">
          {step === 1
            ? '至少选择 1 个模型进入下一步；支持从上游拉取目录并批量快捷登记。'
            : 'Token 模型的三项上游成本必填（免费填 0），基准价未确认可留空；可展开每行配置峰谷计价或映射限流。'}
        </span>
        <div className="foot-actions">
          <button type="button" className="btn" disabled={saving} onClick={() => setEditing(null)}>取消</button>
          {!pricesOnly && <button type="button" className="btn" disabled={saving} onClick={() => { setProblem(''); setStep(step - 1); }}>上一步</button>}
          <button type="button" className="btn btn-primary" disabled={!canSubmit || saving}
            onClick={() => {
              if (step === 1) { setPriceAttempted(false); setProblem(''); setStep(2); }
              else void preview();
            }}>
            {step === 1 ? (canPrice ? '下一步 · 映射与计价' : '下一步 · 模型映射') : saving ? '正在预览…' : '预览变更'}
          </button>
        </div>
      </>
    );

    return <Modal key={current} title={title} subtitle={subtitle} mark={mark} size="xl"
      footer={footer} onClose={close}>
      <div className="service-editor stack" ref={pricingHostRef}>
        {stepsBar}
        {serviceReview ? (
          <section className="stack">
            {serviceReview.content}
          </section>
        ) : <>
          <fieldset className="service-body" disabled={saving}>
            {step === 1 ? <ModelDiscovery values={draft} serviceId={existing?.id} permitted={canVerify}
              definitions={eligibleModelsForProvider(data, providerId, existing)} patch={patch} items={items} onItems={setItems}
              register={item => openQuickDefinition(draft, item)}
              batchRegister={canWrite ? batchQuickRegister : undefined} />
              : <ServicePricing values={draft} definitions={definitions} canPrice={canPrice} pricesOnly={!!pricesOnly}
                items={items} calendars={data.pricingCalendars ?? []} rate={data.settings.yuanPerDollar} attempted={priceAttempted} patch={patch} />}
          </fieldset>
          {problem && <div className="notice is-danger" role="alert">{problem}</div>}
        </>}
      </div>
    </Modal>;
  }

  const selectedRun = historyModal?.runs.find(r => r.id === historyModal.selectedRunId) ?? null;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !quickCred && !quickDef && renderEditor(editing)}
    {pickerOpen && <ProviderPickerModal
      data={data}
      onClose={() => { setPickerOpen(false); setPendingDefinitionId(undefined); }}
      onManageProviders={() => { setPickerOpen(false); setPendingDefinitionId(undefined); onNavigate('providers'); }}
      onPick={providerId => {
        const defId = pendingDefinitionId;
        setPickerOpen(false);
        setPendingDefinitionId(undefined);
        openEditor(undefined, false, providerId, defId);
      }}
    />}

    {quickDef && !previewing && <EditorDialog
      title="登记模型"
      subtitle="保存后会立即返回当前服务表单，并自动选入此模型。"
      icon="chip"
      wide
      fields={[
        { key: 'name', label: '显示名称', required: true, placeholder: '例如：DeepSeek Chat' },
        { key: 'modelId', label: '对外模型标识', required: true, placeholder: '例如：deepseek-chat' },
        {
          key: 'kind', label: '模型类型', type: 'select', required: true,
          options: (providers.find(p => p.id === quickDef.providerId)?.kinds ?? ['chat']).map(k => ({ value: k, label: MODEL_KINDS[k] ?? k })),
        },
        { key: 'vendor', label: '原厂（可选）' },
        { key: 'contextTokens', label: '上下文 Token 上限', type: 'number', required: true, min: 1 },
        { key: 'description', label: '能力说明', type: 'textarea', placeholder: '可选，介绍模型定位与适用任务' },
        { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      initial={quickDef.draft}
      submitLabel="登记并返回服务表单"
      onSubmit={saveQuickDefinition}
      onClose={() => setQuickDef(null)} />}

    {quickCred && !previewing && <EditorDialog
      title={`新建托管凭据 · ${providerName(quickCred.providerId)}`}
      subtitle="保存后会立即返回当前服务表单并选中该凭据。"
      icon="key"
      fields={[
        { key: 'name', label: '凭据名称', required: true, placeholder: `例如：${providerName(quickCred.providerId)} 默认密钥` },
        { key: 'secret', label: '供应商凭据值', type: 'password', required: true, full: true, help: '加密保存，后续可在同供应商的多个服务中复用。' },
        { key: 'active', label: '允许新调用', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      initial={quickCred.draft}
      submitLabel="保存并返回服务表单"
      onSubmit={saveQuickCredential}
      onClose={() => setQuickCred(null)} />}

    {postVerify && <Modal
      title={`连接验证 · ${postVerify.service.name}`}
      subtitle={`配置版本 v${postVerify.service.configVersion}`}
      icon="server"
      wide
      onClose={() => { if (!postVerify.busy) setPostVerify(null); }}
      footer={<div className="foot-actions">
        {!postVerify.busy && postVerify.tone !== 'ok' && canWrite && <button type="button" className="btn" onClick={() => {
          const latest = data.services.find(s => s.id === postVerify.service.id) ?? postVerify.service;
          setPostVerify(null);
          openEditor(latest, false);
        }}>修改本次服务配置</button>}
        {!postVerify.busy && postVerify.tone !== 'ok' && canVerify && <button type="button" className="btn btn-primary" onClick={() => {
          const latest = data.services.find(s => s.id === postVerify.service.id) ?? postVerify.service;
          void doVerify(latest, true);
        }}>重新验证</button>}
        {!postVerify.busy && postVerify.tone === 'ok' && <button type="button" className="btn btn-primary" onClick={() => { setPostVerify(null); onNavigate('pools'); }}>前往模型池开放</button>}
        <button type="button" className="btn" disabled={postVerify.busy} onClick={() => setPostVerify(null)}>关闭</button>
      </div>}>
      {postVerify.busy && <div className="notice is-info">正在验证上游连接与协议探测，请稍候…</div>}
      {!postVerify.busy && postVerify.message && <div className={`notice ${postVerify.tone === 'ok' ? 'is-ok' : postVerify.tone === 'bad' ? 'is-danger' : 'is-warn'}`}>
        {postVerify.message}
      </div>}
      {postVerify.run && <div className="table-scroll" style={{ marginTop: 12 }}><table>
        <thead><tr><th>模型 / 上游标识</th><th>协议</th><th>结果</th><th>说明</th></tr></thead>
        <tbody>{postVerify.run.results.map((item, idx) => <tr key={`${item.definitionId}-${item.protocol ?? 'default'}-${idx}`}>
          <td><div className="cell-main">{modelName(item.definitionId)}</div><div className="cell-sub mono">{item.upstreamModel}</div></td>
          <td>{item.protocol ? PROTOCOL_NAMES[item.protocol] ?? item.protocol : '默认'}</td>
          <td><Pill tone={item.outcome === 'passed' ? 'ok' : 'bad'}>{item.outcome === 'passed' ? '通过' : '失败'}</Pill></td>
          <td>{item.message || '—'}</td>
        </tr>)}</tbody>
      </table></div>}
    </Modal>}

    {acceptanceService && <ModelAcceptanceModal
      data={data}
      service={acceptanceService}
      onClose={() => setAcceptanceService(null)}
      onResult={runItem => {
        onToast('实际接入验收已完成，已在验证记录中留存证据。');
        void openHistory(acceptanceService, runItem.id);
      }}
    />}

    {historyModal && <Modal title={`连接验证与验收记录 · ${historyModal.name}`} subtitle="验证与验收流量由平台承担内部诊断成本，不扣用户或项目额度。" icon="server" size="xl" onClose={() => setHistoryModal(null)}
      footer={<div className="foot-actions"><button type="button" className="btn" onClick={() => setHistoryModal(null)}>关闭</button></div>}>
      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">执行批次（点击某行查看各模型与协议明细）</div>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">开始时间</th><th scope="col">运行状态</th><th scope="col">通过 / 失败</th>
              <th scope="col">配置版本</th>
              {canCost && <th scope="col" className="num">内部诊断成本</th>}
              <th scope="col" className="col-actions">明细</th>
            </tr></thead>
            <tbody>{historyModal.runs.map(r => {
              const s = summarizeVerification(r);
              const isSelected = r.id === historyModal.selectedRunId;
              return <tr key={r.id} className={isSelected ? 'is-row-selected is-clickable' : 'is-clickable'} onClick={() => setHistoryModal(prev => prev && ({ ...prev, selectedRunId: r.id }))}>
                <td className="mono">{dateTime(r.startedAt)}</td>
                <td><Pill tone={r.state === 'completed' && s.failed === 0 ? 'ok' : 'warn'}>{r.state === 'completed' ? '已完成' : r.state === 'running' ? '验证中' : r.state}</Pill></td>
                <td className="mono">{s.passed} / {s.failed}</td>
                <td className="mono">v{r.configVersion}</td>
                {canCost && <td className="num mono">{s.internalCost === null ? '未知' : money(s.internalCost)}</td>}
                <td className="col-actions"><button type="button" className="link-btn">{isSelected ? '查看中' : '展开明细'}</button></td>
              </tr>;
            })}
            {!historyModal.runs.length && <tr><td className="empty" colSpan={canCost ? 6 : 5}>还没有验证记录。</td></tr>}
            </tbody>
          </table></div>
        </section>

        {selectedRun && <section className="detail-group">
          <div className="detail-head">
            <span>批次明细 · {dateTime(selectedRun.startedAt)}（配置 v{selectedRun.configVersion}）</span>
            {selectedRun.completedAt && <span className="detail-head-sub mono">完成于 {dateTime(selectedRun.completedAt)}</span>}
          </div>
          {selectedRun.note && <div className="notice is-info" style={{ margin: '10px 14px 0' }}>{selectedRun.note}</div>}
          {selectedRun.mappings.some(m => m.credential) && <div className="detail-subnote">
            使用凭据版本：{Array.from(new Set(selectedRun.mappings.filter(m => m.credential).map(m => `${m.credential!.id} v${m.credential!.version}`))).join('、')}
          </div>}
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">模型 / 上游标识</th>
              <th scope="col">协议 / 支持情况</th>
              <th scope="col">结果 / HTTP</th>
              <th scope="col">上游 Request ID</th>
              <th scope="col">用量</th>
              {canCost && <th scope="col" className="num">内部成本</th>}
              <th scope="col">说明</th>
            </tr></thead>
            <tbody>{selectedRun.results.map((item, idx) => {
              const usageText = item.meteredUsage
                ? `${item.meteredUsage.quantity} ${METER_UNITS[item.meteredUsage.unit] ?? item.meteredUsage.unit}`
                : item.usage.complete
                  ? `输入 ${integer(item.usage.inputTokens ?? 0)} / 输出 ${integer(item.usage.outputTokens ?? 0)}${item.usage.cachedInputTokens ? ` / 缓存 ${integer(item.usage.cachedInputTokens)}` : ''}`
                  : '用量未知';
              return <tr key={`${item.definitionId}-${item.protocol ?? 'default'}-${idx}`}>
                <td><div className="cell-main">{modelName(item.definitionId)}</div><div className="cell-sub mono">{item.upstreamModel}</div></td>
                <td>
                  <div>{item.protocol ? PROTOCOL_NAMES[item.protocol] ?? item.protocol : '默认'}</div>
                  {item.support && <div className="cell-sub">{SUPPORT_LABELS[item.support] ?? item.support}</div>}
                </td>
                <td>
                  <Pill tone={item.outcome === 'passed' ? 'ok' : 'bad'}>{item.outcome === 'passed' ? '通过' : '失败'}</Pill>
                  {item.httpStatus !== null && <div className="cell-sub mono">HTTP {item.httpStatus}</div>}
                </td>
                <td className="mono">{item.upstreamRequestId || '—'}</td>
                <td className="mono">{usageText}</td>
                {canCost && <td className="num mono">{item.cost.amount === null ? (item.cost.state === 'price_unknown' ? '价格未知' : '未知') : money(item.cost.amount)}</td>}
                <td>{item.message || item.errorCode || '—'}</td>
              </tr>;
            })}
            {!selectedRun.results.length && <tr><td className="empty" colSpan={canCost ? 7 : 6}>该批次尚无探测结果。</td></tr>}
            </tbody>
          </table></div>
        </section>}
      </div>
    </Modal>}
    {!serviceReview && dialog}
  </>;
}
