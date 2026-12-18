import { useState, type ReactNode } from 'react';
import {
  MODEL_KINDS, ROLE_LABELS, ROUTING_STRATEGIES, modelProviders,
  type EntitlementMigrationPreview, type GuardrailPolicy, type OrganizationChangeImpact,
  type PlatformCommand, type PlatformSnapshot, type PoolCapacityImpact, type RetentionCounts,
} from '@ai-gateway/contracts';
import { executeCommand, previewCommand, type Preview } from './api';
import { date, dateTime, integer, money } from './format';
import { Modal, Pill, StatStrip } from './ui';

interface RetentionPreviewReport { cutoff: string; checkedAt: string; eligible: RetentionCounts }

interface Pending {
  command: PlatformCommand;
  preview: Preview;
  resolve: (value: CommandOutcome) => void;
  reject: (error: unknown) => void;
  success?: string;
  danger?: boolean;
}

export type CommandOutcome = { executed: true; result: unknown } | { executed: false };

export function useCommands({ data, refresh, notify }: {
  data?: PlatformSnapshot;
  refresh: () => Promise<boolean>;
  notify: (message: string) => void;
}) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(type: string, payload: Record<string, unknown>, options?: { confirm?: boolean; success?: string; danger?: boolean }): Promise<CommandOutcome> {
    const command: PlatformCommand = { type, payload, idempotencyKey: crypto.randomUUID() };
    setError('');
    if (options?.confirm === false) {
      const result = await executeCommand(command);
      await refresh();
      if (options?.success) notify(options.success);
      return { executed: true, result: result.result };
    }
    const preview = await previewCommand(command);
    return new Promise((resolve, reject) => setPending({ command, preview, resolve, reject, success: options?.success, danger: options?.danger }));
  }

  async function confirm() {
    if (!pending) return;
    const current = pending;
    setBusy(true);
    try {
      const result = await executeCommand({ ...current.command, previewToken: current.preview.previewToken });
      await refresh();
      setPending(null);
      setBusy(false);
      current.resolve({ executed: true, result: result.result });
      if (current.success) notify(current.success);
    } catch (cause) {
      setPending(null);
      setBusy(false);
      current.reject(cause);
      setError(cause instanceof Error ? cause.message : '操作失败');
      await refresh();
    }
  }

  function cancel() {
    pending?.resolve({ executed: false });
    setPending(null);
  }

  const actionTitle = pending ? (COMMAND_TITLES[pending.command.type] ?? '确认变更影响') : '确认影响';
  const migrationPreview = pending?.preview.impact.entitlementMigration as EntitlementMigrationPreview | undefined;
  const migrationBlocked = migrationPreview
    ? (migrationPreview.inapplicableCount > 0
      ? '存在不适用权益，请返回调整名单后重新预览'
      : migrationPreview.changedCount === 0
        ? '所选权益均已是当前版本，无需执行迁移'
        : '')
    : '';

  const hasAutoGrants = Array.isArray(pending?.preview.impact.automaticGrants) && (pending!.preview.impact.automaticGrants as unknown[]).length > 0;
  const confirmLabel = busy ? '正在执行…' : pending?.danger ? '确认执行此操作' : hasAutoGrants ? '确认调整并发放' : '确认执行';

  const dialog = pending
    ? <Modal
      title={`确认影响 · ${actionTitle}`}
      subtitle="此预览尚未写入业务数据，请核对影响范围、金额与期限后再执行。"
      icon={pending.danger ? 'shield' : 'check'}
      tone={pending.danger ? 'danger' : 'default'}
      onClose={cancel}
      wide
      footer={<>
        <span className="foot-note">{migrationBlocked || '返回修改会保留已填写草稿；确认后立即生效并写入审计。'}</span>
        <div className="foot-actions">
          <button type="button" className="btn" onClick={cancel} disabled={busy}>返回修改</button>
          <button type="button" className={`btn ${pending.danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={() => void confirm()} disabled={busy || Boolean(migrationBlocked)} title={migrationBlocked || undefined}>
            {confirmLabel}
          </button>
        </div>
      </>}>
      <ImpactView command={pending.command} impact={pending.preview.impact} data={data} danger={pending.danger} />
      {error && <div className="notice is-danger" role="alert">{error}</div>}
    </Modal>
    : null;

  const serviceReview = pending && ['save.service', 'pricing.update'].includes(pending.command.type)
    ? { content: <ImpactView command={pending.command} impact={pending.preview.impact} data={data} />, confirm, cancel, busy }
    : null;
  const poolReview = pending && pending.command.type === 'save.pool'
    ? { content: <ImpactView command={pending.command} impact={pending.preview.impact} data={data} />, confirm, cancel, busy }
    : null;
  return { run, dialog, busy, error, previewing: pending !== null, serviceReview, poolReview };
}

/* ---------- 语义字典与对象解析 ---------- */
const COMMAND_TITLES: Record<string, string> = {
  'key.issue': '签发用途密钥',
  'key.status': '调整密钥状态',
  'keys.status': '批量调整密钥状态',
  'save.member': '保存成员信息',
  'import.members': '批量导入成员',
  'save.organization': '保存组织架构',
  'save.plan': '保存开通方案',
  'entitlements.migrate': '迁移存量权益版本',
  'entitlement.stop': '停止未来周期发放',
  'periodic.run': '检查并执行周期发放',
  'distribution.execute': '为人员开通 / 追加额度',
  'save.rule': '保存自动开通规则',
  'auto.apply': '应用自动开通规则到现有成员',
  'approval.decide': '审批处理',
  'approval.execute': '执行已批准事项',
  'approval.close': '关闭未生效申请',
  'approval.repair': '修正执行参数',
  'approval.submit': '提交申请',
  'approval.withdraw': '撤回申请',
  'save.project': '保存项目',
  'project.fund': '补充项目预算',
  'project.allocate': '分配项目成员额度',
  'project.return': '退回成员额度',
  'project.extend': '延长项目预算有效期',
  'project.reclaim': '回收项目未用预算',
  'project.members': '调整项目成员',
  'project.end': '结束项目并回收余额',
  'save.application': '保存应用',
  'application.fund': '发放应用额度',
  'application.extend': '延长应用额度有效期',
  'application.reclaim': '回收应用未使用额度',
  'application.billing': '切换应用计费模式',
  'save.definition': '保存模型登记',
  'save.provider': '保存供应商',
  'delete.provider': '删除 / 恢复供应商',
  'credential.save': '维护上游凭据',
  'save.service': '保存模型服务',
  'pricing.update': '更新模型计价',
  'save.pool': '保存模型池',
  'save.shared-capacity': '保存共享容量池',
  'guardrail.update': '更新输入安全策略',
  'settings.update': '更新企业设置',
  'settings.retention': '更新数据保留策略',
  'retention.run': '清理过期运行记录',
  'usage.reconcile': '核对并结算调用费用',
  'save.alert-rule': '保存告警规则',
  'alert.ack': '知晓并确认告警',
  'alert.silence': '静默 / 恢复告警通知',
  'notification.channel.save': '保存告警通知接收端',
  'notification.delivery.retry': '重试通知投递',
};

const FIELD_LABELS: Record<string, string> = {
  name: '名称', description: '说明', reason: '变更依据', scenario: '使用场景',
  amount: '金额', budget: '初始预算', initialAmount: '初始额度', expiresAt: '到期时间',
  validUntil: '有效期至', requestedExpiresAt: '申请到期日', approvedExpiresAt: '批准到期日',
  purpose: '扣费用途', billingMode: '计费模式', status: '状态', active: '启用状态',
  range: '模型范围', limits: '使用保护限制', routing: '路由策略', entries: '池内来源',
  poolId: '模型池', definitionIds: '指定模型', mode: '范围模式',
  cadence: '发放周期', quotaDays: '额度有效期', entitlementDays: '权益有效期',
  directoryId: '登录账号', category: '人员类型', roles: '角色权限', tags: '标签',
  organizationId: '所属组织', parentId: '上级组织', managerId: '项目经理',
  sponsorId: '内部责任人', ownerId: '应用负责人', memberId: '成员', memberIds: '成员名单',
  projectId: '所属项目', applicationId: '所属应用', planId: '开通方案',
  entitlementIds: '适用套餐范围', sourceBatchId: '来源预算批次',
  providerId: '供应商', serviceId: '模型服务', sharedCapacityId: '共享容量组',
  modelId: '模型标识', kind: '类型', vendor: '厂商', contextTokens: '上下文上限',
  baseUrl: '服务地址', adapter: '接口适配器', kinds: '支持模型类型',
  credentialId: '托管凭据', credentialRef: '沿用凭据', credentialSecret: '供应商密钥', secret: '上游凭据值',
  password: '登录密码', mappings: '模型映射与计价', timePricing: '峰谷分时计价', pricingTrial: '价格试算时间', decision: '审批决定',
  strategy: '路由策略', failureThreshold: '连续失败阈值', cooldownSeconds: '冷却时长',
  rpm: '每分钟请求数（RPM）', tpm: '每分钟 Token（TPM）', concurrency: '最大并发',
  maxOutputTokens: '单次最大输出', yuanPerDollar: '美元结算汇率',
  personalDefaultPoolId: '个人默认模型池', projectDefaultPoolId: '项目默认模型池',
  days: '保留天数', automatic: '自动清理', presets: '预置检测规则', words: '自定义禁用词',
  modelIds: '生效模型范围', inputTokens: '输入 Token', outputTokens: '输出 Token',
  cachedInputTokens: '缓存输入 Token', quantity: '核对用量', handoffKeys: '交接密钥处理',
  confirm: '确认文本', objectId: '关联对象', version: '版本',
};

const ENUM_LABELS: Record<string, string> = {
  ...ROLE_LABELS,
  personal: '个人日常办公', project: '项目成员', application: '独立应用',
  employee: '企业员工', contractor: '外部协作',
  monthly: '每月发放', once: '一次性发放',
  active: '启用', paused: '已暂停', ended: '已结束', disabled: '已停用', revoked: '已吊销',
  pending: '待审批', approved: '已批准', effective: '已生效', rejected: '已驳回',
  withdrawn: '已撤回', failed: '执行失败', closed: '已关闭',
  follow: '跟随模型池开放模型', specific: '仅指定模型',
  accounting: '记账模式（按实际使用记账）', quota: '独立额度模式',
  off: '关闭', observe: '仅记录', record: '仅记录', block: '拦截',
  approve: '批准', reject: '驳回',
  confirm_usage: '按确认用量结算', release_hold: '确认不计费并释放预占',
  keep: '保留现有密钥', revoke: '交接时吊销旧密钥',
  openai: 'OpenAI 兼容', cohere: 'Cohere', xai: 'xAI', volcengine: '火山引擎',
  phone: '疑似手机号', identity_card: '疑似身份证号', api_key: '疑似密钥', custom_word: '自定义禁用词',
  ...MODEL_KINDS,
  ...ROUTING_STRATEGIES,
};

const SKIP_PROPOSED_KEYS = new Set(['id', 'expectedVersion', 'previewToken', 'idempotencyKey', 'requestId']);
const MONEY_KEYS = new Set(['amount', 'budget', 'initialAmount', 'totalAmount', 'originalHold', 'balanceChange']);
const DAY_KEYS = new Set(['quotaDays', 'entitlementDays', 'days']);
const DATE_KEYS = new Set(['expiresAt', 'validUntil', 'requestedExpiresAt', 'approvedExpiresAt']);

function memberName(data: PlatformSnapshot | undefined, id: string): string {
  const m = data?.members.find(item => item.id === id);
  return m ? `${m.name}（${m.directoryId}）` : id;
}
function orgName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.organizations.find(item => item.id === id)?.name ?? id;
}
function poolName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.pools.find(item => item.id === id)?.name ?? id;
}
function defName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.definitions.find(item => item.id === id || item.modelId === id)?.name ?? id;
}
function planName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.plans.find(item => item.id === id)?.name ?? id;
}
function projectName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.projects.find(item => item.id === id)?.name ?? id;
}
function appName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.applications.find(item => item.id === id)?.name ?? id;
}
function providerName(data: PlatformSnapshot | undefined, id: string): string {
  return modelProviders(data?.providers).find(item => item.id === id)?.name ?? id;
}
function serviceName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.services.find(item => item.id === id)?.name ?? id;
}
function sharedCapName(data: PlatformSnapshot | undefined, id: string): string {
  return data?.sharedCapacities?.find(item => item.id === id)?.name ?? id;
}

function describeLimits(value: unknown): string {
  if (!value || typeof value !== 'object') return '继承企业默认保护';
  const l = value as { mode?: string; rpm?: number; tpm?: number; concurrency?: number; maxOutputTokens?: number };
  if (l.mode === 'inherit') return '继承企业默认保护';
  if (l.mode === 'none') return '本级不额外限制（仍受其他适用边界约束）';
  const parts = [
    l.rpm !== undefined && l.rpm !== null ? `RPM ${integer(l.rpm)}` : '',
    l.tpm !== undefined && l.tpm !== null ? `TPM ${integer(l.tpm)}` : '',
    l.concurrency !== undefined && l.concurrency !== null ? `并发 ${integer(l.concurrency)}` : '',
    l.maxOutputTokens !== undefined && l.maxOutputTokens !== null ? `单次输出 ${integer(l.maxOutputTokens)}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : '自定义保护（未设具体上限）';
}

function describeRange(value: unknown, data?: PlatformSnapshot): string {
  if (!value || typeof value !== 'object') return '—';
  const r = value as { poolId?: string; mode?: string; definitionIds?: string[] };
  const pool = r.poolId ? poolName(data, r.poolId) : '未指定模型池';
  if (r.mode === 'follow') return `${pool} · 跟随池内已开放模型`;
  const models = (r.definitionIds ?? []).map(id => defName(data, id));
  return `${pool} · 仅指定：${models.join('、') || '未选择模型'}`;
}

function describeRouting(value: unknown): string {
  if (!value || typeof value !== 'object') return '—';
  const r = value as { strategy?: string; failureThreshold?: number; cooldownSeconds?: number };
  const strategyName = r.strategy ? (ROUTING_STRATEGIES[r.strategy as keyof typeof ROUTING_STRATEGIES] ?? r.strategy) : '';
  const isolation = typeof r.failureThreshold === 'number'
    ? (r.failureThreshold > 0
      ? `连续失败 ${r.failureThreshold} 次隔离${r.cooldownSeconds ? ` ${r.cooldownSeconds} 秒` : ''}`
      : '故障隔离关闭')
    : '';
  return [strategyName, isolation].filter(Boolean).join(' · ') || '默认路由策略';
}

function describePlainObject(obj: Record<string, unknown>, data?: PlatformSnapshot): string {
  const parts = Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${FIELD_LABELS[k] ?? k}：${formatPrimitive(k, v, data)}`);
  return parts.join(' · ') || '—';
}

function formatPrimitive(key: string, value: unknown, data?: PlatformSnapshot): string {
  if (value === null || value === undefined || value === '') return '—';
  if (key === 'password' || key === 'credentialSecret' || key === 'secret') return '已填写（加密保存，不展示明文）';
  if (key === 'range') return describeRange(value, data);
  if (key === 'limits') return describeLimits(value);
  if (key === 'routing') return describeRouting(value);
  if (key === 'yuanPerDollar') return typeof value === 'number' ? `1 USD = ¥${value}` : String(value);
  if (key === 'contextTokens' && typeof value === 'number') return `${integer(value)} tokens`;
  if (key === 'cooldownSeconds' && typeof value === 'number') return `${integer(value)} 秒`;
  if (MONEY_KEYS.has(key) && typeof value === 'number') return money(value);
  if (DAY_KEYS.has(key) && typeof value === 'number') return `${integer(value)} 天`;
  if (DATE_KEYS.has(key) && typeof value === 'string') return date(value);
  if (typeof value === 'boolean') {
    if (key === 'active') return value ? '启用' : '停用';
    if (key === 'automatic') return value ? '每日自动清理' : '仅按需手动清理';
    return value ? '是' : '否';
  }
  if (typeof value === 'number') return integer(value);
  if (typeof value === 'string') {
    if (key === 'poolId' || key === 'personalDefaultPoolId' || key === 'projectDefaultPoolId') return poolName(data, value);
    if (key === 'organizationId' || key === 'parentId') return orgName(data, value);
    if (key === 'managerId' || key === 'sponsorId' || key === 'ownerId' || key === 'memberId') return memberName(data, value);
    if (key === 'projectId') return projectName(data, value);
    if (key === 'applicationId') return appName(data, value);
    if (key === 'planId') return planName(data, value);
    if (key === 'providerId') return providerName(data, value);
    if (key === 'serviceId') return serviceName(data, value);
    if (key === 'sharedCapacityId') return sharedCapName(data, value);
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return dateTime(value);
    return ENUM_LABELS[value] ?? COMMAND_TITLES[value] ?? value;
  }
  if (Array.isArray(value)) {
    if (!value.length) return '无';
    if (key === 'definitionIds' || key === 'modelIds') return value.map(id => defName(data, String(id))).join('、');
    if (key === 'memberIds') return value.map(id => memberName(data, String(id))).join('、');
    if (key === 'entitlementIds') return value.map(id => data?.entitlements.find(e => e.id === id)?.planSnapshot.name ?? String(id)).join('、');
    if (key === 'roles' || key === 'kinds' || key === 'presets') return value.map(v => ENUM_LABELS[String(v)] ?? String(v)).join('、');
    return value.map(v => typeof v === 'object' && v !== null ? describePlainObject(v as Record<string, unknown>, data) : formatPrimitive('', v, data)).join('、');
  }
  if (typeof value === 'object') {
    return describePlainObject(value as Record<string, unknown>, data);
  }
  return String(value);
}

function renderFieldValue(key: string, value: unknown, data?: PlatformSnapshot): ReactNode {
  if (key === 'active' && typeof value === 'boolean') {
    return <Pill tone={value ? 'ok' : 'neutral'}>{value ? '启用' : '停用'}</Pill>;
  }
  if (key === 'status' && typeof value === 'string') {
    const tone = value === 'active' || value === 'effective' ? 'ok' : value === 'failed' || value === 'revoked' ? 'bad' : value === 'pending' || value === 'paused' ? 'warn' : 'neutral';
    return <Pill tone={tone}>{ENUM_LABELS[value] ?? value}</Pill>;
  }
  if (MONEY_KEYS.has(key) && typeof value === 'number') {
    return <span className="mono">{money(value)}</span>;
  }
  if (DATE_KEYS.has(key) && typeof value === 'string') {
    return <span className="mono">{date(value)}</span>;
  }
  return formatPrimitive(key, value, data);
}

function RetentionStrip({ counts }: { counts: RetentionCounts }) {
  return <StatStrip inCard cells={[
    { label: '过期通知', value: integer(counts.notifications) },
    { label: '已恢复告警', value: integer(counts.alerts) },
    { label: '采集告警', value: integer(counts.collectionAlerts) },
    { label: '过期会话', value: integer(counts.sessions) },
  ]} />;
}

/* ---------- 统一影响视图 ---------- */
export function ImpactView({ command, impact, data, danger }: {
  command: PlatformCommand; impact: Record<string, unknown>; data?: PlatformSnapshot; danger?: boolean;
}) {
  const p = command.payload;
  const preserves = Array.isArray(impact.preserves) ? impact.preserves.map(String) : [];

  const blocks: ReactNode[] = [];

  // 1. 共享容量保存
  if (impact.sharedCapacity) {
    const group = impact.sharedCapacity as { identifier: string; name: string; active: boolean; before: string; after: string; services: string[]; appliesTo: string };
    blocks.push(<section className="detail-group" key="sharedCapacity">
      <div className="detail-head">共享容量变更</div>
      <dl className="detail-list">
        <div><dt>共享容量</dt><dd>{group.name} <span className="mono">({group.identifier})</span></dd></div>
        <div><dt>保存后状态</dt><dd><Pill tone={group.active ? 'ok' : 'neutral'}>{group.active ? '启用' : '停用'}</Pill></dd></div>
        <div><dt>生效上限变化</dt><dd className="mono">{group.before} → {group.after}</dd></div>
        <div><dt>关联模型服务</dt><dd>{group.services.join('、') || '暂无关联服务'}</dd></div>
      </dl>
    </section>);
    if (group.appliesTo) blocks.push(<div className="notice" key="sharedCapNote">{group.appliesTo}</div>);
  }

  // 2. 审批关闭 / 驳回
  if (command.type === 'approval.close') {
    blocks.push(<section className="detail-group" key="approvalClose">
      <div className="detail-head">关闭影响</div>
      <dl className="detail-list">
        <div><dt>申请状态</dt><dd>关闭后变为「已关闭」，不可再执行</dd></div>
        <div><dt>额度影响</dt><dd>本单未发放，现有余额保持不变</dd></div>
        {!!p.reason && <div><dt>关闭原因</dt><dd>{String(p.reason)}</dd></div>}
      </dl>
    </section>);
  }
  if (command.type === 'approval.decide' && p.decision === 'reject') {
    blocks.push(<section className="detail-group" key="approvalReject">
      <div className="detail-head">驳回影响</div>
      <dl className="detail-list">
        <div><dt>处理结果</dt><dd><Pill tone="bad">已驳回 · 未发放额度</Pill></dd></div>
        {!!p.reason && <div><dt>驳回原因</dt><dd>{String(p.reason)}</dd></div>}
      </dl>
    </section>);
  }

  // 3. 安全围栏变更
  if (command.type === 'guardrail.update' && impact.before && impact.after) {
    const before = impact.before as GuardrailPolicy;
    const after = impact.after as GuardrailPolicy;
    const modeMap: Record<string, string> = { off: '关闭', observe: '仅记录', block: '拦截' };
    const scopeText = (pol: GuardrailPolicy) => pol.modelIds === null ? '全部模型（含后续新增）' : pol.modelIds.map(id => defName(data, id)).join('、');
    blocks.push(<section className="detail-group" key="guardrail">
      <div className="detail-head">安全策略变更对比</div>
      <dl className="detail-list">
        <div><dt>处理模式</dt><dd>{modeMap[before.mode]} → <b>{modeMap[after.mode]}</b></dd></div>
        <div><dt>模型范围</dt><dd>{scopeText(before)} → <b>{scopeText(after)}</b></dd></div>
        <div><dt>规则数量</dt><dd className="mono">{before.presets.length + before.words.length} → {after.presets.length + after.words.length} 条</dd></div>
        <div><dt>策略版本</dt><dd className="mono">v{before.version} → v{after.version}</dd></div>
        {!!p.reason && <div><dt>变更原因</dt><dd>{String(p.reason)}</dd></div>}
      </dl>
    </section>);
    blocks.push(<div className={`notice ${after.mode === 'off' ? 'is-warn' : ''}`} key="guardrailNote">
      {after.mode === 'off' ? '保存后将停止对新请求执行输入检查。' : after.mode === 'observe' ? '命中仅记录安全事件，内容仍会发送给模型。' : '命中后将直接拦截请求，不创建预占、不扣费。'}
      仅影响后续准入，历史调用与已准入请求保持不变。
    </div>);
  }

  // 4. 企业设置变更
  if (command.type === 'settings.update' && Array.isArray(impact.settingsChanges)) {
    const changes = impact.settingsChanges as { label: string; before: string; after: string }[];
    blocks.push(<section className="detail-group" key="settings">
      <div className="detail-head">设置变更明细</div>
      <dl className="detail-list">
        {changes.map(c => <div key={c.label}><dt>{c.label}</dt><dd>{c.before} → <b>{c.after}</b></dd></div>)}
      </dl>
    </section>);
    blocks.push(<div className="notice" key="settingsNote">默认模型池仅影响后续新建方案/项目/应用的默认推荐；默认使用保护会立即作用于采用“继承企业默认保护”的对象；并发保存时预览失效需重新核对。</div>);
  }

  // 5. 数据保留与清理
  if (impact.retention) {
    const report = impact.retention as RetentionPreviewReport;
    const total = (report.eligible.notifications ?? 0) + (report.eligible.alerts ?? 0) + (report.eligible.collectionAlerts ?? 0) + (report.eligible.sessions ?? 0);
    blocks.push(<section className="detail-group" key="retention">
      <div className="detail-head">拟清理运行辅助记录（共 {integer(total)} 条）</div>
      <RetentionStrip counts={report.eligible} />
      <dl className="detail-list">
        <div><dt>通知与告警截止</dt><dd className="mono">{date(report.cutoff)} 以前</dd></div>
        <div><dt>过期会话截止</dt><dd className="mono">{dateTime(report.checkedAt)}</dd></div>
        {!!p.reason && <div><dt>清理原因</dt><dd>{String(p.reason)}</dd></div>}
      </dl>
    </section>);
    blocks.push(<div className="notice is-warn" key="retWarn">确认后永久删除上述已过期的通知、已恢复告警和过期会话；未读通知、活跃告警、账本、调用元数据及操作审计均保留。</div>);
  }
  if (impact.retentionPolicy) {
    const policy = impact.retentionPolicy as { before: { days: number; automatic: boolean }; after: { days: number; automatic: boolean }; eligible: RetentionCounts };
    blocks.push(<section className="detail-group" key="retPolicy">
      <div className="detail-head">保留策略变更</div>
      <dl className="detail-list">
        <div><dt>保留期限</dt><dd className="mono">{policy.before.days} 天 → {policy.after.days} 天</dd></div>
        <div><dt>执行方式</dt><dd>{policy.before.automatic ? '每日自动清理' : '仅按需手动'} → <b>{policy.after.automatic ? '每日自动清理' : '仅按需手动'}</b></dd></div>
        {!!p.reason && <div><dt>调整原因</dt><dd>{String(p.reason)}</dd></div>}
      </dl>
      <RetentionStrip counts={policy.eligible} />
    </section>);
    blocks.push(<div className="notice" key="retPolicyNote">
      {policy.after.automatic
        ? '保存后仅更新策略，不立即删除记录；系统将在每日低峰自动清理满足过期条件的运行辅助记录。'
        : '保存后停止自动清理，仅在运营手动执行清理时删除过期记录。'}
    </div>);
  }

  // 5b. 组织架构调整影响
  if (impact.organizationChange) {
    const change = impact.organizationChange as OrganizationChangeImpact;
    const blocked = change.members.filter(m => m.beforeAccess && !m.afterAccess);
    const restored = change.members.filter(m => !m.beforeAccess && m.afterAccess);
    blocks.push(<section className="detail-group" key="orgChange">
      <div className="detail-head">{change.name} · 组织调整影响</div>
      <dl className="detail-list">
        <div><dt>上级组织</dt><dd>{change.beforeActive === null ? '新建' : change.beforeParent ?? '无（企业根组织）'} → <b>{change.afterParent ?? '无（企业根组织）'}</b></dd></div>
        <div><dt>组织状态</dt><dd>{change.beforeActive === null ? '新建' : change.beforeActive ? '启用' : '停用'} → <b>{change.afterActive ? '启用' : '停用'}</b></dd></div>
        <div><dt>涉及范围</dt><dd>本组织及全部下级：<b>{change.organizations.length}</b> 个组织、<b>{change.members.length}</b> 名成员、<b>{change.personalKeyCount}</b> 把个人/项目密钥</dd></div>
      </dl>
    </section>);
    if (blocked.length > 0) {
      blocks.push(<div className="notice is-warn" key="orgBlocked">{blocked.length} 名成员将不能登录或发起新的个人、项目调用。已准入请求继续按原来源结算。</div>);
    }
    if (restored.length > 0) {
      blocks.push(<div className="notice is-ok" key="orgRestored">{restored.length} 名成员恢复账号访问，实际调用仍受各自有效权益、余额和密钥状态限制。</div>);
    }
    blocks.push(<div className="notice" key="orgRematch">
      {change.rematches ? '保存时重新匹配范围内成员的自动开通规则，新增发放和周期变化见下方。' : '本次不改变组织归属或状态，不触发自动开通。'}
      成员归属、下级组织自身的启用状态、已发资金批次和到期日保留。
    </div>);
    if (change.members.length > 0) {
      blocks.push(<details className="disclosure" key="orgMembers">
        <summary>查看受影响人员及访问变化（{change.members.length} 人）</summary>
        <div className="table-scroll"><table>
          <thead><tr><th>成员</th><th>主要组织</th><th>当前访问</th><th>保存后访问</th></tr></thead>
          <tbody>{change.members.map(m => <tr key={m.id}>
            <td>{m.name}</td>
            <td>{m.organizationName}</td>
            <td><Pill tone={m.beforeAccess ? 'ok' : 'neutral'}>{m.beforeAccess ? '可访问' : '已受限'}</Pill></td>
            <td><Pill tone={m.afterAccess ? 'ok' : 'warn'}>{m.afterAccess ? '可访问' : '受限（组织、成员或有效期）'}</Pill></td>
          </tr>)}</tbody>
        </table></div>
      </details>);
    }
    if (change.projects.length > 0 || change.applications.length > 0) {
      blocks.push(<details className="disclosure" open={blocked.length > 0 || undefined} key="orgObjects">
        <summary>关联项目经理与应用负责人（{change.projects.length + change.applications.length} 项）</summary>
        <div className="table-scroll"><table>
          <thead><tr><th>类型</th><th>业务对象</th><th>负责人</th></tr></thead>
          <tbody>
            {change.projects.map(pr => <tr key={`p-${pr.id}`}><td>项目</td><td>{pr.name}</td><td>{pr.managerName}</td></tr>)}
            {change.applications.map(ap => <tr key={`a-${ap.id}`}><td>应用</td><td>{ap.name}</td><td>{ap.ownerName}</td></tr>)}
          </tbody>
        </table></div>
        <div className="detail-subnote">业务对象保留。负责人失去访问后由运营交接；应用密钥仍按应用自身状态和有效期核对，不因负责人所在组织停用而自动吊销。</div>
      </details>);
    }
  }

  // 5c. 自动开通规则匹配 / 触发发放
  if (Array.isArray(impact.automaticGrants) && impact.automaticGrants.length > 0) {
    const grants = impact.automaticGrants as { memberId: string; memberName?: string; planName: string; ruleName?: string; amount: number; expiresAt: string }[];
    blocks.push(<section className="detail-group" key="autoGrants">
      <div className="detail-head">将触发自动开通发放（{grants.length} 项）</div>
      <div className="table-scroll"><table>
        <thead><tr><th>成员</th><th>规则 / 方案</th><th className="num">新增金额</th><th>到期时间</th></tr></thead>
        <tbody>{grants.map((g, i) => <tr key={`${g.memberId}-${i}`}>
          <td>{g.memberName ?? memberName(data, g.memberId)}</td>
          <td>{g.ruleName ? `${g.ruleName} · ` : ''}{g.planName}</td>
          <td className="num mono">{money(g.amount)}</td>
          <td className="mono">{date(g.expiresAt)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>);
  }
  if (impact.ruleApplication && typeof impact.ruleApplication === 'object') {
    const app = impact.ruleApplication as { ruleName?: string; planName?: string; grantCount?: number; skippedCount?: number; totalAmount?: number };
    blocks.push(<StatStrip key="ruleApplyStats" inCard cells={[
      { label: '规则 / 方案', value: app.ruleName ?? app.planName ?? '自动开通', isText: true },
      { label: '拟开通人数', value: `${integer(app.grantCount ?? 0)} 人` },
      { label: '已跳过', value: `${integer(app.skippedCount ?? 0)} 人` },
      { label: '拟发放总额', value: money(app.totalAmount ?? 0) },
    ]} />);
  }

  // 5d. 服务共享容量迁移
  if (impact.sharedCapacityMove && typeof impact.sharedCapacityMove === 'object') {
    const move = impact.sharedCapacityMove as { before: string; after: string; appliesTo?: string; existingHold?: string };
    blocks.push(<section className="detail-group" key="sharedCapMove">
      <div className="detail-head">共享容量归属变更</div>
      <dl className="detail-list">
        <div><dt>共享容量变更</dt><dd>{move.before} → <b>{move.after}</b></dd></div>
        {move.appliesTo && <div><dt>生效范围</dt><dd>{move.appliesTo}</dd></div>}
        {move.existingHold && <div><dt>已准入请求</dt><dd>{move.existingHold}</dd></div>}
      </dl>
    </section>);
  }

  // 5e. 模型池容量保证变更
  if (Array.isArray(impact.poolCapacities) && impact.poolCapacities.length > 0) {
    const metricLabels: Record<string, string> = { rpm: 'RPM', tpm: 'TPM', concurrency: '并发' };
    const capRows = impact.poolCapacities as PoolCapacityImpact[];
    blocks.push(<section className="detail-group" key="poolCapacities">
      <div className="detail-head">模型池容量保证变更（{capRows.length} 个来源）</div>
      {capRows.map(row => <div className="sub-card" key={row.key}>
        <div className="cell-main">{row.name}</div>
        <div className="cell-sub">本池策略：{row.before} → <b>{row.after}</b>{row.effectiveFrom ? ` · 生效时间 ${dateTime(row.effectiveFrom)}` : ''}</div>
        {row.metrics.length > 0 && <dl className="detail-list">
          {row.metrics.map(m => <div key={m.metric}>
            <dt>{metricLabels[m.metric] ?? m.metric}</dt>
            <dd className="mono">总量 {integer(m.total)} · 保证合计 {integer(m.reserved)} · 可争用 {integer(m.contendable)}</dd>
          </div>)}
        </dl>}
        {row.note && <div className="cell-sub">{row.note}</div>}
      </div>)}
    </section>);
  }

  // 6. 密钥签发与状态变更
  if (command.type === 'key.issue') {
    const target = p.purpose === 'application' ? appName(data, String(p.applicationId ?? ''))
      : p.purpose === 'project' ? projectName(data, String(p.projectId ?? ''))
        : data?.actor.name ?? '当前账号';
    blocks.push(<section className="detail-group" key="keyIssue">
      <div className="detail-head">新密钥信息</div>
      <dl className="detail-list">
        <div><dt>归属对象</dt><dd><b>{target}</b></dd></div>
        <div><dt>密钥名称</dt><dd>{String(p.name ?? '—')}</dd></div>
        <div><dt>扣费用途</dt><dd>{ENUM_LABELS[String(p.purpose ?? '')] ?? String(p.purpose ?? '—')}</dd></div>
        {p.purpose === 'personal' && <div><dt>套餐范围</dt><dd>{Array.isArray(p.entitlementIds)
          ? `仅指定：${p.entitlementIds.map(id => data?.entitlements.find(e => e.id === id)?.planSnapshot.name ?? String(id)).join('、')}`
          : '全部有效套餐（含后续新开通套餐）'}</dd></div>}
        <div><dt>到期时间</dt><dd className="mono">{date(String(p.expiresAt ?? ''))}</dd></div>
      </dl>
    </section>);
    blocks.push(<div className="notice is-warn" key="keyWarn">完整密钥只在签发成功后展示一次，请妥善保存到凭据管理工具。</div>);
  }
  if (Array.isArray(impact.keyChanges)) {
    const changes = impact.keyChanges as { id: string; name: string; masked: string; ownerName: string; organizationName: string; purpose: string; subjectName: string; before: string; after: string; changed: boolean; skipReason: string }[];
    blocks.push(<div className={`notice ${p.status === 'revoked' ? 'is-danger' : 'is-warn'}`} key="keyChangeNotice">
      本次拟变更 <b>{integer(Number(impact.changedCount ?? changes.filter(c => c.changed).length))} 把</b>，跳过 {integer(Number(impact.skippedCount ?? 0))} 把。
      {p.status === 'revoked' ? ' 吊销后不可恢复，调用方需重新签发密钥。' : p.status === 'disabled' ? ' 停用后该密钥将无法发起新调用，需要时可恢复。' : ' 恢复后仍需满足权益与额度校验。'}
    </div>);
    blocks.push(<section className="detail-group" key="keyChangesTable">
      <div className="detail-head">受影响密钥明细</div>
      <div className="table-scroll"><table>
        <thead><tr><th>密钥 / 脱敏标识</th><th>归属 / 用途</th><th>状态变化</th><th>结果</th></tr></thead>
        <tbody>{changes.map(k => <tr key={k.id}>
          <td><div className="cell-main">{k.name}</div><div className="cell-sub mono">{k.masked}</div></td>
          <td><div>{k.ownerName} · {k.organizationName}</div><div className="cell-sub">{ENUM_LABELS[k.purpose] ?? k.purpose} · {k.subjectName}</div></td>
          <td><Pill tone="neutral">{ENUM_LABELS[k.before] ?? k.before}</Pill> → <Pill tone={k.after === 'revoked' ? 'bad' : k.after === 'active' ? 'ok' : 'warn'}>{ENUM_LABELS[k.after] ?? k.after}</Pill></td>
          <td>{k.changed ? '本次变更' : `跳过：${k.skipReason}`}</td>
        </tr>)}</tbody>
      </table></div>
    </section>);
  }

  // 7. 批量人员开通 / 自动发放
  if (Array.isArray(impact.members)) {
    const members = impact.members as { id: string; name: string; included: boolean; amount: number; expiresAt: string; reason: string }[];
    blocks.push(<StatStrip key="distStats" cells={[
      { label: '开通方案', value: String(impact.planName ?? '额度追加'), isText: true },
      { label: '本次纳入', value: `${integer(Number(impact.grantCount ?? members.filter(m => m.included).length))} 人` },
      { label: '跳过人数', value: `${integer(Number(impact.excludedCount ?? members.filter(m => !m.included).length))} 人` },
      { label: '拟发放总额', value: money(Number(impact.totalAmount ?? 0)) },
    ]} />);
    blocks.push(<section className="detail-group" key="distMembers">
      <div className="detail-head">逐人发放清单</div>
      <div className="table-scroll"><table>
        <thead><tr><th>人员</th><th>结果</th><th className="num">新增金额</th><th>到期时间</th><th>说明</th></tr></thead>
        <tbody>{members.map(m => <tr key={m.id}>
          <td>{memberName(data, m.id)}</td>
          <td><Pill tone={m.included ? 'ok' : 'neutral'}>{m.included ? '纳入本次' : '跳过'}</Pill></td>
          <td className="num mono">{money(m.amount)}</td>
          <td className="mono">{m.included ? date(m.expiresAt) : '—'}</td>
          <td className="muted">{m.reason || '—'}</td>
        </tr>)}</tbody>
      </table></div>
    </section>);
  }

  // 8. 额度变更 / 项目结束 / 项目成员变化 / 核对费用 / 对象变更 / 价格变更 / 模型池变更
  if (impact.originalHold !== undefined) {
    const delta = Number(impact.balanceChange ?? 0);
    blocks.push(<StatStrip key="reconcileStats" cells={[
      { label: '原预占金额', value: money(Number(impact.originalHold)) },
      { label: '核对后实收', value: money(Number(impact.amount ?? 0)) },
      { label: delta >= 0 ? '释放回原批次' : '从原批次补扣', value: money(Math.abs(delta)), tone: delta < 0 ? 'alert' : undefined },
    ]} />);
  }
  if (impact.quotaChange) {
    const q = impact.quotaChange as { title: string; objectName: string; batchId: string; amount: number; availableAmount: number; remainingAmount: number; beforeExpiresAt: string; expiresAt: string; destination: string; affectedMembers: number };
    blocks.push(<section className="detail-group" key="quotaChange">
      <div className="detail-head">{q.title} · {q.objectName}</div>
      <div className="table-scroll"><table>
        <thead><tr><th>批次</th><th className="num">当前可用</th><th className="num">本次金额</th><th className="num">调整后</th><th>期限变化</th></tr></thead>
        <tbody><tr>
          <td className="mono">{q.batchId.slice(0, 12)}</td>
          <td className="num mono">{money(q.availableAmount)}</td>
          <td className="num mono">{money(q.amount)}</td>
          <td className="num mono">{money(q.remainingAmount)}</td>
          <td className="mono">{date(q.beforeExpiresAt)} → {date(q.expiresAt)}</td>
        </tr></tbody>
      </table></div>
      <div className="detail-subnote">{q.destination}{q.affectedMembers ? `；同步调整 ${q.affectedMembers} 个成员额度批次。` : '。'}</div>
    </section>);
  }
  if (impact.projectClosing) {
    const closing = impact.projectClosing as { name: string; memberCount: number; keyCount: number; memberAmount: number; budgetAmount: number; totalAmount: number };
    blocks.push(<section className="detail-group" key="projectClosing">
      <div className="detail-head">结束项目 · {closing.name}</div>
      <dl className="detail-list">
        <div><dt>影响范围</dt><dd>{closing.memberCount} 名项目成员 · {closing.keyCount} 把项目密钥</dd></div>
        <div><dt>项目未分配预算</dt><dd className="mono">{money(closing.budgetAmount)}</dd></div>
        <div><dt>成员未使用余额</dt><dd className="mono">{money(closing.memberAmount)}</dd></div>
        <div><dt>合计拟回收</dt><dd className="mono"><b>{money(closing.totalAmount)}</b></dd></div>
      </dl>
    </section>);
    blocks.push(<div className="notice is-danger" key="closingWarn">结束为终态，项目不能重新启用；未用余额将按执行时实际余额回收，原批次与历史消费保留。</div>);
  }
  if (impact.projectMemberChanges) {
    const ch = impact.projectMemberChanges as { projectName: string; added: string[]; removed: string[]; closingAmount: number };
    blocks.push(<section className="detail-group" key="projMem">
      <div className="detail-head">{ch.projectName} · 成员关系变更</div>
      <dl className="detail-list">
        <div><dt>新增成员</dt><dd>{(Array.isArray(p.memberIds) ? p.memberIds.map(id => memberName(data, String(id))) : ch.added).join('、') || '无'}</dd></div>
        <div><dt>移出成员</dt><dd>{(Array.isArray(p.removeMemberIds) ? p.removeMemberIds.map(id => memberName(data, String(id))) : ch.removed).join('、') || '无'}</dd></div>
        {ch.closingAmount > 0 && <div><dt>移出待退回余额</dt><dd className="mono">{money(ch.closingAmount)}</dd></div>}
      </dl>
    </section>);
  }
  if (impact.objectChange) {
    const c = impact.objectChange as {
      beforeOwner: string; afterOwner: string; ownerChanged: boolean;
      beforeState: string; afterState: string;
      keys: { name: string; masked: string; status: string }[];
      handoffKeys?: string;
      pendingApprovals?: number;
      modelChange: boolean; beforeModels: string[]; afterModels: string[];
    };
    blocks.push(<section className="detail-group" key="objectChange">
      <div className="detail-head">对象变更影响</div>
      <dl className="detail-list">
        <div><dt>负责人</dt><dd>{c.beforeOwner} → <b>{c.afterOwner}</b></dd></div>
        <div><dt>状态</dt><dd>{ENUM_LABELS[c.beforeState] ?? c.beforeState} → <b>{ENUM_LABELS[c.afterState] ?? c.afterState}</b></dd></div>
        {c.modelChange && <div><dt>可用模型</dt><dd>{c.beforeModels.join('、') || '无'} → <b>{c.afterModels.join('、') || '无'}</b></dd></div>}
        {c.keys.length > 0 && <div><dt>关联密钥</dt><dd>{c.keys.map(k => `${k.name}（${k.masked}）`).join('、')}</dd></div>}
      </dl>
    </section>);
    if (c.ownerChanged && c.keys.length > 0) {
      const revoke = p.handoffKeys === 'revoke' || c.handoffKeys === 'revoke';
      blocks.push(<div className={`notice ${revoke ? 'is-danger' : 'is-warn'}`} key="handoffWarn">
        {revoke
          ? `负责人交接时将同时吊销 ${c.keys.length} 把关联应用密钥，吊销后不可恢复，接入方需使用新密钥重新配置。`
          : `负责人交接后，现有 ${c.keys.length} 把应用密钥保持有效并转由新负责人管理。`}
      </div>);
    }
    if (typeof c.pendingApprovals === 'number' && c.pendingApprovals > 0) {
      blocks.push(<div className="notice is-warn" key="pendingAppWarn">
        当前还有 {c.pendingApprovals} 项关联待处理申请，负责人或状态变化后请一并核对审批处理人。
      </div>);
    }
  }
  if (Array.isArray(impact.servicePricing) && impact.servicePricing.length > 0) {
    const rows = impact.servicePricing as {
      definitionId: string; upstreamModel: string; name: string; multiplier: number;
      beforeBase: string; afterBase: string; beforeCost: string; afterCost: string; effective: string;
      baselineSchedule?: string; costSchedule?: string; baselineTrial?: string; costTrial?: string;
    }[];
    const isNewService = command.type === 'save.service' && !command.payload.id;
    const allToken = rows.every(r =>
      [r.beforeBase, r.afterBase, r.beforeCost, r.afterCost, r.effective].every(v => v === '未知' || v.includes('百万 Token')),
    );
    const compact = (value: string) => allToken ? value.replace(/\s*CNY\s*\/\s*百万\s*Token/g, '') : value;
    const diffText = (before: string, after: string) => isNewService ? compact(after) : `${compact(before)} → ${compact(after)}`;
    blocks.push(<section className="detail-group" key="servicePricing">
      <div className="detail-head">
        <span>{isNewService ? '模型计价配置' : '计价变更明细'}{allToken ? '（元 / 百万 Token，输入 / 输出 / 缓存输入）' : ' · Token 价格依次为输入 / 输出 / 缓存输入'}</span>
      </div>
      <div className="table-scroll"><table>
        <thead><tr>
          <th>模型 / 倍率</th>
          <th>{isNewService ? '计费基准价' : '计费基准价（原 → 新）'}</th>
          <th>{isNewService ? '上游成本价' : '上游成本价（原 → 新）'}</th>
          <th>新请求生效价</th>
        </tr></thead>
        <tbody>{rows.map(r => <tr key={r.definitionId}>
          <td>
            <div className="cell-main nowrap">{r.name} <span className="muted">×{r.multiplier}</span></div>
            <div className="cell-sub mono">{r.upstreamModel}</div>
          </td>
          <td>
            <div className="mono nowrap">{diffText(r.beforeBase, r.afterBase)}</div>
            {r.baselineSchedule && <div className="cell-sub">分时：{r.baselineSchedule}</div>}
            {r.baselineTrial && <div className="cell-sub">试算：{r.baselineTrial}</div>}
          </td>
          <td>
            <div className="mono nowrap">{diffText(r.beforeCost, r.afterCost)}</div>
            {r.costSchedule && <div className="cell-sub">分时：{r.costSchedule}</div>}
            {r.costTrial && <div className="cell-sub">试算：{r.costTrial}</div>}
          </td>
          <td className="mono nowrap">{compact(r.effective)}</td>
        </tr>)}</tbody>
      </table></div>
    </section>);
  }
  if (Array.isArray(impact.modelChanges) && impact.modelChanges.length > 0) {
    const rows = impact.modelChanges as { name: string; before: string; after: string }[];
    const isNewPool = command.type === 'save.pool' && !command.payload.id;
    const formatCell = (name: string, raw: string) => {
      if (name === '路由策略' && raw.startsWith('{')) {
        try { return describeRouting(JSON.parse(raw)); } catch { return raw; }
      }
      return raw;
    };
    blocks.push(<section className="detail-group" key="modelChanges">
      <div className="detail-head">{isNewPool ? '模型开放范围与策略配置' : '模型开放范围与策略变化'}</div>
      <div className="table-scroll"><table>
        <thead><tr>
          <th>项目</th>
          {!isNewPool && <th>变更前</th>}
          <th>{isNewPool ? '创建后配置' : '变更后'}</th>
        </tr></thead>
        <tbody>{rows.map((r, idx) => <tr key={`${r.name}-${idx}`}>
          <td>{r.name}</td>
          {!isNewPool && <td>{formatCell(r.name, r.before)}</td>}
          <td><b>{formatCell(r.name, r.after)}</b></td>
        </tr>)}</tbody>
      </table></div>
    </section>);
  }
  if (impact.approvalBefore && impact.approvalAfter) {
    const before = impact.approvalBefore as { approvedAmount?: number; approvedExpiresAt?: string; approverId?: string; execution?: Record<string, unknown> };
    const after = impact.approvalAfter as typeof before;
    const execText = (ex?: Record<string, unknown>) => {
      if (!ex) return '—';
      const parts: string[] = [];
      if (typeof ex.planId === 'string' && ex.planId) parts.push(`方案：${planName(data, ex.planId)}`);
      if (typeof ex.managerId === 'string' && ex.managerId) parts.push(`经理：${memberName(data, ex.managerId)}`);
      if (typeof ex.sourceBatchId === 'string' && ex.sourceBatchId) parts.push(`来源批次：${ex.sourceBatchId.slice(0, 12)}`);
      if (ex.range && typeof ex.range === 'object') {
        const r = ex.range as { poolId?: string; mode?: string; definitionIds?: string[] };
        parts.push(`模型范围：${poolName(data, String(r.poolId ?? ''))} · ${r.mode === 'specific' ? `指定 ${(r.definitionIds ?? []).length} 个模型` : '跟随池开放模型'}`);
      }
      return parts.join('；') || '—';
    };
    blocks.push(<section className="detail-group" key="approvalRepair">
      <div className="detail-head">修正前后对比</div>
      <div className="table-scroll"><table>
        <thead><tr><th>修正项</th><th>原批准值</th><th>修正后</th></tr></thead>
        <tbody>
          {before.approvedAmount !== undefined && <tr><td>批准金额</td><td className="mono">{money(before.approvedAmount)}</td><td className="mono"><b>{money(after.approvedAmount)}</b></td></tr>}
          {before.approvedExpiresAt !== undefined && <tr><td>批准到期日</td><td className="mono">{date(before.approvedExpiresAt)}</td><td className="mono"><b>{date(after.approvedExpiresAt)}</b></td></tr>}
          {before.approverId && <tr><td>批准人</td><td>{memberName(data, before.approverId)}</td><td>{memberName(data, after.approverId ?? '')}</td></tr>}
          {(before.execution || after.execution) && <tr><td>执行参数</td><td>{execText(before.execution)}</td><td><b>{execText(after.execution)}</b></td></tr>}
        </tbody>
      </table></div>
    </section>);
  }
  if (Array.isArray(impact.memberChanges) && impact.memberChanges.length > 0) {
    const rows = impact.memberChanges as { id: string; name: string; directoryId: string; kind: string; organizationId: string; active: boolean }[];
    blocks.push(<section className="detail-group" key="memberChanges">
      <div className="detail-head">成员变化</div>
      <div className="table-scroll"><table>
        <thead><tr><th>成员</th><th>账号</th><th>变更</th><th>组织</th><th>状态</th></tr></thead>
        <tbody>{rows.map(m => <tr key={m.id}>
          <td>{m.name}</td><td className="mono">{m.directoryId}</td><td>{m.kind}</td><td>{orgName(data, m.organizationId)}</td>
          <td><Pill tone={m.active ? 'ok' : 'neutral'}>{m.active ? '启用' : '停用'}</Pill></td>
        </tr>)}</tbody>
      </table></div>
    </section>);
  }
  if (impact.endpointChange) {
    const ch = impact.endpointChange as { before: string; after: string; credential: string | null; sendsCredential?: string };
    blocks.push(<div className="notice is-warn" key="endpointChange">
      上游地址变更：<code className="mono">{ch.before}</code> → <code className="mono">{ch.after}</code>（{ch.credential ?? '未绑定上游凭据'}）。{ch.sendsCredential ?? ''}
    </div>);
  }
  if (impact.initialGrant) {
    const g = impact.initialGrant as { amount: number; expiresAt?: string; destination: string };
    blocks.push(<div className="notice is-ok" key="initialGrant">
      同时发放初始额度 <b className="mono">{money(g.amount)}</b> → {g.destination}{g.expiresAt ? `（到期 ${date(g.expiresAt)}）` : ''}。
    </div>);
  }
  if (impact.billingChange) {
    const b = impact.billingChange as { before: number; after: number };
    blocks.push(<div className="notice" key="billingChange">计费倍率：<b className="mono">×{b.before} → ×{b.after}</b>（仅影响后续新请求）。</div>);
  }
  if (Array.isArray(impact.stoppedFutureGrants) && impact.stoppedFutureGrants.length > 0) {
    const list = impact.stoppedFutureGrants as { memberId: string; planName: string }[];
    blocks.push(<div className="notice is-warn" key="stopGrants">停止未来周期发放：{list.map(e => `${memberName(data, e.memberId)} / ${e.planName}`).join('、')}。现有批次余额保留原期限。</div>);
  }
  if (Array.isArray(impact.resumedFutureGrants) && impact.resumedFutureGrants.length > 0) {
    const list = impact.resumedFutureGrants as { memberId: string; planName: string }[];
    blocks.push(<div className="notice" key="resumeGrants">恢复未来周期发放：{list.map(e => `${memberName(data, e.memberId)} / ${e.planName}`).join('、')}。</div>);
  }

  if (impact.entitlementMigration) {
    const migration = impact.entitlementMigration as EntitlementMigrationPreview;
    const hasRemovedModels = migration.rows.some(row => row.status === 'change' && row.modelsRemoved.length > 0);
    const modelDiff = (added: string[], removed: string[]) => {
      const parts = [
        added.length ? `新增：${added.map(id => defName(data, id)).join('、')}` : '',
        removed.length ? `移除：${removed.map(id => defName(data, id)).join('、')}` : '',
      ].filter(Boolean);
      return parts.length ? parts.join('；') : '无变化';
    };
    blocks.push(<StatStrip key="entitlementMigrationStats" inCard cells={[
      { label: '本次迁移', value: `${integer(migration.changedCount)} 条`, tone: hasRemovedModels ? 'alert' : undefined },
      { label: '已是最新（跳过）', value: `${integer(migration.skippedCount)} 条` },
      { label: '不适用', value: `${integer(migration.inapplicableCount)} 条`, tone: migration.inapplicableCount > 0 ? 'danger' : undefined },
      { label: '目标版本', value: `v${migration.planVersion}` },
    ]} />);
    if (migration.inapplicableCount > 0) {
      blocks.push(<div className="notice is-danger" key="entitlementMigrationBlocked">
        所选名单中有 {integer(migration.inapplicableCount)} 条权益不适用（跨方案、一次性/月度异周期、已到期或已吊销），无法直接执行。请点击「返回修改」调整名单后重新预览。
      </div>);
    } else if (hasRemovedModels) {
      blocks.push(<div className="notice is-warn" key="entitlementMigrationWarn">
        <b>模型范围将收缩</b> 部分存量权益将移除旧模型，确认后相关个人密钥无法再调用被移除模型；已准入请求继续按原路由与批次结算。本次不补发也不扣回已发余额。
      </div>);
    } else {
      blocks.push(<div className="notice is-info" key="entitlementMigrationInfo">
        <b>不补发额度</b> 不补差、不发新额度、不重复发本月额度。已发批次余额、到期日、来源与已发周期保持不变；月度后续周期按新快照发放，原个人密钥直接生效。
      </div>);
    }
    blocks.push(<section className="detail-group" key="entitlementMigrationRows">
      <div className="detail-head">逐人迁移明细（共 {integer(migration.rows.length)} 条）</div>
      <div className="table-scroll"><table>
        <thead><tr><th>成员</th><th>版本变化</th><th>模型范围变化</th><th>周期标准金额</th><th>使用保护</th><th>状态与影响</th></tr></thead>
        <tbody>{migration.rows.map(row => {
          const beforeLim = describeLimits(row.limitsBefore);
          const afterLim = describeLimits(row.limitsAfter);
          const tone = row.status === 'change' ? 'ok' : row.status === 'skip' ? 'neutral' : 'bad';
          const label = row.status === 'change' ? '本次迁移' : row.status === 'skip' ? '跳过' : '不适用';
          return <tr key={row.entitlementId}>
            <td>{memberName(data, row.memberId)}</td>
            <td className="mono">v{row.fromVersion} → <b>v{row.toVersion}</b></td>
            <td>{modelDiff(row.modelsAdded, row.modelsRemoved)}</td>
            <td className="mono">{row.amountBefore === row.amountAfter ? `${money(row.amountAfter)}（不变）` : `${money(row.amountBefore)} → ${money(row.amountAfter)}`}</td>
            <td>{beforeLim === afterLim ? `不变（${afterLim}）` : `${beforeLim} → ${afterLim}`}</td>
            <td>
              <Pill tone={tone}>{label}</Pill>
              <div className="cell-sub">{row.reason}</div>
              {row.status === 'change' && row.affectedKeyIds.length > 0 && <div className="cell-sub">影响 {integer(row.affectedKeyIds.length)} 把个人密钥（原密钥继续有效）</div>}
            </td>
          </tr>;
        })}</tbody>
      </table></div>
    </section>);
    if (migration.reason) {
      blocks.push(<div className="notice" key="entitlementMigrationReason"><b>迁移依据</b> {migration.reason}</div>);
    }
  }

  // 9. 通用「将要写入」可读卡片（当没有被专属卡片完全覆盖时，如 save.plan / save.member / save.definition / save.provider / save.service / save.pool / save.project / save.application）
  const hasDedicatedOnly = Boolean(
    impact.sharedCapacity || impact.retention || impact.retentionPolicy || impact.organizationChange
    || Array.isArray(impact.keyChanges)
    || Array.isArray(impact.members) || impact.projectClosing || impact.entitlementMigration
    || command.type === 'key.issue'
    || command.type === 'guardrail.update' || command.type === 'settings.update'
    || command.type === 'approval.close' || (command.type === 'approval.decide' && p.decision === 'reject')
  );

  const proposed = (impact.proposed && typeof impact.proposed === 'object' ? impact.proposed : p) as Record<string, unknown>;
  if (!hasDedicatedOnly) {
    const scalarEntries = Object.entries(proposed).filter(([k, v]) =>
      !SKIP_PROPOSED_KEYS.has(k) && v !== undefined && v !== null && v !== ''
      && k !== 'mappings' && k !== 'entries'
    );
    if (scalarEntries.length > 0) {
      blocks.push(<section className="detail-group" key="proposed">
        <div className="detail-head">将要写入的配置</div>
        <dl className="detail-list">
          {scalarEntries.map(([k, v]) => <div key={k}>
            <dt>{FIELD_LABELS[k] ?? k}</dt>
            <dd>{renderFieldValue(k, v, data)}</dd>
          </div>)}
        </dl>
      </section>);
    }

    if (!Array.isArray(impact.servicePricing) && Array.isArray(proposed.mappings) && proposed.mappings.length > 0) {
      const mappings = proposed.mappings as { definitionId: string; upstreamModel: string; inputPrice?: number | null; outputPrice?: number | null; cachedInputPrice?: number | null }[];
      blocks.push(<section className="detail-group" key="proposedMappings">
        <div className="detail-head">模型映射与计价（元 / 百万 Token）</div>
        <div className="table-scroll"><table>
          <thead><tr><th>模型</th><th>上游模型标识</th><th>输入 / 输出 / 缓存基准价</th></tr></thead>
          <tbody>{mappings.map((m, i) => <tr key={`${m.definitionId}-${i}`}>
            <td>{defName(data, m.definitionId)}</td>
            <td className="mono">{m.upstreamModel}</td>
            <td className="mono">{[m.inputPrice, m.outputPrice, m.cachedInputPrice].map(v => v === null || v === undefined ? '未确认' : String(v)).join(' / ')}</td>
          </tr>)}</tbody>
        </table></div>
      </section>);
    }

    if (Array.isArray(proposed.entries) && proposed.entries.length > 0) {
      const entries = proposed.entries as { definitionId: string; serviceId: string; open?: boolean; weight?: number; priority?: number }[];
      blocks.push(<section className="detail-group" key="proposedEntries">
        <div className="detail-head">池内模型来源（{entries.length} 条）</div>
        <div className="table-scroll"><table>
          <thead><tr><th>模型</th><th>模型服务</th><th>开放状态</th><th>权重 / 优先级</th></tr></thead>
          <tbody>{entries.map((e, i) => <tr key={`${e.definitionId}-${e.serviceId}-${i}`}>
            <td>{defName(data, e.definitionId)}</td>
            <td>{serviceName(data, e.serviceId)}</td>
            <td><Pill tone={e.open ? 'ok' : 'neutral'}>{e.open ? '开放' : '未开放'}</Pill></td>
            <td className="mono">{e.weight ?? 1} / P{e.priority ?? 0}</td>
          </tr>)}</tbody>
        </table></div>
      </section>);
    }
  }

  // 10. 关联对象统计
  if (impact.related && typeof impact.related === 'object') {
    const relNames: Record<string, string> = { plans: '开通方案', entitlements: '人员权益', projects: '项目', applications: '应用', members: '成员', children: '下级组织' };
    const chips = Object.entries(impact.related as Record<string, unknown[]>)
      .filter(([, arr]) => Array.isArray(arr) && arr.length > 0)
      .map(([k, arr]) => `${relNames[k] ?? k} ${arr.length}`);
    if (chips.length) {
      blocks.push(<div className="notice" key="related">关联对象：{chips.join(' · ')}</div>);
    }
  }

  const actionSummary = (command.type === 'save.service' || command.type === 'pricing.update') ? (() => {
    const mappingsCount = Array.isArray(p.mappings) ? p.mappings.length : 0;
    if (command.type === 'pricing.update') return `调整 ${mappingsCount} 个模型 · 新价格仅影响后续新请求`;
    const pid = typeof p.providerId === 'string' ? providerName(data, p.providerId) : '';
    const stateLabel = p.active === false ? '停用' : '启用';
    return [pid, `${mappingsCount} 个模型`, stateLabel].filter(Boolean).join(' · ');
  })() : command.type === 'save.pool' ? (() => {
    const entries = Array.isArray(p.entries) ? p.entries as { open?: boolean }[] : [];
    const openCount = entries.filter(e => e.open).length;
    const routing = p.routing && typeof p.routing === 'object' ? describeRouting(p.routing) : '';
    return [routing, `开放 ${openCount} / ${entries.length} 条来源`].filter(Boolean).join(' · ');
  })() : command.type === 'entitlements.migrate' && impact.entitlementMigration ? (() => {
    const migration = impact.entitlementMigration as EntitlementMigrationPreview;
    return [migration.planName, `v${migration.planVersion}`, migration.cadence === 'monthly' ? '每月发放' : '一次性发放'].join(' · ');
  })() : '';

  return <div className="impact">
    <div className={`impact-summary ${danger ? 'is-danger' : ''}`}>
      <span className="impact-badge">{COMMAND_TITLES[command.type] ?? command.type}</span>
      <span className="impact-meta">
        {actionSummary}
        {typeof impact.amount === 'number' && <>涉及金额 <b className="mono">{money(impact.amount)}</b></>}
        {typeof impact.amount === 'number' && typeof impact.expiresAt === 'string' && impact.expiresAt.length > 0 && ' · '}
        {typeof impact.expiresAt === 'string' && impact.expiresAt.length > 0 && <>到期 <b className="mono">{date(impact.expiresAt)}</b></>}
      </span>
    </div>
    {blocks.length ? blocks : <p className="secondary">本次操作没有额外的对象变更。</p>}
    {preserves.length > 0 && <div className="impact-preserve">
      <b>不会改变</b>
      <span>{preserves.join('、')}</span>
    </div>}
  </div>;
}
