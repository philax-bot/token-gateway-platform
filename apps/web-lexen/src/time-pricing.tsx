import { useId, useRef } from 'react';
import {
  DEEPSEEK_TIME_PRICING, PRICING_WEEKDAYS, PRICING_WEEKDAY_LABELS,
  type PricingCalendarOption, type PricingWeekday, type PricingWindow,
  type ServiceModel, type ServicePriceTarget, type TimePricing,
} from '@ai-gateway/contracts';
import type { FormValues } from './editor';
import { DateField } from './date-field';
import { MultiSelect } from './multi-select';
import { Select } from './select';
import { Field, Pill } from './ui';

export const TIME_PRICING_TARGETS: readonly ServicePriceTarget[] = ['cost', 'baseline'];
export const TIME_PRICING_LABELS: Record<ServicePriceTarget, string> = {
  cost: '上游成本分时计价',
  baseline: '对用户分时计价',
};

const PRICE_KEYS: Record<ServicePriceTarget, readonly [string, string, string]> = {
  cost: ['costInput', 'costOutput', 'costCached'],
  baseline: ['input', 'output', 'cached'],
};

const TEMPLATE_HOURS: Record<string, string[]> = {
  all: ['00:00-24:00'],
  day: ['09:00-18:00'],
  split: ['09:00-12:00', '14:00-18:00'],
  evening: ['18:00-22:00'],
};

export const tpKey = (id: string, target: ServicePriceTarget, field: string) => `timePricing:${id}:${target}:${field}`;
const asList = (value: FormValues[string]) => Array.isArray(value) ? value : [];

export function pricingWindowLabel(window: PricingWindow): string {
  return `${window.band === 'peak' ? '高峰' : '低谷'} · ${window.timeZone}${window.calendarMissing ? ' · 当年日历未发布' : ''}`;
}

export function usesOffPeakBase(values: FormValues, id: string, target: ServicePriceTarget): boolean {
  return values[tpKey(id, target, 'mode')] === 'timed' && values[tpKey(id, target, 'basis')] === 'off_peak';
}

export function isTimedEnabled(values: FormValues, id: string, target?: ServicePriceTarget): boolean {
  if (target) return values[tpKey(id, target, 'mode')] === 'timed';
  return values[tpKey(id, 'cost', 'mode')] === 'timed' || values[tpKey(id, 'baseline', 'mode')] === 'timed';
}

function ruleValues(id: string, target: ServicePriceTarget, rule: TimePricing): FormValues {
  return {
    [tpKey(id, target, 'basis')]: rule.basis ?? 'legacy',
    [tpKey(id, target, 'timeZone')]: rule.timeZone,
    [tpKey(id, target, 'dayMode')]: rule.dayMode ?? 'weekly',
    [tpKey(id, target, 'calendarUse')]: rule.calendarId ? 'yes' : 'no',
    [tpKey(id, target, 'calendarId')]: rule.calendarId ?? '',
    [tpKey(id, target, 'missingCalendar')]: rule.missingCalendar ?? 'off_peak',
    [tpKey(id, target, 'weekdays')]: rule.weekdays,
    [tpKey(id, target, 'hours')]: rule.peakHours.map(({ start, end }) => `${start}-${end}`),
    [tpKey(id, target, 'peak')]: String(rule.peakMultiplier),
    [tpKey(id, target, 'offPeak')]: String(rule.offPeakMultiplier),
    [tpKey(id, target, 'dates')]: rule.offPeakDates,
  };
}

export function timePricingInitial(id: string, pricing?: ServiceModel['timePricing']): FormValues {
  const defaults: TimePricing = {
    ...DEEPSEEK_TIME_PRICING,
    basis: 'off_peak',
    peakHours: [{ start: '09:00', end: '18:00' }],
    offPeakMultiplier: 1,
  };
  return Object.assign(
    {},
    ...TIME_PRICING_TARGETS.map(target => ({
      ...ruleValues(id, target, pricing?.[target] ?? defaults),
      [tpKey(id, target, 'peak')]: pricing?.[target]?.peakMultiplier.toString() ?? '',
      [tpKey(id, target, 'mode')]: pricing?.[target] ? 'timed' : 'fixed',
    })),
  );
}

