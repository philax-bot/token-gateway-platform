import { useEffect, useState } from 'react';
import {
  hasPermission, type AuditPage, type AuditQuery, type AuditRecord, type Member,
  type PlatformSnapshot, type RetentionCounts, type RetentionReport,
} from '@ai-gateway/contracts';
import { loadRetention, queryAudit } from '../api';
import { DateField } from '../date-field';
import { EditorDialog, type FormValues } from '../editor';
import { PricingCalendarSettings } from '../PricingCalendarSettings';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, dateTime, integer, todayStamp } from '../format';

const retentionTotal = (counts: RetentionCounts) => counts.notifications + counts.alerts + counts.collectionAlerts + counts.sessions;

export function SettingsPage({ data, page, space, active = true, focusCalendarToken, onConsumeFocusCalendar, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space; active?: boolean;
  focusCalendarToken?: string; onConsumeFocusCalendar?: () => void;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'audit.read');
  const admin = hasPermission(actor, 'administration.manage');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [editing, setEditing] = useState<'name' | 'defaults' | 'rate' | 'retention' | null>(null);
  const [draft, setDraft] = useState<FormValues>({});
  const [retention, setRetention] = useState<RetentionReport | null>(null);
  const [retLoading, setRetLoading] = useState(false);
  const [retError, setRetError] = useState('');
  const [cleanReason, setCleanReason] = useState('');
  const [cleanBusy, setCleanBusy] = useState(false);

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditFilters, setAuditFilters] = useState({ search: '', actorId: '', action: '', from: '', to: '' });
  const [auditQuery, setAuditQuery] = useState<AuditQuery>({ limit: 20 });
  const [auditPage, setAuditPage] = useState<AuditPage | null>(null);
  const [auditCatalog, setAuditCatalog] = useState<Pick<AuditPage, 'actors' | 'actions'>>({ actors: [], actions: [] });
  const [auditPrev, setAuditPrev] = useState<(string | undefined)[]>([]);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditDetail, setAuditDetail] = useState<AuditRecord | null>(null);
  const [auditTick, setAuditTick] = useState(0);

  const poolName = (id: string | null | undefined) => data.pools.find(p => p.id === id)?.name ?? '未设置';
  const limitsText = (limits: PlatformSnapshot['settings']['limits']) => limits.mode === 'none' ? '不额外限制'
    : limits.mode === 'inherit' ? '继承默认保护'
      : [['RPM', limits.rpm], ['TPM', limits.tpm], ['并发', limits.concurrency], ['单次输出', limits.maxOutputTokens]]
        .filter(([, v]) => v !== undefined).map(([k, v]) => `${k} ${integer(Number(v))}`).join(' · ') || '未设置数值';

  async function inspectRetention() {
    if (!canRead) return;
    setRetLoading(true); setRetError('');
    try { setRetention(await loadRetention()); }
    catch (cause) { setRetention(null); setRetError(cause instanceof Error ? cause.message : '无法检查保留记录'); }
    finally { setRetLoading(false); }
  }

  useEffect(() => { if (canRead) void inspectRetention(); }, [canRead, data.revision]);

  const [focusCalendar, setFocusCalendar] = useState(false);
  useEffect(() => {
    if (!active || !focusCalendarToken) return;
    setFocusCalendar(true);
    onConsumeFocusCalendar?.();
    const timer = window.setTimeout(() => setFocusCalendar(false), 1200);
    return () => window.clearTimeout(timer);
  }, [active, focusCalendarToken, onConsumeFocusCalendar]);

  useEffect(() => {
    if (!auditOpen || !canRead) return;
    let alive = true;
    setAuditBusy(true); setAuditError('');
    queryAudit(auditQuery)
      .then(v => { if (alive) { setAuditPage(v); setAuditCatalog({ actors: v.actors, actions: v.actions }); } })
      .catch(cause => { if (alive) setAuditError(cause instanceof Error ? cause.message : '操作审计读取失败'); })
      .finally(() => { if (alive) setAuditBusy(false); });
    return () => { alive = false; };
  }, [auditOpen, canRead, auditQuery, auditTick]);

  function openEditor(kind: 'name' | 'defaults' | 'rate' | 'retention') {
    setEditing(kind);
    if (kind === 'name') setDraft({ name: data.settings.name });
    else if (kind === 'defaults') setDraft({
      personalDefaultPoolId: data.settings.personalDefaultPoolId ?? '',
      projectDefaultPoolId: data.settings.projectDefaultPoolId ?? '',
    });
    else if (kind === 'rate') setDraft({ yuanPerDollar: data.settings.yuanPerDollar?.toString() ?? '' });
    else setDraft({
      days: String(data.settings.retentionDays),
      automatic: data.settings.retentionAutomatic === true ? 'yes' : 'no',
      reason: '',
    });
  }

  async function submitEditor(values: FormValues) {
    setDraft(values);
    let outcome;
    if (editing === 'name') {
      const name = String(values.name).trim();
      if (!name || name.length > 100) throw new Error('工作区名称需为 1–100 个字符。');
      outcome = await run('settings.update', { name }, { success: '企业名称已更新。' });
    } else if (editing === 'defaults') {
      outcome = await run('settings.update', {
        personalDefaultPoolId: values.personalDefaultPoolId || null,
        projectDefaultPoolId: values.projectDefaultPoolId || null,
      }, { success: '默认模型池已更新。' });
    } else if (editing === 'rate') {
      const raw = String(values.yuanPerDollar ?? '').trim();
      outcome = await run('settings.update', { yuanPerDollar: raw === '' ? null : Number(raw) }, { success: '结算汇率已更新。' });
    } else if (editing === 'retention') {
      const days = Number(values.days);
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error('保留天数需为 1–3650 的整数。');
      outcome = await run('settings.retention', { days, automatic: values.automatic === 'yes', reason: String(values.reason).trim() }, { success: '保留策略已更新。' });
    }
    if (outcome?.executed) setEditing(null);
  }

  async function runCleanup() {
    if (!retention || !cleanReason.trim() || cleanBusy) return;
    setCleanBusy(true);
    try {
      const count = retentionTotal(retention.eligible);
      const outcome = await run('retention.run', {
        checkedAt: retention.checkedAt,
        fingerprint: retention.fingerprint,
        reason: cleanReason.trim(),
      }, { success: `已完成记录清理（共处理 ${integer(count)} 条）。`, danger: true });
      if (outcome.executed) { setCleanReason(''); await inspectRetention(); }
    } finally {
      setCleanBusy(false);
    }
  }

  function searchAudit() {
    if (auditFilters.from && auditFilters.to && auditFilters.from > auditFilters.to) {
      setAuditError('开始日期不能晚于结束日期。');
      return;
    }
    const next: AuditQuery = { limit: 20 };
    if (auditFilters.search.trim()) next.search = auditFilters.search.trim();
    if (auditFilters.actorId) next.actorId = auditFilters.actorId;
    if (auditFilters.action) next.action = auditFilters.action;
    if (auditFilters.from) next.from = new Date(`${auditFilters.from}T00:00:00+08:00`).toISOString();
    if (auditFilters.to) next.to = new Date(Date.parse(`${auditFilters.to}T23:59:59.999+08:00`) + 1).toISOString();
    setAuditPrev([]);
    setAuditQuery(next);
  }

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有企业设置查看权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回个人空间</button>}>
    当前账号没有企业设置或审计权限。
  </EmptyState></div>;

  const totalPages = auditPage ? Math.max(1, Math.ceil(auditPage.total / 20)) : 1;
  const sortedActions = auditCatalog.actions.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

  const content = <div className="stack">
    <PageHead icon="sliders" title="企业设置" sub="企业名称、默认模型池、美元结算汇率、计费日历、默认使用保护、数据保留策略与操作审计。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>} />

    <section className="card">
      <div className="card-head">
        <h2>企业信息与默认模型池</h2>
        {admin && <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => openEditor('name')}>调整企业名称</button>
          <button type="button" className="btn btn-sm btn-primary" onClick={() => openEditor('defaults')}>调整默认池</button>
        </div>}
      </div>
      <div className="card-body">
        <dl className="kv-grid">
          <div><dt>企业名称</dt><dd>{data.settings.name}</dd></div>
          <div><dt>时区</dt><dd className="mono">Asia/Shanghai</dd></div>
          <div><dt>个人默认池</dt><dd>{poolName(data.settings.personalDefaultPoolId)}</dd></div>
          <div><dt>项目默认池</dt><dd>{poolName(data.settings.projectDefaultPoolId)}</dd></div>
          <div><dt>美元结算汇率</dt><dd className="mono">{data.settings.yuanPerDollar ? `${data.settings.yuanPerDollar} 元 / USD` : '尚未设置'}</dd></div>
          <div><dt>企业默认保护</dt><dd>{limitsText(data.settings.limits)}</dd></div>
        </dl>
        <div className="row" style={{ marginTop: 14 }}>
          {admin && <button type="button" className="btn btn-sm" onClick={() => openEditor('rate')}>设置结算汇率</button>}
          <button type="button" className="btn btn-sm" onClick={() => onNavigate('capacity')}>前往容量与保护</button>
        </div>
      </div>
    </section>

    {admin && <PricingCalendarSettings onRefresh={onRefresh} onToast={onToast} focusOnOpen={active && focusCalendar} />}

    <section className="card">
      <div className="card-head">
        <h2>通知、告警与会话保留</h2>
        <span className="card-sub">当前保留 {data.settings.retentionDays} 天 · {data.settings.retentionAutomatic ? '已开启每日自动清理' : '仅手动清理'}</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" disabled={retLoading} onClick={() => void inspectRetention()}>
            <Icon name="refresh" size={14} />{retLoading ? '检查中…' : '重新检查'}
          </button>
          {admin && <button type="button" className="btn btn-sm" onClick={() => openEditor('retention')}>调整保留策略</button>}
        </div>
      </div>
      <div className="card-body stack">
        <p className="secondary">账本、调用元数据、审批、开通记录和操作审计永久保留；对话正文不持久化。</p>
        {retError && <div className="notice is-danger" role="alert">{retError}</div>}
        {retention && <>
          <StatStrip inCard cells={[
            { label: '可清理通知', value: integer(retention.eligible.notifications), note: `截至 ${date(retention.cutoff)}` },
            { label: '可清理业务告警', value: integer(retention.eligible.alerts), note: '已恢复告警' },
            { label: '可清理采集告警', value: integer(retention.eligible.collectionAlerts), note: '已恢复采集告警' },
            { label: '过期登录会话', value: integer(retention.eligible.sessions), note: `检查于 ${dateTime(retention.checkedAt)}` },
          ]} />

          <details className="disclosure">
            <summary>查看继续保留的运行记录</summary>
            <dl className="kv-grid">
              <div><dt>未读通知</dt><dd className="mono">{integer(retention.protected.unreadNotifications)}</dd></div>
              <div><dt>未完成通知投递</dt><dd className="mono">{integer(retention.protected.unfinishedNotifications)}</dd></div>
              <div><dt>活跃未恢复告警</dt><dd className="mono">{integer(retention.protected.activeAlerts)}</dd></div>
              <div><dt>活跃登录会话</dt><dd className="mono">{integer(retention.protected.activeSessions)}</dd></div>
            </dl>
          </details>

          {retention.lastRun && <div className="notice">
            <b>最近一次清理检查</b>：{dateTime(retention.lastRun.executedAt)} · {retention.lastRun.source === 'automatic' ? '自动执行' : `手动（${data.members.find(m => m.id === retention.lastRun!.actorId)?.name ?? retention.lastRun.actorId}）`} ·
            共移除通知 {integer(retention.lastRun.removed.notifications)}、业务告警 {integer(retention.lastRun.removed.alerts)}、采集告警 {integer(retention.lastRun.removed.collectionAlerts)}、过期会话 {integer(retention.lastRun.removed.sessions)}。
          </div>}

          {admin && (retentionTotal(retention.eligible) > 0 ? <div className="stack">
            <label className="field"><span className="label">清理原因<span className="req">*</span></span>
              <textarea className="textarea" rows={2} maxLength={2000} disabled={cleanBusy} value={cleanReason} placeholder="填写本次清理依据" onChange={e => setCleanReason(e.target.value)} />
            </label>
            <div className="row">
              <button type="button" className="btn btn-danger" disabled={!cleanReason.trim() || cleanBusy} onClick={() => void runCleanup()}>
                {cleanBusy ? '正在处理…' : `预览清理 ${retentionTotal(retention.eligible)} 条记录`}
              </button>
            </div>
          </div> : <p className="secondary">当前没有可清理的过期运行记录。</p>)}
        </>}
      </div>
    </section>

    <section className="card">
      <div className="card-head">
        <h2>操作审计</h2>
        <span className="card-sub">覆盖全部已保留操作历史，不含正文与完整密钥。</span>
        <div className="card-actions">
          {auditOpen && <button type="button" className="btn btn-sm" disabled={auditBusy} onClick={() => setAuditTick(t => t + 1)}><Icon name="refresh" size={14} />刷新最新记录</button>}
          <button type="button" className="btn btn-sm" onClick={() => setAuditOpen(o => !o)}>{auditOpen ? '收起审计查询' : '查找操作记录'}</button>
        </div>
      </div>
      {auditOpen && <>
        <form className="filter-bar" onSubmit={e => { e.preventDefault(); searchAudit(); }}>
          <label className="field grow"><span className="label">关键词</span>
            <input className="input" maxLength={200} value={auditFilters.search} placeholder="人员、对象、说明或记录编号" onChange={e => setAuditFilters(f => ({ ...f, search: e.target.value }))} /></label>
          <div className="field"><span className="label">操作人</span>
            <Select value={auditFilters.actorId} onChange={value => setAuditFilters(f => ({ ...f, actorId: value }))} options={[
              { value: '', label: '全部操作人' },
              ...auditCatalog.actors.map(a => ({ value: a.id, label: a.name })),
            ]} /></div>
          <div className="field"><span className="label">操作类型</span>
            <Select value={auditFilters.action} onChange={value => setAuditFilters(f => ({ ...f, action: value }))} options={[
              { value: '', label: '全部操作' },
              ...sortedActions.map(a => ({ value: a.id, label: a.name })),
            ]} /></div>
          <div className="field"><span className="label">开始日期</span>
            <DateField id="audit-from" value={auditFilters.from} onChange={v => setAuditFilters(f => ({ ...f, from: v }))} compact /></div>
          <div className="field"><span className="label">结束日期</span>
            <DateField id="audit-to" value={auditFilters.to} onChange={v => setAuditFilters(f => ({ ...f, to: v }))} compact /></div>
          <div className="filter-bar-foot">
            <span>{auditPage ? `第 ${auditPrev.length + 1} / ${totalPages} 页 · 共 ${integer(auditPage.total)} 条 · 每页 20 条 · 翻页期间固定本次历史范围` : '按条件检索审计记录'}</span>
            <span className="grow" />
            <button type="button" className="btn btn-sm" onClick={() => { setAuditFilters({ search: '', actorId: '', action: '', from: '', to: '' }); setAuditPrev([]); setAuditQuery({ limit: 20 }); }}>清除筛选</button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={auditBusy}>{auditBusy ? '查询中…' : '查询'}</button>
          </div>
        </form>
        <div className="card-body tight">
          {auditError && <div className="notice is-danger" role="alert">{auditError}</div>}
          {auditPage && auditPage.items.length > 0 ? <>
            <div className="table-scroll"><table>
              <thead><tr><th scope="col">操作</th><th scope="col">操作人</th><th scope="col">对象</th><th scope="col">说明</th><th scope="col">时间</th><th scope="col" className="col-actions">详情</th></tr></thead>
              <tbody>{auditPage.items.map(item => <tr key={item.id}>
                <td><div className="cell-main">{item.actionName}</div></td>
                <td>{item.actorName}</td>
                <td>{item.objectName}</td>
                <td><div className="cell-sub">{item.reason || '—'}</div></td>
                <td className="mono">{dateTime(item.createdAt)}</td>
                <td className="col-actions"><button type="button" className="link-btn" onClick={() => setAuditDetail(item)}>查看</button></td>
              </tr>)}</tbody>
            </table></div>
            <div className="row" style={{ padding: '10px 8px 4px' }}>
              <button type="button" className="btn btn-sm" disabled={auditBusy || !auditPrev.length} onClick={() => {
                const last = auditPrev[auditPrev.length - 1];
                setAuditPrev(p => p.slice(0, -1));
                setAuditQuery(q => ({ ...q, cursor: last }));
              }}>上一页</button>
              <span className="secondary">第 {auditPrev.length + 1} / {totalPages} 页</span>
              <button type="button" className="btn btn-sm" disabled={auditBusy || !auditPage.nextCursor} onClick={() => {
                setAuditPrev(p => [...p, auditQuery.cursor]);
                setAuditQuery(q => ({ ...q, cursor: auditPage.nextCursor! }));
              }}>下一页</button>
            </div>
          </> : auditPage ? <p className="empty-note">没有符合条件的操作审计记录。</p> : null}
        </div>
      </>}
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog
      title={editing === 'name' ? '调整企业名称' : editing === 'defaults' ? '调整默认模型池' : editing === 'rate' ? '设置美元结算汇率' : '调整数据保留策略'}
      fields={editing === 'name'
        ? [{ key: 'name', label: '工作区显示名称', required: true, help: '最多 100 个字符。' }]
        : editing === 'defaults'
          ? [
            { key: 'personalDefaultPoolId', label: '新个人方案默认池', type: 'select', options: data.pools.map(p => ({ value: p.id, label: p.name })) },
            { key: 'projectDefaultPoolId', label: '新项目默认池', type: 'select', options: data.pools.map(p => ({ value: p.id, label: p.name })) },
          ]
          : editing === 'rate'
            ? [{ key: 'yuanPerDollar', label: '1 美元折合人民币（元）', type: 'number', step: '0.000001', help: '留空清除汇率；仅影响后续保存的美元定价服务。' }]
            : [
              { key: 'days', label: '保留天数（1–3650）', type: 'number', required: true, min: 1, max: 3650 },
              { key: 'automatic', label: '执行方式', type: 'choice', required: true, options: [
                { value: 'no', label: '仅按需手动清理' },
                { value: 'yes', label: '开启每日自动清理' },
              ] },
              { key: 'reason', label: '调整原因', type: 'textarea', required: true },
            ]}
      initial={draft} submitLabel="预览并保存" onSubmit={submitEditor} onClose={() => setEditing(null)} />}

    {auditDetail && <Modal title={`操作记录 · ${auditDetail.actionName}`} subtitle={`${auditDetail.actorName} · ${dateTime(auditDetail.createdAt)}`} icon="shield" wide onClose={() => setAuditDetail(null)}
      footer={<div className="foot-actions"><button type="button" className="btn" onClick={() => setAuditDetail(null)}>关闭</button></div>}>
      <div className="detail-groups">
        <section className="detail-group">
          <div className="detail-head">操作摘要</div>
          <dl className="detail-list">
            <div><dt>操作</dt><dd>{auditDetail.actionName}（<code className="mono">{auditDetail.action}</code>）</dd></div>
            <div><dt>操作人</dt><dd>{auditDetail.actorName}</dd></div>
            <div><dt>时间</dt><dd className="mono">{dateTime(auditDetail.createdAt)}</dd></div>
            <div><dt>业务对象</dt><dd>{auditDetail.objectName}{auditDetail.objectNameSource === 'current' ? '（当前名称，非历史快照）' : ''}</dd></div>
            <div><dt>说明</dt><dd>{auditDetail.reason || '未记录说明'}</dd></div>
          </dl>
        </section>
        <section className="detail-group">
          <div className="detail-head">当次执行结果</div>
          {auditDetail.summary.length > 0 ? <dl className="detail-list">
            {auditDetail.summary.map((entry, idx) => <div key={idx}><dt>{entry.label}</dt><dd>{/^\d{4}-\d{2}-\d{2}T/.test(entry.value) ? dateTime(entry.value) : entry.value}</dd></div>)}
          </dl> : <p className="secondary">该记录未附带额外的结构化执行摘要。</p>}
        </section>
        <section className="detail-group">
          <div className="detail-head">排查用标识</div>
          <dl className="detail-list">
            <div><dt>记录编号</dt><dd className="mono">{auditDetail.id}</dd></div>
            <div><dt>操作者标识</dt><dd className="mono">{auditDetail.actorId}</dd></div>
            <div><dt>对象标识</dt><dd className="mono">{auditDetail.objectId ?? '无'}</dd></div>
            <div><dt>动作代码</dt><dd className="mono">{auditDetail.action}</dd></div>
          </dl>
        </section>
      </div>
    </Modal>}
    {dialog}
  </>;
}
