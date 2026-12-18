import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformSnapshot } from '@ai-gateway/contracts';
import { legacyWebUrl, loadBootstrap, loadState, logout as logoutRequest, UnauthenticatedError } from './api';
import { Icon } from './icons';
import type { ServiceOnboardingRequest } from './provider-onboarding';
import { Modal, useEscapeLayer } from './ui';
import { OverviewPage } from './pages/Overview';
import { CallsPage, ReviewPage } from './pages/Calls';
import { PersonalHome } from './pages/PersonalHome';
import { OnlinePage, type OnlineRequest } from './pages/Online';
import { QuotaPage } from './pages/Quota';
import { AvailablePage } from './pages/Available';
import { NotificationsPage } from './pages/Notifications';
import { OnboardingPage, type OnboardingRequest } from './pages/Onboarding';
import { ApprovalsPage } from './pages/Approvals';
import { KeysPage } from './pages/Keys';
import { MembersPage } from './pages/Members';
import { PlansPage } from './pages/Plans';
import { UsagePage, LeaderboardPage } from './pages/Usage';
import { ProjectsPage } from './pages/Projects';
import { ApplicationsPage } from './pages/Applications';
import { SettingsPage } from './pages/Settings';
import { CatalogPage } from './pages/Catalog';
import { ProvidersPage } from './pages/Providers';
import { ModelsPage } from './pages/Models';
import { PoolsPage } from './pages/Pools';
import { CapacityPage } from './pages/Capacity';
import { MonitoringPage } from './pages/Monitoring';
import { SafetyPage } from './pages/Safety';
import { MediaTasksPage } from './pages/MediaTasks';
import { MultimodalPage } from './pages/Multimodal';
import { AgentPage } from './pages/Agent';
import { MigratingPage } from './pages/Migrating';
import { Login, type BootStatus } from './pages/Login';
import { initials } from './format';
import {
  IMPLEMENTED, allowedPages, areasFor, canAccessOperations, landingPage, pageBadges, pageLabel, type Space,
} from './nav';

interface Route { space: Space; page: string }
interface PaletteEntry { page: string; space: Space; label: string; group: string }

const SPACE_LABEL: Record<Space, string> = { operations: '运营空间', personal: '个人空间' };
const SPACE_PREFIX: Record<Space, string> = { operations: 'ops', personal: 'me' };
const routeKey = (route: Route) => `${route.space}:${route.page}`;

function routeFromHash(actor: PlatformSnapshot['actor']): Route {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [spaceKey, page] = raw.split('/');
  const canOps = canAccessOperations(actor);
  const space: Space = spaceKey === 'me' || !canOps ? 'personal' : spaceKey === 'ops' ? 'operations' : 'operations';
  if (page && allowedPages(actor, space).includes(page)) return { space, page };
  return { space, page: landingPage(actor, space) };
}

function writeHash(route: Route) {
  const next = `#/${SPACE_PREFIX[route.space]}/${route.page}`;
  if (window.location.hash !== next) window.history.pushState(null, '', next);
}