function validMultiplier(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 100 && Math.abs(n * 1e6 - Math.round(n * 1e6)) <= 0.001;
}

export function timePricingProblem(values: FormValues, id: string): string {
  if (String(values[`unit:${id}`] ?? 'tokens') !== 'tokens') return '';
  for (const target of TIME_PRICING_TARGETS) {
    const get = (field: string) => values[tpKey(id, target, field)];
    if (get('mode') !== 'timed') continue;
    const label = TIME_PRICING_LABELS[target];
    const dayMode = String(get('dayMode') ?? 'weekly');
    const useCalendar = dayMode === 'workdays' || get('calendarUse') === 'yes';
    if (dayMode === 'weekly' && asList(get('weekdays')).length === 0) return `请选择${label}的高峰星期。`;
    if (useCalendar && !String(get('calendarId') ?? '').trim()) return `请选择${label}使用的计费日历。`;
    if (!String(get('timeZone') ?? '').trim()) return `请填写${label}的计价时区。`;
    const hours = asList(get('hours'));
    if (!hours.length || hours.some(range => !/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(range))) {
      return `请完整填写${label}的每段高峰开始与结束时间。`;
    }
    if (!validMultiplier(get('peak'))) return `请填写${label}有效的高峰倍率（0–100，最多六位小数）。`;
    if (!usesOffPeakBase(values, id, target) && !validMultiplier(get('offPeak'))) {
      return `请填写${label}有效的低谷倍率（0–100，最多六位小数）。`;
    }
  }
  return '';
}

export function readTimePricing(values: FormValues, id: string): Record<ServicePriceTarget, TimePricing | null> {
  const read = (target: ServicePriceTarget): TimePricing | null => {
    const get = (field: string) => values[tpKey(id, target, field)];
    if (String(values[`unit:${id}`] ?? 'tokens') !== 'tokens' || get('mode') !== 'timed') return null;
    const label = TIME_PRICING_LABELS[target];
    const dayMode = get('dayMode') as TimePricing['dayMode'];
    const offPeakBase = usesOffPeakBase(values, id, target);
    const useCalendar = dayMode === 'workdays' || get('calendarUse') === 'yes';
    const peak = get('peak');
    const hours = asList(get('hours'));
    if (typeof peak !== 'string' || !peak.trim()) throw new Error(`请填写${label}的高峰倍率。`);
    if (!hours.length) throw new Error(`请填写${label}的高峰时间段。`);
    if (useCalendar && !String(get('calendarId') ?? '').trim()) throw new Error(`请选择${label}使用的计费日历。`);
    return {
      ...(offPeakBase ? { basis: 'off_peak' as const } : {}),
      dayMode,
      ...(useCalendar ? {
        calendarId: String(get('calendarId')),
        missingCalendar: get('missingCalendar') as TimePricing['missingCalendar'],
      } : {}),
      timeZone: String(get('timeZone') ?? '').trim(),
      weekdays: asList(get('weekdays')) as PricingWeekday[],
      peakHours: hours.map(window => {
        const [start, end] = window.split('-');
        if (!start || !end) throw new Error(`请填写${label}每个时段的开始和结束时间。`);
        return { start, end };
      }),
      peakMultiplier: Number(peak),
      offPeakMultiplier: offPeakBase ? 1 : Number(get('offPeak')),
      offPeakDates: asList(get('dates')),
    };
  };
  return { baseline: read('baseline'), cost: read('cost') };
}

