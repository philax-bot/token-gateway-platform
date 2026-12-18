import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  MODEL_CAPABILITIES, MODEL_KINDS, type CapacityMetric, type ModelCapability, type ModelKind,
} from '@ai-gateway/contracts';
import { Icon, type IconName } from './icons';
import { dateTime, integer, labelBillable, labelOutcome, outcomeTone, billableTone, type Tone } from './format';
import { pageLabel, type AreaDef } from './nav';

/* ---------- 全局 Escape 栈 & 活跃模态计数 ---------- */
const escapeStack: Array<() => void> = [];
let escapeBound = false;
let openModalCount = 0;

export function isModalOpen(): boolean {
  return openModalCount > 0;
}

function handleGlobalEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !escapeStack.length) return;
  event.preventDefault();
  event.stopPropagation();
  const top = escapeStack[escapeStack.length - 1];
  top();
}

export function useEscapeLayer(active: boolean, onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!active) return;
    if (!escapeBound) {
      document.addEventListener('keydown', handleGlobalEscape, true);
      escapeBound = true;
    }
    const handler = () => ref.current();
    escapeStack.push(handler);
    return () => {
      const idx = escapeStack.lastIndexOf(handler);
      if (idx >= 0) escapeStack.splice(idx, 1);
    };
  }, [active]);
}

/* ---------- 状态 ---------- */
const TONE_CLASS: Record<Tone, string> = {
  ok: 'is-ok', warn: 'is-warn', bad: 'is-bad', info: 'is-info', neutral: 'is-neutral', teal: 'is-teal',
};

export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`pill ${TONE_CLASS[tone]}`}><i aria-hidden="true" />{children}</span>;
}

export function OutcomePill({ outcome }: { outcome: string }) {
  return <Pill tone={outcomeTone(outcome)}>{labelOutcome(outcome)}</Pill>;
}

export function BillablePill({ state }: { state: string }) {
  return <Pill tone={billableTone(state)}>{labelBillable(state)}</Pill>;
}

/* ---------- 占比条（契约 3.18） ---------- */
export function formatShare(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  if (ratio >= 1) return '100%';
  const pct = ratio * 100;
  if (pct < 0.1) return '<0.1%';
  if (pct > 99.9) return '>99.9%';
  return `${pct.toFixed(1)}%`;
}

export function ShareBar({ ratio, tone }: { ratio: number; tone?: 'warn' | 'danger' }) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  return <span className={`share-cell ${tone ? `is-${tone}` : ''}`}>
    <span className="share-bar" aria-hidden="true"><i style={{ width: `${clamped * 100}%` }} /></span>
    <b className="mono">{formatShare(clamped)}</b>
  </span>;
}

/* ---------- 模型身份 / 类型标 / 能力标签（契约 3.21） ---------- */
const KIND_MARK: Record<ModelKind, { char: string; cls: string }> = {
  chat: { char: '聊', cls: 'is-chat' },
  embeddings: { char: '向', cls: 'is-embed' },
  rerank: { char: '排', cls: 'is-rerank' },
  image: { char: '图', cls: 'is-image' },
  asr: { char: '听', cls: 'is-asr' },
  tts: { char: '合', cls: 'is-tts' },
  video: { char: '视', cls: 'is-video' },
};

export function ModelMark({ kind = 'chat' }: { kind?: ModelKind }) {
  const meta = KIND_MARK[kind] ?? KIND_MARK.chat;
  return <span className={`model-mark ${meta.cls}`} title={MODEL_KINDS[kind] ?? kind} aria-label={MODEL_KINDS[kind] ?? kind}>
    {meta.char}
  </span>;
}

