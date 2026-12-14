import { useMemo, useState } from 'react';
import {
  BUILTIN_PROVIDERS, hasPermission, MODEL_KINDS, modelProviders,
  type Member, type ModelKind, type ModelProvider, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { EditorDialog, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { integer, todayStamp } from '../format';

const isBuiltin = (id: string) => BUILTIN_PROVIDERS.some(item => item.id === id);

export function ProvidersPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [query, setQuery] = useState('');
  const [connection, setConnection] = useState('');
  const [kind, setKind] = useState('');
  const [detailProvider, setDetailProvider] = useState<ModelProvider | null>(null);
  const [editing, setEditing] = useState<{ existing?: ModelProvider; draft: FormValues } | null>(null);
  const [deleting, setDeleting] = useState<{ provider: ModelProvider; draft: FormValues } | null>(null);

  const providers = useMemo(() => modelProviders(data.providers), [data.providers]);
  const servicesOf = (id: string) => data.services.filter(s => (s.providerId ?? 'openai-compatible') === id);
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
    }, { success: existing ? '供应商配置已更新。' : '供应商已创建。' });
    if (outcome.executed) setEditing(null);
  }

  async function deleteProvider(values: FormValues) {
    if (!deleting) return;
    setDeleting({ ...deleting, draft: values });
    if (String(values.confirm).trim() !== deleting.provider.name) {
      throw new Error(`请输入完整名称「${deleting.provider.name}」确认。`);
    }
    const outcome = await run('delete.provider', { id: deleting.provider.id }, {
      success: isBuiltin(deleting.provider.id) ? '已恢复默认供应商配置。' : '供应商已删除。',
      danger: true,
    });
    if (outcome.executed) { setDeleting(null); setDetailProvider(null); }
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有供应商管理权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    供应商配置仅供运营管理。
  </EmptyState></div>;

  const content = <div className="stack">
    <PageHead icon="server" title="供应商" sub="从内置模板或自定义供应商接入服务，并在「模型服务」页完成连接验证与定价。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        {canWrite && <button type="button" className="btn" onClick={() => openEditor()}>创建自定义供应商</button>}
        <button type="button" className="btn btn-primary" onClick={() => onNavigate('models')}>前往模型服务</button>
      </>} />

    <StatStrip cells={[
      { label: '供应商总数', value: integer(providers.length), note: `内置 ${providers.filter(p => isBuiltin(p.id)).length} · 自定义 ${providers.filter(p => !isBuiltin(p.id)).length}` },
      { label: '已配置连接', value: integer(connectedCount), note: '至少有一个服务连接' },
      { label: '服务连接', value: integer(data.services.length), note: `${data.services.filter(s => s.active && s.verification === 'passed').length} 个已验证` },
      { label: '待验证服务', value: integer(pendingVerify), note: '未通过或尚未验证', tone: pendingVerify ? 'alert' : undefined },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>供应商目录</h2>
        <span className="card-sub" role="status">显示 {filtered.length} / {providers.length} 个供应商</span>
        {filterCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setConnection(''); setKind(''); }}>清除筛选</button></div>}
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索</span>
          <input className="input" value={query} placeholder="名称、说明或服务地址" onChange={e => setQuery(e.target.value)} /></label>
        <label className="field"><span className="label">接入状态</span>
          <select className="select" value={connection} onChange={e => setConnection(e.target.value)}>
            <option value="">全部供应商</option><option value="connected">已接入服务</option><option value="idle">尚未接入</option><option value="disabled">已停用</option>
          </select></label>
        <label className="field"><span className="label">支持类型</span>
          <select className="select" value={kind} onChange={e => setKind(e.target.value)}>
            <option value="">全部类型</option>
            {Object.entries(MODEL_KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
      </div>
      <div className="card-body">
        {filtered.length ? <div className="plan-grid">
          {filtered.map(provider => {
            const svcs = servicesOf(provider.id);
            const verified = svcs.filter(s => s.active && s.verification === 'passed').length;
            return <article key={provider.id} className={`card plan-card ${provider.active ? '' : 'is-blocked'}`}>
              <div className="card-head">
                <h2>{provider.name}</h2>
                <div className="card-actions">
                  <Pill tone={!provider.active ? 'neutral' : verified > 0 ? 'ok' : svcs.length > 0 ? 'warn' : 'info'}>
                    {!provider.active ? '已停用' : svcs.length ? `${svcs.length} 服务 · ${verified} 验证` : '未接入'}
                  </Pill>
                </div>
              </div>
              <div className="card-body">
                <p className="cell-sub" style={{ marginBottom: 10 }}>{provider.baseUrl || '接入服务时填写地址'}</p>
                <div className="row" style={{ gap: 6, marginBottom: 12 }}>
                  <span className="tag">{isBuiltin(provider.id) ? '内置模板' : '自定义'}</span>
                  {provider.kinds.slice(0, 4).map(k => <span key={k} className="tag">{MODEL_KINDS[k] ?? k}</span>)}
                </div>
                <div className="row-actions">
                  <button type="button" className="link-btn" onClick={() => setDetailProvider(provider)}>查看详情</button>
                  {canWrite && <button type="button" className="link-btn" onClick={() => openEditor(provider)}>编辑</button>}
                </div>
              </div>
            </article>;
          })}
        </div> : <EmptyState icon="server" title="没有符合条件的供应商"
          actions={<button type="button" className="btn" onClick={() => { setQuery(''); setConnection(''); setKind(''); }}>清除筛选</button>}>
          调整搜索或筛选条件后再看。
        </EmptyState>}
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {detailProvider && <Modal title={`供应商 · ${detailProvider.name}`} subtitle={detailProvider.baseUrl || '未预设默认地址'} icon="globe" wide onClose={() => setDetailProvider(null)}
      footer={<div className="foot-actions">
        {canWrite && <button type="button" className="btn btn-danger" onClick={() => setDeleting({ provider: detailProvider, draft: { confirm: '' } })}>
          {isBuiltin(detailProvider.id) ? '恢复默认模板' : '删除供应商'}
        </button>}
        {canWrite && <button type="button" className="btn" onClick={() => { const p = detailProvider; setDetailProvider(null); openEditor(p); }}>编辑</button>}
        <button type="button" className="btn btn-primary" onClick={() => { setDetailProvider(null); onNavigate('models'); }}>前往模型服务</button>
      </div>}>
      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">基础配置</div>
          <dl className="detail-list">
            <div><dt>标识</dt><dd className="mono">{detailProvider.id}</dd></div>
            <div><dt>默认地址</dt><dd className="mono">{detailProvider.baseUrl || '未预设'}</dd></div>
            <div><dt>接口适配器</dt><dd>{detailProvider.adapter}</dd></div>
            <div><dt>支持模型类型</dt><dd>{detailProvider.kinds.map(k => MODEL_KINDS[k] ?? k).join('、')}</dd></div>
            <div><dt>说明</dt><dd>{detailProvider.description || '—'}</dd></div>
          </dl>
        </section>
        <section className="detail-group">
          <div className="detail-head">已接入模型服务（{servicesOf(detailProvider.id).length}）</div>
          <div className="table-scroll"><table>
            <thead><tr><th scope="col">服务名称</th><th scope="col">地址</th><th scope="col">验证状态</th></tr></thead>
            <tbody>{servicesOf(detailProvider.id).map(s => <tr key={s.id}>
              <td>{s.name}</td><td className="mono">{s.baseUrl}</td>
              <td><Pill tone={s.verification === 'passed' ? 'ok' : s.verification === 'failed' ? 'bad' : 'warn'}>{s.verification === 'passed' ? '已通过' : s.verification === 'failed' ? '未通过' : '未验证'}</Pill></td>
            </tr>)}
            {!servicesOf(detailProvider.id).length && <tr><td className="empty" colSpan={3}>该供应商还没有接入服务。</td></tr>}
            </tbody>
          </table></div>
        </section>
      </div>
    </Modal>}

    {editing && !previewing && <EditorDialog title={editing.existing ? `编辑供应商 · ${editing.existing.name}` : '创建供应商'} wide
      fields={[
        { key: 'name', label: '供应商名称', required: true },
        { key: 'baseUrl', label: '默认服务地址', placeholder: 'https://api.example.com/v1' },
        { key: 'adapter', label: '接口适配器', type: 'select', required: true, options: [
          { value: 'openai', label: 'OpenAI 兼容' }, { value: 'cohere', label: 'Cohere' },
          { value: 'xai', label: 'xAI' }, { value: 'volcengine', label: '火山引擎' },
        ] },
        { key: 'kinds', label: '支持的模型类型', type: 'multiple', required: true, options: Object.entries(MODEL_KINDS).map(([v, l]) => ({ value: v, label: l })) },
        { key: 'description', label: '说明', type: 'textarea' },
        { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }] },
      ]}
      initial={editing.draft} submitLabel="预览并保存" onSubmit={saveProvider} onClose={() => setEditing(null)} />}

    {deleting && !previewing && <EditorDialog title={isBuiltin(deleting.provider.id) ? `恢复默认供应商 · ${deleting.provider.name}` : `删除供应商 · ${deleting.provider.name}`}
      fields={[{ key: 'confirm', label: `输入「${deleting.provider.name}」确认`, required: true }]}
      initial={deleting.draft} submitLabel={isBuiltin(deleting.provider.id) ? '恢复默认' : '确认删除'} submitTone="danger"
      onSubmit={deleteProvider} onClose={() => setDeleting(null)} />}
    {dialog}
  </>;
}
