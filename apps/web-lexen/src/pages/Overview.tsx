import { useEffect, useState } from 'react';
import { hasPermission, type Member, type PlatformSnapshot } from '@ai-gateway/contracts';
import { queryCalls } from '../api';
import { Icon } from '../icons';
import { AreaNav, EmptyState, PageHead, StatStrip } from '../ui';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { availablePlanModels, entryBlock, memberEligible, poolOpenSummary } from '../model-readiness';
import { integer, isResponsibleForApproval, todayStamp } from '../format';

export function OverviewPage({ data, onNavigate, space, page, onRefresh }: {
  data: PlatformSnapshot; onNavigate: (page: string) => void; space: Space; page: string; onRefresh: () => Promise<boolean>;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canManage = hasPermission(actor, 'administration.manage');
  const canReadCalls = hasPermission(actor, 'calls.read.all');
  const [firstUse, setFirstUse] = useState<'loading' | 'complete' | 'pending' | 'error' | 'no_permission'>(canReadCalls ? 'loading' : 'no_permission');

  useEffect(() => {
    if (!canReadCalls) { setFirstUse('no_permission'); return; }
    let alive = true;
    queryCalls({ purpose: 'personal', subjectType: 'employee', outcome: 'completed', limit: 1 })
      .then(res => { if (alive) setFirstUse(res.items.length > 0 ? 'complete' : 'pending'); })
      .catch(() => { if (alive) setFirstUse('error'); });
    return () => { alive = false; };
  }, [canReadCalls, data.revision]);

  if (!canManage) {
    return <div className="card"><EmptyState icon="lock" title="没有运营工作台权限"
      actions={<button type="button" className="btn" onClick={() => nav.navigate('home', { space: 'personal' })}>返回个人空间</button>}>
      运营工作台仅供企业运营管理员查看。
    </EmptyState></div>;
  }

  const pendingApprovals = data.approvals.filter(a => a.status === 'pending' && isResponsibleForApproval(data, a));
  const stalledApprovals = data.approvals.filter(a => (a.status === 'failed' || a.status === 'approved') && isResponsibleForApproval(data, a));
  const pendingReview = data.pendingReviewCount;
  const unread = data.notifications.filter(notification => notification.recipientId === actor.id && !notification.readAt);

  const verifiedServices = data.services.filter(s => s.active && s.verification === 'passed');
  const openPools = data.pools.filter(p => poolOpenSummary(data, p).ready > 0);
  const openModelsCount = new Set(data.pools.flatMap(p => p.entries.filter(e => !entryBlock(data, e)).map(e => e.definitionId))).size;
  const usablePlans = data.plans.filter(plan => plan.active && availablePlanModels(data, plan).length > 0);
  const entitledMembers = new Set(
    data.entitlements.filter(e => e.status === 'active' && (!e.expiresAt || Date.parse(e.expiresAt) > Date.now())).map(e => e.memberId),
  ).size;
  const openableMembers = data.members.filter(m => memberEligible(data, m)).length;
  const openPool = data.pools.find(pool => pool.id === data.settings.personalDefaultPoolId);

  const hasService = verifiedServices.length > 0;
  const hasOpenPool = openPools.length > 0;
  const hasPlan = usablePlans.length > 0;
  const hasEntitled = entitledMembers > 0;
  const onboardingComplete = hasService && hasOpenPool && hasPlan && hasEntitled && firstUse === 'complete';

  const journeySteps = [
    { step: 1, title: '接入并验证模型服务', done: hasService, page: 'models', note: hasService ? `已验证 ${verifiedServices.length} 个服务` : '在「模型服务」配置地址、凭据与价格并验证通过' },
    { step: 2, title: '模型池开放模型', done: hasOpenPool, page: 'pools', note: hasOpenPool ? `已开放 ${openModelsCount} 个模型` : '在「模型池」纳入已验证服务并开放使用' },
    { step: 3, title: '准备可用开通方案', done: hasPlan, page: 'plans', note: hasPlan ? `${usablePlans.length} 个方案可开通` : '创建并启用关联可用模型池的方案' },
    { step: 4, title: '为人员开通额度', done: hasEntitled, page: 'onboarding', note: hasEntitled ? `已开通 ${entitledMembers} 人` : '选择人员与方案发放权益和初始额度' },
    {
      step: 5,
      title: '完成首笔个人调用',
      done: firstUse === 'complete',
      page: 'calls',
      note: firstUse === 'complete' ? '已记录首笔成功调用'
        : firstUse === 'loading' ? '正在核对首笔调用…'
          : firstUse === 'error' ? '调用记录暂时无法读取，稍后重试'
            : firstUse === 'no_permission' ? '无全量调用查看权限，跳过核对'
              : '请同事在「在线使用」或通过密钥发起首次调用',
    },
  ];
  const nextStep = journeySteps.find(s => !s.done);

  const hero = !onboardingComplete && nextStep
    ? { eyebrow: '首次开通', title: `下一步：${nextStep.title}`, lead: nextStep.note, page: nextStep.page, label: `前往${nextStep.title.slice(0, 6)}`, metricVal: openableMembers, metricUnit: '人可开通' }
    : pendingReview
      ? { eyebrow: '待核对费用', title: '有调用等待核对结算', lead: '上游未返回完整用量时会保留预占，核对实际用量后即可释放或结算。', page: 'reviews', label: '去核对费用', metricVal: pendingReview, metricUnit: '笔待核对' }
      : stalledApprovals.length
        ? { eyebrow: '待生效处理', title: '有已批准事项尚未生效', lead: '检查失败原因并修正执行参数，再次执行后额度或模型权益才会写入。', page: 'approvals', label: '处理未生效申请', metricVal: stalledApprovals.length, metricUnit: '项待生效' }
        : pendingApprovals.length
          ? { eyebrow: '待你审批', title: '有新的申请等待决定', lead: '查看申请人的用途、金额与到期日，决定是否批准；批准后单独执行生效。', page: 'approvals', label: '处理申请与审批', metricVal: pendingApprovals.length, metricUnit: '项待审批' }
          : { eyebrow: '日常运营', title: '让同事开始使用 AI', lead: '选择人员和现有方案，确认后开通。开通结果会告诉你接下来该做什么。', page: 'onboarding', label: '为人员开通', metricVal: openableMembers, metricUnit: '人可开通' };

  const approvalTodoTotal = pendingApprovals.length + stalledApprovals.length;
  const todoHeader = pendingReview === null
    ? `${approvalTodoTotal} 项审批 · 费用待核验`
    : `${approvalTodoTotal + pendingReview} 项待处理`;

  const journeyBlock = <ol className="journey-steps" aria-label="首次开通进度">
    {journeySteps.map(item => {
      const isCurrent = nextStep?.step === item.step;
      return <li key={item.step} className={`journey-step ${item.done ? 'is-done' : isCurrent ? 'is-current' : ''}`}>
        <span className="journey-step-num">{item.done ? '✓ 已完成' : `步骤 ${item.step}`}</span>
        <b>{item.title}</b>
        <span className="cell-sub">{item.note}</span>
        {!item.done && <button type="button" className="link-btn" onClick={() => onNavigate(item.page)}>去处理 →</button>}
      </li>;
    })}
  </ol>;

  const content = <div className="overview">
    <PageHead
      icon="home"
      title="运营工作台"
      sub="需要你处理的事项、首次开通进度，以及当前运营口径下的关键数字。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className="btn" onClick={() => void onRefresh()}><Icon name="refresh" size={15} />刷新数据</button>}
    />

    <section className="hero" aria-labelledby="hero-title">
      <div className="hero-grid">
        <div>
          <span className="hero-eyebrow"><i aria-hidden="true" />{hero.eyebrow}</span>
          <h2 id="hero-title">{hero.title}</h2>
          <p className="hero-lead">{hero.lead}</p>
          <div className="hero-num"><b>{integer(hero.metricVal)}</b><span>{hero.metricUnit}</span></div>
          <p className="hero-note">
            当前待你审批 {pendingApprovals.length} 项、批准未生效 {stalledApprovals.length} 项、
            {pendingReview === null ? '费用数量待核验（不按 0 相加）' : `费用待核对 ${pendingReview} 笔`}。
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
          <div className="hero-kv"><span>可开通人数</span><b>{integer(openableMembers)} 人</b></div>
        </div>
      </div>
    </section>

    <StatStrip cells={[
      { label: '可用开通方案', value: integer(usablePlans.length), note: `共 ${data.plans.length} 个方案，含可用模型` },
      { label: '已开通人员', value: integer(entitledMembers), note: '有效个人权益未到期' },
      { label: '已开放模型', value: integer(openModelsCount), note: `${openPools.length} 个就绪模型池` },
      { label: '已验证模型服务', value: integer(verifiedServices.length), note: `共 ${data.services.length} 个接入服务` },
    ]} />

    {!onboardingComplete && <section className="card">
      <div className="card-head">
        <h2>首次开通进度</h2>
        <span className="card-sub">完成 5 个基础环节后即可顺畅开展日常运营</span>
      </div>
      <div className="card-body">{journeyBlock}</div>
    </section>}

    <div className="overview-grid">
      <section className="card overview-todo" aria-labelledby="todo-title">
        <div className="card-head">
          <h2 id="todo-title">需要你处理</h2>
          <span className="todo-total">{todoHeader}</span>
        </div>
        <div className="card-body tight">
          <div className="todo-list">
            <button type="button" className="todo-row" onClick={() => onNavigate('approvals')}>
              <span className="todo-main">
                <span className="todo-title">申请待审批</span>
                <span className="todo-sub">查看申请人的用途、金额与到期日，决定是否批准。</span>
              </span>
              <span className={`todo-count ${pendingApprovals.length ? 'is-alert' : 'is-zero'}`}>{pendingApprovals.length} 项</span>
              <Icon name="arrowRight" size={16} className="todo-arrow" />
            </button>
            <button type="button" className="todo-row" onClick={() => onNavigate('approvals')}>
              <span className="todo-main">
                <span className="todo-title">批准后尚未生效</span>
                <span className="todo-sub">检查执行结果，修正参数后重新执行或关闭。</span>
              </span>
              <span className={`todo-count ${stalledApprovals.length ? 'is-alert' : 'is-zero'}`}>{stalledApprovals.length} 项</span>
              <Icon name="arrowRight" size={16} className="todo-arrow" />
            </button>
            {pendingReview === null ? (
              <button type="button" className="todo-row" onClick={() => onNavigate('monitoring')}>
                <span className="todo-main">
                  <span className="todo-title">调用费用统计待核验</span>
                  <span className="todo-sub">监控采集异常，暂无法确认待核对笔数，请先检查采集状态。</span>
                </span>
                <span className="todo-count is-alert">检查采集 →</span>
                <Icon name="arrowRight" size={16} className="todo-arrow" />
              </button>
            ) : (
              <button type="button" className="todo-row" onClick={() => onNavigate('reviews')}>
                <span className="todo-main">
                  <span className="todo-title">费用待核对</span>
                  <span className="todo-sub">上游未返回完整用量时保留预占，确认实际用量后结算或释放。</span>
                </span>
                <span className={`todo-count ${pendingReview ? 'is-alert' : 'is-zero'}`}>{pendingReview} 笔</span>
                <Icon name="arrowRight" size={16} className="todo-arrow" />
              </button>
            )}
            <button type="button" className="todo-row" onClick={() => nav.navigate('notifications', { space: 'personal' })}>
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

    <details className="disclosure">
      <summary>上手引导</summary>
      <div className="stack">
        <ul className="secondary" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.8 }}>
          <li>先在「模型服务」接入上游并验证连接，再在「模型池」勾选开放模型，最后创建「开通方案」。</li>
          <li>通过「为人员开通」发放权益与初始额度；开通不会自动签发密钥，同事可直接在线使用或按需签发密钥。</li>
          <li>调用失败或用量未完整返回时，在「调用记录 / 费用核对 / 运行监控」中按同一请求编号追溯全链路。</li>
        </ul>
        {onboardingComplete && journeyBlock}
      </div>
    </details>

    <p className="secondary">数字只统计当前账号可处理的事项；采集失败时显示“待核验”，不按 0 相加。</p>
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
