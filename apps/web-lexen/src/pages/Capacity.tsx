import { useMemo, useState } from 'react';
import {
  hasPermission, sharedCapacityGroups,
  type Member, type PlatformSnapshot, type SharedCapacity, type UsageLimits,
} from '@ai-gateway/contracts';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { todayStamp } from '../format';

const modeText = (value: UsageLimits) => value.mode === 'inherit' ? '继承企业默认' : value.mode === 'none' ? '本级不额外限制' : '自定义本级上限';
const limitText = (value: UsageLimits) => value.mode === 'none' ? '本级不额外限制'
  : [['RPM', value.rpm], ['TPM', value.tpm], ['并发', value.concurrency], ['单次输出 Token', value.maxOutputTokens]]
    .filter(([, v]) => v !== undefined)
    .map(([label, v]) => `${label} ${Number(v).toLocaleString('zh-CN')}`).join(' · ') || '未设置数值上限';
const sourceLabel = (value: UsageLimits) => value.mode === 'inherit' ? '来源：企业默认保护' : value.mode === 'custom' ? '来源：当前对象配置' : '来源：本级放行（受其他层级约束）';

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
  const nav = useNav();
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

  const capacities = data.sharedCapacities ?? [];
  const groups = useMemo(() => sharedCapacityGroups(data.services, capacities), [data.services, capacities]);
  const unregisteredIds = useMemo(() => groups.filter(g => !g.registered).map(g => g.id), [groups]);
  const sharedName = (id: string) => {
    const cap = capacities.find(c => c.id === id);
    if (!cap) return `未登记标识（${id}）`;
    return cap.active ? cap.name : `${cap.name}（已停用）`;
  };

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有容量与保护权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    容量与保护仅供运营管理。
  </EmptyState></div>;

  const defaults = data.settings.limits;
  const effective = (value: UsageLimits) => limitText(value.mode === 'inherit' ? defaults : value);
  const modelName = (id: string) => data.definitions.find(m => m.id === id)?.name ?? id;

  async function submitEditor(values: FormValues) {
    if (!editing) return;
    setEditing({ ...editing, draft: values });
    if (editing.kind === 'defaults') {
      const outcome = await run('settings.update', { limits: readLimits(values) }, { success: '企业默认保护已更新。' });
      if (outcome.executed) setEditing(null);
    } else {
      const chosenIdentifier = editing.identifier ?? (String(values.existingIdentifier ?? '').trim() || undefined);
      const outcome = await run('save.shared-capacity', {
        id: editing.existing?.id,
        ...(!editing.existing && chosenIdentifier ? { identifier: chosenIdentifier } : {}),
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
          kind: 'shared', draft: { existingIdentifier: '', name: '', active: 'true', ...limitsDraft(undefined, 'custom') },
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
          <thead><tr><th scope="col">对象</th><th scope="col">关联范围</th><th scope="col">配置方式</th><th scope="col">本级采用上限</th><th scope="col" className="col-actions">编辑</th></tr></thead>
          <tbody>
            {data.services.flatMap(s => [
              <tr key={`s-${s.id}`}>
                <td>
                  <div className="cell-main">模型服务 · {s.name}</div>
                  <div className="cell-sub">{s.sharedCapacityId ? `共享容量：${sharedName(s.sharedCapacityId)}` : '独立服务'}</div>
                </td>
                <td>{s.mappings.length} 个映射模型</td>
                <td>{modeText(s.limits)}</td>
                <td>
                  <div className="mono">{effective(s.limits)}</div>
                  <div className="cell-sub">{sourceLabel(s.limits)}</div>
                </td>
                <td className="col-actions"><button type="button" className="link-btn" onClick={() => nav.navigate('models', { targetId: s.id })}>调整服务</button></td>
              </tr>,
              ...s.mappings.map(m => <tr key={`m-${s.id}-${m.definitionId}`}>
                <td><div className="cell-main">服务模型 · {s.name} / {modelName(m.definitionId)}</div></td>
                <td className="mono">{m.upstreamModel}</td>
                <td>{modeText(m.limits)}</td>
                <td>
                  <div className="mono">{effective(m.limits)}</div>
                  <div className="cell-sub">{sourceLabel(m.limits)}</div>
                </td>
                <td className="col-actions"><button type="button" className="link-btn" onClick={() => nav.navigate('models', { targetId: s.id })}>调整映射</button></td>
              </tr>),
            ])}
            {data.pools.map(p => <tr key={`p-${p.id}`}>
              <td><div className="cell-main">模型池 · {p.name}</div></td>
              <td>{p.entries.length} 条来源 · {p.capacities?.filter(c => c.tier !== 'shared').length ?? 0} 项容量隔离</td>
              <td>{modeText(p.limits)}</td>
              <td>
                <div className="mono">{effective(p.limits)}</div>
                <div className="cell-sub">{sourceLabel(p.limits)}</div>
              </td>
              <td className="col-actions"><button type="button" className="link-btn" onClick={() => nav.navigate('pools', { targetId: p.id })}>调整模型池</button></td>
            </tr>)}
            {!data.services.length && !data.pools.length && <tr><td className="empty" colSpan={5}>尚未配置模型服务或模型池。</td></tr>}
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
            const effLimits = group.limits ? limitText(group.limits) : limitText(defaults);
            const effSource = !group.registered
              ? '来源：未登记，回退企业默认保护'
              : !group.active
                ? '来源：已停用，回退企业默认保护'
                : group.limits
                  ? '来源：共享容量配置'
                  : '来源：继承企业默认保护';
            return <tr key={group.id}>
              <td><div className="cell-main">{group.name}</div><div className="cell-sub mono">{group.id}</div></td>
              <td>{group.serviceNames.join('、') || '暂无绑定服务'}</td>
              <td>
                <div className="mono">{effLimits}</div>
                <div className="cell-sub">{effSource}</div>
              </td>
              <td>
                <Pill tone={group.registered && group.active ? 'ok' : 'warn'}>
                  {group.registered ? (group.active ? '已启用' : '已停用 · 回退企业默认') : '未登记 · 继承企业默认'}
                </Pill>
              </td>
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

    <div className="notice is-info">
      共享容量用于表达多个模型服务背后的同一上游账号或同一配额池；停用或未登记的共享容量标识仍按同一组共同计数，但上限回退至企业默认保护。
    </div>

    <div className="row" style={{ gap: 10, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('models')}>管理模型服务</button>
      <button type="button" className="btn btn-sm" onClick={() => onNavigate('pools')}>管理模型池</button>
    </div>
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
          ...(!editing.existing && !editing.identifier && unregisteredIds.length > 0 ? [{
            key: 'existingIdentifier',
            label: '沿用现有未登记标识（可选）',
            type: 'select',
            options: [
              { value: '', label: '新建独立标识' },
              ...unregisteredIds.map(id => ({ value: id, label: `${id}（已有服务绑定）` })),
            ],
            help: '若已有模型服务使用了历史未登记标识，选择该标识即可为其补登记名称与上限。',
          } as FieldSpec] : []),
          { key: 'name', label: '共享容量名称', required: true },
          { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用（回退企业默认）' }] },
          ...limitFields(true),
        ]}
      initial={editing.draft} submitLabel="预览并保存" onSubmit={submitEditor} onClose={() => setEditing(null)} />}
    {dialog}
  </>;
}