export function ModelIdentity({ kind = 'chat', name, modelId, copyable, onCopied }: {
  kind?: ModelKind; name: string; modelId: string; copyable?: boolean; onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  function copy() {
    navigator.clipboard?.writeText(modelId).then(() => {
      setCopied(true);
      onCopied?.();
      window.setTimeout(() => setCopied(false), 1800);
    }).catch(() => undefined);
  }
  return <div className="model-id-cell">
    <ModelMark kind={kind} />
    <div className="model-id-text">
      <div className="cell-main">{name}</div>
      <div className="cell-sub mono">
        {modelId}
        {copyable && <button type="button" className="link-btn model-copy-btn" onClick={copy}>{copied ? '已复制' : '复制'}</button>}
      </div>
    </div>
  </div>;
}

export function ModelCapabilities({ capabilities, max }: { capabilities?: ModelCapability[]; max?: number }) {
  if (!capabilities?.length) return <span className="muted">接入能力未维护</span>;
  const shown = max ? capabilities.slice(0, max) : capabilities;
  const extra = max && capabilities.length > max ? capabilities.length - max : 0;
  return <div className="cap-tags">
    {shown.map(cap => <span key={cap} className="tag">{MODEL_CAPABILITIES[cap] ?? cap}</span>)}
    {extra > 0 && <span className="tag">+{extra}</span>}
  </div>;
}

/* ---------- 供应商能力矩阵（契约 3.22） ---------- */
export type CapabilityState = 'verified' | 'declared' | 'unsupported';

export function CapabilityMatrix({ states }: { states: Record<ModelKind, CapabilityState> }) {
  const entries = Object.entries(MODEL_KINDS) as [ModelKind, string][];
  const label: Record<CapabilityState, string> = { verified: '已验证', declared: '已声明未验证', unsupported: '未支持' };
  const tone: Record<CapabilityState, Tone> = { verified: 'ok', declared: 'warn', unsupported: 'neutral' };
  return <div className="cap-matrix-wrap">
    <div className="cap-matrix" role="list" aria-label="供应商支持类型矩阵">
      {entries.map(([kind, name]) => {
        const state = states[kind] ?? 'unsupported';
        return <div key={kind} className={`cap-matrix-cell is-${state}`} role="listitem">
          <div className="cap-matrix-head">
            <ModelMark kind={kind} />
            <span>{name}</span>
          </div>
          <Pill tone={tone[state]}>{label[state]}</Pill>
        </div>;
      })}
    </div>
    <p className="secondary cap-matrix-legend">「已验证」表示该供应商下至少有一个启用且验证通过的模型服务覆盖此类型；「已声明未验证」表示供应商声明支持但尚无已验证服务。</p>
  </div>;
}

/* ---------- 实时容量仪表（契约 3.24） ---------- */
export function CapacityMeter({ rpm, tpm, concurrency, collectedAt, error }: {
  rpm?: CapacityMetric; tpm?: CapacityMetric; concurrency?: CapacityMetric; collectedAt?: string; error?: string;
}) {
  if (error) return <div className="notice is-warn" role="status">实时容量暂不可用：{error}</div>;
  if (!rpm && !tpm && !concurrency) return <p className="secondary">当前暂无实时容量采集数据。</p>;
  const rows: { label: string; metric?: CapacityMetric; unit: string }[] = [
    { label: 'RPM（每分钟请求）', metric: rpm, unit: '次/分' },
    { label: 'TPM（每分钟 Token）', metric: tpm, unit: 'Token/分' },
    { label: '并发请求', metric: concurrency, unit: '并发' },
  ];
  return <div className="cap-meter">
    <div className="cap-meter-grid">
      {rows.map(({ label, metric, unit }) => {
        const limit = metric?.limit ?? null;
        const used = metric?.used ?? 0;
        const ratio = limit && limit > 0 ? used / limit : 0;
        const tone = ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'warn' : undefined;
        return <div key={label} className="cap-meter-item">
          <div className="cap-meter-head">
            <span>{label}</span>
            <span className="mono">{limit !== null ? `${integer(used)} / ${integer(limit)} ${unit}` : `${integer(used)} ${unit}（未设上限）`}</span>
          </div>
          {limit !== null
            ? <ShareBar ratio={ratio} tone={tone} />
            : <span className="muted">不限额</span>}
        </div>;
      })}
    </div>
    {collectedAt && <div className="cell-sub mono">采样时间：{dateTime(collectedAt)}</div>}
  </div>;
}

/* ---------- 字段 / 密码 ---------- */
export function Field({ label, help, error, required, htmlFor, children }: {
  label: string; help?: ReactNode; error?: string; required?: boolean; htmlFor?: string; children: ReactNode;
}) {
  return <div className="field">
    <label className="label" htmlFor={htmlFor}>{label}{required && <span className="req" aria-hidden="true">*</span>}</label>
    {children}
    {error ? <span className="error" role="alert">{error}</span> : help ? <span className="help">{help}</span> : null}
  </div>;
}

export function PasswordInput({ id, value, onChange, autoComplete, required, minLength, invalid, autoFocus, readOnly }: {
  id: string; value: string; onChange?: (value: string) => void; autoComplete?: string;
  required?: boolean; minLength?: number; invalid?: boolean; autoFocus?: boolean; readOnly?: boolean;
}) {
  const [reveal, setReveal] = useState(false);
  return <div className="pw">
    <input id={id} className={`input ${invalid ? 'is-invalid' : ''}`} type={reveal ? 'text' : 'password'}
      value={value} readOnly={readOnly} onChange={event => onChange?.(event.target.value)} autoComplete={autoComplete}
      required={required} minLength={minLength} aria-required={required} aria-invalid={invalid || undefined}
      autoFocus={autoFocus} />
    <button type="button" className="pw-toggle" aria-pressed={reveal}
      aria-label={reveal ? '隐藏密码' : '显示密码'} aria-controls={id}
      onClick={() => setReveal(current => !current)}>
      <Icon name={reveal ? 'eyeOff' : 'eye'} size={16} />
    </button>
  </div>;
}

/* ---------- 页头 ---------- */
export function PageHead({ icon, title, sub, meta, actions }: {
  icon: IconName; title: string; sub?: string; meta?: ReactNode; actions?: ReactNode;
}) {
  return <header className="page-head">
    <div className="page-head-main">
      {meta && <div className="page-meta">{meta}</div>}
      <div className="page-title-row">
        <span className="page-mark" aria-hidden="true"><Icon name={icon} size={21} /></span>
        <h1>{title}</h1>
      </div>
      {sub && <p className="page-sub">{sub}</p>}
    </div>
    {actions && <div className="page-actions">{actions}</div>}
  </header>;
}

/* ---------- 区域子导航 ---------- */
export function AreaNav({ area, page, badges, onNavigate }: {
  area: AreaDef; page: string; badges: Record<string, number>; onNavigate: (page: string) => void;
}) {
  return <nav className="area-nav" aria-label={`${area.label}子页面`}>
    {area.pages.map(id => {
      const count = badges[id] ?? 0;
      return <button key={id} type="button" className="area-link" aria-current={id === page ? 'page' : undefined}
        onClick={() => onNavigate(id)}>
        {pageLabel(id)}
        {count > 0 && <span className={`area-badge ${id === 'reviews' || id === 'approvals' ? 'is-alert' : ''}`} aria-label={`${count} 项待处理`}>{count > 99 ? '99+' : count}</span>}
      </button>;
    })}
  </nav>;
}

/* ---------- 统计条 ---------- */
export interface StatCell { label: string; value: ReactNode; note?: string; tone?: 'alert' | 'danger'; isText?: boolean; onClick?: () => void }

export function StatStrip({ cells, inCard }: { cells: StatCell[]; inCard?: boolean }) {
  return <div className={`stats ${inCard ? 'in-card' : ''} ${cells.length === 5 ? 'is-5' : cells.length === 3 ? 'is-3' : ''}`}>
    {cells.map(cell => <div key={cell.label} className={`stat ${cell.tone ? `is-${cell.tone}` : ''} ${cell.isText ? 'is-text' : ''} ${cell.onClick ? 'is-clickable' : ''}`}
      onClick={cell.onClick} role={cell.onClick ? 'button' : undefined} tabIndex={cell.onClick ? 0 : undefined}
      onKeyDown={cell.onClick ? e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); cell.onClick!(); } } : undefined}>
      <span className="stat-label"><i aria-hidden="true" />{cell.label}</span>
      <div className="stat-value">{cell.value}</div>
      {cell.note && <div className="stat-note">{cell.note}</div>}
    </div>)}
  </div>;
}

