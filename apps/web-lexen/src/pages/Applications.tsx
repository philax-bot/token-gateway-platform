import { useEffect, useMemo, useState } from 'react';
import {
  hasPermission, QUOTA_FOREVER, type Application, type ApplicationActivity, type ApplicationDetail, type Member, type PlatformSnapshot,
} from '@ai-gateway/contracts';
import { applicationActivity, applicationDetail } from '../api';
import { EditorDialog, type FieldSpec, type FormValues } from '../editor';
import { KeyDetailsModal } from '../key-guide';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, OutcomePill, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { limitFields, limitInitial, readLimits } from '../limit-fields';
import { organizationPath, readyPoolModelIds } from '../model-readiness';
import {
  auditActionLabel, date, dateTime, defaultExpiry, endOfDay, integer, isPermanentExpiry,
  isResponsibleForApproval, labelBillable, money, toDateInput, todayStamp,
} from '../format';

type Key = PlatformSnapshot['keys'][number];
const live = (batch: { closedAt?: string | null; expiresAt: string }) => !batch.closedAt && Date.parse(batch.expiresAt) > Date.now();
const sum = (values: number[]) => Number(values.reduce((total, value) => total + value, 0).toFixed(6));
const keyValid = (k: Key) => k.status === 'active' && Date.parse(k.expiresAt) > Date.now();
const keyExpiringSoon = (k: Key) => keyValid(k) && Date.parse(k.expiresAt) - Date.now() <= 7 * 86_400_000;