function TimeRangesEditor({ idPrefix, label, value, onChange, maxItems = 12, help }: {
  idPrefix: string; label: string; value: string[]; onChange: (value: string[]) => void; maxItems?: number; help?: string;
}) {
  const groupRef = useRef<HTMLFieldSetElement>(null);
  const ranges = value.length ? value : ['-'];
  const atLimit = ranges.length >= maxItems;

  function updateRange(index: number, side: 'start' | 'end', time: string) {
    const [start, end] = ranges[index].split('-');
    const next = side === 'start'
      ? `${time}-${end ?? ''}`
      : `${start ?? ''}-${time === '00:00' ? '24:00' : time}`;
    onChange(ranges.map((item, i) => i === index ? next : item));
  }

  function focusStart(index: number) {
    requestAnimationFrame(() => groupRef.current?.querySelectorAll<HTMLInputElement>('input[type="time"]')[index * 2]?.focus());
  }

  return <fieldset ref={groupRef} className="tp-ranges">
    <legend className="label">{label}<span className="req">*</span></legend>
    <div className="tp-range-list">
      {ranges.map((range, index) => {
        const [start, end] = range.split('-');
        return <div className="tp-range-row" key={index}>
          <label className="tp-time-cell" htmlFor={`${idPrefix}-${index}-s`}>
            <span className="cell-sub">开始{ranges.length > 1 ? `（第 ${index + 1} 段）` : ''}</span>
            <input id={`${idPrefix}-${index}-s`} className="input" type="time" required value={start ?? ''}
              onChange={e => updateRange(index, 'start', e.target.value)} />
          </label>
          <span className="tp-range-sep" aria-hidden="true">至</span>
          <label className="tp-time-cell" htmlFor={`${idPrefix}-${index}-e`}>
            <span className="cell-sub">结束</span>
            <input id={`${idPrefix}-${index}-e`} className="input" type="time" required value={end === '24:00' ? '00:00' : (end ?? '')}
              onChange={e => updateRange(index, 'end', e.target.value)} />
          </label>
          {ranges.length > 1 && <button type="button" className="link-btn" aria-label={`移除第 ${index + 1} 段`}
            onClick={() => { onChange(ranges.filter((_, i) => i !== index)); focusStart(Math.min(index, ranges.length - 2)); }}>
            移除
          </button>}
        </div>;
      })}
    </div>
    <div className="row" style={{ gap: 10 }}>
      <button type="button" className="btn btn-sm" disabled={atLimit} onClick={() => {
        onChange([...ranges, '-']);
        focusStart(ranges.length);
      }}>+ 添加时段</button>
      {atLimit && <span className="cell-sub" role="status">最多可添加 {maxItems} 个时段。</span>}
    </div>
    {help && <span className="help">{help}</span>}
  </fieldset>;
}

