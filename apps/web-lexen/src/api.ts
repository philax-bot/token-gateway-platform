import type {
  ApplicationActivity, ApplicationDetail, AuditEntry, AuditPage, AuditQuery, CallErrorBreakdown, CallErrorQuery,
  CallLog, CallPage, CallQuery, CallRelations, CapacitySnapshot, GatewayTracePage, GatewayTraceQuery,
  GuardrailAssessment, GuardrailPolicy, MediaTaskPage, ModelRange, ModelService, MonitorSnapshot,
  PlatformCommand, PlatformSnapshot, PriceSnapshot, PricingCalendar, ProjectDetail, RetentionReport,
  RoutingSimulation, SafetyEvent, SafetyQuery, UsageAnalytics, UsageAnalyticsQuery, UsageLimits,
  VerificationRun, VerificationRunPage,
} from '@ai-gateway/contracts';

/* Always talk to the same origin (/api and /v1 are proxied by Vite in dev and by Nginx in deployment). */
const base = '';
export const gatewayBaseUrl = '';
export const gatewayDisplayBaseUrl = (() => {
  const configured = (import.meta.env.VITE_GATEWAY_URL ?? '').replace(/\/+$/, '');
  if (configured) return configured;
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin;
  return 'http://127.0.0.1:4000';
})();
export const openAiDisplayBaseUrl = `${gatewayDisplayBaseUrl}/v1`;

export const legacyWebUrl = (() => {
  const configured = import.meta.env.VITE_LEGACY_WEB_URL;
  if (configured) return configured;
  if (import.meta.env.DEV) {
    const host = typeof window !== 'undefined' && window.location?.hostname ? window.location.hostname : 'localhost';
    return `http://${host}:5176/`;
  }
  return '/legacy/';
})();

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export class UnauthenticatedError extends ApiError {
  constructor(message: string) { super(message, 401); }
}

export function approvalFailureMessage(message: string): string {
  const messages: Record<string, string> = {
    'source budget is expired or insufficient': '项目来源预算已到期或余额不足，请调整来源或批准金额。',
    'plan not found': '批准的方案已不存在，请重新选择开通方案。',
    'plan is disabled': '批准的方案已停用，请选择有效的开通方案。',
    'source budget not found': '项目来源预算已不存在，请重新选择。',
    'member quota must inherit the selected budget expiry': '成员额度必须沿用来源预算的到期时间，请重新核对来源。',
    'active project membership required': '申请人已不在有效项目中，请核对成员关系；不再需要时可关闭申请。',
    'project approval scope changed': '项目状态或经理已变化，请核对当前职责；不再需要时可关闭申请。',
    'application owner or state changed': '应用已停用或负责人已变更，请核对后处理；原申请可关闭。',
    'application owner, state or billing mode changed': '应用负责人、状态或计费模式已变化，请核对后处理；原申请可关闭。',
    'top-up must not outlive its active entitlement': '原个人权益已失效，或批准期限超出权益期限，请核对后处理。',
    'member already has this plan; request a top-up instead': '申请人已有该方案权益，请关闭本单后申请追加额度。',
    'quota cannot outlive the approved model entitlement': '额度到期日超出模型权益期限，请缩短批准期限。',
    'a future expiry timestamp is required': '批准期限已到期，请调整后重试。',
    'member is disabled or expired': '申请人已停用或到期，请核对账号状态；不再需要时可关闭申请。',
  };
  return messages[message] ?? (/[\u4e00-\u9fff]/.test(message) ? message : '执行尚未完成，请核对配置后重试，或关闭不再需要的申请。');
}

