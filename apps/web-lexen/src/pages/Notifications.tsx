import type { PlatformSnapshot } from '@ai-gateway/contracts';
import { useState } from 'react';
import { Icon } from '../icons';
import { AreaNav, EmptyState, PageHead, Pill } from '../ui';
import { markNotificationsRead } from '../api';
import { areaOf, pageBadges, type Space } from '../nav';
import { dateTime, relative, todayStamp } from '../format';

export function NotificationsPage({ data, page, space, onNavigate, onToast, onRefresh }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onToast: (message: string) => void; onRefresh: () => Promise<boolean>;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const mine = data.notifications
    .filter(notification => notification.recipientId === data.actor.id)
    .slice()
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const unread = mine.filter(notification => !notification.readAt);
  const rows = filter === 'unread' ? unread : mine;

  async function markAll() {
    setBusy(true);
    try {
      await markNotificationsRead();
      await onRefresh();
      onToast(`已标记 ${unread.length} 条通知为已读`);
    } catch (cause) {
      onToast(cause instanceof Error ? cause.message : '标记已读未完成');
    } finally {
      setBusy(false);
    }
  }

  async function markOne(id: string) {
    try {
      await markNotificationsRead(id);
      await onRefresh();
    } catch { /* keep silent if already read */ }
  }

  const content = <div className="stack">
    <PageHead
      icon="bell"
      title="通知"
      sub="审批结果、额度变化与运行告警的通知。未读用底色、圆点和文字同时标记。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <div className="seg" role="group" aria-label="通知筛选">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>全部 {mine.length}</button>
          <button type="button" aria-pressed={filter === 'unread'} onClick={() => setFilter('unread')}>未读 {unread.length}</button>
        </div>
        <button type="button" className="btn" disabled={busy || !unread.length} onClick={() => void markAll()}>
          {busy ? '正在标记…' : '全部标为已读'}
        </button>
      </>}
    />

    {rows.length ? <div className="notice-list">
      {rows.map(notification => <article key={notification.id} className={`notice-item ${notification.readAt ? '' : 'is-unread'}`}>
        <span className="notice-icon" aria-hidden="true"><Icon name={notification.readAt ? 'bell' : 'info'} size={16} /></span>
        <div className="notice-main">
          <div className="notice-title">{notification.title}{!notification.readAt && <Pill tone="info">未读</Pill>}</div>
          <p className="notice-body">{notification.body}</p>
          {!notification.readAt && <div className="row-actions" style={{ marginTop: 6 }}>
            <button type="button" className="link-btn" onClick={() => void markOne(notification.id)}>标为已读</button>
          </div>}
        </div>
        <time className="notice-time" dateTime={notification.createdAt} title={dateTime(notification.createdAt)}>{relative(notification.createdAt)}</time>
      </article>)}
    </div> : <div className="card">
      <EmptyState icon="bell" title={filter === 'unread' ? '没有未读通知' : '还没有通知'} actions={
        filter === 'unread'
          ? <button type="button" className="btn" onClick={() => setFilter('all')}>查看全部通知</button>
          : <button type="button" className="btn" onClick={() => onNavigate(space === 'operations' ? 'overview' : 'home')}>
            {space === 'operations' ? '回到工作台' : '回到开始使用'}
          </button>
      }>
        {filter === 'unread' ? '全部通知都已读过。审批、额度与告警的新消息会在这里出现。' : '审批结果、额度变化与运行告警出现时会在这里提醒你。'}
      </EmptyState>
    </div>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
