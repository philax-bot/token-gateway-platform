import { Fragment, useId, useRef, useState, type ClipboardEvent } from 'react';
import { METER_UNITS, type ModelDefinition, type ModelKind, type PricingCalendarOption } from '@ai-gateway/contracts';
import { DateField } from './date-field';
import type { FormValues } from './editor';
import { Icon } from './icons';
import type { CatalogItem } from './ModelDiscovery';
import { referenceQuoteForMapping } from './provider-onboarding';
import { Select } from './select';
import { isTimedEnabled, TimePricingEditor, timePricingProblem, usesOffPeakBase } from './time-pricing';
import { Field, Pill } from './ui';

import { tokens, meters, labels, valid, downloadTemplate, readPrices } from './price-workbook';

const units: Record<string, string> = { tokens: '百万 Token', ...METER_UNITS };
const allowed: Record<ModelKind, string[]> = {
  chat: ['tokens'], embeddings: ['tokens', 'per_request'], rerank: ['tokens', 'per_request'],
  image: ['per_image', 'per_request'], video: ['per_second', 'per_request'], asr: ['per_second', 'per_request'], tts: ['per_1000_characters', 'per_request'],
};
export function defaultUnitForKind(kind: ModelDefinition['kind']) { return allowed[kind ?? 'chat'][0]; }
const cell = (v: FormValues, id: string, key: string) => String(v[key + ':' + id] ?? '').trim();
function invalid(v: FormValues, id: string, key: string) {
  const value = cell(v, id, key);
  if (!value && ['input', 'output', 'cached'].includes(key) && !usesOffPeakBase(v, id, 'baseline')) return false;
  if (!valid(value)) return true;
  if (key === 'meterMax') return Number(value) <= 0;
  return key === 'meterEst' && Number(value) > Number(cell(v, id, 'meterMax'));
}
export function incomplete(v: FormValues, id: string, canPrice: boolean) {
  return !cell(v, id, 'upstream')
    || (canPrice && (
      (cell(v, id, 'unit') === 'tokens' ? tokens : meters).some(k => invalid(v, id, k))
      || Boolean(timePricingProblem(v, id))
    ));
}

