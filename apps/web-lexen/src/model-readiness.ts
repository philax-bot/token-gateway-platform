import {
  hasPermission, modelProviders, OFFICIAL_MODEL_PRESETS, officialModelPresetId,
  type Member, type ModelDefinition, type ModelPool, type Organization, type Plan, type PlatformSnapshot, type PurposeView,
} from '@ai-gateway/contracts';

/* ---------- 组织树与成员可用性 ---------- */
export function organizationTree(organizations: Organization[], id: string): Set<string> {
  const ids = new Set([id]);
  const pending = [id];
  while (pending.length) {
    const parentId = pending.pop()!;
    for (const org of organizations) {
      if (org.parentId === parentId && !ids.has(org.id)) {
        ids.add(org.id);
        pending.push(org.id);
      }
    }
  }
  return ids;
}

export function organizationPath(organizations: Organization[], id: string): string {
  const names: string[] = [];
  const visited = new Set<string>();
  let current = organizations.find(o => o.id === id);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    names.unshift(current.name);
    current = organizations.find(o => o.id === current!.parentId);
  }
  return names.join(' / ') || id;
}

export function organizationEnabled(organizations: Organization[], id: string): boolean {
  const visited = new Set<string>();
  let current = organizations.find(o => o.id === id);
  while (current && !visited.has(current.id)) {
    if (!current.active) return false;
    visited.add(current.id);
    if (!current.parentId) return true;
    current = organizations.find(o => o.id === current!.parentId);
  }
  return false;
}

export function memberEligible(data: PlatformSnapshot, member: PlatformSnapshot['members'][number]): boolean {
  if (!member.active) return false;
  if (member.validUntil && Date.parse(member.validUntil) <= Date.now()) return false;
  return organizationEnabled(data.organizations, member.organizationId);
}

/* ---------- 供应商-模型关联判断 ---------- */
export function modelLinkedToProvider(
  definition: ModelDefinition,
  providerId: string,
  existingDefinitionIds?: Set<string>,
): boolean {
  if (existingDefinitionIds?.has(definition.id)) return true;
  if (Array.isArray(definition.providerIds) && definition.providerIds.length > 0) {
    return definition.providerIds.includes(providerId);
  }
  if (definition.officialPresetId) {
    const preset = OFFICIAL_MODEL_PRESETS.find(item => officialModelPresetId(item) === definition.officialPresetId);
    if (preset) return preset.providerId === providerId;
  }
  return true;
}

/* ---------- 模型池来源就绪与开放门禁 ---------- */
export type ReadinessFix = 'pool' | 'service' | 'catalog' | 'provider' | 'pricing';
export interface EntryBlock { reason: string; fix: ReadinessFix }

export function entryBlock(data: PlatformSnapshot, entry: ModelPool['entries'][number]): EntryBlock | null {
  const definition = data.definitions.find(m => m.id === entry.definitionId);
  const service = data.services.find(s => s.id === entry.serviceId);
  const mapping = service?.mappings.find(m => m.definitionId === entry.definitionId);
  if (!definition) return { reason: '模型已不存在', fix: 'pool' };
  if (!definition.active) return { reason: '模型已停用', fix: 'catalog' };
  if (!service) return { reason: '来源服务已不存在', fix: 'pool' };
  if (!service.active) return { reason: '来源服务已停用', fix: 'service' };
  const provider = modelProviders(data.providers).find(p => p.id === (service.providerId ?? 'openai-compatible'));
  if (!provider) return { reason: '来源供应商已不存在', fix: 'service' };
  if (!provider.active) return { reason: '供应商已停用', fix: 'provider' };
  if (!provider.kinds.includes(definition.kind ?? 'chat')) return { reason: '供应商未配置该模型类型', fix: 'provider' };
  if (service.verification !== 'passed') return { reason: '来源连接尚未验证通过', fix: 'service' };
  if (!mapping) return { reason: '来源没有提供该模型', fix: 'service' };
  if (!mapping.meter && (['image', 'asr', 'tts', 'video'].includes(definition.kind ?? 'chat')
    || [mapping.inputPrice, mapping.outputPrice, mapping.cachedInputPrice].some(p => p === null))) {
    return { reason: '模型价格尚未确认完整', fix: 'pricing' };
  }
  if (!entry.open) return { reason: '尚未开放使用', fix: 'pool' };
  return null;
}

/** Same as entryBlock, ignoring `entry.open`, to check whether a source is ready to be opened. */
export function sourceReadyBlock(data: PlatformSnapshot, entry: { definitionId: string; serviceId: string }): EntryBlock | null {
  return entryBlock(data, { ...entry, open: true });
}

export function entryReadiness(data: PlatformSnapshot, entry: ModelPool['entries'][number]): string | null {
  return entryBlock(data, entry)?.reason ?? null;
}