function readable(status: number, raw: unknown, path: string): string {
  const value = Array.isArray(raw) ? raw.join('；') : typeof raw === 'string' ? raw : '';
  if (value === 'amount must be positive with at most six decimals') return '额度必须大于 0，最多六位小数，且不超过 10 亿元。';
  if (value === 'a future expiry timestamp is required') return '请选择未来的有效日期；项目或应用额度也可明确选择长期有效。';
  if (value === 'source budget is expired or insufficient') return approvalFailureMessage(value);
  if (value === 'member quota must inherit the selected budget expiry') return approvalFailureMessage(value);
  if (value === 'an application for this purpose is already pending') return '该事项已有未完成申请，请在「申请与审批」中继续处理；执行失败的原单需先修正或关闭。';
  if (value === 'no active responsible approver is configured') return '当前没有可用的审批人，请联系运营配置其他有效审批人；本人不能审批自己的申请。';
  if (value === 'only an approved or failed execution may be closed') return '只能关闭尚未生效的已批准或执行失败申请，请刷新确认状态。';
  if (value === 'only active verified model sources can be opened') return '只能开放已启用且连接验证通过的模型来源，请先完成服务验证并确认模型状态。';
  if (status === 401) {
    if (path.endsWith('/auth/login')) return '账号或密码不正确，请核对后重试。';
    return value === 'login required' ? '请先登录企业账号后继续。' : '登录已过期，请重新登录。';
  }
  if (status === 403) {
    if (path.endsWith('/auth/setup')) return '安装口令无效，请向安装负责人核对后重试。';
    if (/member is disabled|organization is disabled|disabled|expired/.test(value)) return '账号或所属组织已停用或到期，请联系运营管理员确认。';
    if (/environment enablement|upstream validation/.test(value)) return '当前环境未开启外部模型连接验证，请联系运营管理员确认外呼授权与配置后重试。';
    if (/operator/.test(value)) return '此操作需要运营权限，请由运营管理员处理。';
    if (/approval|responsible|self approval/.test(value)) return '当前审批职责已变化，或你不能审批本人申请。请刷新申请确认当前处理人。';
    if (/application.*owner|application.*scope/.test(value)) return '应用负责人已变化，当前账号无法继续管理。请返回应用列表查看当前职责。';
    if (/project.*manager/.test(value)) return '项目负责人已变化，请刷新项目由当前项目经理继续处理。';
    if (/key/.test(value)) return '这把密钥不在当前职责范围内。应用交接后请由新负责人管理。';
    return /[\u4e00-\u9fff]/.test(value) ? value : '当前账号没有这项权限。请刷新页面，或联系运营管理员确认权限。';
  }
  if (status === 409) {
    if (/preview/.test(value)) return '内容已更新，当前影响预览已失效，请重新核对后再提交。';
    if (path.includes('/agent-instances')) {
      return /in progress/.test(value)
        ? 'Agent 的另一项操作正在进行，请稍后刷新状态。'
        : 'Agent 暂未就绪，请刷新状态确认结果；启动失败时可重新启动恢复。';
    }
    return value || '操作与当前状态冲突，请刷新后重试。';
  }
  if (status >= 500) return '服务暂时无法完成请求，请稍后刷新结果确认是否已生效后再重试。';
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
    throw new ApiError('连接已中断，请稍后重试；若刚提交过操作，请先刷新结果确认是否已生效。', 0);
  }
  if (response.status === 204) return undefined as T;
  let value: unknown;
  try { value = await response.json(); } catch {
    if (response.ok) {
      throw new ApiError('结果暂时无法读取，请先刷新确认是否已生效，再决定是否重试。', 502);
    }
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
export const queryCallErrors = (query: CallErrorQuery, signal?: AbortSignal) => request<CallErrorBreakdown>('/api/v1/platform/calls/errors', query, signal);
export const queryTraces = (query: GatewayTraceQuery, signal?: AbortSignal) => request<GatewayTracePage>('/api/v1/platform/traces/query', query, signal);

export interface ApprovalDetail {
  approval: import('@ai-gateway/contracts').Approval;
  applicantName: string;
  responsible: { id: string; name: string }[];
  history: AuditEntry[];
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

export interface KeyDetail {
  key: PlatformSnapshot['keys'][number];
  ownerName: string;
  sourceActive: boolean;
  models: { modelId: string; name: string }[];
  sources: { name: string; poolName: string; range: ModelRange; limits: UsageLimits; expiresAt: string | null; planVersion: number | null; balance: number }[];
  protections: { name: string; limits: UsageLimits }[];
  calls: CallPage;
  history: AuditEntry[];
}
export const keyDetail = (id: string) => request<KeyDetail>(`/api/v1/platform/keys/${encodeURIComponent(id)}`);

export interface CredentialVersionUsage {
  version: number;
  calls: number;
  failures: number;
  lastUsedAt: string | null;
}
export const credentialUsage = (id: string) =>
  request<{ versions: CredentialVersionUsage[]; collectedAt?: string }>(`/api/v1/platform/upstream-credentials/${encodeURIComponent(id)}/usage`);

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
export const verifyService = (id: string, expectedConfigVersion?: number) =>
  request<ModelService & { verificationRun: VerificationRun; verificationApplied: boolean; replayed: boolean }>(
    `/api/v1/platform/services/${encodeURIComponent(id)}/verify`,
    expectedConfigVersion !== undefined ? { expectedConfigVersion } : {},
  );
export const serviceVerifications = (id: string) => request<VerificationRunPage>(`/api/v1/platform/services/${encodeURIComponent(id)}/verifications?limit=20`);
export const runServiceAcceptance = (id: string, payload: { definitionId: string; probe: 'basic' | 'stream' | 'tools' | 'actual'; maxCost: number; idempotencyKey: string }) =>
  request<{ run: VerificationRun }>(`/api/v1/platform/services/${encodeURIComponent(id)}/acceptance`, payload);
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
  reasonMessage?: string;
  sourceName?: string;
  reservedAmount?: number;
  price?: PriceSnapshot;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  maxOutputTokens?: number;
  estimatedUnits?: number;
}
export const quoteOnline = (payload: {
  purpose: string;
  projectId: string | null;
  model: string;
  messages?: { role: string; content: string }[];
  max_tokens?: number;
  estimatedUnits?: number;
}) => request<OnlineQuote>('/api/v1/platform/quote', payload);
export const onlineCredential = (payload: { purpose: string; projectId: string | null }) =>
  request<{ token: string }>('/api/v1/platform/online-credential', payload);

export function gatewayErrorCode(raw: string): string | undefined {
  try { return (JSON.parse(raw) as { error?: { code?: string } }).error?.code; } catch { return undefined; }
}

export function gatewayFailureMessage(raw: string): string {
  try {
    const value = JSON.parse(raw) as { error?: { code?: string; type?: string }; requestId?: string };
    if (value.error?.code === 'policy_stale') return '价格已更新，请核对最新预估费用后重试。';
    const type = value.error?.type ?? '';
    if (type === 'video_cancellation_unavailable') return '取消请求尚未发送，当前服务连接暂不可用，请稍后重试。';
    if (type === 'video_cancellation_unknown') return '取消结果尚未确认，请刷新任务状态；任务仍在生成时可重新请求取消。';
    if (type === 'video_cancellation_rejected') return '供应商未接受取消请求，请核对任务状态后重试。';
    if (['safety_policy_violation', 'guardrail_policy_stale', 'guardrail_unavailable'].includes(type)) {
      return (type === 'safety_policy_violation'
        ? '输入被企业安全策略拦截，未发送给模型，未扣费。请修改后重试。'
        : type === 'guardrail_policy_stale' ? '安全策略已更新，请重试。' : '安全检查暂不可用，请稍后重试。')
        + (value.requestId ? ` 请求编号：${value.requestId}` : '');
    }
  } catch { /* keep the raw body */ }
  return raw || '调用未完成，请稍后重试。';
}

export type { CallLog, CallPage, PlatformSnapshot };
