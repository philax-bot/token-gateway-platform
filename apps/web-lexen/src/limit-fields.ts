import type { UsageLimits } from '@ai-gateway/contracts';
import type { FieldSpec, FormValues } from './editor';

export function limitFields(
  prefix: string,
  label = '使用保护限制',
  options?: { allowInherit?: boolean; section?: string; show?: (values: FormValues) => boolean },
): FieldSpec[] {
  const modeKey = `${prefix}:mode`;
  const allowInherit = options?.allowInherit ?? true;
  const section = options?.section ?? '使用保护（按需调整）';
  const visible = options?.show;
  const modeOptions = [
    ...(allowInherit ? [{ value: 'inherit', label: '继承企业默认保护' }] : []),
    { value: 'none', label: '本级不额外限制' },
    { value: 'custom', label: '自定义本级上限' },
  ];
  return [
    {
      key: modeKey,
      label,
      type: 'select',
      section,
      full: true,
      show: visible,
      options: modeOptions,
      help: '本级不额外限制仍受其他适用主体、池、服务与共享资源的保护。',
    },
    ...(
      [
        ['rpm', '每分钟请求数（RPM）'],
        ['tpm', '每分钟预占 Token（TPM）'],
        ['concurrency', '并发请求数'],
        ['maxOutputTokens', '单次最大输出 Token'],
      ] as const
    ).map(([key, name]): FieldSpec => ({
      key: `${prefix}:${key}`,
      label: name,
      type: 'number',
      section,
      min: 1,
      step: '1',
      show: values => (!visible || visible(values)) && values[modeKey] === 'custom',
      help: '留空表示本级不增加该项上限；其他适用边界仍然生效。',
    })),
  ];
}

export function limitInitial(prefix: string, value?: UsageLimits, fallbackMode: UsageLimits['mode'] = 'inherit'): FormValues {
  const mode = value?.mode ?? fallbackMode;
  return {
    [`${prefix}:mode`]: mode,
    [`${prefix}:rpm`]: value?.rpm !== undefined ? String(value.rpm) : '',
    [`${prefix}:tpm`]: value?.tpm !== undefined ? String(value.tpm) : '',
    [`${prefix}:concurrency`]: value?.concurrency !== undefined ? String(value.concurrency) : '',
    [`${prefix}:maxOutputTokens`]: value?.maxOutputTokens !== undefined ? String(value.maxOutputTokens) : '',
  };
}

export function readLimits(prefix: string, values: FormValues): UsageLimits {
  const mode = String(values[`${prefix}:mode`] ?? 'inherit') as UsageLimits['mode'];
  if (mode !== 'custom') return { mode };
  const out: UsageLimits = { mode: 'custom' };
  for (const key of ['rpm', 'tpm', 'concurrency', 'maxOutputTokens'] as const) {
    const raw = values[`${prefix}:${key}`];
    if (raw !== undefined && raw !== '' && Number.isFinite(Number(raw)) && Number(raw) > 0) {
      out[key] = Math.floor(Number(raw));
    }
  }
  return out;
}

export function formatLimitsSummary(limits?: UsageLimits): string {
  if (!limits || limits.mode === 'inherit') return '继承企业默认';
  if (limits.mode === 'none') return '本级不额外限制';
  const parts = [
    limits.rpm !== undefined ? `RPM ${limits.rpm}` : '',
    limits.tpm !== undefined ? `TPM ${limits.tpm}` : '',
    limits.concurrency !== undefined ? `并发 ${limits.concurrency}` : '',
    limits.maxOutputTokens !== undefined ? `单次输出 ${limits.maxOutputTokens}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : '自定义（未填项不额外限制）';
}
