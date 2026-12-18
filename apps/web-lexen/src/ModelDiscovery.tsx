import { useEffect, useId, useRef, useState } from 'react';
import { MODEL_CAPABILITIES, MODEL_KINDS, type ModelDefinition } from '@ai-gateway/contracts';
import { api } from './api';
import type { FormValues } from './editor';
import { Icon } from './icons';
import { MultiSelect } from './multi-select';

export type CatalogItem = { id: string; name?: string; contextTokens?: number };

export function ModelDiscovery({ values, serviceId, permitted, definitions, patch, register, batchRegister, items, onItems }: {
  values: FormValues; serviceId?: string; permitted: boolean; definitions: ModelDefinition[];
  patch: (updates: FormValues) => void; register: (item?: CatalogItem) => void;
  batchRegister?: (items: CatalogItem[]) => Promise<void>;
  items: CatalogItem[]; onItems: (items: CatalogItem[]) => void;
}) {
  const uid = useId();
  const { providerId, baseUrl, credentialMode, credentialId, credentialSecret } = values;
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [pickedUnmapped, setPickedUnmapped] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const selected = Array.isArray(values.definitionIds) ? values.definitionIds : [];
  const upstream = (d: ModelDefinition) => String(values['upstream:' + d.id] ?? d.modelId);
  const ids = new Set(items.map(item => item.id));
  const matched = definitions.filter(d => ids.has(upstream(d)));
  const known = new Set(matched.map(upstream));
  const unknown = items.filter(item => !known.has(item.id));
  const [query, setQuery] = useState('');
  const [groupBy, setGroupBy] = useState('来源');
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchesText = (text: string) => terms.every(term => text.toLowerCase().includes(term));
  const unmapped = unknown.filter(item => matchesText(item.id + ' ' + (item.name ?? '')));
  const options = [...matched, ...definitions.filter(d => !ids.has(upstream(d)))].map(d => {
    const source = ids.has(upstream(d)) ? '上游返回' : '模型登记';
    const kind = MODEL_KINDS[d.kind ?? 'chat'];
    const vendor = d.vendor?.trim() || '未填写原厂';
    const group = groupBy === '来源' ? source : groupBy === '类型' ? kind : vendor;
    const help = [d.modelId, upstream(d) !== d.modelId ? upstream(d) : '', source, d.vendor, kind,
      ...(d.capabilities ?? []).map(c => MODEL_CAPABILITIES[c])].filter(x => x && x !== group).join(' · ');
    return { value: d.id, label: d.name, group, help };
  }).filter(o => matchesText([o.label, o.group, o.help].join(' ')));
  const choose = (definitionIds: string[]) => patch({ definitionIds });

  const unmappedSelected = unmapped.filter(item => pickedUnmapped.includes(item.id));
  const allUnmappedChecked = unmapped.length > 0 && unmapped.every(item => pickedUnmapped.includes(item.id));

  async function load() {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice('');
    setPickedUnmapped([]);
    onItems([]);
    try {
      const result = await api<{ items: CatalogItem[] }>('/api/v1/platform/services/discover-models', {
        providerId, baseUrl, serviceId, credentialMode,
        credentialId: credentialMode === 'managed' ? credentialId : undefined,
        credentialSecret: credentialMode === 'inline' ? credentialSecret : undefined,
      }, controller.signal);
      if (controller.signal.aborted) return;
      onItems(result.items);
      if (!result.items.length) setNotice('上游未返回模型，请从目录中搜索。');
      const found = new Set(result.items.map(item => item.id));
      const matches = definitions.filter(d => found.has(upstream(d)));
      if (!serviceId && !selected.length && matches.length <= 10 && new Set(matches.map(upstream)).size === matches.length) {
        choose(matches.map(d => d.id));
      }
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error && !error.message.startsWith('Cannot POST')
        ? error.message : '模型查询接口不可用，请从目录中搜索。');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function runBatchRegister() {
    if (!batchRegister || !unmappedSelected.length) return;
    setBatchBusy(true);
    setNotice('');
    try {
      await batchRegister(unmappedSelected);
      setPickedUnmapped(prev => prev.filter(id => !unmappedSelected.some(item => item.id === id)));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '批量登记未全部完成，请核对后重试。');
    } finally {
      setBatchBusy(false);
    }
  }

  return <section className="stack">
    <div className="field-label-row">
      <label className="label" htmlFor={uid}>提供的模型 <span className="req">*</span></label>
      <div className="service-actions">
        <button type="button" className="btn btn-sm" disabled={!permitted || busy || batchBusy || !baseUrl} onClick={load}>
          <Icon name="refresh" size={14} />
          {busy ? '正在获取…' : items.length ? '重新获取目录' : '获取上游模型列表'}
        </button>
        <button type="button" className="link-btn" disabled={busy || batchBusy} onClick={() => register()}>+ 手动登记模型</button>
      </div>
    </div>
    <div className="multi-filters">
      <div className="provider-picker-search-wrap">
        <Icon name="search" size={16} />
        <input id={uid} className="input" type="search" value={query} onChange={e => setQuery(e.target.value)}
          placeholder="搜索模型名称、ID、原厂、类型或能力" />
      </div>
      <div className="seg" role="group" aria-label="分组方式">
        {['来源', '类型', '原厂'].map(key => <button key={key} type="button" aria-pressed={groupBy === key}
          onClick={() => setGroupBy(key)}>按{key}</button>)}
      </div>
    </div>
    <div className="discovery-meta" role="status">
      <span>已选 <b className="mono">{selected.length}</b> 个{query.trim() && ` · 匹配 ${options.length} 个`}</span>
      {notice ? <span className="discovery-note">{notice}</span>
        : !permitted ? <span className="secondary">无上游查询权限，可从目录勾选。</span>
          : items.length ? <span className="secondary">上游返回 <b className="mono">{items.length}</b> 个，已匹配目录 <b className="mono">{known.size}</b> 个{unknown.length ? `，另有 ${unknown.length} 个未登记` : ''}。</span>
            : baseUrl ? <span className="secondary">可点击右上角「获取上游模型列表」直接拉取可用模型并自动匹配。</span> : null}
    </div>
    <MultiSelect grouped key={groupBy + ':' + query.trim()} id={uid + '-list'} disabled={busy || batchBusy}
      value={selected} onChange={choose} options={options}
      emptyText={query.trim() ? '没有匹配的已登记模型' : '暂无兼容模型，可先获取上游列表或手动登记模型'} />
    {!!unmapped.length && <details className="disclosure" open={!!query.trim() || !matched.length}>
      <summary>
        <span>待映射的上游模型（{unmapped.length} 个未在平台登记）</span>
      </summary>
      <div className="stack" style={{ gap: 10 }}>
        <div className="service-tools">
          <span className="secondary grow">勾选后可按默认上下文与官方预设批量快捷登记并选入本服务；也可点击单行「自定义登记」调整参数。</span>
          {batchRegister && <button type="button" className="btn btn-sm"
            disabled={!unmappedSelected.length || batchBusy || busy}
            onClick={() => void runBatchRegister()}>
            {batchBusy ? '正在批量登记…' : `一键登记并选入（${unmappedSelected.length}）`}
          </button>}
        </div>
        <div className="detail-group">
          <div className="table-scroll"><table>
            <thead><tr>
              {batchRegister && <th style={{ width: 36 }}><input type="checkbox" aria-label="全选待映射上游模型"
                checked={allUnmappedChecked}
                onChange={e => setPickedUnmapped(e.target.checked ? [...new Set([...pickedUnmapped, ...unmapped.map(i => i.id)])] : pickedUnmapped.filter(id => !unmapped.some(i => i.id === id)))} /></th>}
              <th scope="col">上游模型 ID</th>
              <th scope="col">名称 / 上下文</th>
              <th scope="col" className="col-actions">操作</th>
            </tr></thead>
            <tbody>{unmapped.map(item => <tr key={item.id}>
              {batchRegister && <td><input type="checkbox" aria-label={`选择 ${item.id}`}
                checked={pickedUnmapped.includes(item.id)}
                onChange={e => setPickedUnmapped(e.target.checked ? [...pickedUnmapped, item.id] : pickedUnmapped.filter(id => id !== item.id))} /></td>}
              <td className="mono">{item.id}</td>
              <td>
                <div>{item.name || '—'}</div>
                {item.contextTokens && <div className="cell-sub mono">{item.contextTokens.toLocaleString('zh-CN')} tokens</div>}
              </td>
              <td className="col-actions">
                <button type="button" className="link-btn" disabled={batchBusy} onClick={() => register(item)}>自定义登记</button>
              </td>
            </tr>)}</tbody>
          </table></div>
        </div>
      </div>
    </details>}
  </section>;
}
