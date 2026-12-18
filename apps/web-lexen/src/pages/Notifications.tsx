import type { PlatformSnapshot } from '@ai-gateway/contracts';
import { useRef, useState } from 'react';
import { Icon } from '../icons';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { markNotificationsRead } from '../api';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { dateTime, humanizeNotice, relative } from '../format';

export function NotificationsPage({ data, page, space, onNavigate, onToast, onRefresh }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onToast: (message: string) => void; onRefresh: () => Promise<boolean>;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [busy, setBusy] = useState(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'read'>('all');
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const filterAllRef = useRef<HTMLButtonElement>(null);

  const mine = data.notifications
    .filter(notification => notification.recipientId === data.actor.id)
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const unread = mine.filter(notification => !notification.readAt);
  const read = mine.filter(notification => Boolean(notification.readAt));
  const rows = filter === 'unread' ? unread : filter === 'read' ? read : mine;

  async function markAll() {
    setBusy(true);
    setError('');
    try {
      const res = await markNotificationsRead();
      const refreshed = await onRefresh();
      const count = res.result?.count ?? unread.length;
      if (!refreshed) setError('已提交全部已读，但刷新列表失败，请稍后手动刷新。');
      else onToast(`已标记 ${count} 条通知为已读`);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '标记已读未完成';
      setError(msg);
      onToast(msg);
    } finally {
      setBusy(false);
    }
  }

  async function markOne(id: string, index: number) {
    setPendingId(id);
    setError('');
    const nextTargetId = filter === 'unread' ? (rows[index + 1]?.id ?? rows[index - 1]?.id ?? null) : null;
    try {
      await markNotificationsRead(id);
      const refreshed = await onRefresh();
      if (!refreshed) {
        setError('已标记为已读，但刷新列表失败，请稍后手动刷新。');
        return;
      }
      if (filter === 'unread') {
        requestAnimationFrame(() => {
          if (nextTargetId && itemRefs.current.get(nextTargetId)) {
            itemRefs.current.get(nextTargetId)?.focus();
          } else {
            filterAllRef.current?.focus();
          }
        });
      }
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '标记已读失败，请重试。';
      setError(msg);
      onToast(msg);
    } finally {
      setPendingId(null);
    }
  }

  const content = <div className="stack">
    <PageHead
      icon="bell"
      title="通知"
      sub="审批结果、额度变化与运行告警的通知。点击任意通知查看完整关联上下文与跳转入口。"
      actions={<>
        <div className="seg" role="group" aria-label="通知筛选">
          <button ref={filterAllRef} type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部 {mine.length}</button>
          <button type="button" aria-pressed={filter === 'unread'} onClick={() => setFilter('unread')}>未读 {unread.length}</button>
          <button type="button" aria-pressed={filter === 'read'} onClick={() => setFilter('read')}>已读 {read.length}</button>
        </div>
        <button type="button" className="btn" disabled={busy || pendingId !== null || !unread.length} onClick={() => void markAll()}>
          {busy ? '正在标记…' : '全部标为已读'}
        </button>
      </>}
    />

    {error && <div className="notice is-danger" role="alert">{error}</div>}

    {rows.length ? <div className="notice-list">
      {rows.map((notification, index) => {
        const isPending = pendingId === notification.id;
        return <article key={notification.id} className={`notice-item ${notification.readAt ? '' : 'is-unread'}`}>
          <span className="notice-icon" aria-hidden="true"><Icon name={notification.readAt ? 'bell' : 'info'} size={16} /></span>
          <div className="notice-main">
            <button
              ref={el => { if (el) itemRefs.current.set(notification.id, el); else itemRefs.current.delete(notification.id); }}
              type="button"
              className="link-btn"
              style={{ textAlign: 'left', padding: 0, width: '100%', display: 'block' }}
              onClick={() => nav.openNotification(notification)}>
              <div className="notice-title">{humanizeNotice(notification.title)}{!notification.readAt && <Pill tone="info">未读</Pill>}</div>
              <p className="notice-body" style={{ color: 'var(--ink-2)', fontWeight: 400 }}>{humanizeNotice(notification.body)}</p>
            </button>
            <div className="row-actions" style={{ marginTop: 6 }}>
              <button type="button" className="link-btn" onClick={() => nav.openNotification(notification)}>查看详情</button>
              {!notification.readAt && <button type="button" className="link-btn" disabled={busy || isPending} onClick={() => void markOne(notification.id, index)}>
                {isPending ? '标记中…' : '标为已读'}
              </button>}
            </div>
          </div>
          <time className="notice-time" dateTime={notification.createdAt} title={dateTime(notification.createdAt)}>{relative(notification.createdAt)}</time>
        </article>;
      })}
    </div> : <div className="card">
      <EmptyState icon="bell" title={filter === 'unread' ? '没有未读通知' : filter === 'read' ? '没有已读通知' : '还没有通知'} actions={
        filter !== 'all'
          ? <button type="button" className="btn" onClick={() => setFilter('all')}>查看全部通知</button>
          : <button type="button" className="btn" onClick={() => onNavigate(space === 'operations' ? 'overview' : 'home')}>
            {space === 'operations' ? '回到工作台' : '回到开始使用'}
          </button>
      }>
        {filter === 'unread' ? '全部通知都已读过。审批、额度与告警的新消息会在这里出现。'
          : filter === 'read' ? '尚未有已读通知记录。'
            : '审批结果、额度变化与运行告警出现时会在这里提醒你。'}
      </EmptyState>
    </div>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
