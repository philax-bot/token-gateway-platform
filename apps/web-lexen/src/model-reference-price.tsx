import {
  REFERENCE_PRICE_UNITS, type ModelProvider, type ModelReferencePrice,
} from '@ai-gateway/contracts';
import type { FieldSpec, FormValues } from './editor';
import { referencePriceInYuan } from './provider-onboarding';

const TOKEN_FIELDS = [
  ['inputPrice', '输入'],
  ['outputPrice', '输出'],
  ['cachedInputPrice', '缓存命中输入'],
] as const;

const refKey = (providerId: string, key: string) => `reference:${providerId}:${key}`;

const hasProviderSelected = (values: FormValues, providerId: string) =>
  Array.isArray(values.providerIds) && values.providerIds.includes(providerId);

export function referencePriceFields(
  providers: ModelProvider[],
  quotes: readonly ModelReferencePrice[],
  upstreamModel: string,
  yuanPerDollar?: number | null,
  keepUnconverted = false,
) {
  const initial: FormValues = {};
  const fields: FieldSpec[] = [];

  for (const provider of providers) {
    const key = (name: string) => refKey(provider.id, name);
    const section = `官方参考价 · ${provider.name}`;
    const original = quotes.find(item => item.providerId === provider.id);
    const quote = original ? referencePriceInYuan(original, yuanPerDollar) : undefined;
    const linked = (values: FormValues) => !!original || hasProviderSelected(values, provider.id);
    const enabled = (values: FormValues) => linked(values) && values[key('enabled')] === 'yes';
    const isTokens = (values: FormValues) => enabled(values) && values[key('unit')] === 'tokens';
    const isMetered = (values: FormValues) => enabled(values) && values[key('unit')] !== 'tokens';

    fields.push(
      {
        key: key('enabled'),
        label: '维护官方参考价（人民币）',
        section,
        help: original && !quote ? '尚未配置结算汇率，无法自动换算已有美元参考价，可直接填写人民币参考价。' : undefined,
        type: 'select',
        show: linked,
        options: [{ value: 'no', label: '暂不维护' }, { value: 'yes', label: '记录参考价' }],
      },
      { key: key('upstreamModel'), label: '参考价对应上游模型 ID', section, show: enabled, required: true },
      {
        key: key('unit'),
        label: '参考价计价单位',
        section,
        type: 'select',
        show: enabled,
        required: true,
        options: Object.entries(REFERENCE_PRICE_UNITS).map(([value, label]) => ({ value, label })),
      },
      ...TOKEN_FIELDS.map(([name, label]): FieldSpec => ({
        key: key(name),
        label: `${label}参考价（元）`,
        section,
        type: 'number',
        step: 'any',
        min: 0,
        show: isTokens,
        required: name !== 'cachedInputPrice',
      })),
      { key: key('price'), label: '单位参考价（元）', section, type: 'number', step: 'any', min: 0, show: isMetered, required: true },
      { key: key('sourceUrl'), label: '官方价格来源', section, show: enabled, required: true, help: '填写官方 HTTPS 定价页面链接。' },
      { key: key('checkedOn'), label: '参考价核对日期', section, type: 'date', show: enabled, required: true },
      { key: key('conditions'), label: '参考价适用条件', section, type: 'textarea', show: enabled, help: '如峰谷时段、上下文阶梯、地区或缓存写入另行计费；单一价可留空。' },
    );

    Object.assign(initial, {
      [key('enabled')]: quote ? 'yes' : 'no',
      [key('upstreamModel')]: quote?.upstreamModel ?? upstreamModel,
      [key('unit')]: quote?.unit ?? 'tokens',
      [key('sourceUrl')]: quote?.sourceUrl ?? '',
      [key('checkedOn')]: quote?.checkedOn ?? '',
      [key('conditions')]: quote?.conditions ?? '',
      [key('inputPrice')]: quote?.unit === 'tokens' ? String(quote.inputPrice) : '',
      [key('outputPrice')]: quote?.unit === 'tokens' ? String(quote.outputPrice) : '',
      [key('cachedInputPrice')]: quote?.unit === 'tokens' ? String(quote.cachedInputPrice ?? '') : '',
      [key('price')]: quote && quote.unit !== 'tokens' ? String(quote.price) : '',
    });
  }

  const read = (values: FormValues): Record<string, unknown>[] =>
    providers.flatMap<Record<string, unknown>>(provider => {
      const key = (name: string) => refKey(provider.id, name);
      const enabled = values[key('enabled')] === 'yes'
        && (hasProviderSelected(values, provider.id) || quotes.some(q => q.providerId === provider.id));
      if (!enabled) {
        const original = quotes.find(q => q.providerId === provider.id);
        return keepUnconverted && original && !referencePriceInYuan(original, yuanPerDollar) ? [original as unknown as Record<string, unknown>] : [];
      }
      const unit = String(values[key('unit')] ?? 'tokens');
      const base = {
        providerId: provider.id,
        upstreamModel: String(values[key('upstreamModel')] ?? '').trim(),
        currency: 'CNY',
        unit,
        sourceUrl: String(values[key('sourceUrl')] ?? '').trim(),
        checkedOn: String(values[key('checkedOn')] ?? '').trim(),
        conditions: String(values[key('conditions')] ?? '').trim(),
      };
      if (unit === 'tokens') {
        const num = (name: string) => {
          const raw = String(values[key(name)] ?? '').trim();
          return raw === '' ? null : Number(raw);
        };
        return [{ ...base, inputPrice: num('inputPrice'), outputPrice: num('outputPrice'), cachedInputPrice: num('cachedInputPrice') }];
      }
      const rawPrice = String(values[key('price')] ?? '').trim();
      return [{ ...base, price: rawPrice === '' ? null : Number(rawPrice) }];
    });

  return { fields, initial, read };
}

export function ReferencePriceCard({ quote, providerName }: { quote: ModelReferencePrice; providerName?: string }) {
  return <div className="ref-price-row">
    <div className="cell-main">
      {providerName ? `${providerName} · ` : ''}
      <span className="mono">{quote.upstreamModel}</span>
      {' '}· {quote.currency} / {REFERENCE_PRICE_UNITS[quote.unit]}
    </div>
    <div className="cell-sub mono">
      {quote.unit === 'tokens'
        ? TOKEN_FIELDS.map(([key, label]) => `${label} ${quote[key] ?? '未维护'}`).join(' · ')
        : `单价 ${quote.price}`}
    </div>
    {quote.conditions && <div className="cell-sub">{quote.conditions}</div>}
    <div className="cell-sub">
      {quote.checkedOn} 核对 ·{' '}
      <a href={quote.sourceUrl} target="_blank" rel="noreferrer">官方价格来源</a>
    </div>
  </div>;
}