export function ApplicationsPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [staleWarning, setStaleWarning] = useState('');
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState('');
  const [scope, setScope] = useState('');
  const [activity, setActivity] = useState<Record<string, ApplicationActivity> | null>(null);
  const [activityError, setActivityError] = useState('');
  const [activityTick, setActivityTick] = useState(0);
  const [secret, setSecret] = useState<{ secret: string; key: Key } | null>(null);
  const [keyDetailModal, setKeyDetailModal] = useState<{ keyId: string; guideOnly?: boolean } | null>(null);
  const [editor, setEditor] = useState<
    | { kind: 'app'; existing?: Application; draft: FormValues }
    | { kind: 'fund'; app: Application; draft: FormValues }
    | { kind: 'key'; app: Application; draft: FormValues }
    | { kind: 'keyStatus'; key: Key; next: 'active' | 'disabled' | 'revoked'; draft: FormValues }
    | { kind: 'quotaChange'; app: Application; batchId: string; op: 'extend' | 'reclaim'; draft: FormValues }
    | { kind: 'request'; reqKind: 'application_create' | 'application_quota' | 'application_billing' | 'application_extend'; appId?: string; batchId?: string; title: string; draft: FormValues }
    | null
  >(null);

  const actor = data.actor as Member;
  const admin = hasPermission(actor, 'administration.manage');
  const canFund = hasPermission(actor, 'finance.write');
  const isOps = space === 'operations';
  const ownerName = (id: string) => data.members.find(m => m.id === id)?.name ?? id;

  useEffect(() => {
    if (!nav.targetId) return;
    const found = data.applications.find(a => a.id === nav.targetId);
    if (found) { setSelectedId(found.id); setStaleWarning(''); }
    else setStaleWarning(`未找到应用 ${nav.targetId}（可能已无可见权限或已被移除）。`);
    nav.clearTarget();
  }, [nav.targetId, data.applications]);

  useEffect(() => {
    if (!data.applications.length) { setActivity({}); setActivityError(''); return; }
    let alive = true;
    setActivityError('');
    applicationActivity()
      .then(v => { if (alive) setActivity(v); })
      .catch(e => { if (alive) { setActivity(null); setActivityError(e instanceof Error ? e.message : '应用调用状态读取失败'); } });
    return () => { alive = false; };
  }, [data.revision, data.applications.length, activityTick]);

  const appKeys = (id: string) => data.keys.filter(k => k.subjectType === 'application' && k.subjectId === id);
  const activeKeys = (id: string) => appKeys(id).filter(keyValid);
  const balanceOf = (app: Application) => sum(data.quotaBatches.filter(b => b.purpose === 'application' && b.sourceId === app.id && live(b) && Boolean(b.accounting) === (app.billingMode === 'accounting')).map(b => b.availableAmount));
  const seesKeys = (app: Application) => hasPermission(actor, 'audit.read') || app.ownerId === actor.id;
  const seesFunds = (app: Application) => hasPermission(actor, 'finance.read') || app.ownerId === actor.id;

  const paused = data.applications.filter(a => !a.active).length;
  const noKeyCount = data.applications.filter(a => seesKeys(a) && !activeKeys(a.id).length).length;
  const pendingCount = data.approvals.filter(a => a.kind.startsWith('application_') && ['pending', 'approved', 'failed'].includes(a.status) && (isResponsibleForApproval(data, a) || a.applicantId === actor.id)).length;

  const filterCount = [query.trim(), stateFilter, scope].filter(Boolean).length;
  const rows = useMemo(() => data.applications.filter(a => {
    if (stateFilter === 'active' && !a.active) return false;
    if (stateFilter === 'paused' && a.active) return false;
    if (stateFilter === 'nokey' && (!seesKeys(a) || activeKeys(a.id).length > 0)) return false;
    if (stateFilter === 'nobalance' && (!seesFunds(a) || a.billingMode === 'accounting' || balanceOf(a) > 0)) return false;
    if (scope === 'owned' && a.ownerId !== actor.id) return false;
    const needle = query.trim().toLowerCase();
    return !needle || `${a.name} ${a.description ?? ''} ${ownerName(a.ownerId)}`.toLowerCase().includes(needle);
  }).slice().sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'zh-CN')), [data.applications, stateFilter, scope, query, actor.id]);

  function openAppEditor(existing?: Application) {
    const defaultPool = data.settings.personalDefaultPoolId
      ?? data.pools.find(p => readyPoolModelIds(data, p.id).length > 0)?.id
      ?? data.pools[0]?.id ?? '';
    setEditor({
      kind: 'app', existing,
      draft: existing ? {
        name: existing.name, description: existing.description ?? '', ownerId: [existing.ownerId],
        handoffKeys: 'revoke', organizationId: existing.organizationId,
        billingMode: existing.billingMode ?? 'accounting',
        completionChannelId: existing.completionChannelId ?? '',
        poolId: existing.range.poolId, rangeMode: existing.range.mode, definitionIds: existing.range.definitionIds,
        active: String(existing.active),
        ...limitInitial('app', existing.limits),
      } : {
        name: '', description: '', ownerId: [actor.id], organizationId: data.actor.organizationId || data.organizations[0]?.id || '',
        billingMode: 'accounting', initialAmount: '', validity: 'permanent', expiresAt: defaultExpiry(90),
        completionChannelId: '',
        poolId: defaultPool, rangeMode: 'follow', definitionIds: [], active: 'true',
        ...limitInitial('app'),
      },
    });
  }

  async function handleSubmit(values: FormValues) {
    if (!editor) return;
    setEditor({ ...editor, draft: values });
    if (editor.kind === 'app') {
      const owner = Array.isArray(values.ownerId) ? values.ownerId[0] : String(values.ownerId ?? '');
      const mode = editor.existing ? (editor.existing.billingMode ?? 'accounting') : String(values.billingMode);
      const ownerChanged = Boolean(editor.existing && owner !== editor.existing.ownerId);
      const revokingKeys = ownerChanged && values.handoffKeys === 'revoke' && appKeys(editor.existing!.id).length > 0;
      const payload: Record<string, unknown> = {
        id: editor.existing?.id,
        name: String(values.name).trim(),
        description: String(values.description ?? '').trim(),
        ownerId: owner,
        organizationId: values.organizationId,
        billingMode: mode,
        handoffKeys: values.handoffKeys,
        ...(admin ? { completionChannelId: values.completionChannelId || null } : {}),
        range: { poolId: values.poolId, mode: values.rangeMode, definitionIds: values.rangeMode === 'specific' ? values.definitionIds : [] },
        active: values.active === 'true',
        limits: readLimits('app', values),
      };
      if (!editor.existing && mode === 'quota') {
        payload.initialAmount = Number(values.initialAmount);
        payload.expiresAt = values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt));
      }
      const outcome = await run('save.application', payload, {
        success: editor.existing ? '应用已更新。' : '独立应用已创建。',
        danger: revokingKeys,
      });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'fund') {
      const outcome = await run('application.fund', {
        applicationId: editor.app.id,
        amount: Number(values.amount),
        expiresAt: values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt)),
        reason: String(values.reason).trim(),
      }, { success: '应用额度已发放。' });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'key') {
      const outcome = await run('key.issue', {
        name: String(values.name).trim(), purpose: 'application', applicationId: editor.app.id,
        expiresAt: endOfDay(String(values.expiresAt)),
      }, { success: '应用密钥已签发。' });
      if (outcome.executed) {
        setEditor(null);
        if (outcome.result && typeof outcome.result === 'object' && 'secret' in outcome.result) {
          setSecret(outcome.result as { secret: string; key: Key });
        }
      }
    } else if (editor.kind === 'keyStatus') {
      const outcome = await run('key.status', { id: editor.key.id, status: editor.next, reason: String(values.reason).trim() }, {
        success: editor.next === 'revoked' ? '密钥已吊销。' : '密钥状态已更新。', danger: editor.next === 'revoked',
      });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'quotaChange') {
      const isExtend = editor.op === 'extend';
      const outcome = await run(`application.${editor.op}`, {
        applicationId: editor.app.id, batchId: editor.batchId,
        ...(isExtend ? { expiresAt: values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt)) } : { amount: Number(values.amount) }),
        reason: String(values.reason).trim(),
      }, { success: isExtend ? '应用额度有效期已延长。' : '应用额度已回收。', danger: !isExtend });
      if (outcome.executed) setEditor(null);
    } else if (editor.kind === 'request') {
      const owner = Array.isArray(values.ownerId) ? values.ownerId[0] : String(values.ownerId ?? '');
      const accountingCreate = editor.reqKind === 'application_create' && values.billingMode === 'accounting';
      const outcome = await run('approval.submit', {
        kind: editor.reqKind, objectId: editor.appId ?? null, batchId: editor.batchId,
        name: editor.reqKind === 'application_create' ? String(values.name ?? '').trim() : '',
        billingMode: editor.reqKind === 'application_create' ? values.billingMode : undefined,
        ownerId: owner || actor.id,
        organizationId: values.organizationId || actor.organizationId,
        amount: editor.reqKind === 'application_extend' || accountingCreate ? 0 : Number(values.amount || 0),
        expiresAt: accountingCreate || values.validity === 'permanent' ? QUOTA_FOREVER : endOfDay(String(values.expiresAt)),
        scenario: String(values.scenario).trim(), reason: String(values.reason).trim(),
      }, { success: '应用申请已提交。' });
      if (outcome.executed) {
        setEditor(null);
        if (editor.reqKind === 'application_create' && outcome.result && typeof outcome.result === 'object' && 'id' in outcome.result) {
          nav.navigate('approvals', { space: 'personal', targetId: String((outcome.result as { id: string }).id) });
        }
      }
    }
  }

  const appFields = (values: FormValues): FieldSpec[] => {
    const existing = editor?.kind === 'app' ? editor.existing : undefined;
    const readyPools = data.pools.filter(p => readyPoolModelIds(data, p.id).length > 0 || p.id === values.poolId);
    const readyDefs = readyPoolModelIds(data, String(values.poolId ?? ''))
      .map(id => data.definitions.find(d => d.id === id))
      .filter((d): d is NonNullable<typeof d> => Boolean(d));
    const ownerChanged = !!existing && (Array.isArray(values.ownerId) ? values.ownerId[0] : values.ownerId) !== existing.ownerId;
    const channels = data.notificationChannels ?? [];
    return [
      { key: 'name', label: '应用名称', required: true, placeholder: '例如：合同审查服务' },
      { key: 'ownerId', label: '应用负责人', type: 'person', personScope: 'owner', multiplePeople: false, required: true },
      { key: 'handoffKeys', label: '交接负责人时的现有密钥', type: 'choice', required: true, show: () => ownerChanged, options: [
        { value: 'revoke', label: '吊销旧密钥并重新签发', help: '推荐：旧负责人可能保留过完整密钥。' },
        { value: 'preserve', label: '保留旧密钥继续使用', help: '只交接管理权限，不中断现有调用。' },
      ] },
      { key: 'organizationId', label: '归属组织', type: 'select', required: true, options: data.organizations.map(o => ({ value: o.id, label: organizationPath(data.organizations, o.id) })) },
      ...(!existing ? [
        { key: 'billingMode', label: '计费模式', type: 'choice' as const, required: true, options: [
          { value: 'accounting', label: '记账模式', help: '0 元起用，余额可为负，不因余额不足停用。' },
          { value: 'quota', label: '额度模式', help: '按有效批次控制余额，用完即停。' },
        ] },
        { key: 'initialAmount', label: '初始额度（元）', type: 'number' as const, required: true, min: 0, step: '0.01', show: (v: FormValues) => v.billingMode === 'quota' },
        { key: 'validity', label: '额度有效期', type: 'choice' as const, required: true, show: (v: FormValues) => v.billingMode === 'quota', options: [{ value: 'permanent', label: '长期有效' }, { value: 'dated', label: '指定到期日' }] },
        { key: 'expiresAt', label: '到期日', type: 'date' as const, required: true, show: (v: FormValues) => v.billingMode === 'quota' && v.validity !== 'permanent' },
      ] : []),
      { key: 'description', label: '接入用途', type: 'textarea', placeholder: '简述业务系统接入场景' },
      {
        key: 'poolId', label: '模型池', type: 'select', required: true,
        options: (readyPools.length ? readyPools : data.pools).map(p => ({ value: p.id, label: `${p.name}（${readyPoolModelIds(data, p.id).length} 个就绪模型）` })),
        onChange: () => ({ definitionIds: [] }),
      },
      { key: 'rangeMode', label: '模型范围', type: 'choice', required: true, options: [
        { value: 'follow', label: '跟随模型池', help: `当前包含 ${readyDefs.length} 个就绪开放模型。` },
        { value: 'specific', label: '仅指定模型', help: '只包含勾选的模型。' },
      ] },
      { key: 'definitionIds', label: '指定模型', type: 'multiple', required: true, show: v => v.rangeMode === 'specific',
        options: readyDefs.map(m => ({ value: m.id, label: m.name, help: m.modelId })) },
      ...(admin ? [{
        key: 'completionChannelId', label: '视频任务完成回调（Webhook）', type: 'select' as const,
        options: [{ value: '', label: '不配置回调' }, ...channels.map(ch => ({ value: ch.id, label: `${ch.name}${ch.active ? '' : '（已停用）'}` }))],
        help: '异步视频任务完成或失败时自动推送到所选 Webhook 接收端。',
      }] : []),
      { key: 'active', label: '状态', type: 'choice', required: true, options: [{ value: 'true', label: '启用' }, { value: 'false', label: '暂停' }] },
      ...limitFields('app', '应用整体保护'),
    ];
  };

  const selectedApp = selectedId ? data.applications.find(a => a.id === selectedId) : undefined;

  const listView = <div className="stack">
    <PageHead icon="globe" title={isOps ? '应用' : '我的应用'}
      sub="应用支持记账与额度两种模式，使用独立 Key 接入，不借用负责人的个人或项目额度。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{isOps ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={isOps && admin
        ? <button type="button" className="btn btn-primary" onClick={() => openAppEditor()}>创建应用</button>
        : !isOps
          ? <button type="button" className="btn btn-primary" onClick={() => setEditor({
            kind: 'request', reqKind: 'application_create', title: '申请创建独立应用',
            draft: { name: '', ownerId: [actor.id], organizationId: actor.organizationId, billingMode: 'accounting', amount: '200', validity: 'permanent', expiresAt: defaultExpiry(90), scenario: '', reason: '' },
          })}>申请创建应用</button>
          : undefined} />

    {staleWarning && <div className="notice is-warn" role="status">{staleWarning}</div>}
    {activityError && <div className="notice is-warn" role="alert">
      {activityError}（部分调用状态显示为未知）<button type="button" className="link-btn" onClick={() => setActivityTick(t => t + 1)}>重试</button>
    </div>}

    <StatStrip cells={[
      { label: '应用总数', value: integer(data.applications.length), note: '权限内可见' },
      { label: '已暂停', value: integer(paused), note: '暂停期间不接受调用', tone: paused ? 'alert' : undefined },
      { label: '无有效密钥', value: integer(noKeyCount), note: '可查看密钥的应用中', tone: noKeyCount ? 'alert' : undefined },
      { label: '应用申请中', value: integer(pendingCount), note: '待你处理或我发起的', tone: pendingCount ? 'alert' : undefined },
    ]} />

    <section className="card">
      <div className="card-head">
        <h2>独立应用</h2>
        <span className="card-sub" role="status">即时筛选 · 显示 {rows.length} / {data.applications.length} 个应用</span>
        {filterCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setStateFilter(''); setScope(''); }}>清除筛选</button></div>}
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索</span>
          <input className="input" value={query} placeholder="名称、接入用途或负责人" onChange={e => setQuery(e.target.value)} /></label>
        <div className="field"><span className="label">状态</span>
          <Select value={stateFilter} onChange={setStateFilter} options={[
            { value: '', label: '全部状态' },
            { value: 'active', label: '已启用' },
            { value: 'paused', label: '已暂停' },
            { value: 'nokey', label: '无有效密钥' },
            { value: 'nobalance', label: '额度模式余额不足' },
          ]} /></div>
        <div className="field"><span className="label">负责人</span>
          <Select value={scope} onChange={setScope} options={[
            { value: '', label: '全部负责人' },
            { value: 'owned', label: '我负责的' },
          ]} /></div>
      </div>
      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">应用</th><th scope="col">接入状态</th><th scope="col">负责人</th><th scope="col">模式 / 余额</th><th scope="col">有效密钥</th><th scope="col">最近调用</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{rows.map(app => {
            const keys = activeKeys(app.id);
            const allK = appKeys(app.id);
            const earliestKeyExp = keys.slice().sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))[0]?.expiresAt;
            const bal = balanceOf(app);
            const hist = activity?.[app.id];
            const noKey = seesKeys(app) && !keys.length;
            const noBal = seesFunds(app) && app.billingMode !== 'accounting' && bal <= 0;
            const lastFailed = hist?.lastCall && hist.lastFailure && hist.lastCall.requestId === hist.lastFailure.requestId;
            const lastCancelled = hist?.lastCall?.outcome === 'client_cancelled';
            const statusPill = !app.active ? { tone: 'neutral' as const, label: '已暂停' }
              : noKey ? { tone: 'warn' as const, label: '无有效密钥' }
                : noBal ? { tone: 'bad' as const, label: '无可用额度' }
                  : activityError ? { tone: 'neutral' as const, label: '调用状态未知' }
                    : lastFailed ? { tone: 'bad' as const, label: '最近调用失败' }
                      : lastCancelled ? { tone: 'warn' as const, label: '最近调用已取消' }
                        : hist?.lastSuccess ? { tone: 'ok' as const, label: '已接通' }
                          : { tone: 'info' as const, label: '等待首次调用' };
            return <tr key={app.id} className="is-clickable" onClick={() => setSelectedId(app.id)}>
              <td><div className="cell-main">{app.name}</div><div className="cell-sub">{app.description || '无说明'}</div></td>
              <td>
                <Pill tone={statusPill.tone}>{statusPill.label}</Pill>
                {lastFailed && hist?.lastSuccess && <div className="cell-sub">曾成功接通</div>}
              </td>
              <td><div className="cell-main">{ownerName(app.ownerId)}</div>{app.ownerId === actor.id && <div className="cell-sub">我负责</div>}</td>
              <td>
                <div className="cell-main">{app.billingMode === 'accounting' ? '记账模式' : '额度模式'}</div>
                <div className="cell-sub mono">{seesFunds(app) ? `${money(bal)}${app.billingMode === 'accounting' ? ' · 允许负余额' : ''}` : '余额不可见'}</div>
              </td>
              <td className="mono">
                {seesKeys(app) ? <>
                  <div>{keys.length} 把</div>
                  <div className="cell-sub">{earliestKeyExp ? `最早 ${date(earliestKeyExp)} 到期` : allK.length ? `已失效 ${allK.length} 把` : '从未签发'}</div>
                </> : '无权限'}
              </td>
              <td className="mono">{activityError ? '未知' : hist?.lastCall ? dateTime(hist.lastCall.completedAt) : '无调用'}</td>
              <td className="col-actions" onClick={e => e.stopPropagation()}><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="link-btn" onClick={() => setSelectedId(app.id)}>进入接入</button>
                {app.active && app.billingMode !== 'accounting' && (canFund || app.ownerId === actor.id) && (
                  <button type="button" className="link-btn" onClick={() => canFund
                    ? setEditor({ kind: 'fund', app, draft: { amount: '', validity: 'permanent', expiresAt: defaultExpiry(90), reason: '' } })
                    : setEditor({ kind: 'request', reqKind: 'application_quota', appId: app.id, title: `申请应用额度 · ${app.name}`, draft: { amount: '', validity: 'dated', expiresAt: defaultExpiry(90), scenario: '', reason: '' } })}>
                    {canFund ? '追加额度' : '申请额度'}
                  </button>
                )}
                {app.active && (admin || app.ownerId === actor.id) && <button type="button" className="link-btn" onClick={() => setEditor({
                  kind: 'key', app, draft: { name: `${app.name} 接入`, expiresAt: defaultExpiry(90) },
                })}>签发密钥</button>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="globe" title={data.applications.length ? '没有符合条件的应用' : '还没有独立应用'}
          actions={data.applications.length ? <button type="button" className="btn" onClick={() => { setQuery(''); setStateFilter(''); setScope(''); }}>清除筛选</button>
            : isOps && admin ? <button type="button" className="btn btn-primary" onClick={() => openAppEditor()}>创建应用</button>
              : <button type="button" className="btn" onClick={() => nav.navigate('online', { space: 'personal' })}>去在线使用</button>}>
          {data.applications.length ? '调整筛选条件后再看。' : '应用为业务系统或自动化工作流分配独立模型范围、额度与密钥。'}
        </EmptyState>}
      </div>
    </section>
  </div>;

  const main = selectedApp
    ? <ApplicationDetailView app={selectedApp} data={data} space={space} admin={admin} canFund={canFund}
      activity={activity?.[selectedApp.id]}
      onBack={() => setSelectedId(null)}
      onEdit={() => openAppEditor(selectedApp)}
      onIssueKey={() => setEditor({ kind: 'key', app: selectedApp, draft: { name: `${selectedApp.name} 接入`, expiresAt: defaultExpiry(90) } })}
      onInspectKey={(keyId, guideOnly) => setKeyDetailModal({ keyId, guideOnly })}
      onFund={() => canFund
        ? setEditor({ kind: 'fund', app: selectedApp, draft: { amount: '', validity: 'permanent', expiresAt: defaultExpiry(90), reason: '' } })
        : setEditor({ kind: 'request', reqKind: 'application_quota', appId: selectedApp.id, title: `申请应用额度 · ${selectedApp.name}`, draft: { amount: '', validity: 'dated', expiresAt: defaultExpiry(90), scenario: '', reason: '' } })}
      onSwitchBilling={() => setEditor({
        kind: 'request', reqKind: 'application_billing', appId: selectedApp.id, title: `申请切换为额度模式 · ${selectedApp.name}`,
        draft: { amount: '500', validity: 'dated', expiresAt: defaultExpiry(90), scenario: '按预算控制应用成本', reason: '' },
      })}
      onKeyStatus={(key, next) => setEditor({ kind: 'keyStatus', key, next, draft: { reason: '' } })}
      onQuotaChange={(batchId, op, currentExpiresAt) => {
        const expDate = toDateInput(currentExpiresAt) || defaultExpiry(90);
        const validity = isPermanentExpiry(currentExpiresAt) ? 'permanent' : 'dated';
        if (op === 'extend' && !canFund) {
          setEditor({ kind: 'request', reqKind: 'application_extend', appId: selectedApp.id, batchId, title: `申请延长应用额度有效期 · ${selectedApp.name}`, draft: { validity, expiresAt: expDate, scenario: '应用额度延期', reason: '' } });
        } else {
          setEditor({ kind: 'quotaChange', app: selectedApp, batchId, op, draft: { amount: '', validity, expiresAt: expDate, reason: '' } });
        }
      }}
      onOpenCall={requestId => nav.navigate('calls', { space, targetId: requestId })} />
    : listView;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{main}</div></div>
    : main}

    {editor && !previewing && editor.kind === 'app' && <EditorDialog title={editor.existing ? `编辑应用 · ${editor.existing.name}` : '创建独立应用'} wide
      fields={appFields} initial={editor.draft} submitLabel={editor.existing ? '保存应用' : '创建应用'}
      onSubmit={handleSubmit} onClose={() => setEditor(null)} />}

    {editor && !previewing && editor.kind === 'fund' && <EditorDialog title={`发放应用额度 · ${editor.app.name}`} wide
      fields={[
        { key: 'amount', label: '发放金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01' },
        { key: 'validity', label: '有效期', type: 'choice', required: true, options: [{ value: 'permanent', label: '长期有效' }, { value: 'dated', label: '指定到期日' }] },
        { key: 'expiresAt', label: '到期日', type: 'date', required: true, show: v => v.validity !== 'permanent' },
        { key: 'reason', label: '发放原因', type: 'textarea', required: true },
      ]} initial={editor.draft} submitLabel="预览发放影响" onSubmit={handleSubmit} onClose={() => setEditor(null)} />}

    {editor && !previewing && editor.kind === 'key' && <EditorDialog title={`签发应用密钥 · ${editor.app.name}`}
      fields={[
        { key: 'name', label: '密钥名称', required: true },
        { key: 'expiresAt', label: '到期日', type: 'date', required: true },
      ]} initial={editor.draft} submitLabel="签发密钥" note="完整值仅在签发后显示一次。" onSubmit={handleSubmit} onClose={() => setEditor(null)} />}

    {editor && !previewing && editor.kind === 'keyStatus' && <EditorDialog
      title={editor.next === 'revoked' ? '吊销应用密钥' : editor.next === 'disabled' ? '停用应用密钥' : '恢复应用密钥'}
      fields={[{ key: 'reason', label: '处理原因', type: 'textarea', required: true }]}
      initial={editor.draft} submitLabel={editor.next === 'revoked' ? '吊销密钥' : '确认'} submitTone={editor.next === 'revoked' ? 'danger' : 'primary'}
      onSubmit={handleSubmit} onClose={() => setEditor(null)} />}

    {editor && !previewing && editor.kind === 'quotaChange' && <EditorDialog
      title={editor.op === 'extend' ? '延长应用额度有效期' : '回收未使用应用额度'}
      fields={[
        ...(editor.op === 'extend' ? [
          { key: 'validity', label: '新有效期', type: 'choice' as const, required: true, options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
          { key: 'expiresAt', label: '新到期日', type: 'date' as const, required: true, show: (v: FormValues) => v.validity !== 'permanent' },
        ] : [{ key: 'amount', label: '回收金额（元）', type: 'number' as const, required: true, min: 0.000001, step: '0.01' }]),
        { key: 'reason', label: '变更原因', type: 'textarea', required: true },
      ]} initial={editor.draft} submitLabel="预览变更影响" submitTone={editor.op === 'reclaim' ? 'danger' : 'primary'}
      onSubmit={handleSubmit} onClose={() => setEditor(null)} />}

    {editor && !previewing && editor.kind === 'request' && <EditorDialog title={editor.title} wide
      fields={[
        ...(editor.reqKind === 'application_create' ? [
          { key: 'name', label: '应用名称', required: true },
          { key: 'ownerId', label: '建议应用负责人', type: 'person' as const, personScope: 'owner' as const, multiplePeople: false },
          { key: 'organizationId', label: '归属组织', type: 'select' as const, required: true, options: data.organizations.map(o => ({ value: o.id, label: organizationPath(data.organizations, o.id) })) },
          { key: 'billingMode', label: '计费模式', type: 'choice' as const, required: true, options: [{ value: 'accounting', label: '记账模式' }, { value: 'quota', label: '额度模式' }] },
        ] : []),
        { key: 'amount', label: '申请金额（元）', type: 'number', required: true, min: 0.000001, step: '0.01', show: v => !(editor.reqKind === 'application_create' && v.billingMode === 'accounting') && editor.reqKind !== 'application_extend' },
        { key: 'validity', label: '期望有效期', type: 'choice', required: true, show: v => !(editor.reqKind === 'application_create' && v.billingMode === 'accounting'), options: [{ value: 'dated', label: '指定到期日' }, { value: 'permanent', label: '长期有效' }] },
        { key: 'expiresAt', label: '期望到期日', type: 'date', required: true, show: v => !(editor.reqKind === 'application_create' && v.billingMode === 'accounting') && v.validity !== 'permanent' },
        { key: 'scenario', label: '使用场景', required: true },
        { key: 'reason', label: '申请说明', type: 'textarea', required: true },
      ]} initial={editor.draft} submitLabel="预览并提交申请" onSubmit={handleSubmit} onClose={() => setEditor(null)} />}

    {secret && <Modal title="应用密钥已签发" subtitle="完整密钥仅显示这一次，请立即保存到业务系统的安全配置中。" icon="key" onClose={() => setSecret(null)} footer={<>
      <span className="foot-note">关闭后无法再次查看完整值。</span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={() => {
          navigator.clipboard?.writeText(secret.secret).then(() => onToast('已复制完整密钥。')).catch(() => onToast('复制失败，请手动选中复制。'));
        }}>复制密钥</button>
        <button type="button" className="btn btn-primary" onClick={() => { const id = secret.key.id; setSecret(null); setKeyDetailModal({ keyId: id, guideOnly: true }); }}>我已保存，查看接入指引</button>
      </div>
    </>}>
      <code className="key-secret">{secret.secret}</code>
      <section className="detail-group">
        <div className="detail-head">密钥摘要</div>
        <dl className="detail-list">
          <div><dt>名称</dt><dd>{secret.key.name}</dd></div>
          <div><dt>脱敏标识</dt><dd className="mono">{secret.key.masked}</dd></div>
          <div><dt>到期时间</dt><dd className="mono">{date(secret.key.expiresAt)}</dd></div>
        </dl>
      </section>
      <div className="notice is-warn">不要将密钥写入代码仓库或公开日志；怀疑泄露时请立即吊销并重新签发。</div>
    </Modal>}

    {keyDetailModal && <KeyDetailsModal keyId={keyDetailModal.keyId} data={data} guideOnly={keyDetailModal.guideOnly} onClose={() => setKeyDetailModal(null)} onToast={onToast} />}
    {dialog}
  </>;
}