export function App() {
  const [snapshot, setSnapshot] = useState<PlatformSnapshot | null>(null);
  const [boot, setBoot] = useState<BootStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState('');
  const [authMessage, setAuthMessage] = useState('');
  const [route, setRoute] = useState<Route>({ space: 'personal', page: 'home' });
  const [visited, setVisited] = useState<Route[]>([]);
  const [toast, setToast] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [onlineRequest, setOnlineRequest] = useState<OnlineRequest | undefined>();
  const [serviceOnboarding, setServiceOnboarding] = useState<ServiceOnboardingRequest | undefined>();
  const [onboardingRequest, setOnboardingRequest] = useState<OnboardingRequest | undefined>();
  const [calendarReminderDismissed, setCalendarReminderDismissed] = useState(false);
  const [settingsFocusCalendarToken, setSettingsFocusCalendarToken] = useState<string | undefined>();

  const notify = useCallback((message: string) => setToast(message), []);

  const recordRoute = useCallback((next: Route) => {
    setRoute(next);
    setVisited(previous => {
      const key = routeKey(next);
      if (previous.some(item => routeKey(item) === key)) return previous;
      return [...previous, next].slice(-12);
    });
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen(open => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refresh = useCallback(async () => {
    try {
      const next = await loadState();
      setSnapshot(next);
      setFatal('');
      return true;
    } catch (cause) {
      if (cause instanceof UnauthenticatedError) {
        setAuthMessage(cause.message);
        setSnapshot(null);
        setVisited([]);
        return false;
      }
      setFatal(cause instanceof Error ? cause.message : '工作区读取失败');
      return false;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const state = await loadState();
        if (!alive) return;
        setSnapshot(state);
        const initial = routeFromHash(state.actor);
        recordRoute(initial);
        writeHash(initial);
      } catch (cause) {
        if (!alive) return;
        if (!(cause instanceof UnauthenticatedError)) setFatal(cause instanceof Error ? cause.message : '无法连接企业工作空间');
        const status = await loadBootstrap().catch(() => null);
        if (!alive) return;
        setBoot(status ?? { required: false, tokenRequired: false, devLogin: false });
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [recordRoute]);

  useEffect(() => {
    if (!snapshot) return;
    const onHash = () => {
      recordRoute(routeFromHash(snapshot.actor));
      window.scrollTo({ top: 0, behavior: 'auto' });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [snapshot, recordRoute]);

  const navigate = useCallback((page: string, space?: Space) => {
    const next: Route = { space: space ?? route.space, page };
    recordRoute(next);
    writeHash(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [route.space, recordRoute]);

  const useModel = useCallback((purposeId: string, modelId: string) => {
    setOnlineRequest({ purposeId, modelId, token: crypto.randomUUID() });
    navigate('online', 'personal');
  }, [navigate]);

  const connectService = useCallback((providerId?: string, definitionId?: string) => {
    setServiceOnboarding({ providerId, definitionId, token: crypto.randomUUID() });
    navigate('models', 'operations');
  }, [navigate]);

  const usePlanForOnboarding = useCallback((planId: string) => {
    setOnboardingRequest({ planId, token: crypto.randomUUID() });
    navigate('onboarding', 'operations');
  }, [navigate]);

  const switchSpace = useCallback((space: Space) => {
    if (!snapshot) return;
    navigate(landingPage(snapshot.actor, space), space);
  }, [navigate, snapshot]);

  const paletteEntries = useMemo<PaletteEntry[]>(() => {
    if (!snapshot) return [];
    const spaces: Space[] = canAccessOperations(snapshot.actor) ? ['operations', 'personal'] : ['personal'];
    return spaces.flatMap(space =>
      areasFor(snapshot.actor, space).flatMap(area => area.pages.map(page => ({
        page, space, label: pageLabel(page), group: `${SPACE_LABEL[space]} · ${area.label}`,
      }))).sort((a, b) => Number(IMPLEMENTED.has(b.page)) - Number(IMPLEMENTED.has(a.page))));
  }, [snapshot]);

  const signOut = useCallback(async () => {
    try { await logoutRequest(); } catch { /* local session ends either way */ }
    setSnapshot(null);
    setVisited([]);
    setCalendarReminderDismissed(false);
    setAuthMessage('已退出登录。');
    setBoot(await loadBootstrap().catch(() => ({ required: false, tokenRequired: false, devLogin: false })));
  }, []);

  if (loading) return <div className="loading-state">正在连接企业工作空间…</div>;
  if (!snapshot) return <Login boot={boot ?? { required: false, tokenRequired: false, devLogin: false }} message={authMessage} onDone={async () => {
    setAuthMessage('');
    const state = await loadState();
    setSnapshot(state);
    const initial = routeFromHash(state.actor);
    setVisited([initial]);
    setRoute(initial);
    writeHash(initial);
  }} />;

  const actor = snapshot.actor;
  const areas = areasFor(actor, route.space);
  const area = areas.find(item => item.pages.includes(route.page));
  const badges = pageBadges(snapshot);
  const canOperate = canAccessOperations(actor);
  const home = () => navigate(landingPage(actor, route.space));
  const mounted = visited.some(item => routeKey(item) === routeKey(route)) ? visited : [...visited, route];
  const calendarReminder = calendarReminderDismissed ? undefined : snapshot.pricingCalendarReminder;

  return <div className="app">
    <Rail areas={areas} page={route.page} badges={badges} space={route.space}
      onNavigate={page => navigate(page)} onHome={home} />
    <TopBar company={snapshot.settings.name}
      areaLabel={area && area.label !== pageLabel(route.page) ? area.label : ''} page={route.page}
      space={route.space} canOperate={canOperate} unread={badges.notifications ?? 0} actorName={actor.name}
      onSearch={() => setPaletteOpen(true)} onNavigate={(page, space) => navigate(page, space)} onSwitchSpace={switchSpace}
      onSignOut={() => void signOut()} onHome={home} />
    <main className="main">
      <div className="page">
        {fatal && <div className="notice is-danger" role="alert">{fatal}<button type="button" className="link-btn" onClick={() => void refresh()}>重试</button></div>}
        {mounted.map(entry => {
          const active = routeKey(entry) === routeKey(route);
          return <div key={routeKey(entry)} hidden={!active}>
            <PageBody snapshot={snapshot} route={entry} active={active} navigate={navigate} notify={notify} refresh={refresh}
              onlineRequest={onlineRequest} onConsumeRequest={() => setOnlineRequest(undefined)} onUseModel={useModel}
              serviceOnboarding={serviceOnboarding} onConsumeServiceOnboarding={() => setServiceOnboarding(undefined)} onConnectService={connectService}
              onboardingRequest={onboardingRequest} onConsumeOnboarding={() => setOnboardingRequest(undefined)} onUsePlan={usePlanForOnboarding}
              settingsFocusCalendarToken={settingsFocusCalendarToken} onConsumeFocusCalendar={() => setSettingsFocusCalendarToken(undefined)} />
          </div>;
        })}
      </div>
    </main>
    {toast && <div className="toast is-ok" role="status">{toast}</div>}
    {calendarReminder && !paletteOpen && <Modal
      title={`${calendarReminder.year} 年计费日历提醒`}
      subtitle="确保次年法定节假日与补班数据及时就绪，避免影响峰谷计价。"
      icon="calendar"
      onClose={() => setCalendarReminderDismissed(true)}
      footer={<div className="foot-actions">
        <button type="button" className="btn" onClick={() => setCalendarReminderDismissed(true)}>稍后查看</button>
        <button type="button" className="btn btn-primary" onClick={() => {
          setCalendarReminderDismissed(true);
          setSettingsFocusCalendarToken(crypto.randomUUID());
          navigate('settings', 'operations');
        }}>查看计费日历</button>
      </div>}>
      <div className="stack">
        {calendarReminder.published + calendarReminder.pending + calendarReminder.missing > 0
          ? <p>已发布 <b className="mono">{calendarReminder.published}</b> 份，待核对 <b className="mono">{calendarReminder.pending}</b> 份，缺少次年数据 <b className="mono">{calendarReminder.missing}</b> 份。</p>
          : <p>尚未配置企业计费日历。</p>}
        <p className="secondary">北京时间 12 月 30 日，仍待核对的次年日历将自动发布。管理员可提前前往「企业设置 → 计费日历」核对并发布。</p>
      </div>
    </Modal>}
    {paletteOpen && <CommandPalette entries={paletteEntries} onClose={() => setPaletteOpen(false)}
      onPick={entry => { setPaletteOpen(false); navigate(entry.page, entry.space); }} />}
  </div>;
}

function PageBody({ snapshot, route, active, navigate, notify, refresh, onlineRequest, onConsumeRequest, onUseModel, serviceOnboarding, onConsumeServiceOnboarding, onConnectService, onboardingRequest, onConsumeOnboarding, onUsePlan, settingsFocusCalendarToken, onConsumeFocusCalendar }: {
  snapshot: PlatformSnapshot; route: Route; active: boolean; navigate: (page: string, space?: Space) => void;
  notify: (message: string) => void; refresh: () => Promise<boolean>;
  onlineRequest?: OnlineRequest; onConsumeRequest: () => void;
  onUseModel: (purposeId: string, modelId: string) => void;
  serviceOnboarding?: ServiceOnboardingRequest; onConsumeServiceOnboarding: () => void;
  onConnectService: (providerId?: string, definitionId?: string) => void;
  onboardingRequest?: OnboardingRequest; onConsumeOnboarding: () => void;
  onUsePlan: (planId: string) => void;
  settingsFocusCalendarToken?: string; onConsumeFocusCalendar: () => void;
}) {
  switch (route.page) {
    case 'overview':
      return <OverviewPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} />;
    case 'calls':
      return <CallsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onToast={notify} />;
    case 'reviews':
      return <ReviewPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onToast={notify} onRefresh={refresh} />;
    case 'home':
      return <PersonalHome data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onUseModel={onUseModel} />;
    case 'online':
      return <OnlinePage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)}
        onRefresh={refresh} request={onlineRequest} onConsume={onConsumeRequest} />;
    case 'quota':
      return <QuotaPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'available':
      return <AvailablePage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)}
        onUseModel={onUseModel} onToast={notify} />;
    case 'notifications':
      return <NotificationsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onToast={notify} onRefresh={refresh} />;
    case 'onboarding':
      return <OnboardingPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify}
        request={onboardingRequest} onConsume={onConsumeOnboarding} />;
    case 'plans':
      return <PlansPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify}
        onUsePlan={onUsePlan} />;
    case 'approvals':
      return <ApprovalsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'members':
      return <MembersPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'keys':
      return <KeysPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'usage':
      return <UsagePage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} />;
    case 'leaderboard':
      return <LeaderboardPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} />;
    case 'projects':
      return <ProjectsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} onUseModel={onUseModel} />;
    case 'applications':
      return <ApplicationsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'settings':
      return <SettingsPage data={snapshot} page={route.page} space={route.space} active={active}
        focusCalendarToken={settingsFocusCalendarToken} onConsumeFocusCalendar={onConsumeFocusCalendar}
        onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'catalog':
      return <CatalogPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} onConnectService={onConnectService} />;
    case 'providers':
      return <ProvidersPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} onConnectService={onConnectService} />;
    case 'models':
      return <ModelsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify}
        onboardingRequest={serviceOnboarding} onConsumeOnboarding={onConsumeServiceOnboarding} />;
    case 'pools':
      return <PoolsPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'capacity':
      return <CapacityPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'monitoring':
      return <MonitoringPage data={snapshot} page={route.page} space={route.space} active={active} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'safety':
      return <SafetyPage data={snapshot} page={route.page} space={route.space} active={active} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'media-tasks':
      return <MediaTasksPage data={snapshot} page={route.page} space={route.space} active={active} onNavigate={page => navigate(page)} onToast={notify} />;
    case 'multimodal':
      return <MultimodalPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    case 'agent':
      return <AgentPage data={snapshot} page={route.page} space={route.space} onNavigate={page => navigate(page)} onRefresh={refresh} onToast={notify} />;
    default:
      return <MigratingPage page={route.page} space={route.space} onNavigate={page => navigate(page)} />;
  }
}

