import { hasOperationsAccess, hasPermission, type Member, type Permission, type PlatformSnapshot } from '@ai-gateway/contracts';
import { isResponsibleForApproval } from './format';
import type { IconName } from './icons';

export type Space = 'operations' | 'personal';

export interface PageDef {
  id: string;
  label: string;
  area: string;
  icon: IconName;
  lede: string;
}

export interface AreaDef {
  id: string;
  label: string;
  icon: IconName;
  pages: string[];
  space: Space;
}

const COPY: Record<string, { label: string; lede: string; icon?: IconName }> = {
  overview: { label: '运营工作台', lede: '需要你处理的事项、下一步建议，以及当前运营口径下的关键数字。', icon: 'home' },
  usage: { label: '用量驾驶舱', lede: '谁在用、用在哪、花了多少。按已结束调用统计，未知用量与待核对费用单列。', icon: 'chart' },
  leaderboard: { label: '排行榜', lede: '人员 / 项目 / 应用 / 组织的完整排名与逐行额度入口。', icon: 'chart' },
  onboarding: { label: '为人员开通', lede: '选择人员和方案，确认金额与到期日后开通。开通不创建密钥，也不迁移已有权益。', icon: 'userPlus' },
  plans: { label: '开通方案', lede: '管理方案的模型池、额度、周期与有效期。已有权益按授予时版本保留。', icon: 'layers' },
  approvals: { label: '申请与审批', lede: '按你的审批职责显示申请。批准只表示同意，执行结果单独记录。', icon: 'checklist' },
  projects: { label: '项目', lede: '项目承载一组成员的共同额度；项目结束时回收未使用余额。', icon: 'briefcase' },
  applications: { label: '应用', lede: '应用支持记账与额度两种模式，使用独立 Key 接入。', icon: 'globe' },
  members: { label: '组织与成员', lede: '组织决定权限边界，成员状态决定能否登录和接受开通。', icon: 'users' },
  catalog: { label: '模型登记', lede: '查看已登记模型的来源、配置价格和开放范围。', icon: 'chip' },
  providers: { label: '供应商', lede: '从内置模板或自定义供应商接入服务，并在模型服务页验证连接。', icon: 'server' },
  models: { label: '模型服务', lede: '接入上游服务，管理模型映射、价格与连接验证。', icon: 'server' },
  pools: { label: '模型池', lede: '组合模型服务并控制开放范围，用同一页解释候选排序与跳过原因。', icon: 'layers' },
  capacity: { label: '容量与保护', lede: '查看各边界的保护配置、继承来源与共享关系。', icon: 'sliders' },
  calls: { label: '调用记录', lede: '每次已结束调用的结果、用量与计费依据。默认不保存、不展示正文。', icon: 'list' },
  reviews: { label: '费用核对', lede: '上游未返回完整用量时保留预占，需要人工核对之后才结算。', icon: 'checklist' },
  monitoring: { label: '运行监控', lede: '服务健康、上游连通、实时容量与访问链路。没有流量不代表健康。', icon: 'activity' },
  safety: { label: '安全围栏', lede: '企业统一的输入规则、仅记录与拦截，以及不含正文的安全事件。', icon: 'shield' },
  'media-tasks': { label: '视频任务中心', lede: '视频生成任务的进度、取消与费用。', icon: 'video' },
  settings: { label: '企业设置', lede: '企业名称、默认模型池、默认使用保护、计费日历与数据保留。', icon: 'sliders' },
  keys: { label: '密钥与接入', lede: '密钥只用于工具接入，本身不增加余额。完整值仅在签发时显示一次。', icon: 'key' },
  home: { label: '开始使用', lede: '你当前可用的模型与额度。在线使用不需要先创建密钥。', icon: 'home' },
  online: { label: '在线使用', lede: '直接发起一次调用，结果与费用可在调用记录中追溯到同一请求编号。', icon: 'spark' },
  available: { label: '可用模型', lede: '按用途了解模型能力与关键参数，选择适合任务的模型。', icon: 'chip' },
  quota: { label: '我的额度', lede: '按用途查看额度来源、剩余金额，以及一次调用能使用的上限。', icon: 'wallet' },
  multimodal: { label: '多模态工作台', lede: '用同一份额度处理图片、语音、向量、重排与视频任务。', icon: 'image' },
  agent: { label: '在线 Agent', lede: '用个人额度完成多步任务，并在调用记录中追溯费用。', icon: 'bot' },
  notifications: { label: '通知', lede: '审批结果、额度变化与运行告警的通知，可在原页面打开对应对象。', icon: 'bell' },
};

export const PAGES: Record<string, PageDef> = Object.fromEntries(Object.entries(COPY).map(([id, value]) => [id, {
  id,
  label: value.label,
  area: '',
  icon: value.icon ?? 'grid',
  lede: value.lede,
}]));

const OPS_AREAS: AreaDef[] = [
  { id: 'workbench', label: '工作台', icon: 'home', pages: ['overview'], space: 'operations' },
  { id: 'usage', label: '用量', icon: 'chart', pages: ['usage', 'leaderboard'], space: 'operations' },
  { id: 'people', label: '人员与额度', icon: 'users', pages: ['onboarding', 'plans', 'approvals', 'projects', 'applications', 'members'], space: 'operations' },
  { id: 'models', label: '模型', icon: 'chip', pages: ['catalog', 'providers', 'models', 'pools', 'capacity'], space: 'operations' },
  { id: 'runtime', label: '运行与排查', icon: 'activity', pages: ['calls', 'reviews', 'monitoring', 'safety', 'media-tasks'], space: 'operations' },
  { id: 'enterprise', label: '企业设置', icon: 'sliders', pages: ['settings', 'keys'], space: 'operations' },
];

