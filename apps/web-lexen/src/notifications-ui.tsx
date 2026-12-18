import { useEffect, useRef, useState } from 'react';
import { hasPermission, type Member, type MonitorSnapshot, type Notification, type PlatformSnapshot } from '@ai-gateway/contracts';
import { loadMonitoring, markNotificationsRead } from './api';
import { approvalKindLabel, date, dateTime, humanizeNotice, money, relative } from './format';
import { Icon } from './icons';
import { Modal, Pill, useEscapeLayer } from './ui';
import type { Space } from './nav';

const SOURCE_LABELS: Record<string, string> = {
  approval: '审批流转',
  project: '项目变更',
  entitlement: '权益与额度',
  alert: '运行监控告警',
};

const APPROVAL_STATUS_LABEL: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' }> = {
  pending: { label: '待审批', tone: 'warn' },
  approved: { label: '待执行', tone: 'warn' },
  effective: { label: '已生效', tone: 'ok' },
  rejected: { label: '已驳回', tone: 'bad' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
  failed: { label: '执行失败', tone: 'bad' },
  closed: { label: '已关闭', tone: 'neutral' },
};

export function NotificationDetailsModal({ notification, data, onClose, onNavigate, onRefresh }: {
  notification: Notification;
  data: PlatformSnapshot;
  onClose: () => void;
  onNavigate: (page: string, space?: Space, targetId?: string) => void;
  onRefresh: () => Promise<boolean>;
}) {
  const [alertSnap, setAlertSnap] = useState<MonitorSnapshot | null>(null);
  const [alertError, setAlertError] = useState('');
  const [alertLoading, setAlertLoading] = useState(false);
  const canReadMonitoring = hasPermission(data.actor as Member, 'monitoring.read');

  useEffect(() => {
    if (!notification.readAt) {
      void markNotificationsRead(notification.id).then(() => onRefresh()).catch(() => undefined);
    }
  }, [notification.id, notification.readAt, onRefresh]);

  useEffect(() => {
    if (notification.objectType !== 'alert' || !canReadMonitoring) return;
    let alive = true;
    setAlertLoading(true);
    loadMonitoring()
      .then(v => { if (alive) { setAlertSnap(v); setAlertError(''); } })
      .catch(e => { if (alive) setAlertError(e instanceof Error ? e.message : '监控状态读取失败'); })
      .finally(() => { if (alive) setAlertLoading(false); });
    return () => { alive = false; };
  }, [notification.objectType, notification.objectId, canReadMonitoring]);

  const approval = notification.objectType === 'approval' ? data.approvals.find(a => a.id === notification.objectId) : undefined;
  const project = notification.objectType === 'project' ? data.projects.find(p => p.id === notification.objectId) : undefined;
  const entitlement = notification.objectType === 'entitlement' ? data.entitlements.find(e => e.id === notification.objectId) : undefined;
  const entitlementBatches = entitlement ? data.quotaBatches.filter(b => b.entitlementId === entitlement.id) : [];
  const alertEvent = alertSnap?.events.find(e => e.id === notification.objectId);
  const collectionEvent = alertSnap?.collectionEvents.find(e => e.id === notification.objectId);

  function jump(page: string, space: Space, targetId?: string) {
    onClose();
    onNavigate(page, space, targetId);
  }

  return <Modal title="通知详情" subtitle={`${SOURCE_LABELS[notification.objectType] ?? notification.objectType} · ${dateTime(notification.createdAt)}`}
    icon="bell" onClose={onClose}
    footer={<div className="foot-actions">
      <button type="button" className="btn" onClick={onClose}>关闭</button>
      {approval && <button type="button" className="btn btn-primary" onClick={() => jump('approvals', 'personal', approval.id)}>查看审批详情</button>}
      {project && <button type="button" className="btn btn-primary" onClick={() => jump('projects', 'personal', project.id)}>查看项目详情</button>}
      {entitlement && <button type="button" className="btn btn-primary" onClick={() => jump('quota', 'personal', entitlement.id)}>查看我的额度</button>}
      {notification.objectType === 'alert' && canReadMonitoring && (
        <button type="button" className="btn btn-primary" onClick={() => jump('monitoring', 'operations', notification.objectId)}>打开运行监控</button>
      )}
    </div>}>
    <div className="stack">
      <div className="notice">{humanizeNotice(notification.body)}</div>
      <dl className="detail-list">
        <div><dt>标题</dt><dd><b>{humanizeNotice(notification.title)}</b></dd></div>
        <div><dt>来源类别</dt><dd>{SOURCE_LABELS[notification.objectType] ?? notification.objectType}</dd></div>
        <div><dt>通知时间</dt><dd className="mono">{dateTime(notification.createdAt)}</dd></div>
        <div><dt>已读时间</dt><dd className="mono">{notification.readAt ? dateTime(notification.readAt) : '刚刚标记为已读'}</dd></div>
      </dl>

      {approval && <section className="detail-group">
        <div className="detail-head">关联审批事项</div>
        <dl className="detail-list">
          <div><dt>申请类型</dt><dd>{approvalKindLabel(approval.kind)}</dd></div>
          <div><dt>当前状态</dt><dd><Pill tone={APPROVAL_STATUS_LABEL[approval.status]?.tone ?? 'neutral'}>{APPROVAL_STATUS_LABEL[approval.status]?.label ?? approval.status}</Pill></dd></div>
          <div><dt>使用场景</dt><dd>{approval.scenario || '—'}</dd></div>
          {(approval.closeReason || approval.failure || approval.decisionReason) && (
            <div><dt>处理说明</dt><dd>{approval.closeReason || approval.failure || approval.decisionReason}</dd></div>
          )}
        </dl>
      </section>}

      {project && <section className="detail-group">
        <div className="detail-head">关联项目</div>
        <dl className="detail-list">
          <div><dt>项目名称</dt><dd><b>{project.name}</b></dd></div>
          <div><dt>当前状态</dt><dd><Pill tone={project.status === 'active' ? 'ok' : 'neutral'}>{project.status === 'active' ? '进行中' : project.status}</Pill></dd></div>
          {project.closedAt && <div><dt>结束时间</dt><dd className="mono">{dateTime(project.closedAt)}</dd></div>}
        </dl>
      </section>}

      {entitlement && <section className="detail-group">
        <div className="detail-head">关联权益与额度批次</div>
        <dl className="detail-list">
          <div><dt>开通方案</dt><dd><b>{entitlement.planSnapshot.name}</b>（v{entitlement.planVersion}）</dd></div>
          <div><dt>权益到期</dt><dd className="mono">{date(entitlement.expiresAt)}</dd></div>
        </dl>
        {entitlementBatches.length > 0 && <div className="table-scroll"><table>
          <thead><tr><th className="num">发放额度</th><th className="num">当前余额</th><th>批次到期</th></tr></thead>
          <tbody>{entitlementBatches.map(b => <tr key={b.id}>
            <td className="num mono">{money(b.totalAmount)}</td>
            <td className="num mono">{money(b.availableAmount)}</td>
            <td className="mono">{date(b.expiresAt)}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>}

      {notification.objectType === 'alert' && canReadMonitoring && <section className="detail-group">
        <div className="detail-head">关联监控告警</div>
        {alertLoading && <p className="secondary">正在读取监控告警状态…</p>}
        {alertError && <div className="notice is-danger">{alertError}</div>}
        {alertEvent && <dl className="detail-list">
          <div><dt>告警规则</dt><dd>{alertEvent.ruleSnapshot.name}</dd></div>
          <div><dt>状态</dt><dd><Pill tone={alertEvent.status === 'active' ? 'bad' : 'ok'}>{alertEvent.status === 'active' ? '触发中' : '已恢复'}</Pill></dd></div>
          <div><dt>触发 / 更新</dt><dd className="mono">{dateTime(alertEvent.openedAt)} / {dateTime(alertEvent.updatedAt)}</dd></div>
          <div><dt>读数与阈值</dt><dd className="mono">{alertEvent.reading.value ?? '—'}{alertEvent.reading.unit ?? ''} / {alertEvent.ruleSnapshot.threshold}</dd></div>
        </dl>}
        {collectionEvent && <dl className="detail-list">
          <div><dt>失败环节</dt><dd>{collectionEvent.failedStages.join('、') || '未知'}</dd></div>
          <div><dt>状态</dt><dd><Pill tone={collectionEvent.status === 'active' ? 'bad' : 'ok'}>{collectionEvent.status === 'active' ? '异常中' : '已恢复'}</Pill></dd></div>
          <div><dt>触发 / 更新</dt><dd className="mono">{dateTime(collectionEvent.openedAt)} / {dateTime(collectionEvent.updatedAt)}</dd></div>
        </dl>}
      </section>}
    </div>
  </Modal>;
}

export function NotificationBellPopover({ data, unread, onOpenDetail, onViewAll, onRefresh, onToast }: {
  data: PlatformSnapshot;
  unread: number;
  onOpenDetail: (notification: Notification) => void;
  onViewAll: () => void;
  onRefresh: () => Promise<boolean>;
  onToast: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEscapeLayer(open, () => { setOpen(false); triggerRef.current?.focus(); });

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const recent = data.notifications
    .filter(n => n.recipientId === data.actor.id)
    .slice()
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 5);

  async function markAll() {
    setBusy(true);
    try {
      const res = await markNotificationsRead();
      const ok = await onRefresh();
      onToast(ok ? `已将 ${res.result.count} 条通知标为已读` : '已提交全部已读，但刷新未完成，请稍后重新查看。');
    } catch (e) {
      onToast(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  return <div ref={ref} className="notif-bell-wrap">
    <button ref={triggerRef} type="button" className="tool-btn"
      aria-label={`通知，${unread} 条未读`} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => setOpen(o => !o)}>
      <Icon name="bell" size={17} />
      {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
    </button>
    {open && <div className="notif-popover" role="dialog" aria-label="通知预览">
      <div className="notif-popover-head">
        <b>通知 {unread > 0 ? `（${unread} 未读）` : ''}</b>
        {unread > 0 && <button type="button" className="link-btn" disabled={busy} onClick={() => void markAll()}>{busy ? '处理中…' : '全部已读'}</button>}
      </div>
      <div className="notif-popover-list">
        {recent.length ? recent.map(item => <button key={item.id} type="button"
          className={`notif-popover-item ${item.readAt ? '' : 'is-unread'}`}
          onClick={() => { setOpen(false); onOpenDetail(item); }}>
          <span className="notif-popover-title">
            {!item.readAt && <i className="notif-dot" aria-hidden="true" />}
            <span>{humanizeNotice(item.title)}</span>
          </span>
          <span className="notif-popover-body">{humanizeNotice(item.body)}</span>
          <span className="notif-popover-time mono">{relative(item.createdAt)}</span>
        </button>) : <p className="secondary notif-popover-empty">暂无通知</p>}
      </div>
      <div className="notif-popover-foot">
        <button type="button" className="link-btn" onClick={() => { setOpen(false); onViewAll(); }}>查看全部通知 →</button>
      </div>
    </div>}
  </div>;
}