/* ---------- 图标栏（顶栏已提供空间切换，侧栏只负责区域导航） ---------- */
function Rail({ areas, page, badges, space, onNavigate, onHome }: {
  areas: ReturnType<typeof areasFor>; page: string; badges: Record<string, number>; space: Space;
  onNavigate: (page: string) => void; onHome: () => void;
}) {
  return <aside className="rail" aria-label="主导航">
    <button type="button" className="rail-logo" aria-label="回到开始页" onClick={onHome}>
      <Icon name="signal" size={22} />
    </button>
    <nav className="rail-nav" aria-label={SPACE_LABEL[space]}>
      {areas.map(item => {
        const count = item.pages.reduce((sum, id) => sum + (badges[id] ?? 0), 0);
        const current = item.pages.includes(page);
        return <button key={item.id} type="button" className="rail-link" aria-current={current ? 'page' : undefined}
          aria-label={item.label} onClick={() => onNavigate(item.pages[0])}>
          <Icon name={item.icon} size={20} />
          <span className="rail-tip">{item.label}</span>
          {count > 0 && <span className="rail-dot">{count > 9 ? '9+' : count}</span>}
        </button>;
      })}
    </nav>
  </aside>;
}

/* ---------- 顶栏 ---------- */
function TopBar({ company, areaLabel, page, space, canOperate, unread, actorName, onSearch, onNavigate, onSwitchSpace, onSignOut, onHome }: {
  company: string; areaLabel: string; page: string; space: Space; canOperate: boolean; unread: number;
  actorName: string; onSearch: () => void;
  onNavigate: (page: string, space?: Space) => void; onSwitchSpace: (space: Space) => void;
  onSignOut: () => void; onHome: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEscapeLayer(menuOpen, () => setMenuOpen(false));

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [menuOpen]);

  return <header className="topbar">
    <div className="crumb">
      <button type="button" className="crumb-home" aria-label="回到开始页" onClick={onHome}><Icon name="home" size={16} /></button>
      {areaLabel && <>
        <span className="crumb-area">{areaLabel}</span>
        <span className="crumb-sep" aria-hidden="true">/</span>
      </>}
      <span className="crumb-current">{pageLabel(page)}</span>
    </div>
    <span className="crumb-company" title={company}><i aria-hidden="true" />{company}</span>
    <span className="topbar-spacer" />
    {canOperate && <div className="space-toggle" role="group" aria-label="切换空间">
      {(['operations', 'personal'] as Space[]).map(value => <button key={value} type="button" aria-pressed={space === value}
        onClick={() => onSwitchSpace(value)}>{value === 'operations' ? '运营' : '个人'}<span className="space-suffix">空间</span></button>)}
    </div>}
    <button type="button" className="tool-btn" aria-label="搜索页面（Ctrl K）" onClick={onSearch}>
      <Icon name="search" size={16} /><span className="label">搜索</span><kbd>Ctrl K</kbd>
    </button>
    <button type="button" className="tool-btn" aria-label={`通知，${unread} 条未读`} onClick={() => onNavigate('notifications')}>
      <Icon name="bell" size={17} />
      {unread > 0 && <span className="count">{unread > 9 ? '9+' : unread}</span>}
    </button>
    <div ref={menuRef} className="user-menu">
      <button type="button" className="user-chip" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}>
        <span className="avatar" aria-hidden="true">{initials(actorName)}</span>
        <span className="name">{actorName}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {menuOpen && <div className="menu-popover" role="menu">
        <p className="menu-title">{actorName} · {SPACE_LABEL[space]}</p>
        {canOperate && <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onSwitchSpace(space === 'operations' ? 'personal' : 'operations'); }}>
          <Icon name={space === 'operations' ? 'wallet' : 'users'} size={15} />
          {space === 'operations' ? '切换到个人空间' : '切换到运营空间'}
        </button>}
        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); window.open(legacyWebUrl, '_blank', 'noreferrer'); }}>
          <Icon name="external" size={15} />打开旧版界面
        </button>
        <div className="menu-sep" />
        <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); onSignOut(); }}>
          <Icon name="logout" size={15} />退出登录
        </button>
      </div>}
    </div>
  </header>;
}