const PERSONAL_AREAS: AreaDef[] = [
  { id: 'start', label: '开始使用', icon: 'home', pages: ['home'], space: 'personal' },
  { id: 'use', label: '在线使用', icon: 'spark', pages: ['online', 'available'], space: 'personal' },
  { id: 'wallet', label: '额度与密钥', icon: 'wallet', pages: ['quota', 'keys', 'approvals'], space: 'personal' },
  { id: 'records', label: '调用记录', icon: 'list', pages: ['calls'], space: 'personal' },
  { id: 'tools', label: '工具与协作', icon: 'layers', pages: ['multimodal', 'agent', 'media-tasks', 'projects', 'leaderboard', 'applications'], space: 'personal' },
  { id: 'inbox', label: '通知', icon: 'bell', pages: ['notifications'], space: 'personal' },
];

const PERSONAL_OPEN = new Set(['home', 'online', 'available', 'quota', 'keys', 'approvals', 'calls', 'multimodal', 'agent', 'media-tasks', 'projects', 'applications', 'notifications']);

const PAGE_PERMISSIONS: Record<string, Permission> = {
  overview: 'administration.manage',
  usage: 'usage.read.all', leaderboard: 'usage.read.all',
  onboarding: 'administration.manage', plans: 'administration.manage',
  approvals: 'finance.read', projects: 'finance.read', applications: 'finance.read',
  catalog: 'models.read', providers: 'models.read', models: 'models.read', pools: 'models.read', capacity: 'models.read',
  members: 'administration.manage', keys: 'audit.read', monitoring: 'monitoring.read',
  'media-tasks': 'monitoring.read', safety: 'security.read', calls: 'calls.read.all', reviews: 'finance.read',
  settings: 'audit.read',
};

export const IMPLEMENTED = new Set<string>([
  'overview', 'calls', 'reviews', 'home', 'online', 'quota', 'available', 'notifications',
  'onboarding', 'plans', 'approvals', 'members', 'keys', 'usage', 'leaderboard',
  'projects', 'applications', 'settings',
  'catalog', 'providers', 'models', 'pools', 'capacity',
  'monitoring', 'safety', 'media-tasks', 'multimodal', 'agent',
]);

export function isActiveProjectManager(snapshot?: PlatformSnapshot): boolean {
  if (!snapshot) return false;
  return snapshot.projects.some(p => p.status === 'active' && p.managerId === snapshot.actor.id);
}

export function canAccessOperations(actor: PlatformSnapshot['actor']): boolean {
  return hasOperationsAccess(actor as Member) || allowedPages(actor, 'operations').length > 0;
}

export function allowedPages(actor: PlatformSnapshot['actor'], space: Space, snapshot?: PlatformSnapshot): string[] {
  const areas = space === 'operations' ? OPS_AREAS : PERSONAL_AREAS;
  const ids = areas.flatMap(area => area.pages);
  return ids.filter(id => {
    if (space === 'personal') {
      if (id === 'leaderboard') {
        return hasPermission(actor as Member, 'usage.read.all') || isActiveProjectManager(snapshot);
      }
      if (id === 'applications' && snapshot && snapshot.applications.length === 0 && !hasPermission(actor as Member, 'finance.read')) {
        return false;
      }
      if (PERSONAL_OPEN.has(id)) return true;
    }
    const permission = PAGE_PERMISSIONS[id];
    if (!permission) return true;
    return hasPermission(actor as Member, permission);
  });
}

export function areasFor(actor: PlatformSnapshot['actor'], space: Space, snapshot?: PlatformSnapshot): AreaDef[] {
  const source = space === 'operations' ? OPS_AREAS : PERSONAL_AREAS;
  const allowed = new Set(allowedPages(actor, space, snapshot));
  return source
    .map(area => ({ ...area, pages: area.pages.filter(page => allowed.has(page)) }))
    .filter(area => area.pages.length > 0);
}

export function areaOf(page: string, space: Space): AreaDef | undefined {
  return (space === 'operations' ? OPS_AREAS : PERSONAL_AREAS).find(area => area.pages.includes(page));
}

export function landingPage(actor: PlatformSnapshot['actor'], space: Space, snapshot?: PlatformSnapshot): string {
  if (space === 'operations') {
    const allowed = new Set(allowedPages(actor, space, snapshot));
    if (allowed.has('overview')) return 'overview';
    if (hasPermission(actor as Member, 'monitoring.write') && allowed.has('monitoring')) return 'monitoring';
    const areas = areasFor(actor, space, snapshot);
    return areas[0]?.pages[0] ?? 'overview';
  }
  return 'home';
}

export function pageLabel(id: string, space?: Space, snapshot?: PlatformSnapshot): string {
  if (space === 'personal') {
    if (id === 'leaderboard') return '项目用量';
    if (id === 'approvals' && snapshot && !hasPermission(snapshot.actor as Member, 'finance.read') && !isActiveProjectManager(snapshot)) {
      return '我的申请';
    }
  }
  return COPY[id]?.label ?? id;
}

export function pageBadges(data: PlatformSnapshot): Record<string, number> {
  const actor = data.actor;
  const badges: Record<string, number> = {};
  const actionable = data.approvals.filter(approval =>
    ['pending', 'approved', 'failed'].includes(approval.status) && isResponsibleForApproval(data, approval),
  ).length;
  if (actionable) badges.approvals = actionable;
  if (hasPermission(actor as Member, 'finance.read') && data.pendingReviewCount) {
    badges.reviews = data.pendingReviewCount;
  }
  const unread = data.notifications.filter(notification => notification.recipientId === actor.id && !notification.readAt).length;
  if (unread) badges.notifications = unread;
  return badges;
}