export function TimePricingEditor({ id, modelName, values, calendars, patch }: {
  id: string;
  modelName: string;
  values: FormValues;
  calendars: readonly PricingCalendarOption[];
  patch: (updates: FormValues) => void;
}) {
  const uid = useId();
  const problem = timePricingProblem(values, id);

  return <div className="tp-panel stack">
    <div className="tp-panel-head">
      <b>{modelName} · 峰谷分时计价</b>
      <span className="cell-sub">开启「峰谷计费」且采用低谷基准价时，上方表格填写的是低谷单价，高峰单价自动按倍率计算。</span>
    </div>
    {problem && <div className="notice is-danger" role="alert">{problem}</div>}
    <div className="tp-grid">
      {TIME_PRICING_TARGETS.map(target => {
        const get = (field: string) => values[tpKey(id, target, field)];
        const set = (field: string, value: FormValues[string]) => patch({ [tpKey(id, target, field)]: value });
        const enabled = get('mode') === 'timed';
        const offPeakBase = usesOffPeakBase(values, id, target);
        const dayMode = String(get('dayMode') ?? 'weekly');
        const useCalendar = enabled && (dayMode === 'workdays' || get('calendarUse') === 'yes');
        const dates = asList(get('dates'));
        const peakInput = get('peak');
        const peakNum = typeof peakInput === 'string' && peakInput.trim() ? Number(peakInput) : NaN;
        const amountKeys = PRICE_KEYS[target].map(field => `${field}:${id}`);
        const quote = amountKeys.map(field => {
          const amount = values[field];
          return typeof amount === 'string' && amount.trim() && Number.isFinite(peakNum)
            ? (Number(amount) * peakNum).toLocaleString('zh-CN', { maximumFractionDigits: 12 })
            : '待填写';
        });
        const prefix = `${uid}-${target}`;

        return <section key={target} className="tp-card">
          <div className="tp-card-head">
            <div className="row" style={{ gap: 8 }}>
              <h4>{TIME_PRICING_LABELS[target]}</h4>
              <Pill tone={enabled ? 'info' : 'neutral'}>{enabled ? '峰谷计费' : '固定计费'}</Pill>
            </div>
            <Select id={`${prefix}-mode`} ariaLabel={TIME_PRICING_LABELS[target] + '方式'} compact searchable={false}
              menuMinWidth={120} value={String(get('mode') ?? 'fixed')}
              options={[
                { value: 'fixed', label: '固定计费' },
                { value: 'timed', label: '峰谷计费' },
              ]}
              onChange={value => set('mode', value)} />
          </div>

          {!enabled ? (
            <p className="secondary" style={{ margin: 0 }}>当前按上方表格单价全天固定计价。切换为「峰谷计费」后可配置高峰时段与倍率。</p>
          ) : (
            <div className="stack" style={{ gap: 12 }}>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn btn-sm" onClick={() => patch({
                  ...ruleValues(id, target, {
                    ...DEEPSEEK_TIME_PRICING,
                    basis: 'off_peak',
                    peakMultiplier: 2,
                    offPeakMultiplier: 1,
                    offPeakDates: dates,
                  }),
                  [tpKey(id, target, 'calendarUse')]: 'yes',
                  [tpKey(id, target, 'calendarId')]: String(get('calendarId') ?? calendars[0]?.id ?? ''),
                  ...(!offPeakBase ? Object.fromEntries(amountKeys.map(field => [field, ''])) : {}),
                })}>套用 DeepSeek 峰谷模板</button>
                {!offPeakBase && <button type="button" className="btn btn-sm" onClick={() => patch({
                  [tpKey(id, target, 'basis')]: 'off_peak',
                  [tpKey(id, target, 'peak')]: '',
                  ...Object.fromEntries(amountKeys.map(field => [field, ''])),
                })}>改用低谷基准价</button>}
              </div>

              <div className="form-grid">
                <Field label="高峰适用日期" required htmlFor={`${prefix}-dayMode`}>
                  <Select id={`${prefix}-dayMode`} searchable={false} value={dayMode}
                    options={[
                      { value: 'weekly', label: '每周固定几天' },
                      { value: 'workdays', label: '法定工作日（含补班）' },
                      { value: 'daily', label: '每天' },
                    ]}
                    onChange={value => set('dayMode', value)} />
                </Field>

                <Field label="计价时区" required htmlFor={`${prefix}-tz`} help="IANA 时区，例如 Asia/Shanghai。">
                  <input id={`${prefix}-tz`} className="input" value={String(get('timeZone') ?? '')}
                    onChange={e => set('timeZone', e.target.value)} />
                </Field>

                {dayMode === 'weekly' && <div className="tp-full">
                  <Field label="高峰星期" required htmlFor={`${prefix}-weekdays`}>
                    <MultiSelect id={`${prefix}-weekdays`}
                      options={PRICING_WEEKDAYS.map(day => ({ value: day, label: PRICING_WEEKDAY_LABELS[day] }))}
                      value={asList(get('weekdays'))}
                      onChange={next => set('weekdays', next)} />
                  </Field>
                </div>}

                {dayMode !== 'workdays' && <Field label="排除日历放假日" required htmlFor={`${prefix}-calUse`}>
                  <Select id={`${prefix}-calUse`} searchable={false} value={String(get('calendarUse') ?? 'no')}
                    options={[{ value: 'no', label: '不排除' }, { value: 'yes', label: '排除' }]}
                    onChange={value => set('calendarUse', value)} />
                </Field>}

                {useCalendar && <>
                  <Field label="计费日历" required htmlFor={`${prefix}-calId`}
                    help={calendars.length ? '使用日历中的已发布年份。' : '请在「企业设置 → 计费日历」创建并发布日历。'}>
                    <Select id={`${prefix}-calId`} value={String(get('calendarId') ?? '')}
                      placeholder={calendars.length ? '选择计费日历' : '暂无可用计费日历'}
                      options={calendars.map(item => ({ value: item.id, label: item.name }))}
                      onChange={value => set('calendarId', value)} />
                  </Field>
                  <Field label="所需年份未发布时" required htmlFor={`${prefix}-missing`}>
                    <Select id={`${prefix}-missing`} searchable={false} value={String(get('missingCalendar') ?? 'off_peak')}
                      options={[
                        { value: 'off_peak', label: '按低谷价' },
                        { value: 'weekly', label: '按常规日期规则' },
                        { value: 'unavailable', label: target === 'baseline' ? '该来源暂停接单' : '标记上游成本为待核对' },
                      ]}
                      onChange={value => set('missingCalendar', value)} />
                  </Field>
                </>}

                <Field label="填入常用高峰时段" htmlFor={`${prefix}-preset`}>
                  <Select id={`${prefix}-preset`} searchable={false} value="" placeholder="选择模板快速填入"
                    options={[
                      { value: 'all', label: '全天 00:00–24:00' },
                      { value: 'day', label: '日间 09:00–18:00' },
                      { value: 'split', label: '上午和下午两个时段（09–12 / 14–18）' },
                      { value: 'evening', label: '晚间 18:00–22:00' },
                    ]}
                    onChange={value => {
                      if (Object.hasOwn(TEMPLATE_HOURS, value)) set('hours', TEMPLATE_HOURS[value]);
                    }} />
                </Field>

                <Field label="高峰倍率" required htmlFor={`${prefix}-peak`}
                  help={offPeakBase ? '高峰单价 = 低谷基准价 × 此倍率。' : undefined}>
                  <input id={`${prefix}-peak`} className="input" type="number" min={0} max={100} step="0.000001"
                    value={String(get('peak') ?? '')} placeholder="例如 2"
                    onChange={e => set('peak', e.target.value)} />
                </Field>

                {!offPeakBase && <Field label="低谷倍率" required htmlFor={`${prefix}-offPeak`} help="沿用历史分时价格口径。">
                  <input id={`${prefix}-offPeak`} className="input" type="number" min={0} max={100} step="0.000001"
                    value={String(get('offPeak') ?? '')}
                    onChange={e => set('offPeak', e.target.value)} />
                </Field>}
              </div>

              <TimeRangesEditor idPrefix={`${prefix}-hr`} label="高峰时间段"
                value={asList(get('hours'))}
                onChange={next => set('hours', next)}
                help="结束时间选 00:00 表示当天结束（24:00）。跨午夜请拆成两段。" />

              {offPeakBase && <div className="notice" aria-live="polite">
                高峰单价（输入 / 输出 / 缓存输入）：<b className="mono">{quote.join(' / ')}</b> 元 / 百万 Token
                {target === 'baseline' ? '（应用模型计费倍率前）' : ''}
              </div>}

              <details className="disclosure">
                <summary>特殊日期{dates.length ? `（已设 ${dates.length} 天）` : ''}</summary>
                <div className="form-grid" style={{ marginTop: 10 }}>
                  <Field label="添加全天低谷日期" htmlFor={`${prefix}-add-date`} help="用于日历之外的临时例外。">
                    <DateField id={`${prefix}-add-date`} value="" compact
                      onChange={d => { if (d) set('dates', [...new Set([...dates, d])].sort()); }} />
                  </Field>
                  {dates.length > 0 && <Field label="已设全天低谷日期" htmlFor={`${prefix}-dates`} help="取消选择可移除日期。">
                    <MultiSelect id={`${prefix}-dates`}
                      options={dates.map(d => ({ value: d, label: d }))}
                      value={dates}
                      onChange={selected => set('dates', selected)} />
                  </Field>}
                </div>
              </details>
            </div>
          )}
        </section>;
      })}
    </div>
  </div>;
}
