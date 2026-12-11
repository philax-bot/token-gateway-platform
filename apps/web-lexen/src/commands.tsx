import { useState, type ReactNode } from 'react';
import type { PlatformCommand } from '@ai-gateway/contracts';
import { executeCommand, previewCommand, type Preview } from './api';
import { Modal } from './ui';

interface Pending {
  command: PlatformCommand;
  preview: Preview;
  resolve: (value: CommandOutcome) => void;
  reject: (error: unknown) => void;
  success?: string;
  danger?: boolean;
}

export type CommandOutcome = { executed: true; result: unknown } | { executed: false };

export function useCommands({ refresh, notify }: { refresh: () => Promise<boolean>; notify: (message: string) => void }) {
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
    setBusy(true);
    try {
      const result = await executeCommand({ ...pending.command, previewToken: pending.preview.previewToken });
      pending.resolve({ executed: true, result: result.result });
      setPending(null);
      await refresh();
      if (pending.success) notify(pending.success);
    } catch (cause) {
      pending.reject(cause);
      setPending(null);
      setError(cause instanceof Error ? cause.message : '操作失败');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  function cancel() {
    pending?.resolve({ executed: false });
    setPending(null);
  }

  const dialog = pending
    ? <Modal title="确认影响" onClose={cancel} wide footer={<>
      <span className="foot-note">取消后会返回原表单保留草稿；确认后立即执行。</span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={cancel} disabled={busy}>返回修改</button>
        <button type="button" className={`btn ${pending.danger ? 'btn-danger' : 'btn-primary'}`} onClick={() => void confirm()} disabled={busy}>
          {busy ? '正在执行…' : pending.danger ? '确认执行此操作' : '确认执行'}
        </button>
      </div>
    </>}>
      <p className="secondary impact-note">请确认下列影响后再执行。未知值显示为「未采集」，不会写成 0。</p>
      <ImpactView impact={pending.preview.impact} />
      {error && <div className="notice is-danger" role="alert">{error}</div>}
    </Modal>
    : null;

  return { run, dialog, busy, error, previewing: pending !== null };
}

const LABELS: Record<string, string> = {
  amount: '金额', expiresAt: '到期', status: '状态', before: '变更前', after: '变更后',
  memberChanges: '成员变化', automaticGrants: '自动发放', objectChange: '对象变更',
  modelChanges: '模型范围变化', projectClosing: '项目结束', projectMemberChanges: '项目成员变化',
  keys: '受影响密钥', poolCapacities: '容量影响', related: '关联对象', stoppedFutureGrants: '停止未来发放',
  resumedFutureGrants: '恢复未来发放', approvalBefore: '原批准', approvalAfter: '修正后',
  servicePricing: '价格变化', mappings: '模型映射', billingMode: '计费模式', ownerId: '负责人',
  organizationId: '组织', name: '名称', reason: '原因', range: '模型范围',
  TITLE: '本次操作', PROPOSED: '将要写入', PRESERVES: '不会改变', REMOVES: '将移除', CHANGES: '变更',
  title: '本次操作', proposed: '将要写入', preserves: '不会改变', objectId: '对象', revision: '数据版本',
  purpose: '用途', projectId: '项目', applicationId: '应用', entitlementIds: '套餐范围',
  memberIds: '人员', active: '状态', directoryId: '登录账号', category: '人员类型',
  tags: '标签', validUntil: '有效期', parentId: '上级组织', cadence: '发放周期', quotaDays: '额度有效期',
  entitlementDays: '权益有效期', definitionIds: '模型', poolId: '模型池', mode: '范围模式', version: '版本',
  managerId: '项目经理', sponsorId: '内部责任人', budget: '预算', strategy: '路由策略',
  'key.issue': '签发密钥', 'key.status': '调整密钥状态', 'keys.status': '批量调整密钥',
  'save.member': '保存成员', 'save.organization': '保存组织', 'save.plan': '保存开通方案',
  'distribution.execute': '批量开通', 'approval.decide': '处理审批', 'approval.execute': '执行已批准事项',
  'approval.close': '关闭申请', 'approval.repair': '修正执行参数', 'approval.submit': '提交申请',
  'save.project': '保存项目', 'project.fund': '发放项目总额度', 'project.allocate': '分配项目成员额度',
  'project.return': '退回成员额度', 'project.extend': '延长项目额度', 'project.reclaim': '回收项目余额',
  'save.application': '保存应用', 'application.fund': '发放应用额度', 'application.extend': '延长应用额度',
  'application.reclaim': '回收应用额度', 'save.definition': '保存模型登记',
  'save.provider': '保存供应商', 'save.service': '保存模型服务', 'save.pool': '保存模型池',
  'save.rule': '保存开通规则', 'guardrail.update': '保存输入安全策略', 'settings.update': '调整企业设置',
  'review.resolve': '核对并结算费用',
};
const VALUES: Record<string, string> = {
  personal: '个人日常', project: '项目成员', application: '独立应用',
  employee: '员工', contractor: '外部协作', monthly: '每月发放', once: '一次性',
  active: '启用', disabled: '已停用', revoked: '已吊销', pending: '待处理', approved: '已批准',
  effective: '已生效', rejected: '已驳回', failed: '执行失败', closed: '已关闭',
  follow: '跟随模型池', specific: '仅指定模型', accounting: '记账模式', quota: '独立额度',
  record: '仅记录', block: '拦截', off: '关闭',
};

function label(key: string): string { return LABELS[key] ?? key.replace(/([A-Z])/g, ' $1').replace(/^./, value => value.toUpperCase()); }

function text(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (typeof value === 'number') return value.toLocaleString('zh-CN');
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return new Date(value).toLocaleString('zh-CN', { hour12: false });
    return VALUES[value] ?? LABELS[value] ?? (value || '—');
  }
  if (Array.isArray(value)) return value.length ? value.map(text).join('、') : '无';
  return JSON.stringify(value);
}

export function ImpactView({ impact }: { impact: Record<string, unknown> }) {
  const entries = Object.entries(impact).filter(([, value]) => value !== undefined && value !== null);
  if (!entries.length) return <p className="secondary">这次操作没有额外的对象变更。</p>;
  return <div className="impact">
    {entries.map(([key, value]) => <section className="impact-group" key={key}>
      <h3>{label(key)}</h3>
      <ImpactValue value={value} />
    </section>)}
  </div>;
}

function ImpactValue({ value }: { value: unknown }): ReactNode {
  if (Array.isArray(value)) {
    if (!value.length) return <p className="secondary">无</p>;
    if (typeof value[0] === 'object' && value[0] !== null) {
      const rows = value as Record<string, unknown>[];
      const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].slice(0, 6);
      return <div className="impact-table"><table>
        <thead><tr>{columns.map(column => <th key={column}>{label(column)}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>{columns.map(column => <td key={column}>{text(row[column])}</td>)}</tr>)}</tbody>
      </table></div>;
    }
    return <p>{text(value)}</p>;
  }
  if (typeof value === 'object' && value !== null) {
    return <dl className="impact-list">{Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => <div key={key}><dt>{label(key)}</dt><dd>{text(item)}</dd></div>)}</dl>;
  }
  return <p>{text(value)}</p>;
}
