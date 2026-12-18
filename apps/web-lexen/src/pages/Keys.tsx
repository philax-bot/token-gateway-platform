import { useEffect, useMemo, useState } from 'react';
import { hasPermission, type Member, type PlatformSnapshot } from '@ai-gateway/contracts';
import { DateField } from '../date-field';
import { EditorDialog, type FormValues } from '../editor';
import { KeyDetailsModal, keyPackageNames, ProtocolConnectionGuide } from '../key-guide';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill } from '../ui';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { organizationPath, organizationTree } from '../model-readiness';
import { date, dateTime, defaultExpiry, endOfDay, money, relative, toDateInput, todayStamp } from '../format';

type PublicKey = PlatformSnapshot['keys'][number];

const purposeLabel: Record<string, string> = { personal: '个人日常', project: '项目成员', application: '独立应用' };

export function KeysPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [purpose, setPurpose] = useState('');
  const [organizationId, setOrganizationId] = useState('');
  const [includeChildren, setIncludeChildren] = useState(true);
  const [ownerId, setOwnerId] = useState('');
  const [expiresFrom, setExpiresFrom] = useState('');
  const [expiresTo, setExpiresTo] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [issuing, setIssuing] = useState<{ draft: FormValues } | null>(null);
  const [secret, setSecret] = useState<{ secret: string; key: PublicKey } | null>(null);
  const [managing, setManaging] = useState<{ ids: string[]; bulk: boolean; key?: PublicKey; status: 'active' | 'disabled' | 'revoked'; draft: FormValues } | null>(null);
  const [detailKey, setDetailKey] = useState<{ id: string; guideOnly?: boolean } | null>(null);

  const actor = data.actor as Member;
  const admin = hasPermission(actor, 'administration.manage');
  const projects = data.projects.filter(project => project.status === 'active' && project.memberIds.includes(actor.id));
  const applications = data.applications.filter(application => application.active && (application.ownerId === actor.id || admin));
  const entitlements = data.entitlements.filter(entitlement => entitlement.memberId === actor.id
    && entitlement.status === 'active' && Date.parse(entitlement.expiresAt) > Date.now());
  const chatModels = useMemo(() => data.definitions.filter(d => d.active && (d.kind ?? 'chat') === 'chat').map(d => ({ modelId: d.modelId, name: d.name })), [data.definitions]);
  const [guideModel, setGuideModel] = useState(() => chatModels[0]?.modelId ?? '');
  const selectedModel = chatModels.some(m => m.modelId === guideModel) ? guideModel : (chatModels[0]?.modelId ?? '');

  const memberName = (id: string) => data.members.find(member => member.id === id)?.name ?? id;
  const objectName = (key: PublicKey) => key.purpose === 'application'
    ? data.applications.find(application => application.id === key.subjectId)?.name
    : key.purpose === 'project'
      ? data.projects.find(project => project.id === key.projectId)?.name
      : keyPackageNames(data, key);
  const keyOrgId = (key: PublicKey) => key.purpose === 'application'
    ? data.applications.find(app => app.id === key.subjectId)?.organizationId
    : data.members.find(m => m.id === key.ownerId)?.organizationId;
  const manageable = (key: PublicKey) => admin
    || (key.purpose === 'application'
      ? data.applications.find(app => app.id === key.subjectId)?.ownerId === actor.id
      : key.ownerId === actor.id);

  const visibleKeys = useMemo(() => space === 'personal'
    ? data.keys.filter(key => key.ownerId === actor.id || (key.purpose === 'application' && data.applications.find(app => app.id === key.subjectId)?.ownerId === actor.id))
    : data.keys, [data.keys, data.applications, space, actor.id]);

  const invalidDates = Boolean(expiresFrom && expiresTo && expiresFrom > expiresTo);
  const orgIds = useMemo(() => organizationId
    ? (includeChildren ? organizationTree(data.organizations, organizationId) : new Set([organizationId]))
    : null, [data.organizations, organizationId, includeChildren]);

  const advancedCount = [organizationId, ownerId, expiresFrom, expiresTo].filter(Boolean).length;
  const filterCount = [query.trim(), status, purpose, organizationId, ownerId, expiresFrom, expiresTo].filter(Boolean).length;

  const rows = useMemo(() => visibleKeys
    .filter(() => !invalidDates)
    .filter(key => !orgIds || orgIds.has(keyOrgId(key) ?? ''))
    .filter(key => !ownerId || key.ownerId === ownerId)
    .filter(key => !expiresFrom || toDateInput(key.expiresAt) >= expiresFrom)
    .filter(key => !expiresTo || toDateInput(key.expiresAt) <= expiresTo)
    .filter(key => {
      if (!status) return true;
      const expired = Date.parse(key.expiresAt) <= Date.now();
      if (status === 'expired') return expired;
      if (status === 'active') return key.status === 'active' && !expired;
      return key.status === status;
    })
    .filter(key => !purpose || key.purpose === purpose)
    .filter(key => {
      const needle = query.trim().toLowerCase();
      return !needle || [key.id, key.name, key.masked, memberName(key.ownerId), objectName(key) ?? ''].some(value => value.toLowerCase().includes(needle));
    })
    .slice()
    .sort((a, b) => Number(a.status === 'revoked') - Number(b.status === 'revoked') || b.createdAt.localeCompare(a.createdAt)),
    [visibleKeys, invalidDates, orgIds, ownerId, expiresFrom, expiresTo, status, purpose, query]);

  useEffect(() => { setSelectedIds([]); }, [query, status, purpose, organizationId, includeChildren, ownerId, expiresFrom, expiresTo]);

  const selectable = rows.filter(k => k.status !== 'revoked' && manageable(k));
  const selected = selectable.filter(k => selectedIds.includes(k.id));
  const atLimit = selected.length >= 200;

  function resetFilters() {
    setQuery(''); setStatus(''); setPurpose(''); setOrganizationId(''); setIncludeChildren(true);
    setOwnerId(''); setExpiresFrom(''); setExpiresTo(''); setSelectedIds([]);
  }

  function startIssue() {
    setIssuing({
      draft: {
        name: '', purpose: 'personal', entitlementMode: 'all', entitlementIds: [],
        projectId: projects[0]?.id ?? '', applicationId: applications[0]?.id ?? '',
        expiresAt: defaultExpiry(90),
      },
    });
  }

  async function issue(values: FormValues) {
    setIssuing({ draft: values });
    const target = String(values.purpose);
    const payload: Record<string, unknown> = {
      name: String(values.name).trim(), purpose: target, expiresAt: endOfDay(String(values.expiresAt)),
    };
    if (target === 'personal') {
      if (values.entitlementMode === 'specific') {
        const ids = Array.isArray(values.entitlementIds) ? values.entitlementIds : [];
        if (!ids.length) throw new Error('请至少选择一个允许使用的套餐。');
        payload.entitlementIds = ids;
      }
    } else if (target === 'project') payload.projectId = values.projectId;
    else payload.applicationId = values.applicationId;
    const outcome = await run('key.issue', payload, { success: '密钥已签发。' });
    if (outcome.executed) {
      setIssuing(null);
      if (outcome.result && typeof outcome.result === 'object' && 'secret' in outcome.result) {
        setSecret(outcome.result as { secret: string; key: PublicKey });
      }
    }
  }

  async function changeStatus(values: FormValues) {
    if (!managing) return;
    setManaging({ ...managing, draft: values });
    const { ids, bulk, status: next } = managing;
    const outcome = bulk
      ? await run('keys.status', { ids, status: next, reason: String(values.reason).trim() }, {
        success: next === 'revoked' ? `已批量吊销 ${ids.length} 把密钥。` : `已批量更新 ${ids.length} 把密钥状态。`,
        danger: next === 'revoked',
      })
      : await run('key.status', { id: ids[0], status: next, reason: String(values.reason).trim() }, {
        success: next === 'revoked' ? '密钥已吊销。' : next === 'disabled' ? '密钥已停用。' : '密钥已恢复。',
        danger: next === 'revoked',
      });
    if (outcome.executed) { setManaging(null); if (bulk) setSelectedIds([]); }
  }

  const entitlementOptionHelp = (e: PlatformSnapshot['entitlements'][number]) => {
    const pool = data.pools.find(p => p.id === e.range.poolId)?.name ?? e.range.poolId;
    const bal = data.quotaBatches.filter(b => b.entitlementId === e.id && !b.closedAt && Date.parse(b.expiresAt) > Date.now()).reduce((s, b) => s + b.availableAmount, 0);
    return `${pool} · 余额 ${money(bal)} · 到期 ${date(e.expiresAt)}`;
  };

  const hasKeys = visibleKeys.length > 0;
  const ownerOptions = [...new Set(visibleKeys.map(k => k.ownerId))].map(id => ({ value: id, label: memberName(id) }));

  const list = <div className="stack">
    <PageHead icon="key" title={space === 'operations' ? '全量用途密钥' : '密钥与接入'}
      sub="在线使用不需要密钥；连接编辑器、脚本或工作流时再签发。完整值只在签发后展示一次。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={hasKeys ? <button type="button" className="btn btn-primary" onClick={startIssue}>签发密钥</button> : undefined} />

    <section className="card">
      <div className="card-head">
        <h2>接入密钥</h2>
        <span className="card-sub" role="status">即时筛选 · 显示 {rows.length} / {visibleKeys.length} 把 · 每次批量最多处理 200 把</span>
        {filterCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={resetFilters}>清除筛选</button></div>}
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索</span>
          <input className="input" value={query} placeholder="编号、名称、脱敏标识、所有者或对象" onChange={event => setQuery(event.target.value)} /></label>
        <div className="field"><span className="label">用途</span>
          <Select value={purpose} onChange={setPurpose} options={[
            { value: '', label: '全部用途' },
            { value: 'personal', label: '个人日常' },
            { value: 'project', label: '项目成员' },
            { value: 'application', label: '独立应用' },
          ]} /></div>
        <div className="field"><span className="label">状态</span>
          <Select value={status} onChange={setStatus} options={[
            { value: '', label: '全部状态' },
            { value: 'active', label: '有效' },
            { value: 'disabled', label: '已停用' },
            { value: 'revoked', label: '已吊销' },
            { value: 'expired', label: '已过期' },
          ]} /></div>
      </div>
      <details className="disclosure" style={{ margin: '0 16px 12px' }} open={advancedCount > 0}>
        <summary>按组织、所有者与到期日筛选{advancedCount ? ` · 已设 ${advancedCount} 项` : ''}</summary>
        <div className="editor-grid">
          <div className="field"><span className="label">所属组织</span>
            <Select value={organizationId} onChange={setOrganizationId} options={[
              { value: '', label: '全部组织' },
              ...data.organizations.map(o => ({ value: o.id, label: organizationPath(data.organizations, o.id) })),
            ]} />
          </div>
          <div className="field"><span className="label">所有者</span>
            <Select value={ownerId} onChange={setOwnerId} options={[{ value: '', label: '全部所有者' }, ...ownerOptions]} />
          </div>
          <div className="field"><span className="label">到期日起（北京时间）</span>
            <DateField id="key-exp-from" value={expiresFrom} onChange={setExpiresFrom} compact />
          </div>
          <div className="field"><span className="label">到期日止（北京时间）</span>
            <DateField id="key-exp-to" value={expiresTo} onChange={setExpiresTo} compact />
          </div>
          {organizationId && <label className="check-inline is-full">
            <input type="checkbox" checked={includeChildren} onChange={e => setIncludeChildren(e.target.checked)} />包含下级组织
          </label>}
        </div>
      </details>
      {invalidDates && <div className="notice is-warn" style={{ margin: '0 16px 12px' }} role="alert">起始到期日不能晚于结束到期日，请调整日期。</div>}

      {selectable.length > 0 && <div className="inline-actions" style={{ padding: '8px 16px', borderTop: '1px solid var(--line)', background: 'var(--surface-2)' }}>
        <label className="check-inline">
          <input type="checkbox" aria-label="选择当前结果中的可管理密钥"
            checked={selected.length === Math.min(selectable.length, 200) && selected.length > 0}
            onChange={e => setSelectedIds(e.target.checked ? selectable.slice(0, 200).map(k => k.id) : [])} />
          <span>选择当前结果{selectable.length > 200 ? '（前 200 把）' : ''}</span>
        </label>
        <span className="secondary">已选 {selected.length} 把</span>
        <button type="button" className="btn btn-sm" disabled={!selected.length} onClick={() => setManaging({ ids: selected.map(k => k.id), bulk: true, status: 'disabled', draft: { reason: '' } })}>批量停用</button>
        <button type="button" className="btn btn-sm btn-danger" disabled={!selected.length} onClick={() => setManaging({ ids: selected.map(k => k.id), bulk: true, status: 'revoked', draft: { reason: '' } })}>批量吊销</button>
        {selected.length > 0 && <button type="button" className="link-btn" onClick={() => setSelectedIds([])}>取消选择</button>}
      </div>}

      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr>
            <th scope="col" style={{ width: 36 }}>选</th>
            <th scope="col">名称 / 脱敏标识</th>
            <th scope="col">所有者 / 组织</th>
            <th scope="col">用途 / 对象</th>
            <th scope="col">状态</th>
            <th scope="col">创建 / 到期 / 最近使用</th>
            <th scope="col" className="col-actions">操作</th>
          </tr></thead>
          <tbody>{rows.map(key => {
            const expired = Date.parse(key.expiresAt) <= Date.now();
            const canMod = manageable(key);
            const checked = selectedIds.includes(key.id);
            const orgId = keyOrgId(key);
            return <tr key={key.id}>
              <td>
                <input type="checkbox" aria-label={`选择密钥 ${key.name}`}
                  disabled={!canMod || key.status === 'revoked' || (atLimit && !checked)}
                  checked={checked}
                  onChange={e => setSelectedIds(prev => e.target.checked ? [...new Set([...prev, key.id])] : prev.filter(id => id !== key.id))} />
              </td>
              <td><div className="cell-main">{key.name}</div><div className="cell-sub mono">{key.masked}</div></td>
              <td>
                <div className="cell-main">{memberName(key.ownerId)}</div>
                <div className="cell-sub">{orgId ? organizationPath(data.organizations, orgId) : '未归属组织'}</div>
              </td>
              <td><div className="cell-main">{purposeLabel[key.purpose] ?? key.purpose}</div><div className="cell-sub">{objectName(key) ?? '—'}</div></td>
              <td><Pill tone={key.status === 'revoked' ? 'bad' : key.status === 'disabled' ? 'neutral' : expired ? 'warn' : 'ok'}>
                {key.status === 'revoked' ? '已吊销' : key.status === 'disabled' ? '已停用' : expired ? '已过期' : '有效'}
              </Pill></td>
              <td className="nowrap">
                <div className="cell-sub mono">创建 {date(key.createdAt)} · 到期 {date(key.expiresAt)}</div>
                <div className="cell-sub">{key.lastUsedAt ? `最近使用 ${dateTime(key.lastUsedAt)}` : `尚未使用 · ${expired ? '已过期' : relative(key.expiresAt)}`}</div>
              </td>
              <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="link-btn" onClick={() => setDetailKey({ id: key.id, guideOnly: false })}>详情与接入</button>
                {key.status === 'active' && canMod && <button type="button" className="link-btn" onClick={() => setManaging({ ids: [key.id], bulk: false, key, status: 'disabled', draft: { reason: '' } })}>停用</button>}
                {key.status === 'disabled' && canMod && <button type="button" className="link-btn" onClick={() => setManaging({ ids: [key.id], bulk: false, key, status: 'active', draft: { reason: '' } })}>恢复</button>}
                {key.status !== 'revoked' && canMod && <button type="button" className="link-btn is-danger" onClick={() => setManaging({ ids: [key.id], bulk: false, key, status: 'revoked', draft: { reason: '' } })}>吊销</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="key" title={hasKeys ? '没有符合条件的密钥' : '还没有接入密钥'}
          actions={hasKeys ? <button type="button" className="btn" onClick={resetFilters}>清除筛选</button>
            : <button type="button" className="btn btn-primary" onClick={startIssue}>签发第一把密钥</button>}>
          {hasKeys ? '调整筛选条件，或清除后查看全部密钥。' : '在线使用无需创建；需要连接编辑器、脚本或工作流时再签发。密钥只在签发后展示一次完整值。'}
        </EmptyState>}
      </div>
    </section>

    <section className="card" aria-labelledby="guide-title">
      <div className="card-head">
        <h2 id="guide-title">工具与 API 接入指引</h2>
        <span className="card-sub">点击任一密钥的「详情与接入」可按该密钥实际授权模型生成示例。</span>
      </div>
      <div className="card-body">
        <ProtocolConnectionGuide models={chatModels} selected={selectedModel} onSelect={setGuideModel} onToast={onToast} />
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{list}</div></div>
    : list}

    {issuing && !previewing && <EditorDialog title="签发用途密钥" fields={[
      { key: 'name', label: '密钥名称', required: true, placeholder: '例如：VS Code 接入', help: '用于识别密钥用途，不会展示给调用方。' },
      { key: 'purpose', label: '扣费用途', type: 'choice', required: true, onChange: () => ({ entitlementMode: 'all', entitlementIds: [] }), options: [
        { value: 'personal', label: '个人日常', help: '使用你自己的个人额度与模型范围。' },
        { value: 'project', label: '项目成员', help: `从项目预算扣费；当前可签发 ${projects.length} 个项目。`, disabled: projects.length === 0 },
        { value: 'application', label: '独立应用', help: `应用独立额度；当前可签发 ${applications.length} 个应用。`, disabled: applications.length === 0 },
      ] },
      { key: 'projectId', label: '项目', type: 'select', required: true, show: values => values.purpose === 'project',
        options: projects.map(project => ({ value: project.id, label: project.name })) },
      { key: 'applicationId', label: '应用', type: 'select', required: true, show: values => values.purpose === 'application',
        options: applications.map(application => ({ value: application.id, label: `${application.name}（${application.billingMode === 'accounting' ? '记账' : '独立额度'}）` })) },
      { key: 'entitlementMode', label: '套餐范围', type: 'choice', required: true, show: values => values.purpose === 'personal', options: [
        { value: 'all', label: '全部有效套餐', help: '包含后续新开通的套餐，自动跟随。' },
        { value: 'specific', label: '仅指定套餐', help: '密钥只使用选中的套餐，适合隔离用途。' },
      ] },
      { key: 'entitlementIds', label: '套餐', type: 'multiple', required: true, show: values => values.purpose === 'personal' && values.entitlementMode === 'specific',
        options: entitlements.map(entitlement => ({ value: entitlement.id, label: entitlement.planSnapshot.name, help: entitlementOptionHelp(entitlement) })),
        help: entitlements.length ? '只列出你名下仍然有效的权益。' : '当前账号暂无有效个人套餐，请先开通。' },
      { key: 'expiresAt', label: '到期日（北京时间）', type: 'date', required: true, help: '到期日 23:59 失效；到期后密钥不能恢复，只能重新签发。' },
    ]} initial={issuing.draft} submitLabel="签发密钥" note="签发后会展示一次完整密钥；取消影响预览可返回修改。"
      onSubmit={issue} onClose={() => setIssuing(null)} wide />}

    {managing && !previewing && <EditorDialog
      title={managing.bulk
        ? (managing.status === 'revoked' ? `批量吊销 ${managing.ids.length} 把密钥` : `批量停用 ${managing.ids.length} 把密钥`)
        : (managing.status === 'revoked' ? '吊销密钥' : managing.status === 'disabled' ? '停用密钥' : '恢复密钥')}
      fields={[{ key: 'reason', label: '处理原因', type: 'textarea', required: true, help: '原因会写入审计记录，同事与后续运营会看到。' }]}
      initial={managing.draft}
      submitLabel={managing.status === 'revoked' ? '预览吊销影响' : managing.status === 'disabled' ? '预览停用影响' : '恢复密钥'}
      submitTone={managing.status === 'revoked' ? 'danger' : 'primary'}
      note={managing.status === 'revoked' ? '吊销不可恢复。' : '变更立即生效。'}
      onSubmit={changeStatus} onClose={() => setManaging(null)} />}

    {secret && <Modal title="密钥已签发" subtitle="完整密钥仅显示这一次，请立即保存到凭据管理工具。" icon="key" onClose={() => setSecret(null)} footer={<>
      <span className="foot-note">关闭后无法再次查看完整值。</span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={() => {
          navigator.clipboard?.writeText(secret.secret).then(() => onToast('已复制完整密钥。')).catch(() => onToast('复制失败，请手动选中复制。'));
        }}>复制密钥</button>
        <button type="button" className="btn btn-primary" onClick={() => { const id = secret.key.id; setSecret(null); setDetailKey({ id, guideOnly: true }); }}>我已保存，查看接入指引</button>
      </div>
    </>}>
      <code className="key-secret">{secret.secret}</code>
      <section className="detail-group">
        <div className="detail-head">密钥摘要</div>
        <dl className="detail-list">
          <div><dt>名称</dt><dd>{secret.key.name}</dd></div>
          <div><dt>扣费用途</dt><dd>{purposeLabel[secret.key.purpose]}</dd></div>
          <div><dt>脱敏标识</dt><dd className="mono">{secret.key.masked}</dd></div>
          <div><dt>到期时间</dt><dd className="mono">{date(secret.key.expiresAt)}</dd></div>
        </dl>
      </section>
      <div className="notice is-warn">不要将密钥写入代码仓库、聊天记录或截图；怀疑泄露时请立即吊销并重新签发。</div>
    </Modal>}

    {detailKey && <KeyDetailsModal keyId={detailKey.id} data={data} guideOnly={detailKey.guideOnly} onClose={() => setDetailKey(null)} onToast={onToast} />}
    {dialog}
  </>;
}