export function poolOpenSummary(data: PlatformSnapshot, pool: ModelPool) {
  const open = pool.entries.filter(entry => entry.open);
  const ready = pool.entries.filter(entry => !entryBlock(data, entry));
  return {
    open: open.length,
    ready: ready.length,
    closed: pool.entries.length - open.length,
    blocked: open.filter(entry => entryBlock(data, entry)),
  };
}

export function readyPoolModelIds(data: PlatformSnapshot, poolId: string): string[] {
  const pool = data.pools.find(p => p.id === poolId);
  if (!pool) return [];
  return [...new Set(pool.entries.filter(entry => !entryBlock(data, entry)).map(entry => entry.definitionId))];
}

export function availablePlanModels(data: PlatformSnapshot, plan: Pick<Plan, 'range'>): string[] {
  const pool = data.pools.find(p => p.id === plan.range.poolId);
  if (!pool) return [];
  return [...new Set(pool.entries
    .filter(entry => !entryBlock(data, entry) && (plan.range.mode === 'follow' || plan.range.definitionIds.includes(entry.definitionId)))
    .map(entry => data.definitions.find(m => m.id === entry.definitionId)?.name ?? entry.definitionId))];
}

export interface ReadinessNode {
  modelId: string;
  model: string;
  serviceId: string;
  service: string;
  reason: string;
  fix: ReadinessFix;
}

export interface ReadinessTarget {
  kind: ReadinessFix | 'plan';
  label: string;
  page: 'pools' | 'models' | 'providers' | 'catalog' | 'plans';
  targetId?: string;
}

export interface PlanReadiness {
  blocked: boolean;
  summary: string | null;
  nodes: ReadinessNode[];
  fix: ReadinessTarget | null;
  pool?: ModelPool;
}

const modelName = (d: PlatformSnapshot, id: string) => d.definitions.find(m => m.id === id)?.name ?? id;
const serviceName = (d: PlatformSnapshot, id: string) => d.services.find(s => s.id === id)?.name ?? id;
const unique = (items: string[]) => [...new Set(items)];

function fixTarget(data: PlatformSnapshot, kind: ReadinessFix | 'plan', target: { poolId: string; nodes: ReadinessNode[] }): ReadinessTarget {
  const first = target.nodes[0];
  if (kind === 'plan') return { kind: 'plan', label: '调整方案范围', page: 'plans' };
  if (kind === 'pool') {
    return {
      kind: 'pool',
      label: first?.reason === '尚未开放使用' ? '前往模型池开放模型' : '调整模型池来源',
      page: 'pools',
      targetId: target.poolId,
    };
  }
  if (kind === 'service') return { kind: 'service', label: '修复来源服务', page: 'models', targetId: first?.serviceId };
  if (kind === 'provider') {
    const svc = data.services.find(s => s.id === first?.serviceId);
    return { kind: 'provider', label: '修复来源供应商', page: 'providers', targetId: svc?.providerId ?? 'openai-compatible' };
  }
  if (kind === 'pricing') return { kind: 'pricing', label: '补齐模型价格', page: 'models', targetId: first?.serviceId };
  return { kind: 'catalog', label: '修复模型登记', page: 'catalog', targetId: first?.modelId };
}

export function canRepairTarget(data: PlatformSnapshot, fix: ReadinessTarget | null): boolean {
  if (!fix) return false;
  if (fix.kind === 'plan') return hasPermission(data.actor as Member, 'administration.manage');
  return hasPermission(data.actor as Member, fix.kind === 'pricing' ? 'pricing.write' : 'models.write');
}

