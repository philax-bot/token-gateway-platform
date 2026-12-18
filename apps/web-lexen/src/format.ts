import { hasPermission, type Member, type PlatformSnapshot } from '@ai-gateway/contracts';

export const QUOTA_FOREVER = '9999-12-31T23:59:59.999Z';
const BEIJING_TZ = 'Asia/Shanghai';

const purposeLabels: Record<string, string> = { personal: '个人', project: '项目', application: '应用' };
const subjectLabels: Record<string, string> = { employee: '人员', application: '应用' };
const outcomeLabels: Record<string, string> = {
  completed: '完成',
  upstream_error: '上游失败',
  timeout: '超时',
  client_cancelled: '已取消',
  rejected_before_upstream: '生成前拒绝',
  rejected: '生成前拒绝',
  partial: '用量不完整',
};
const billableLabels: Record<string, string> = {
  confirmed: '已结算',
  pending_review: '待核对',
  not_billable: '不计费',
};

export const labelPurpose = (value: string) => purposeLabels[value] ?? value;
export const labelSubject = (value: string) => subjectLabels[value] ?? value;
export const labelOutcome = (value: string) => outcomeLabels[value] ?? value;
export const labelBillable = (value: string) => billableLabels[value] ?? value;

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'neutral' | 'teal';

export function outcomeTone(value: string): Tone {
  if (value === 'completed') return 'ok';
  if (value === 'partial' || value === 'client_cancelled') return 'warn';
  if (value === 'not_billable') return 'neutral';
  return 'bad';
}

export function billableTone(value: string): Tone {
  return value === 'confirmed' ? 'ok' : value === 'pending_review' ? 'warn' : 'neutral';
}

export function money(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const text = Math.abs(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
  return `${value < 0 ? '-' : ''}¥${text}`;
}

export function compactNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString('zh-CN');
}

export function integer(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toLocaleString('zh-CN');
}

