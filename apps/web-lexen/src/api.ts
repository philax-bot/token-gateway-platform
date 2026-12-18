import type {
  ApplicationActivity, ApplicationDetail, AuditPage, AuditQuery, CallLog, CallPage, CallQuery, CallRelations,
  CapacitySnapshot, GuardrailAssessment, GuardrailPolicy, MediaTaskPage, ModelService, MonitorSnapshot,
  PlatformCommand, PlatformSnapshot, PriceSnapshot, PricingCalendar, ProjectDetail, RetentionReport, RoutingSimulation, SafetyEvent, SafetyQuery,
  UsageAnalytics, UsageAnalyticsQuery, VerificationRun, VerificationRunPage,
} from '@ai-gateway/contracts';

/* Same-origin in development (Vite proxies /api) and in deployment. */
const base = (import.meta.env.VITE_CONTROL_PLANE_URL ?? '').replace(/\/+$/, '');
/* The gateway is proxied on the same origin (/v1), so the browser never makes a
   cross-origin call and no gateway CORS origin has to be added. */
export const gatewayBaseUrl = '';
export const legacyWebUrl = import.meta.env.VITE_LEGACY_WEB_URL
  ?? (import.meta.env.DEV ? 'http://127.0.0.1:5176' : '/legacy/');

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export class UnauthenticatedError extends ApiError {
  constructor(message: string) { super(message, 401); }
}

function readable(status: number, raw: unknown, path: string): string {
  const value = Array.isArray(raw) ? raw.join('；') : typeof raw === 'string' ? raw : '';
  if (status === 401) {
    if (path.endsWith('/auth/login')) return '账号或密码不正确，请核对后重试。';
    return value === 'login required' ? '请先登录企业账号后继续。' : '登录已过期，请重新登录。';
  }
  if (status === 403) {
    if (path.endsWith('/auth/setup')) return '安装口令无效，请向安装负责人核对。';
    if (/disabled|expired/.test(value)) return '账号或所属组织已停用、到期，请联系运营管理员。';
    return /[\u4e00-\u9fff]/.test(value) ? value : '当前账号没有这项权限。请刷新页面，或联系运营管理员。';
  }
  if (status === 409) return /preview/.test(value) ? '内容已更新，影响预览已失效，请重新核对后再提交。' : value || '操作与当前状态冲突，请刷新后重试。';
  if (status >= 500) return '服务暂时无法完成请求，请稍后刷新结果后再重试。';
  return value || `请求未完成（HTTP ${status}），请稍后重试。`;
}

async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'include',
      signal,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('连接已中断，请稍后重试；若刚提交过操作，请先刷新结果。', 0);
  }
  let value: unknown;
  try { value = await response.json(); } catch {
    if (response.ok) return undefined as T;
    throw new ApiError(readable(response.status, null, path), response.status);
  }
  if (!response.ok) {
    const message = readable(response.status, (value as { message?: unknown } | null)?.message, path);
    throw response.status === 401 ? new UnauthenticatedError(message) : new ApiError(message, response.status);
  }
  return value as T;
}

export const api = request;

export const loadState = () => request<PlatformSnapshot>('/api/v1/platform/state');
export const loadBootstrap = () => request<{ required: boolean; devLogin: boolean; tokenRequired: boolean }>('/api/v1/auth/bootstrap');
export const login = (directoryId: string, password: string) => request<{ member: unknown }>('/api/v1/auth/login', { directoryId, password });
export const setupWorkspace = (payload: { directoryId: string; name: string; password: string; bootstrapToken: string }) => request<{ initialized: boolean }>('/api/v1/auth/setup', payload);
export const logout = () => request<Record<string, never>>('/api/v1/auth/logout', {});

export const queryCalls = (query: CallQuery, signal?: AbortSignal) => request<CallPage>('/api/v1/platform/calls/query', query, signal);
export interface ApprovalDetail {
  approval: import('@ai-gateway/contracts').Approval;
  applicantName: string;
  responsible: { id: string; name: string }[];
  history: import('@ai-gateway/contracts').AuditEntry[];
  permissions: { decide: boolean; repair: boolean; execute: boolean; withdraw: boolean; close: boolean };
}
export const approvalDetail = (id: string) => request<ApprovalDetail>(`/api/v1/platform/approvals/${encodeURIComponent(id)}`);
export const usageAnalytics = (query: UsageAnalyticsQuery) => request<UsageAnalytics>('/api/v1/platform/analytics/usage', query);

export interface Preview { impact: Record<string, unknown>; revision: number; previewToken: string }
export const previewCommand = (command: PlatformCommand) => request<Preview>('/api/v1/platform/preview', command);
export const executeCommand = (command: PlatformCommand) => request<{ result: unknown; revision: number; replayed: boolean }>('/api/v1/platform/commands', command);

export interface PersonSummary {
  id: string; name: string; directoryId: string; organizationId: string; organizationPath: string;
  category: 'employee' | 'contractor'; active: boolean; validUntil: string | null;
  selectable: boolean; unavailableReason: string | null;
}
export interface PersonPage { items: PersonSummary[]; total: number; page: number; pageSize: number }
export interface PersonQuery {
  scope: 'directory' | 'onboarding' | 'manager' | 'owner' | 'sponsor' | 'project-members' | 'project-allocation';
  projectId?: string; query?: string; organizationId?: string; includeChildren?: boolean;
  category?: 'employee' | 'contractor'; page?: number; pageSize?: number; ids?: string[]; excludeIds?: string[];
}
export const queryPeople = (query: PersonQuery) => request<PersonPage>('/api/v1/platform/people/query', query);
export interface PersonOrganization { id: string; name: string; path: string; parentId: string | null; active: boolean; hasChildren: boolean }
export const queryPersonOrganizations = (query: { scope: PersonQuery['scope']; projectId?: string; parentId?: string | null; query?: string; page?: number; pageSize?: number }) =>
  request<{ items: PersonOrganization[]; total: number; page: number; pageSize: number }>('/api/v1/platform/people/organizations', query);
