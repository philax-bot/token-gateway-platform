import { useEffect, useMemo, useRef, useState } from 'react';
import { MODEL_KINDS, modelProviders, type ModelProvider, type PlatformSnapshot } from '@ai-gateway/contracts';
import { Icon } from './icons';
import { Modal, Pill } from './ui';
import { ProviderMark } from './provider-mark';
import { COMPATIBLE_PROVIDER_ID, isBuiltinProvider, providerHost } from './provider-onboarding';

export function ProviderPickerModal({ data, onPick, onClose, onManageProviders }: {
  data: PlatformSnapshot;
  onPick: (providerId: string) => void;
  onClose: () => void;
  onManageProviders?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<'all' | 'builtin' | 'custom'>('all');
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => { searchRef.current?.focus(); }, []);

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const serviceCount = (id: string) => data.services.filter(service => (service.providerId ?? COMPATIBLE_PROVIDER_ID) === id).length;

  const compatible = providers.find(provider => provider.id === COMPATIBLE_PROVIDER_ID);
  const builtin = providers.filter(provider => provider.id !== COMPATIBLE_PROVIDER_ID && isBuiltinProvider(provider.id));
  const custom = providers.filter(provider => !isBuiltinProvider(provider.id));

  const keyword = query.trim().toLowerCase();
  const matches = (provider: ModelProvider) => !keyword || [provider.name, provider.description, provider.baseUrl, provider.id]
    .some(value => value?.toLowerCase().includes(keyword));

  const showCompatible = scope !== 'custom' && !!compatible && matches(compatible);
  const visibleBuiltin = (scope === 'custom' ? [] : builtin).filter(matches);
  const visibleCustom = (scope === 'builtin' ? [] : custom).filter(matches);
  const empty = !showCompatible && !visibleBuiltin.length && !visibleCustom.length;

  const renderCard = (provider: ModelProvider, wide = false, note?: string, overrideName?: string) => {
    const count = serviceCount(provider.id);
    const host = providerHost(provider.baseUrl);
    const caption = note ?? ([host || '接入时填写地址', count ? `${count} 个已接服务` : '尚未接入服务'].join(' · '));
    return <button key={provider.id} type="button"
      className={`provider-pick-card ${wide ? 'is-wide' : ''} ${!provider.active ? 'is-disabled' : ''}`}
      disabled={!provider.active}
      title={!provider.active ? '该供应商已停用，请先在供应商页启用' : undefined}
      onClick={() => onPick(provider.id)}>
      <ProviderMark id={provider.id} name={provider.name} />
      <span className="provider-pick-main">
        <span className="provider-pick-head">
          <b>{overrideName ?? provider.name}</b>
          {!provider.active ? <Pill tone="neutral">已停用</Pill>
            : count > 0 ? <Pill tone="ok">{count} 服务</Pill>
              : <span className="tag">未接入</span>}
        </span>
        <span className="provider-pick-sub mono">{caption}</span>
        <span className="provider-pick-kinds">
          {provider.kinds.slice(0, 4).map(k => <span key={k} className="tag">{MODEL_KINDS[k] ?? k}</span>)}
          {provider.kinds.length > 4 && <span className="tag">+{provider.kinds.length - 4}</span>}
        </span>
      </span>
      <Icon name="arrowRight" size={15} className="provider-pick-arrow" />
    </button>;
  };

  return <Modal
    title="选择供应商"
    subtitle="先选择供应商模板，系统会自动带入默认地址、接口适配器，并按供应商筛选凭据。模型可从平台目录中选择。"
    icon="globe"
    wide
    onClose={onClose}
    footer={<>
      <span className="foot-note">如需新增私有或区域专属地址模板，可先到「供应商」页创建自定义供应商。</span>
      <div className="foot-actions">
        {onManageProviders && <button type="button" className="btn" onClick={onManageProviders}>管理供应商</button>}
        <button type="button" className="btn" onClick={onClose}>取消</button>
      </div>
    </>}>
    <div className="provider-picker-bar">
      <div className="provider-picker-search-wrap">
        <Icon name="search" size={16} />
        <input ref={searchRef} className="input" type="search" value={query}
          aria-label="搜索供应商名称或地址"
          placeholder="搜索供应商名称、标识或地址，例如 DeepSeek、阿里云、siliconflow"
          onChange={event => setQuery(event.target.value)} />
      </div>
      {custom.length > 0 && <div className="segmented" role="group" aria-label="供应商来源">
        {([
          ['all', '全部', providers.length],
          ['builtin', '内置模板', builtin.length + (compatible ? 1 : 0)],
          ['custom', '自定义', custom.length],
        ] as const).map(([value, label, total]) => (
          <button key={value} type="button" className={scope === value ? 'is-active' : ''}
            aria-pressed={scope === value} onClick={() => setScope(value)}>
            {label}<span className="seg-count">{total}</span>
          </button>
        ))}
      </div>}
    </div>

    {showCompatible && compatible && renderCard(compatible, true, '手动填写兼容服务地址、凭据与模型映射', '自定义 OpenAI 兼容配置')}

    {visibleBuiltin.length > 0 && <section className="provider-pick-section" aria-label="内置模板">
      <div className="editor-section">内置模板（{visibleBuiltin.length}）</div>
      <div className="provider-pick-grid">{visibleBuiltin.map(provider => renderCard(provider))}</div>
    </section>}

    {visibleCustom.length > 0 && <section className="provider-pick-section" aria-label="自定义供应商">
      <div className="editor-section">自定义供应商（{visibleCustom.length}）</div>
      <div className="provider-pick-grid">{visibleCustom.map(provider => renderCard(provider))}</div>
    </section>}

    {empty && <div className="empty-state">
      <span className="empty-icon"><Icon name="globe" size={22} /></span>
      <h3>没有匹配的供应商</h3>
      <p>换一个关键词试试，或清除筛选后查看全部供应商模板。</p>
      <div className="empty-actions">
        <button type="button" className="btn" onClick={() => { setQuery(''); setScope('all'); }}>清除搜索</button>
        {onManageProviders && <button type="button" className="btn btn-primary" onClick={onManageProviders}>前往创建供应商</button>}
      </div>
    </div>}
  </Modal>;
}