function beijingParts(value: string | Date): { year: string; month: string; day: string; hour: string; minute: string } | null {
  const parsed = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(parsed.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BEIJING_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(parsed);
  const pick = (type: string) => parts.find(item => item.type === type)?.value ?? '00';
  return { year: pick('year'), month: pick('month'), day: pick('day'), hour: pick('hour'), minute: pick('minute') };
}

export function dateTime(value: string | null | undefined): string {
  if (!value) return '—';
  if (value.startsWith('9999')) return '长期有效';
  const parts = beijingParts(value);
  if (!parts) return '—';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

export function date(value: string | null | undefined): string {
  if (!value) return '—';
  if (value.startsWith('9999')) return '长期有效';
  const parts = beijingParts(value);
  if (!parts) return '—';
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Converts an ISO timestamp to YYYY-MM-DD in Asia/Shanghai for DateField values. */
export function toDateInput(value: string | null | undefined): string {
  if (!value || value.startsWith('9999')) return '';
  const parts = beijingParts(value);
  if (!parts) return '';
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Converts a YYYY-MM-DD string to Beijing end-of-day ISO timestamp. */
export function endOfDay(ymd: string): string {
  if (!ymd) return '';
  if (ymd.includes('T')) return ymd;
  return `${ymd}T23:59:59.999+08:00`;
}

/** Converts a YYYY-MM-DD string to Beijing start-of-day ISO timestamp. */
export function startOfDay(ymd: string): string {
  if (!ymd) return '';
  if (ymd.includes('T')) return ymd;
  return `${ymd}T00:00:00.000+08:00`;
}

/** Returns YYYY-MM-DD in Asia/Shanghai offset by `days` from today. */
export function defaultExpiry(days = 30): string {
  const target = new Date(Date.now() + days * 86_400_000);
  const parts = beijingParts(target);
  return parts ? `${parts.year}-${parts.month}-${parts.day}` : '';
}

export function isPermanentExpiry(value: string | null | undefined): boolean {
  return Boolean(value && value.startsWith('9999'));
}

export function safeMediaUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'save.project': '更新项目配置',
  'project.fund': '补充项目预算',
  'project.allocate': '分配成员额度',
  'project.return': '退回成员额度',
  'project.extend': '延长预算有效期',
  'project.reclaim': '回收未用预算',
  'project.members': '调整项目成员',
  'project.end': '结束项目并回收余额',
  'save.application': '更新应用 / 交接负责人',
  'application.fund': '补充应用额度',
  'application.extend': '延长应用额度有效期',
  'application.reclaim': '回收应用未使用额度',
  'application.billing': '切换应用计费模式',
  'key.issue': '签发密钥',
  'key.status': '变更密钥状态',
  'keys.status': '批量变更密钥状态',
  'approval.submit': '发起申请',
  'approval.decide': '审批决定',
  'approval.execute': '执行生效',
  'approval.execution_repaired': '修正执行参数',
  'approval.withdraw': '撤回申请',
  'approval.close': '关闭申请',
  'distribution.execute': '发放方案额度',
  'entitlements.migrate': '迁移权益版本',
  'entitlement.stop': '停止未来发放',
  'save.rule': '保存自动开通规则',
  'auto.apply': '应用自动开通规则',
  'periodic.run': '检查周期发放',
  'import.members': '批量导入成员',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

const APPROVAL_KIND_TEXT: Record<string, string> = {
  personal_open: '个人开通',
  personal_topup: '个人追加额度',
  project_create: '项目创建',
  project_budget: '项目总额度',
  project_member_quota: '项目成员额度',
  application_create: '应用创建',
  application_quota: '应用额度',
  application_billing: '应用切换额度模式',
  project_extend: '项目额度延期',
  application_extend: '应用额度延期',
};

export function approvalKindLabel(kind: string): string {
  return APPROVAL_KIND_TEXT[kind] ?? kind;
}

export function humanizeNotice(text: string): string {
  return text.replace(/\b(personal_open|personal_topup|project_create|project_budget|project_member_quota|application_create|application_quota|application_billing|project_extend|application_extend)\b/g,
    match => APPROVAL_KIND_TEXT[match] ?? match);
}

/** Mirrors ApprovalCenter responsible() logic including project manager fallback when responsibleIds is omitted. */
export function isResponsibleForApproval(data: PlatformSnapshot, approval: PlatformSnapshot['approvals'][number]): boolean {
  const actor = data.actor;
  if (approval.responsibleIds) return approval.responsibleIds.includes(actor.id);
  if (approval.applicantId === actor.id) return false;
  if (approval.kind === 'project_member_quota' && approval.objectId) {
    const project = data.projects.find(p => p.id === approval.objectId);
    if (project?.managerId === actor.id && project.status === 'active') return true;
  }
  return hasPermission(actor as Member, 'finance.write') || actor.roles.includes('operator');
}

export function relative(value: string | null | undefined): string {
  if (!value) return '—';
  const delta = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(delta) || delta < 0) return dateTime(value);
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 8) return `${days} 天前`;
  return date(value);
}

export function todayStamp(): string {
  const now = new Date();
  const parts = beijingParts(now);
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const wd = new Intl.DateTimeFormat('en-US', { timeZone: BEIJING_TZ, weekday: 'short' }).format(now);
  const map: Record<string, string> = { Sun: weekdays[0], Mon: weekdays[1], Tue: weekdays[2], Wed: weekdays[3], Thu: weekdays[4], Fri: weekdays[5], Sat: weekdays[6] };
  return parts ? `${parts.year}.${parts.month}.${parts.day} · ${map[wd] ?? ''}` : '';
}

export function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '·';
  return Array.from(trimmed).slice(0, 1).join('');
}

export function dayStart(daysAgo = 0): string {
  const ymd = defaultExpiry(-daysAgo);
  return ymd ? startOfDay(ymd) : new Date().toISOString();
}

export function timeAgoWindow(days: number): { from: string; to: string } {
  return { from: dayStart(days), to: new Date().toISOString() };
}