export function planReadinessDetail(data: PlatformSnapshot, plan: Pick<Plan, 'active' | 'range'>): PlanReadiness {
  const pool = data.pools.find(p => p.id === plan.range.poolId);
  const poolLabel = pool ? `模型池「${pool.name}」` : '引用的模型池';
  if (!plan.active) return { blocked: true, summary: '方案已停用，无法为人员开通。', nodes: [], fix: { kind: 'plan', label: '调整方案状态', page: 'plans' }, pool };
  if (!pool) return { blocked: true, summary: '方案引用的模型池已不存在，需要改选模型池。', nodes: [], fix: { kind: 'plan', label: '重新选择模型池', page: 'plans' } };
  if (!pool.entries.length) return { blocked: true, summary: `${poolLabel}还没有纳入任何模型服务，方案无法开通。`, nodes: [], fix: { kind: 'pool', label: '纳入模型服务', page: 'pools', targetId: pool.id }, pool };
  const inRange = pool.entries.filter(e => plan.range.mode === 'follow' || plan.range.definitionIds.includes(e.definitionId));
  if (!inRange.length) {
    return {
      blocked: true,
      summary: plan.range.definitionIds.length ? `方案指定的模型已不在${poolLabel}中，需要调整范围。` : `方案还没有指定${poolLabel}中的模型。`,
      nodes: [],
      fix: { kind: 'plan', label: '调整方案范围', page: 'plans' },
      pool,
    };
  }
  const nodes: ReadinessNode[] = inRange.flatMap(entry => {
    const block = entryBlock(data, entry);
    return block ? [{
      modelId: entry.definitionId,
      model: modelName(data, entry.definitionId),
      serviceId: entry.serviceId,
      service: serviceName(data, entry.serviceId),
      reason: block.reason,
      fix: block.fix,
    }] : [];
  });
  if (!nodes.length) return { blocked: false, summary: null, nodes: [], fix: null, pool };
  const openCount = inRange.length - nodes.length;
  const reasons = unique(nodes.map(node => node.reason));
  const summary = openCount
    ? `${poolLabel}有 ${nodes.length} 个来源不可用（${reasons.join('、')}），其余 ${openCount} 个仍可开通。`
    : nodes.length === 1
      ? `${poolLabel}中，模型「${nodes[0].model}」的来源「${nodes[0].service}」：${nodes[0].reason}。`
      : `${poolLabel}的 ${nodes.length} 个来源均不可用于开通（${reasons.join('、')}）。`;
  if (openCount) return { blocked: false, summary, nodes, fix: null, pool };
  const ranking: ReadinessFix[] = ['pool', 'service', 'pricing', 'provider', 'catalog'];
  const dominant = ranking.reduce((best, kind) =>
    nodes.filter(n => n.fix === kind).length > nodes.filter(n => n.fix === best).length ? kind : best,
  ranking[0]);
  return {
    blocked: true,
    summary,
    nodes,
    fix: fixTarget(data, dominant, { poolId: pool.id, nodes: [...nodes].sort((a, b) => Number(b.fix === dominant) - Number(a.fix === dominant)) }),
    pool,
  };
}

export function rangeProblem(data: PlatformSnapshot, poolId: string, mode: string, definitionIds: string[]): string | null {
  const pool = data.pools.find(p => p.id === poolId);
  if (!pool) return '请选择模型池。';
  if (!pool.entries.length) return `模型池「${pool.name}」还没有纳入任何模型服务。先在模型池纳入并开放模型。`;
  const inRange = mode === 'specific' ? pool.entries.filter(entry => definitionIds.includes(entry.definitionId)) : pool.entries;
  if (mode === 'specific' && (!definitionIds.length || definitionIds.some(id => !inRange.some(entry => entry.definitionId === id)))) {
    return `请从模型池「${pool.name}」选择指定模型。`;
  }
  if (inRange.some(entry => !entryBlock(data, entry))) return null;
  const detail = inRange.map(entry => `${modelName(data, entry.definitionId)} / ${serviceName(data, entry.serviceId)}（${entryBlock(data, entry)!.reason}）`).join('、');
  return `模型池「${pool.name}」没有可开通的模型：${detail}。请处理对应配置，或改选模型池和范围。`;
}

/* ---------- 个人/项目额度批次与来源归属 ---------- */
export type QuotaBatch = PlatformSnapshot['quotaBatches'][number];

export function purposeBatches(data: PlatformSnapshot, purpose: PurposeView): QuotaBatch[] {
  return data.quotaBatches.filter(b => b.sourceId === data.actor.id && b.purpose === purpose.purpose && b.projectId === purpose.projectId);
}

export function liveBatch(batch: QuotaBatch): boolean {
  return !batch.closedAt && Date.parse(batch.expiresAt) > Date.now();
}

export function batchAppliesToMember(data: PlatformSnapshot, batch: QuotaBatch): boolean {
  if (!liveBatch(batch)) return false;
  if (!batch.entitlementId) return true;
  const entitlement = data.entitlements.find(e => e.id === batch.entitlementId);
  return !!entitlement && entitlement.memberId === data.actor.id && entitlement.status === 'active' && Date.parse(entitlement.expiresAt) > Date.now();
}

export function batchSourceName(data: PlatformSnapshot, batch: QuotaBatch): string {
  const entitlement = data.entitlements.find(e => e.id === batch.entitlementId);
  if (entitlement) return entitlement.planSnapshot.name;
  if (batch.sourceBatchId) {
    const project = data.projects.find(p => p.id === batch.projectId);
    return project ? `${project.name} · 额度分配` : '项目额度分配';
  }
  return '来源批次';
}

export function fundingSources(data: PlatformSnapshot, purpose: PurposeView, modelId: string) {
  return purposeBatches(data, purpose)
    .filter(b => batchAppliesToMember(data, b) && b.availableAmount > 0 && b.modelIds.includes(modelId))
    .map(batch => ({ batch, name: batchSourceName(data, batch) }));
}

export function fundingSourceSummary(sources: { name: string }[]): string {
  const counts = new Map<string, number>();
  for (const source of sources) counts.set(source.name, (counts.get(source.name) ?? 0) + 1);
  return [...counts].map(([name, count]) => count > 1 ? `${name}（${count} 个批次）` : name).join('、');
}
