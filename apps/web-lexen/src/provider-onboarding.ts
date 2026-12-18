import {
  BUILTIN_PROVIDERS, OFFICIAL_MODEL_PRESETS, OFFICIAL_MODEL_REFERENCE_PRICES, officialModelPresetId,
  modelProviders, type ModelDefinition, type ModelProvider, type ModelReferencePrice, type ModelService,
  type OfficialModelPreset, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { modelLinkedToProvider } from './model-readiness';

export const COMPATIBLE_PROVIDER_ID = 'openai-compatible';
const BUILTIN_IDS = new Set(BUILTIN_PROVIDERS.map(item => item.id));

export interface ServiceOnboardingRequest {
  providerId?: string;
  definitionId?: string;
  token: string;
}

export function isBuiltinProvider(id: string): boolean {
  return BUILTIN_IDS.has(id);
}

export function providerHost(baseUrl?: string | null): string {
  const raw = (baseUrl ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const path = parsed.pathname.replace(/\/+$/, '');
    return path && path !== '/' ? `${parsed.host}${path}` : parsed.host;
  } catch {
    return raw.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  }
}

export function providerMonogram(provider: Pick<ModelProvider, 'id' | 'name'>): string {
  if (provider.id === COMPATIBLE_PROVIDER_ID) return '自';
  const ascii = provider.name.match(/[A-Za-z0-9]+/)?.[0];
  if (ascii) return ascii.slice(0, 2).toUpperCase();
  return provider.name.trim().slice(0, 1) || '供';
}

export function eligibleModelsForProvider(data: PlatformSnapshot, providerId: string, existing?: ModelService): ModelDefinition[] {
  const supplier = modelProviders(data.providers).find(item => item.id === providerId);
  const keepExisting = (existing?.providerId ?? COMPATIBLE_PROVIDER_ID) === providerId;
  return data.definitions.filter(definition =>
    (keepExisting && existing?.mappings.some(mapping => mapping.definitionId === definition.id))
    || (definition.active
      && !!supplier?.kinds.includes(definition.kind ?? 'chat')
      && modelLinkedToProvider(definition, providerId)),
  );
}

export function defaultUpstreamModel(definition: ModelDefinition, providerId: string): string {
  const preset = OFFICIAL_MODEL_PRESETS.find(item =>
    item.providerId === providerId
    && officialModelPresetId(item) === definition.officialPresetId
    && item.kind === (definition.kind ?? 'chat'),
  );
  return preset?.upstreamModel ?? definition.modelId;
}

export function presetForDefinition(preset: OfficialModelPreset, data: PlatformSnapshot): ModelDefinition | undefined {
  return data.definitions.find(definition => definition.officialPresetId === officialModelPresetId(preset))
    ?? data.definitions.find(definition =>
      definition.modelId === preset.upstreamModel
      && (definition.kind ?? 'chat') === preset.kind,
    );
}

export function referencePriceInYuan(quote: ModelReferencePrice, yuanPerDollar?: number | null): ModelReferencePrice | undefined {
  if (quote.currency === 'CNY') return quote;
  const legacyDeepSeek = quote.providerId === 'deepseek' && quote.unit === 'tokens'
    && quote.sourceUrl === 'https://api-docs.deepseek.com/quick_start/pricing/' && (
      (quote.upstreamModel === 'deepseek-flash' && quote.inputPrice === 0.3 && quote.outputPrice === 1.2 && quote.cachedInputPrice === 0.006)
      || (quote.upstreamModel === 'deepseek-v4-pro' && quote.inputPrice === 1.32 && quote.outputPrice === 3.96 && quote.cachedInputPrice === 0.044)
    );
  if (legacyDeepSeek) {
    return OFFICIAL_MODEL_REFERENCE_PRICES.find(item =>
      item.providerId === quote.providerId && item.upstreamModel === quote.upstreamModel && item.currency === 'CNY',
    );
  }
  if (!yuanPerDollar || !Number.isFinite(yuanPerDollar) || yuanPerDollar <= 0) return undefined;
  const convert = (amount: number) => Math.round(amount * yuanPerDollar * 1e6) / 1e6;
  return quote.unit === 'tokens'
    ? {
      ...quote,
      currency: 'CNY',
      inputPrice: convert(quote.inputPrice),
      outputPrice: convert(quote.outputPrice),
      cachedInputPrice: quote.cachedInputPrice === null ? null : convert(quote.cachedInputPrice),
    }
    : { ...quote, currency: 'CNY', price: convert(quote.price) };
}

export function referenceQuoteForMapping(
  definition: ModelDefinition,
  providerId: string,
  upstreamModel: string,
  yuanPerDollar?: number | null,
): ModelReferencePrice | undefined {
  const upstream = upstreamModel.trim();
  const saved = definition.referencePrices?.find(item => item.providerId === providerId && item.upstreamModel === upstream)
    ?? OFFICIAL_MODEL_REFERENCE_PRICES.find(item => item.providerId === providerId && item.upstreamModel === upstream);
  return saved ? referencePriceInYuan(saved, yuanPerDollar) : undefined;
}