export function ServicePricing({ values, definitions, canPrice, pricesOnly, items, calendars = [], rate, attempted = false, patch }: {
  values: FormValues; definitions: ModelDefinition[]; canPrice: boolean; pricesOnly: boolean;
  items: CatalogItem[]; calendars?: readonly PricingCalendarOption[]; rate?: number | null; attempted?: boolean; patch: (updates: FormValues) => void;
}) {
  const uid = useId();
  const picker = useRef<HTMLInputElement>(null);
  const [working, setWorking] = useState(false);
  const discovered = new Set(items.map(item => item.id));
  const [query, setQuery] = useState('');
  const [missing, setMissing] = useState<Set<string> | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [touched, setTouched] = useState<Set<string>>(new Set());
  const [factor, setFactor] = useState('1.2');
  const [notice, setNotice] = useState('');
  const [expanded, setExpanded] = useState('');
  const [expandedTimeId, setExpandedTimeId] = useState('');
  const [expandedLimitId, setExpandedLimitId] = useState('');
  const [column, setColumn] = useState('costInput');
  const [amount, setAmount] = useState('');
  const get = (id: string, key: string) => cell(values, id, key);
  const pending = (d: ModelDefinition) => incomplete(values, d.id, canPrice);
  const pendingCount = definitions.filter(pending).length;
  const visible = definitions.filter(d => (!missing || missing.has(d.id)) &&
    [d.name, d.modelId, get(d.id, 'upstream')].some(x => x.toLowerCase().includes(query.trim().toLowerCase())));
  const quote = (d: ModelDefinition) => referenceQuoteForMapping(d, String(values.providerId), get(d.id, 'upstream'), rate);
  const targets = visible.filter(d => selected.includes(d.id));
  const targetUnits = new Set(targets.map(d => get(d.id, 'unit')));
  const commonUnit = targets.length && targetUnits.size === 1 ? get(targets[0].id, 'unit') : '';
  const bulkColumns = commonUnit === 'tokens' ? tokens : meters.slice(0, 2);
  const field = bulkColumns.includes(column) ? column : bulkColumns[0];

  const markTouched = (id: string, key: string) => {
    const tokenKey = `${key}:${id}`;
    setTouched(prev => prev.has(tokenKey) ? prev : new Set(prev).add(tokenKey));
  };

  const showCellError = (id: string, key: string) => {
    const raw = get(id, key);
    if (!invalid(values, id, key)) return false;
    if (raw !== '') return true;
    return attempted || touched.has(`${key}:${id}`);
  };

  const showUpstreamError = (id: string) => {
    if (get(id, 'upstream')) return false;
    return attempted || touched.has(`upstream:${id}`);
  };

  const fillableRefModels = canPrice ? visible.filter(d => {
    const q = quote(d);
    const unit = get(d.id, 'unit');
    if (!q || q.unit !== unit) return false;
    const isToken = unit === 'tokens';
    const costOffPeak = isToken && usesOffPeakBase(values, d.id, 'cost');
    const baseOffPeak = isToken && usesOffPeakBase(values, d.id, 'baseline');
    const keys = isToken ? tokens : meters.slice(0, 2);
    const half = isToken ? 3 : 1;
    return keys.some((k, idx) => {
      if (idx < half && costOffPeak) return false;
      if (idx >= half && baseOffPeak) return false;
      return !get(d.id, k);
    });
  }) : [];

  function apply(changes: FormValues, customEmpty?: string) {
    const count = Object.keys(changes).length;
    if (count) patch(changes);
    setNotice(count ? `已更新草稿中的 ${count} 个单元格，确认保存后生效。` : (customEmpty ?? '没有可填入的价格，请检查来源和计价单位。'));
  }

  async function workbook(file?: File) {
    const rows = definitions.map(model => ({
      model, provider: String(values.providerId), upstream: get(model.id, 'upstream'), unit: '元 / ' + units[get(model.id, 'unit')],
      token: get(model.id, 'unit') === 'tokens',
    }));
    if (rows.some(r => !r.upstream)) return setNotice('请先填写上游模型 ID。');
    setWorking(true);
    setNotice('');
    try {
      if (file) {
        const changes = await readPrices(file, rows, values);
        if (picker.current) apply(changes);
      } else {
        await downloadTemplate(rows);
        setNotice('模板包含本次服务的全部模型。保留前四列，填写价格后导入，空白不修改原值。');
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '文件处理失败，请重试。');
    } finally { setWorking(false); }
  }

  function batch(mode: 'reference' | 'copy' | 'scale' | 'fixed' | 'free', rows = targets, part: 'cost' | 'base' | 'both' = 'both') {
    const changes: FormValues = {};
    let overflow = false;
    for (const d of rows) {
      const id = d.id, unit = get(id, 'unit');
      if (mode === 'fixed') { changes[field + ':' + id] = amount; continue; }
      if (mode === 'free') {
        const keys = unit === 'tokens' ? tokens : meters.slice(0, 2);
        for (const k of keys) changes[k + ':' + id] = '0';
        continue;
      }
      const q = quote(d);
      if (mode === 'reference') {
        if (!q || q.unit !== unit) continue;
        const isToken = unit === 'tokens';
        const costOffPeak = isToken && usesOffPeakBase(values, id, 'cost');
        const baseOffPeak = isToken && usesOffPeakBase(values, id, 'baseline');
        const prices = q.unit === 'tokens' ? [q.inputPrice, q.outputPrice, q.cachedInputPrice] : [q.price];
        const keys = isToken ? tokens : meters.slice(0, 2);
        keys.forEach((key, i) => {
          const isCost = i < prices.length;
          if ((part === 'cost' && !isCost) || (part === 'base' && isCost)) return;
          if (isCost && costOffPeak) return;
          if (!isCost && baseOffPeak) return;
          const price = prices[i % prices.length];
          if (price != null && !get(id, key)) changes[key + ':' + id] = String(price);
        });
      } else {
        const costs = unit === 'tokens' ? tokens.slice(0, 3) : ['meterCost'];
        costs.forEach((key, i) => {
          const cost = get(id, key);
          if (valid(cost)) {
            const value = Number(cost) * (mode === 'copy' ? 1 : Number(factor));
            if (value > 1e9) { overflow = true; return; }
            changes[(unit === 'tokens' ? tokens[i + 3] : 'meterPrice') + ':' + id] = String(Number(value.toFixed(6)));
          }
        });
      }
    }
    if (overflow) return setNotice('倍率计算结果超出价格范围，未应用变更。');
    apply(changes, mode === 'free' ? '所选模型已全部设为免费（0 元）。' : undefined);
  }

  function paste(e: ClipboardEvent<HTMLInputElement>, group: ModelDefinition[], row: number, keys: string[], col: number) {
    const text = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n+$/, '');
    if (!/[\t\n]/.test(text)) return;
    e.preventDefault();
    const changes: FormValues = {};
    for (const [i, line] of text.split('\n').entries()) {
      for (const [j, raw] of line.split('\t').entries()) {
        const value = raw.trim();
        if (!value) continue;
        if (!group[row + i] || !keys[col + j] || !valid(value)) {
          setNotice('未粘贴。请检查数字、精度和区域范围，不能跨计价单位粘贴。');
          return;
        }
        changes[keys[col + j] + ':' + group[row + i].id] = value;
      }
    }
    apply(changes);
  }

  return <div className="stack" inert={working || undefined} aria-busy={working}>
    <section className="stack" style={{ gap: 10 }}>
      <div className="service-tools">
        {canPrice && <>
          <button type="button" className="btn btn-sm" onClick={() => void workbook()}>
            <Icon name="download" size={14} />下载导入模板
          </button>
          <button type="button" className="btn btn-sm" onClick={() => picker.current?.click()}>
            {working ? '处理中…' : '导入价格'}
          </button>
          <input ref={picker} hidden type="file" accept=".xlsx" aria-label="选择价格模板" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void workbook(file);
          }} />
          {fillableRefModels.length > 0 && <button type="button" className="btn btn-sm"
            onClick={() => batch('reference', fillableRefModels)}>
            官方参考价填空（{fillableRefModels.length}）
          </button>}
        </>}
        <div className="provider-picker-search-wrap service-search-wrap">
          <Icon name="search" size={15} />
          <input className="input" type="search" aria-label="搜索计价模型" placeholder="搜索模型名称或 ID"
            value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        <button type="button" className={`btn btn-sm ${missing ? 'is-filter-on' : ''}`}
          aria-pressed={!!missing}
          onClick={() => setMissing(missing ? null : new Set(definitions.filter(pending).map(d => d.id)))}>
          {missing ? '显示全部模型' : `仅看待完善（${pendingCount}）`}
        </button>
      </div>

      {canPrice && !!targets.length && <div className="bulk-bar">
        <div className="service-tools">
          <span className="bulk-count">已选 <b className="mono">{targets.length}</b> 项</span>
          <button type="button" className="btn btn-sm" onClick={() => batch('reference')}>官方参考价填空</button>
          <button type="button" className="btn btn-sm" onClick={() => batch('copy')}>成本复制到基准价</button>
          <button type="button" className="btn btn-sm" onClick={() => batch('free')}>设为免费（0）</button>
          <label className="bulk-inline">成本 × <input className="input" aria-label="基准价倍率" value={factor} inputMode="decimal" onChange={e => setFactor(e.target.value)} /></label>
          <button type="button" className="btn btn-sm" disabled={!valid(factor)} onClick={() => batch('scale')}>覆盖基准价</button>
          {commonUnit && <>
            <Select ariaLabel="批量设置列" compact searchable={false} menuMinWidth={132} value={field}
              options={bulkColumns.map(k => ({ value: k, label: labels[k] }))}
              onChange={setColumn} />
            <input className="input" aria-label="统一价格" placeholder="统一价格" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} />
            <button type="button" className="btn btn-sm" disabled={!valid(amount)} onClick={() => batch('fixed')}>应用</button>
          </>}
          <button type="button" className="link-btn" style={{ marginLeft: 'auto' }} onClick={() => setSelected([])}>取消选择</button>
        </div>
        <div className="bulk-hint">仅修改勾选项：参考价只填空白；复制、倍率与设为免费将覆盖已选行价格。</div>
      </div>}

      {canPrice && !targets.length && <div className="secondary">
        共 <b className="mono">{definitions.length}</b> 个模型，其中 <b className="mono">{pendingCount}</b> 个待完善。勾选模型可批量调价或设为免费；支持 Excel 模板导入与多格直接粘贴，免费填 0。
      </div>}
      {missing && <div className="secondary">当前仅展示筛选时的待完善行，方便连续录入；再次点击「显示全部模型」恢复。</div>}
      {notice && <div className="notice" role="status">{notice}</div>}
    </section>

    <datalist id={uid}>{items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</datalist>
    {!visible.length && <div className="notice">没有符合筛选条件的模型。</div>}

    {Object.entries(units).map(([unit, title]) => {
      const group = visible.filter(d => get(d.id, 'unit') === unit);
      if (!group.length) return null;
      const token = unit === 'tokens', keys = token ? tokens : meters;
      const checked = group.every(d => selected.includes(d.id));
      const anyCostOffPeak = token && group.some(d => usesOffPeakBase(values, d.id, 'cost'));
      const anyBaseOffPeak = token && group.some(d => usesOffPeakBase(values, d.id, 'baseline'));
      return <section key={unit} className="detail-group">
        <div className="detail-head">
          <span>{canPrice ? '元 / ' : ''}{title}（{group.length} 个模型）</span>
          {canPrice && <span className="detail-head-sub">{token ? '三项上游成本必填，未确认的基准价可留空' : '价格与用量必填，预占量不能超过单次上限'}</span>}
        </div>
        <div className="table-scroll"><table className="service-grid">
          <thead><tr>
            {canPrice && <th rowSpan={2} style={{ width: 34 }}><input type="checkbox" aria-label={'全选' + title} checked={checked} onChange={() => setSelected(checked
              ? selected.filter(id => !group.some(d => d.id === id)) : [...new Set([...selected, ...group.map(d => d.id)])])} /></th>}
            <th rowSpan={2}>平台模型</th><th rowSpan={2}>上游模型 ID</th>
            {canPrice && <>
              <th colSpan={token ? 3 : 1}>{anyCostOffPeak ? '上游成本价 / 低谷成本价（必填）' : '上游成本价（必填）'}</th>
              <th colSpan={token ? 3 : 1}>{anyBaseOffPeak ? '平台基准价 / 低谷基准价' : '平台基准价'}</th>
              {!token && <th colSpan={2}>用量</th>}
            </>}
            <th rowSpan={2} className="col-actions">状态 / 参考价</th>
          </tr><tr>{canPrice && keys.map((k, i) => <th key={k}>{token ? ['输入', '输出', '缓存输入'][i % 3] : labels[k]}</th>)}</tr></thead>
          <tbody>{group.map((d, row) => {
            const id = d.id, q = canPrice && quote(d), options = allowed[d.kind ?? 'chat'];
            const isChecked = selected.includes(id);
            const isPending = pending(d);
            const hasTimed = token && canPrice && isTimedEnabled(values, id);
            const tpError = token && canPrice ? timePricingProblem(values, id) : '';
            const showTimePanel = token && canPrice && (expandedTimeId === id || (attempted && Boolean(tpError)));
            const costOffPeak = token && usesOffPeakBase(values, id, 'cost');
            const baseOffPeak = token && usesOffPeakBase(values, id, 'baseline');
            const limitMode = String(values[`mapLimitMode:${id}`] ?? 'none');
            const showLimitPanel = !pricesOnly && expandedLimitId === id;
            const refFillable = Boolean(q && q.unit === unit && !(costOffPeak && baseOffPeak));
            return <Fragment key={id}><tr className={`price-row ${isChecked ? 'is-row-selected' : ''}`}>
              {canPrice && <td><input type="checkbox" aria-label={'勾选' + d.name} checked={isChecked} onChange={e => setSelected(e.target.checked ? [...selected, id] : selected.filter(x => x !== id))} /></td>}
              <td className="price-name">
                <b>{d.name}</b>
                <div className="cell-sub mono">{d.modelId}</div>
                <div className="row" style={{ gap: 4, marginTop: 4, flexWrap: 'wrap' }}>
                  {!!items.length && <span className="tag">{discovered.has(get(id, 'upstream')) ? '上游返回' : '模型登记'}</span>}
                  {hasTimed && <Pill tone="info">峰谷计价</Pill>}
                  {costOffPeak && <span className="tag">低谷成本基准</span>}
                  {baseOffPeak && <span className="tag">低谷计费基准</span>}
                </div>
                {canPrice && options.length > 1 && <Select className="price-unit-select" ariaLabel={d.name + '计价单位'}
                  compact searchable={false} menuMinWidth={132} value={unit}
                  options={options.map(x => ({ value: x, label: units[x] }))}
                  onChange={nextUnit => {
                    const changes: FormValues = { ['unit:' + id]: nextUnit };
                    for (const key of [...tokens, 'meterCost', 'meterPrice']) changes[key + ':' + id] = '';
                    patch(changes);
                    setNotice('计价单位已变更，请重新填写该行价格。');
                  }} />}
              </td>
              <td className="price-upstream" data-label="上游模型 ID">{pricesOnly
                ? <span className="mono nowrap">{get(id, 'upstream')}</span>
                : <input className="input upstream-id" list={uid} maxLength={120} aria-label={d.name + '上游模型标识'}
                  aria-invalid={showUpstreamError(id) || undefined}
                  value={String(values['upstream:' + id] ?? '')}
                  onBlur={() => markTouched(id, 'upstream')}
                  onChange={e => patch({ ['upstream:' + id]: e.target.value })} />}
              </td>
              {canPrice && keys.map((key, col) => <td key={key} data-label={labels[key]}>
                <input className="input" inputMode="decimal" aria-label={d.name + labels[key]}
                  aria-invalid={showCellError(id, key) || undefined}
                  value={String(values[key + ':' + id] ?? '')} placeholder="—"
                  onBlur={() => markTouched(id, key)}
                  onPaste={e => paste(e, group, row, keys, col)}
                  onChange={e => patch({ [key + ':' + id]: e.target.value })} />
              </td>)}
              <td className="price-status col-actions">
                <div className="price-status-col">
                  <Pill tone={isPending ? 'warn' : 'ok'}>{isPending ? '待完善' : '已填写'}</Pill>
                  <div className="price-ref-links">
                    {canPrice && token && <button type="button" className="link-btn" aria-expanded={showTimePanel}
                      onClick={() => setExpandedTimeId(expandedTimeId === id ? '' : id)}>
                      {showTimePanel ? '收起峰谷' : hasTimed ? '峰谷配置' : '峰谷计价'}
                    </button>}
                    {!pricesOnly && <button type="button" className="link-btn" aria-expanded={showLimitPanel}
                      onClick={() => setExpandedLimitId(showLimitPanel ? '' : id)}>
                      {showLimitPanel ? '收起限流' : limitMode === 'custom' ? '已设限流' : limitMode === 'inherit' ? '继承限流' : '模型限流'}
                    </button>}
                    {q && <button type="button" className="link-btn" aria-expanded={expanded === id}
                      onClick={() => setExpanded(expanded === id ? '' : id)}>{expanded === id ? '收起参考价' : '参考价'}</button>}
                    {refFillable && <button type="button" className="link-btn" onClick={() => batch('reference', [d])}>填入</button>}
                  </div>
                </div>
              </td>
            </tr>
            {showLimitPanel && <tr className={`ref-expand-row ${isChecked ? 'is-row-selected' : ''}`}><td colSpan={(canPrice ? keys.length : 0) + 4}>
              <div className="stack" style={{ padding: '8px 4px', gap: 10 }}>
                <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <label className="field" style={{ margin: 0, minWidth: 180 }}>
                    <span className="label">{d.name} 映射级保护方式</span>
                    <Select compact searchable={false} value={limitMode}
                      options={[
                        { value: 'none', label: '本级不额外限制' },
                        { value: 'inherit', label: '继承企业默认' },
                        { value: 'custom', label: '自定义数值上限' },
                      ]}
                      onChange={v => patch({ [`mapLimitMode:${id}`]: v })} />
                  </label>
                  {limitMode === 'custom' && <>
                    <label className="field" style={{ margin: 0, width: 120 }}><span className="label">RPM</span>
                      <input className="input" type="number" min={1} placeholder="不限" value={String(values[`mapLimitRpm:${id}`] ?? '')}
                        onChange={e => patch({ [`mapLimitRpm:${id}`]: e.target.value })} /></label>
                    <label className="field" style={{ margin: 0, width: 130 }}><span className="label">TPM</span>
                      <input className="input" type="number" min={1} placeholder="不限" value={String(values[`mapLimitTpm:${id}`] ?? '')}
                        onChange={e => patch({ [`mapLimitTpm:${id}`]: e.target.value })} /></label>
                    <label className="field" style={{ margin: 0, width: 110 }}><span className="label">并发</span>
                      <input className="input" type="number" min={1} placeholder="不限" value={String(values[`mapLimitConcurrency:${id}`] ?? '')}
                        onChange={e => patch({ [`mapLimitConcurrency:${id}`]: e.target.value })} /></label>
                    <label className="field" style={{ margin: 0, width: 150 }}><span className="label">单次最大输出</span>
                      <input className="input" type="number" min={1} placeholder="不限" value={String(values[`mapLimitMaxOut:${id}`] ?? '')}
                        onChange={e => patch({ [`mapLimitMaxOut:${id}`]: e.target.value })} /></label>
                  </>}
                </div>
              </div>
            </td></tr>}
            {showTimePanel && <tr className={`ref-expand-row ${isChecked ? 'is-row-selected' : ''}`}><td colSpan={keys.length + 4}>
              <TimePricingEditor id={id} modelName={d.name} values={values} calendars={calendars} patch={patch} />
            </td></tr>}
            {q && expanded === id && <tr className={`ref-expand-row ${isChecked ? 'is-row-selected' : ''}`}><td colSpan={keys.length + 4}>
              <div className="ref-price-bar">
                <div className="ref-price-meta">
                  <span><b>官方参考价</b>（元 / {units[q.unit]}）：
                    {q.unit === 'tokens'
                      ? `输入 ${q.inputPrice} · 输出 ${q.outputPrice} · 缓存输入 ${q.cachedInputPrice ?? '未提供'}`
                      : `单价 ${q.price}`}
                  </span>
                  <small>{q.checkedOn} 核对{q.conditions ? ` · ${q.conditions}` : ''} · <a href={q.sourceUrl} target="_blank" rel="noreferrer">官方定价页</a></small>
                  {(costOffPeak || baseOffPeak) && <small>已启用低谷单价直录，对应栏位禁用官方标准参考价自动填入。</small>}
                </div>
                {q.unit === unit && <div className="ref-price-actions">
                  <button type="button" className="btn btn-sm" disabled={costOffPeak} title={costOffPeak ? '已启用低谷成本直录，请手动填写低谷成本价' : undefined} onClick={() => batch('reference', [d], 'cost')}>填入成本价空白</button>
                  <button type="button" className="btn btn-sm" disabled={baseOffPeak} title={baseOffPeak ? '已启用低谷基准价直录，请手动填写低谷基准价' : undefined} onClick={() => batch('reference', [d], 'base')}>填入基准价空白</button>
                </div>}
              </div>
            </td></tr>}</Fragment>;
          })}</tbody>
        </table></div>
      </section>;
    })}

    {canPrice && definitions.some(d => get(d.id, 'unit') === 'tokens' && isTimedEnabled(values, d.id)) && (
      <section className="detail-group">
        <div className="detail-head">
          <span>峰谷价格试算（可选）</span>
          <span className="detail-head-sub">按浏览器时区选择时间，在下一步「确认变更」查看该时刻的计费时段、价格与日历版本</span>
        </div>
        <div style={{ padding: '12px 14px', maxWidth: 360 }}>
          <Field label="核对指定时间的价格" htmlFor={`${uid}-pricing-trial`}>
            <DateField id={`${uid}-pricing-trial`} mode="datetime" compact placeholder="留空则不试算指定时刻"
              value={String(values.$pricingTrial ?? '')}
              onChange={value => patch({ $pricingTrial: value })} />
          </Field>
        </div>
      </section>
    )}
  </div>;
}
