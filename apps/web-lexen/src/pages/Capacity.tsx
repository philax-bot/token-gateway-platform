import { useState } from 'react';
import { hasPermission, sharedCapacityGroups, type Member, type PlatformSnapshot, type SharedCapacity, type UsageLimits } from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { todayStamp } from '../format';

const modeText = (value: UsageLimits) => value.mode === 'inherit' ? '继承企业默认' : value.mode === 'none' ? '本级不额外限制' : '自定义本级上限';
const limitText = (value: UsageLimits) => value.mode === 'none' ? '本级不额外限制'
  : [['RPM', value.rpm], ['TPM', value.tpm], ['并发', value.concurrency], ['单次输出 Token', value.maxOutputTokens]]
    .filter(([, v]) => v !== undefined)
    .map(([label, v]) => `${label} ${Number(v).toLocaleString('zh-CN')}`).join(' · ') || '未设置数值上限';

function limitFields(allowInherit: boolean): FieldSpec[] {
  return [
    {
      key: 'mode', label: '保护方式', type: 'choice', required: true, options: [
        ...(allowInherit ? [{ value: 'inherit', label: '继承企业默认', help: '随企业默认使用保护自动同步。' }] : []),
        { value: 'custom', label: '自定义数值上限', help: '按下方 RPM / TPM / 并发 / 单次输出约束。' },
        { value: 'none', label: '本级不额外限制', help: '仍受其他层级限制约束。' },
      ],
    },
    { key: 'rpm', label: '每分钟请求数（RPM）', type: 'number', min: 1, show: v => v.mode === 'custom' },
    { key: 'tpm', label: '每分钟 Token（TPM）', type: 'number', min: 1, show: v => v.mode === 'custom' },
    { key: 'concurrency', label: '最大并发数', type: 'number', min: 1, show: v => v.mode === 'custom' },
    { key: 'maxOutputTokens', label: '单次最大输出 Token', type: 'number', min: 1, show: v => v.mode === 'custom' },
  ];
}

function readLimits(v: FormValues): UsageLimits {
  const mode = String(v.mode) as UsageLimits['mode'];
  if (mode !== 'custom') return { mode };
  const num = (key: string) => String(v[key] ?? '').trim() === '' ? undefined : Number(v[key]);
  return { mode: 'custom', rpm: num('rpm'), tpm: num('tpm'), concurrency: num('concurrency'), maxOutputTokens: num('maxOutputTokens') };
}

function limitsDraft(limits?: UsageLimits, fallback: UsageLimits['mode'] = 'inherit'): FormValues {
  return {
    mode: limits?.mode ?? fallback,
    rpm: limits?.rpm?.toString() ?? '',
    tpm: limits?.tpm?.toString() ?? '',
    concurrency: limits?.concurrency?.toString() ?? '',
    maxOutputTokens: limits?.maxOutputTokens?.toString() ?? '',
  };
}