function ApplicationDetailView({ app, data, space, admin, canFund, activity, onBack, onEdit, onIssueKey, onInspectKey, onFund, onSwitchBilling, onKeyStatus, onQuotaChange, onOpenCall }: {
  app: Application; data: PlatformSnapshot; space: Space; admin: boolean; canFund: boolean;
  activity?: ApplicationActivity;
  onBack: () => void; onEdit: () => void; onIssueKey: () => void;
  onInspectKey: (keyId: string, guideOnly?: boolean) => void;
  onFund: () => void; onSwitchBilling: () => void;
  onKeyStatus: (key: Key, next: 'active' | 'disabled' | 'revoked') => void;
  onQuotaChange: (batchId: string, op: 'extend' | 'reclaim', currentExpiresAt?: string) => void;
  onOpenCall: (requestId: string) => void;
}) {
  const [detail, setDetail] = useState<ApplicationDetail | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setBusy(true); setError('');
    try { setDetail(await applicationDetail(app.id)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '读取应用详情失败'); }
    finally { setBusy(false); }
  }

  useEffect(() => { void load(); }, [app.id, data.revision]);

  const ownerName = (id: string) => data.members.find(m => m.id === id)?.name ?? id;
  const ownsApp = app.ownerId === data.actor.id;
  const canManageKeys = admin || ownsApp;
  const accounting = app.billingMode === 'accounting';

  if (!detail) return <div className="stack">
    <div><button type="button" className="link-btn" onClick={onBack}>← 返回应用列表</button></div>
    <div className="card"><div className="card-body">
      {error ? <div className="notice is-danger" role="alert">{error}<button type="button" className="link-btn" onClick={() => void load()}>重试</button></div>
        : <p className="secondary">正在读取应用模型、额度与接入记录…</p>}
    </div></div>
  </div>;

  const activeKeys = detail.keys.filter(keyValid);
  const expiringKeys = detail.keys.filter(keyExpiringSoon);
  const readyModels = detail.models.filter(m => m.status === 'ready');
  const hasFunds = accounting || detail.availableAmount > 0;
  const hasSuccess = Boolean(activity?.lastSuccess || detail.calls.items.some(c => c.outcome === 'completed'));
  const hasHistAccounting = !accounting && detail.accountingBalance !== 0;

  return <div className="stack">
    <div><button type="button" className="link-btn" onClick={onBack}>← 返回应用列表</button></div>
    <PageHead icon="globe" title={app.name}
      sub={`负责人：${ownerName(app.ownerId)} · ${detail.organizationName} · ${accounting ? '记账模式' : '额度模式'}${app.description ? ` · ${app.description}` : ''}`}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'} · 应用详情<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <Pill tone={app.active ? 'ok' : 'neutral'}>{app.active ? '已启用' : '已暂停'}</Pill>
        <button type="button" className="btn" disabled={busy} onClick={() => void load()}><Icon name="refresh" size={15} />刷新</button>
        {activeKeys[0] && <button type="button" className="btn" onClick={() => onInspectKey(activeKeys[0].id, true)}>查看接入指引</button>}
        {admin && <button type="button" className="btn" onClick={onEdit}>编辑 / 交接</button>}
        {canManageKeys && app.active && <button type="button" className="btn btn-primary" onClick={onIssueKey}>签发应用密钥</button>}
      </>} />

    {/* 4-step Onboarding Progress Journey */}
    <ol className="journey-steps" aria-label="应用接入进度">
      <li className={`journey-step ${app.active && readyModels.length > 0 ? 'is-done' : 'is-current'}`}>
        <span className="journey-step-num">步骤 1</span>
        <b>模型范围就绪</b>
        <span className="cell-sub">{readyModels.length > 0 ? `${readyModels.length} 个模型可用` : '无就绪模型，请联系运营检查池'}</span>
      </li>
      <li className={`journey-step ${hasFunds ? 'is-done' : 'is-current'}`}>
        <span className="journey-step-num">步骤 2</span>
        <b>额度 / 记账就绪</b>
        <span className="cell-sub">{accounting ? '记账模式已开启' : detail.availableAmount > 0 ? `余额 ${money(detail.availableAmount)}` : '余额不足，请补充或申请额度'}</span>
      </li>
      <li className={`journey-step ${activeKeys.length > 0 ? 'is-done' : 'is-current'}`}>
        <span className="journey-step-num">步骤 3</span>
        <b>签发应用密钥</b>
        <span className="cell-sub">{activeKeys.length > 0 ? `已有 ${activeKeys.length} 把有效密钥` : '签发密钥后接入业务系统'}</span>
      </li>
      <li className={`journey-step ${hasSuccess ? 'is-done' : 'is-current'}`}>
        <span className="journey-step-num">步骤 4</span>
        <b>完成首笔调用</b>
        <span className="cell-sub">{hasSuccess ? '已成功接通' : '用应用 Key 发起一次验证调用'}</span>
      </li>
    </ol>

    {expiringKeys.length > 0 && <div className="notice is-warn" role="status">
      有 {expiringKeys.length} 把应用密钥将在 7 天内到期（{expiringKeys.map(k => `${k.name} · ${date(k.expiresAt)}`).join('、')}），请提前签发新密钥并平滑切换。
    </div>}
    {hasHistAccounting && <div className="notice is-info">切换为额度模式前的历史记账余额 <b className="mono">{money(detail.accountingBalance)}</b> 单独保留用于对账，不影响当前额度批次。</div>}
    {activity?.lastFailure && <div className="notice is-danger">
      最近失败调用：<button type="button" className="link-btn mono" onClick={() => onOpenCall(activity.lastFailure!.requestId)}>{activity.lastFailure.requestId}</button>
      （{dateTime(activity.lastFailure.completedAt)} · {activity.lastFailure.errorCode ?? activity.lastFailure.outcome}）
    </div>}

    <StatStrip cells={[
      { label: accounting ? '记账余额' : '应用可用余额', value: money(accounting ? detail.accountingBalance : detail.availableAmount), note: accounting ? '0 元起用，可为负' : '有效批次合计' },
      { label: '有效密钥', value: integer(activeKeys.length), note: `累计 ${detail.keys.length} 把`, tone: !activeKeys.length ? 'alert' : undefined },
      { label: '历史已结束调用', value: integer(detail.calls.summary.ended), note: `待核对 ${detail.calls.summary.pendingReview} · 确认费用 ${money(detail.calls.summary.confirmedAmount)}` },
      { label: '可用模型', value: integer(readyModels.length), note: detail.poolName },
    ]} />

    {(() => {
      const shownBatches = detail.batches.filter(b => Boolean(b.accounting) === accounting);
      const canExtendAny = !accounting && (canFund || ownsApp);
      const hasBatchActions = !accounting && shownBatches.some(b => live(b) && ((canExtendAny && !isPermanentExpiry(b.expiresAt)) || (canFund && b.availableAmount > 0)));
      return <section className="card">
        <div className="card-head">
          <h2>{accounting ? '记账账户与模式' : '应用额度批次'}</h2>
          <div className="card-actions">
            {!accounting && (canFund || ownsApp) && <button type="button" className="btn btn-sm" onClick={onFund}>{canFund ? '追加额度' : '申请追加额度'}</button>}
            {accounting && ownsApp && app.active && <button type="button" className="btn btn-sm" onClick={onSwitchBilling}>申请切换为额度模式</button>}
          </div>
        </div>
        <div className="card-body tight">
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">批次</th><th scope="col" className="num">原始 / 余额</th><th scope="col" className="num">已消费 / 预占待核对</th>
              <th scope="col" className="num">已回收</th><th scope="col">有效期</th>{hasBatchActions && <th scope="col" className="col-actions">操作</th>}
            </tr></thead>
            <tbody>{shownBatches.map(b => {
              const spentAmt = detail.consumedByBatch[b.id] ?? 0;
              const holdAmt = Math.max(0, Number((b.totalAmount - b.availableAmount - spentAmt - (b.closedAmount ?? 0)).toFixed(6)));
              return <tr key={b.id}>
                <td><code className="mono">{b.id.slice(0, 14)}</code>{!live(b) && !b.accounting && <div className="cell-sub">{b.closedAt ? '已关闭' : '已到期'}</div>}</td>
                <td className="num mono nowrap">{money(b.totalAmount)} / {money(b.availableAmount)}</td>
                <td className="num mono nowrap">{money(spentAmt)} / {money(b.accounting ? 0 : holdAmt)}</td>
                <td className="num mono nowrap">{money(b.closedAmount ?? 0)}</td>
                <td className="mono nowrap">{b.accounting ? '长期记账' : date(b.expiresAt)}</td>
                {hasBatchActions && <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                  {!accounting && live(b) && canExtendAny && !isPermanentExpiry(b.expiresAt) && (
                    <button type="button" className="link-btn" onClick={() => onQuotaChange(b.id, 'extend', b.expiresAt)}>{canFund ? '延期' : '申请延期'}</button>
                  )}
                  {!accounting && live(b) && canFund && b.availableAmount > 0 && (
                    <button type="button" className="link-btn is-danger" onClick={() => onQuotaChange(b.id, 'reclaim')}>回收</button>
                  )}
                </div></td>}
              </tr>;
            })}
            {!shownBatches.length && <tr><td className="empty" colSpan={hasBatchActions ? 6 : 5}>还没有应用额度批次。</td></tr>}
            </tbody>
          </table></div>
        </div>
      </section>;
    })()}

    <section className="card">
      <div className="card-head"><h2>应用密钥</h2><span className="card-sub">范围：{detail.poolName}</span></div>
      <div className="card-body tight">
        {detail.keys.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">名称 / 脱敏</th><th scope="col">状态</th><th scope="col">到期</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{detail.keys.map(k => <tr key={k.id}>
            <td><div className="cell-main">{k.name}</div><div className="cell-sub mono">{k.masked}</div></td>
            <td>
              <Pill tone={k.status === 'revoked' ? 'bad' : keyValid(k) ? 'ok' : 'neutral'}>{k.status === 'revoked' ? '已吊销' : k.status === 'disabled' ? '已停用' : keyValid(k) ? '有效' : '已过期'}</Pill>
              {keyExpiringSoon(k) && <div className="cell-sub"><Pill tone="warn">7 天内到期</Pill></div>}
            </td>
            <td className="mono">{date(k.expiresAt)}</td>
            <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="link-btn" onClick={() => onInspectKey(k.id, false)}>详情与接入</button>
              {canManageKeys && k.status === 'active' && <button type="button" className="link-btn" onClick={() => onKeyStatus(k, 'disabled')}>停用</button>}
              {canManageKeys && k.status === 'disabled' && <button type="button" className="link-btn" onClick={() => onKeyStatus(k, 'active')}>恢复</button>}
              {canManageKeys && k.status !== 'revoked' && <button type="button" className="link-btn is-danger" onClick={() => onKeyStatus(k, 'revoked')}>吊销</button>}
            </div></td>
          </tr>)}</tbody>
        </table></div> : <p className="empty-note">还没有签发应用密钥。</p>}
      </div>
    </section>

    <details className="disclosure">
      <summary>最近调用（{detail.calls.items.length}）与管理记录（{detail.history.length}）</summary>
      <div className="stack">
        {detail.calls.items.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th scope="col">请求编号</th><th scope="col">模型</th><th scope="col">结果</th><th scope="col" className="num">费用</th><th scope="col">时间</th></tr></thead>
          <tbody>{detail.calls.items.map(c => <tr key={c.requestId}>
            <td><button type="button" className="link-btn mono" onClick={() => onOpenCall(c.requestId)}>{c.requestId}</button></td>
            <td>{c.modelId}</td>
            <td><OutcomePill outcome={c.outcome} /></td>
            <td className="num mono">{c.billableState === 'confirmed' ? money(c.actualAmount) : labelBillable(c.billableState)}</td>
            <td className="mono">{dateTime(c.completedAt)}</td>
          </tr>)}</tbody>
        </table></div>}
        {detail.history.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th scope="col">时间</th><th scope="col">操作人</th><th scope="col">动作</th><th scope="col">说明</th></tr></thead>
          <tbody>{detail.history.map(h => <tr key={h.id}>
            <td className="mono">{date(h.createdAt)}</td><td>{ownerName(h.actorId)}</td><td>{auditActionLabel(h.action)}</td><td>{h.reason || '—'}</td>
          </tr>)}</tbody>
        </table></div>}
      </div>
    </details>
  </div>;
}
