import type { PlatformSnapshot } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { AreaNav, PageHead, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { integer, todayStamp } from '../format';

export function OverviewPage({ data, onNavigate, space, page, onRefresh }: {
  data: PlatformSnapshot; onNavigate: (page: string) => void; space: Space; page: string; onRefresh: () => Promise<boolean>;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor;
  const actionable = data.approvals.filter(approval => {
    if (approval.status !== 'pending' || approval.applicantId === actor.id) return false;
    if (approval.responsibleIds) return approval.responsibleIds.includes(actor.id);
    return actor.roles.includes('operator');
  });
  const failed = data.approvals.filter(approval => approval.status === 'failed');
  const pendingReview = data.pendingReviewCount;
  const unread = data.notifications.filter(notification => notification.recipientId === actor.id && !notification.readAt);
  const activePlans = data.plans.filter(plan => plan.active);
  const entitledMembers = new Set(data.entitlements.filter(entitlement => entitlement.status === 'active' && (!entitlement.expiresAt || new Date(entitlement.expiresAt).getTime() > Date.now())).map(entitlement => entitlement.memberId)).size;
  const openPool = data.pools.find(pool => pool.id === data.settings.personalDefaultPoolId);

  const knownPending = actionable.length + failed.length + (pendingReview ?? 0);
  const hero = pendingReview
    ? { eyebrow: '待核对费用', title: '有调用等待核对结算', lead: '上游未返回完整用量时会保留预占，核对实际用量后即可释放或结算。', page: 'reviews', label: '去核对费用' }
    : failed.length
      ? { eyebrow: '待生效处理', title: '有已批准事项尚未生效', lead: '检查失败原因并修正执行参数，再次执行后额度或模型权益才会写入。', page: 'approvals', label: '处理未生效申请' }
      : actionable.length
        ? { eyebrow: '待你审批', title: '有新的申请等待决定', lead: '查看申请人的用途、金额与到期日，决定是否批准；批准后单独执行生效。', page: 'approvals', label: '处理申请与审批' }
        : { eyebrow: '日常运营', title: '让同事开始使用 AI', lead: '选择人员和现有方案，确认后开通。开通结果会告诉你接下来该做什么。', page: 'onboarding', label: '为同事开通' };

  const content = <div className="overview">
    <PageHead
      icon="home"
      title="运营工作台"
      sub="需要你处理的事项、下一步建议，以及当前运营口径下的关键数字。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className="btn" onClick={() => void onRefresh()}><Icon name="refresh" size={15} />刷新数据</button>}
    />

    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-grid">
        <div>
          <span className="hero-eyebrow"><i aria-hidden="true" />{hero.eyebrow}</span>
          <h2 id="hero-title">{hero.title}</h2>
          <p className="hero-lead">{hero.lead}</p>
          <div className="hero-num"><b>{knownPending}</b><span>项待处理</span></div>
          <p className="hero-note">
            含待审批 {actionable.length}、未生效 {failed.length}、
            {pendingReview === null ? '费用数量待核验' : `费用待核对 ${pendingReview}`}；按你的审批职责统计。
          </p>
          <div className="hero-actions">
            <button type="button" className="btn btn-on-ink" onClick={() => onNavigate(hero.page)}>{hero.label}</button>
            <button type="button" className="btn btn-ghost btn-hero-link" onClick={() => onNavigate('calls')}>查看调用记录</button>
          </div>
        </div>
        <div className="hero-side">
          <span className="hero-side-title">当前运营口径</span>
          <div className="hero-kv"><span>企业</span><b>{data.settings.name}</b></div>
          <div className="hero-kv"><span>个人默认池</span><b>{openPool?.name ?? '未设置'}</b></div>
          <div className="hero-kv"><span>已开放模型</span><b>{data.definitions.filter(definition => definition.active).length} 个</b></div>
        </div>
      </div>
    </section>

    <StatStrip cells={[
      { label: '申请待审批', value: integer(actionable.length), note: '按你的审批职责', tone: actionable.length ? 'alert' : undefined },
      { label: '费用待核对', value: pendingReview === null ? '待核验' : integer(pendingReview), note: pendingReview === null ? '采集失败，稍后重试' : '需人工确认后结算', tone: pendingReview ? 'alert' : undefined },
      { label: '可用开通方案', value: integer(activePlans.length), note: '已启用方案' },
      { label: '已开通人员', value: integer(entitledMembers), note: '权益有效且未到期' },
    ]} />

    <div className="overview-grid">
      <section className="card overview-todo" aria-labelledby="todo-title">
        <div className="card-head">
          <h2 id="todo-title">需要你处理</h2>
          <span className="todo-total"><b>{knownPending}</b>项</span>
        </div>
        <div className="card-body tight">
          <div className="todo-list">
            <button type="button" className="todo-row" onClick={() => onNavigate('approvals')}>
              <span className="todo-main">
                <span className="todo-title">申请待审批</span>
                <span className="todo-sub">查看申请人的用途、金额与到期日，决定是否批准。</span>
              </span>
              <span className={`todo-count ${actionable.length ? 'is-alert' : 'is-zero'}`}>{actionable.length} 项</span>
              <Icon name="arrowRight" size={16} className="todo-arrow" />
            </button>
            <button type="button" className="todo-row" onClick={() => onNavigate('approvals')}>
              <span className="todo-main">
                <span className="todo-title">批准后尚未生效</span>
                <span className="todo-sub">检查执行结果，修正参数后重新执行或关闭。</span>
              </span>
              <span className={`todo-count ${failed.length ? 'is-alert' : 'is-zero'}`}>{failed.length} 项</span>
              <Icon name="arrowRight" size={16} className="todo-arrow" />
            </button>
            <button type="button" className="todo-row" onClick={() => onNavigate('reviews')}>
              <span className="todo-main">
                <span className="todo-title">费用待核对</span>
                <span className="todo-sub">上游未返回完整用量时保留预占，确认实际用量后结算或释放。</span>
              </span>
              <span className={`todo-count ${pendingReview ? 'is-alert' : 'is-zero'}`}>{pendingReview ?? '待核验'}</span>
              <Icon name="arrowRight" size={16} className="todo-arrow" />
            </button>
            <button type="button" className="todo-row" onClick={() => onNavigate('notifications')}>
              <span className="todo-main">
                <span className="todo-title">未读通知</span>
                <span className="todo-sub">审批结果、额度变化与运行告警。</span>
              </span>
              <span className={`todo-count ${unread.length ? 'is-alert' : 'is-zero'}`}>{unread.length} 条</span>
              <Icon name="arrowRight" size={16} className="todo-arrow" />
            </button>
          </div>
        </div>
      </section>

      <section className="card" aria-labelledby="actions-title">
        <div className="card-head"><h2 id="actions-title">常用动作</h2></div>
        <div className="card-body tight">
          <div className="overview-actions">
            {([
              ['onboarding', '为同事开通', '选人和方案，确认后开通', 'userPlus'],
              ['calls', '调用记录', '结果、用量与计费依据', 'list'],
              ['reviews', '费用核对', '核对预占并结算或释放', 'checklist'],
              ['monitoring', '运行监控', '服务健康与采集状态', 'activity'],
            ] as const).map(([id, name, desc, icon]) =>
              <button key={id} type="button" className="action-card" onClick={() => onNavigate(id)}>
                <span className="action-icon"><Icon name={icon} size={19} /></span>
                <span className="action-name">{name}</span>
                <span className="action-desc">{desc}</span>
                <Icon name="arrowRight" size={15} className="action-arrow" />
              </button>)}
          </div>
        </div>
      </section>
    </div>

    <p className="secondary">数字只统计当前账号可处理的事项；采集失败时显示“待核验”，不按 0 相加。</p>
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
