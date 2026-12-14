const purposeLabels: Record<string, string> = { personal: '个人', project: '项目', application: '应用' };
const subjectLabels: Record<string, string> = { employee: '人员', application: '应用' };
const outcomeLabels: Record<string, string> = {
  completed: '完成',
  upstream_error: '上游失败',
  timeout: '超时',
  client_cancelled: '已取消',
  rejected: '已拒绝',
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

function pad(value: number) { return String(value).padStart(2, '0'); }

export function dateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

export function date(value: string | null | undefined): string {
  if (!value) return '—';
  if (value.startsWith('9999')) return '长期有效';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return '—';
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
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

export function humanizeNotice(text: string): string {
  return text.replace(/\b(personal_open|personal_topup|project_create|project_budget|project_member_quota|application_create|application_quota|application_billing|project_extend|application_extend)\b/g,
    match => APPROVAL_KIND_TEXT[match] ?? match);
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
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  return `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} · ${weekdays[now.getDay()]}`;
}

export function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '·';
  return Array.from(trimmed).slice(0, 1).join('');
}

/* Filters keep the same window semantics as the console: local day boundaries. */
export function dayStart(daysAgo = 0): string {
  const now = new Date();
  now.setDate(now.getDate() - daysAgo);
  now.setHours(0, 0, 0, 0);
  return now.toISOString();
}

export function timeAgoWindow(days: number): { from: string; to: string } {
  return { from: dayStart(days), to: new Date().toISOString() };
}