/* ---------- 空状态 ---------- */
export function EmptyState({ icon = 'inbox', title, children, actions }: {
  icon?: IconName; title: string; children?: ReactNode; actions?: ReactNode;
}) {
  return <div className="empty-state">
    <span className="empty-icon"><Icon name={icon} size={24} /></span>
    <h3>{title}</h3>
    {children && <p>{children}</p>}
    {actions && <div className="empty-actions">{actions}</div>}
  </div>;
}

/* ---------- 弹窗 ---------- */
export function Modal({ title, subtitle, icon, mark, tone = 'default', onClose, children, footer, wide, size }: {
  title: string; subtitle?: string; icon?: IconName; mark?: ReactNode; tone?: 'default' | 'danger';
  onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const resolvedSize = size ?? (wide ? 'lg' : 'md');

  useEscapeLayer(true, onClose);

  useLayoutEffect(() => {
    openModalCount += 1;
    previousFocus.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) document.body.style.overflow = overflow;
      if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !ref.current) return;
      const focusable = Array.from(ref.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'))
        .filter(node => node.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    const node = ref.current;
    node?.addEventListener('keydown', onKey);
    return () => node?.removeEventListener('keydown', onKey);
  }, []);

  return <div className="modal-scrim" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={`modal is-${resolvedSize} ${tone === 'danger' ? 'is-danger' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref}>
      <div className="modal-head">
        {mark ? mark : icon && <span className={`modal-mark ${tone === 'danger' ? 'is-danger' : ''}`} aria-hidden="true"><Icon name={icon} size={18} /></span>}
        <div className="modal-head-text">
          <h2 id={titleId}>{title}</h2>
          {subtitle && <p className="modal-sub">{subtitle}</p>}
        </div>
        <button type="button" className="icon-btn modal-close" ref={closeRef} onClick={onClose} aria-label="关闭"><Icon name="close" size={16} /></button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </div>
  </div>;
}