/* ---------- 命令面板 ---------- */
function CommandPalette({ entries, onClose, onPick }: {
  entries: PaletteEntry[]; onClose: () => void; onPick: (entry: PaletteEntry) => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = needle
      ? entries.filter(entry => `${entry.label} ${entry.group} ${entry.page}`.toLowerCase().includes(needle))
      : entries;
    return list.slice(0, 12);
  }, [entries, query]);

  useEscapeLayer(true, onClose);
  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown') { event.preventDefault(); setActive(value => Math.min(value + 1, filtered.length - 1)); }
      if (event.key === 'ArrowUp') { event.preventDefault(); setActive(value => Math.max(value - 1, 0)); }
      if (event.key === 'Enter' && filtered[active]) { event.preventDefault(); onPick(filtered[active]); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active, filtered, onPick]);

  return <div className="palette-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="palette" role="dialog" aria-modal="true" aria-label="搜索页面">
      <div className="palette-head">
        <Icon name="search" size={17} />
        <input ref={inputRef} value={query} onChange={event => setQuery(event.target.value)}
          placeholder="搜索页面：调用记录、费用核对、我的额度…" aria-label="搜索页面" />
        <kbd>ESC</kbd>
      </div>
      <div className="palette-list">
        {filtered.length ? filtered.map((entry, index) =>
          <button key={`${entry.space}/${entry.page}`} type="button" className={`palette-item ${index === active ? 'is-active' : ''}`}
            onMouseEnter={() => setActive(index)} onClick={() => onPick(entry)}>
            <Icon name="arrowRight" size={14} />
            <span className="palette-name">{entry.label}</span>
            {!IMPLEMENTED.has(entry.page) && <span className="tag">迁移中</span>}
            <span className="palette-group">{entry.group}</span>
          </button>)
          : <p className="palette-empty">没有匹配的页面。</p>}
      </div>
      <div className="palette-foot">
        <span>↑↓ 选择</span>
        <span>Enter 打开</span>
        <span>Esc 关闭</span>
      </div>
    </div>
  </div>;
}