export const callRelations = (requestId: string) => request<CallRelations>(`/api/v1/platform/calls/${encodeURIComponent(requestId)}`);
export const projectDetail = (id: string) => request<ProjectDetail>(`/api/v1/platform/projects/${encodeURIComponent(id)}`);
export const applicationActivity = () => request<Record<string, ApplicationActivity>>('/api/v1/platform/application-activity');
export const applicationDetail = (id: string) => request<ApplicationDetail>(`/api/v1/platform/applications/${encodeURIComponent(id)}`);
export const loadRetention = () => request<RetentionReport>('/api/v1/platform/retention');
export const loadPricingCalendars = () => request<PricingCalendar[]>('/api/v1/platform/pricing-calendars');
export const savePricingCalendar = (payload: Record<string, unknown>) => request<PricingCalendar>('/api/v1/platform/pricing-calendars', payload);
export const syncPricingCalendar = (id: string, year: 'current' | 'next') =>
  request<PricingCalendar>(`/api/v1/platform/pricing-calendars/${encodeURIComponent(id)}/sync`, { year });
export const importPricingCalendar = (id: string, payload: unknown) =>
  request<PricingCalendar>(`/api/v1/platform/pricing-calendars/${encodeURIComponent(id)}/import`, payload);
export const publishPricingCalendar = (id: string, year: number, version: string) =>
  request<PricingCalendar>(`/api/v1/platform/pricing-calendars/${encodeURIComponent(id)}/publish`, { year, version });
export const queryAudit = (query: AuditQuery) => request<AuditPage>('/api/v1/platform/audit/query', query);
export const loadMonitoring = () => request<MonitorSnapshot>('/api/v1/platform/monitoring');
export const checkMonitoring = () => request<{ collectionQuality: string }>('/api/v1/platform/monitoring/check', {});
export const loadCapacity = () => request<CapacitySnapshot>('/api/v1/platform/monitoring/capacity');
export const verifyService = (id: string) => request<ModelService & { verificationRun: VerificationRun; verificationApplied: boolean; replayed: boolean }>(`/api/v1/platform/services/${encodeURIComponent(id)}/verify`, {});
export const serviceVerifications = (id: string) => request<VerificationRunPage>(`/api/v1/platform/services/${encodeURIComponent(id)}/verifications?limit=20`);
export const simulatePool = (id: string, body: Record<string, unknown>) => request<RoutingSimulation>(`/api/v1/platform/pools/${encodeURIComponent(id)}/simulate`, body);
export interface SafetyReport { policy: GuardrailPolicy; items: SafetyEvent[]; nextCursor: string | null; counts: { block: number; observe: number } }
export const querySafety = (query: SafetyQuery) => request<SafetyReport>('/api/v1/platform/safety/query', query);
export const trialSafety = (payload: { text: string; modelId: string }) => request<{ result: GuardrailAssessment }>('/api/v1/platform/safety/trial', payload);
export const queryMediaTasks = (query: { limit?: number; cursor?: string }) => request<MediaTaskPage>('/api/v1/platform/media/tasks/query', query);
export const markNotificationsRead = (id?: string) => request<{ result: { count: number } }>('/api/v1/platform/commands', {
  type: id === undefined ? 'notification.read_all' : 'notification.read',
  payload: id === undefined ? {} : { id },
  idempotencyKey: crypto.randomUUID(),
});

export interface OnlineQuote {
  decision: 'allow' | 'deny';
  reasonCode: string;
  sourceName?: string;
  reservedAmount?: number;
  price?: PriceSnapshot;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  maxOutputTokens?: number;
}
export const quoteOnline = (payload: { purpose: string; projectId: string | null; model: string; messages: { role: string; content: string }[]; max_tokens?: number }) =>
  request<OnlineQuote>('/api/v1/platform/quote', payload);
export const onlineCredential = (payload: { purpose: string; projectId: string | null }) =>
  request<{ token: string }>('/api/v1/platform/online-credential', payload);

export function gatewayErrorCode(raw: string): string | undefined {
  try { return (JSON.parse(raw) as { error?: { code?: string } }).error?.code; } catch { return undefined; }
}

export function gatewayFailureMessage(raw: string): string {
  try {
    const value = JSON.parse(raw) as { error?: { code?: string; type?: string }; requestId?: string };
    if (value.error?.code === 'policy_stale') return '价格已更新，请核对最新预估费用后重试。';
    if (['safety_policy_violation', 'guardrail_policy_stale', 'guardrail_unavailable'].includes(value.error?.type ?? '')) {
      return value.error?.type === 'safety_policy_violation'
        ? `输入被企业安全策略拦截，未发送给模型，未扣费。${value.requestId ? `请求编号：${value.requestId}` : ''}`
        : value.error?.type === 'guardrail_policy_stale' ? '安全策略已更新，请重试。' : '安全检查暂不可用，请稍后重试。';
    }
  } catch { /* keep the raw body */ }
  return raw || '调用未完成，请稍后重试。';
}

export type { CallLog, CallPage, PlatformSnapshot };