export function CapacityPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'models.read');
  const canWrite = hasPermission(actor, 'models.write');
  const admin = hasPermission(actor, 'administration.manage');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [editing, setEditing] = useState<
    | { kind: 'defaults'; draft: FormValues }
    | { kind: 'shared'; existing?: SharedCapacity; identifier?: string; draft: FormValues }
    | null
  >(null);

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有容量与保护权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    容量与保护仅供运营管理。
  </EmptyState></div>;

  const defaults = data.settings.limits;
  const effective = (value: UsageLimits) => limitText(value.mode === 'inherit' ? defaults : value);
  const modelName = (id: string) => data.definitions.find(m => m.id === id)?.name ?? id;
  const capacities = data.sharedCapacities ?? [];
  const groups = sharedCapacityGroups(data.services, capacities);

  async function submitEditor(values: FormValues) {
    if (!editing) return;
    setEditing({ ...editing, draft: values });
    if (editing.kind === 'defaults') {
      const outcome = await run('settings.update', { limits: readLimits(values) }, { success: '企业默认保护已更新。' });
      if (outcome.executed) setEditing(null);
    } else {
      const outcome = await run('save.shared-capacity', {
        id: editing.existing?.id,
        ...(!editing.existing && editing.identifier ? { identifier: editing.identifier } : {}),
        name: String(values.name).trim(),
        active: values.active === 'true',
        limits: readLimits(values),
      }, { success: editing.existing ? '共享容量已更新。' : '共享容量已登记。' });
      if (outcome.executed) setEditing(null);
    }
  }

  const content = <div className="stack">
    <PageHead icon="sliders" title="容量与保护" sub="查看企业默认保护、模型服务与模型池保护继承关系，以及共享容量上限。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => onNavigate('monitoring')}>运行监控</button>
        {canWrite && <button type="button" className="btn btn-primary" onClick={() => setEditing({
          kind: 'shared', draft: { name: '', active: 'true', ...limitsDraft(undefined, 'custom') },
        })}>登记共享容量</button>}
      </>} />

    <section className="card">
      <div className="card-head">
        <h2>企业默认使用保护</h2>
        <span className="card-sub">各继承对象按自身边界独立计数，不代表全企业共用一个总计数器。</span>
        {admin && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => setEditing({ kind: 'defaults', draft: limitsDraft(defaults, 'custom') })}>调整默认保护</button></div>}
      </div>
      <div className="card-body">
        <p style={{ fontWeight: 650, color: 'var(--ink)' }}>{limitText(defaults)}</p>
      </div>
    </section>

    <section className="card">
      <div className="card-head"><h2>模型资源保护</h2><span className="card-sub">一次请求需同时满足主体、模型池、服务与共享容量各层约束。</span></div>
      <div className="card-body tight">
        <div className="table-scroll"><table>
          <thead><tr><th scope="col">对象</th><th scope="col">配置方式</th><th scope="col">本级采用上限</th><th scope="col" className="col-actions">跳转</th></tr></thead>
          <tbody>
            {data.services.flatMap(s => [
              <tr key={`s-${s.id}`}>
                <td><div className="cell-main">模型服务 · {s.name}</div><div className="cell-sub">{s.sharedCapacityId ? `共享容量：${s.sharedCapacityId}` : '独立服务'}</div></td>
                <td>{modeText(s.limits)}</td>
                <td className="mono">{effective(s.limits)}</td>
                <td className="col-actions"><button type="button" className="link-btn" onClick={() => onNavigate('models')}>模型服务</button></td>
              </tr>,
              ...s.mappings.map(m => <tr key={`m-${s.id}-${m.definitionId}`}>
                <td><div className="cell-main">服务模型 · {s.name} / {modelName(m.definitionId)}</div></td>
                <td>{modeText(m.limits)}</td>
                <td className="mono">{effective(m.limits)}</td>
                <td className="col-actions"><button type="button" className="link-btn" onClick={() => onNavigate('models')}>模型服务</button></td>
              </tr>),
            ])}
            {data.pools.map(p => <tr key={`p-${p.id}`}>
              <td><div className="cell-main">模型池 · {p.name}</div></td>
              <td>{modeText(p.limits)}</td>
              <td className="mono">{effective(p.limits)}</td>
              <td className="col-actions"><button type="button" className="link-btn" onClick={() => onNavigate('pools')}>模型池</button></td>
            </tr>)}
            {!data.services.length && !data.pools.length && <tr><td className="empty" colSpan={4}>尚未配置模型服务或模型池。</td></tr>}
          </tbody>
        </table></div>
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>共享容量</h2>
        <span className="card-sub">同一底层上游配额登记为多个服务时，绑定同一共享容量组共同计数。</span>
      </div>
      <div className="card-body tight">
        {groups.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">共享容量</th><th scope="col">绑定服务</th><th scope="col">生效上限</th><th scope="col">状态</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{groups.map(group => {
            const registered = capacities.find(c => c.id === group.id);
            return <tr key={group.id}>
              <td><div className="cell-main">{group.name}</div><div className="cell-sub mono">{group.id}</div></td>
              <td>{group.serviceNames.join('、') || '暂无绑定服务'}</td>
              <td className="mono">{group.limits ? limitText(group.limits) : limitText(defaults)}</td>
              <td><Pill tone={group.registered && group.active ? 'ok' : 'neutral'}>{group.registered ? (group.active ? '已启用' : '已停用') : '未登记'}</Pill></td>
              <td className="col-actions">
                {canWrite && <button type="button" className="link-btn" onClick={() => setEditing({
                  kind: 'shared', existing: registered, identifier: registered ? undefined : group.id,
                  draft: { name: registered?.name ?? group.name, active: String(registered?.active ?? true), ...limitsDraft(registered?.limits, 'custom') },
                })}>{registered ? '编辑' : '补登记'}</button>}
              </td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="sliders" title="还没有共享容量组">
          同一上游账号或配额拆成多个服务时，可登记共享容量统一限流保护。
        </EmptyState>}
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog
      title={editing.kind === 'defaults' ? '调整企业默认保护' : editing.existing ? `编辑共享容量 · ${editing.existing.name}` : '登记共享容量'}
      wide
      fields={editing.kind === 'defaults'
        ? limitFields(false)
        : [
          { key: 'name', label: '共享容量名称', required: true },
          { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用（回退企业默认）' }] },
          ...limitFields(true),
        ]}
      initial={editing.draft} submitLabel="预览并保存" onSubmit={submitEditor} onClose={() => setEditing(null)} />}
    {dialog}
  </>;
}
