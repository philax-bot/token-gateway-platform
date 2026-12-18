import type { ReactNode } from 'react';
import { formatShare } from './ui';

const SERIES_COLORS = ['var(--blue)', 'var(--navy)', 'var(--teal)', 'var(--warn)'];

export function ChartEmpty({ title, hint }: { title: string; hint: string }) {
  return <div className="chart-empty">
    <b>{title}</b>
    <p className="secondary">{hint}</p>
  </div>;
}

export interface DonutSegment { label: string; value: string; ratio: number }

export function DonutChart({ label, centerValue, centerCaption, segments, action }: {
  label: string; centerValue: string; centerCaption: string; segments: DonutSegment[]; action?: ReactNode;
}) {
  if (!segments.length) return <ChartEmpty title="暂无分布数据" hint="放宽时间范围或清除筛选后查看。" />;
  const radius = 56;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return <div className="donut-wrap">
    <div className="donut-svg-box">
      <svg viewBox="0 0 160 160" role="img" aria-label={`${label}：${segments.map(s => `${s.label} ${s.value}`).join('，')}`}>
        <title>{label}</title>
        <circle cx="80" cy="80" r={radius} fill="none" stroke="var(--line)" strokeWidth="18" />
        {segments.map((seg, i) => {
          const len = Math.max(0, Math.min(1, seg.ratio)) * circumference;
          const dashOffset = -offset;
          offset += len;
          return <circle key={seg.label} cx="80" cy="80" r={radius} fill="none"
            stroke={SERIES_COLORS[i % SERIES_COLORS.length]} strokeWidth="18"
            strokeDasharray={`${len} ${circumference - len}`} strokeDashoffset={dashOffset}
            transform="rotate(-90 80 80)" />;
        })}
      </svg>
      <div className="donut-center">
        <strong className="mono">{centerValue}</strong>
        <span>{centerCaption}</span>
      </div>
    </div>
    <div className="donut-legend">
      {segments.map((seg, i) => <div key={seg.label} className="donut-legend-row">
        <i className="legend-dot" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} aria-hidden="true" />
        <span className="donut-legend-name">{seg.label}</span>
        <span className="mono donut-legend-val">{seg.value}</span>
        <span className="mono muted">{formatShare(seg.ratio)}</span>
      </div>)}
      {action && <div className="donut-action">{action}</div>}
    </div>
  </div>;
}

export function GaugeChart({ label, ratio, valueText, caption, boxes }: {
  label: string; ratio: number; valueText: string; caption: string; boxes: { label: string; value: string }[];
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const radius = 56;
  const halfCirc = Math.PI * radius;
  return <div className="gauge-wrap">
    <svg viewBox="0 0 160 100" className="gauge-svg" role="img" aria-label={`${label}：${valueText}，${caption}`}>
      <title>{label}</title>
      <path d="M 24 84 A 56 56 0 0 1 136 84" fill="none" stroke="var(--line)" strokeWidth="14" strokeLinecap="round" />
      <path d="M 24 84 A 56 56 0 0 1 136 84" fill="none" stroke="var(--blue)" strokeWidth="14" strokeLinecap="round"
        strokeDasharray={`${clamped * halfCirc} ${halfCirc}`} />
      <text x="80" y="72" textAnchor="middle" className="gauge-num">{valueText}</text>
      <text x="80" y="92" textAnchor="middle" className="gauge-cap">{caption}</text>
    </svg>
    <div className="gauge-boxes">
      {boxes.map(box => <div key={box.label} className="gauge-box">
        <span className="muted">{box.label}</span>
        <b className="mono">{box.value}</b>
      </div>)}
    </div>
  </div>;
}

export interface TrendPoint { day: string; amount: number; calls: number }

export function TrendChart({ label, points, formatAmount, formatCalls }: {
  label: string; points: TrendPoint[]; formatAmount: (v: number) => string; formatCalls: (v: number) => string;
}) {
  if (!points.length) return <ChartEmpty title="该时间范围暂无趋势数据" hint="放宽时间范围或清除筛选后查看每日走势。" />;
  const W = 680, H = 200, padL = 56, padR = 50, padT = 18, padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxAmt = Math.max(...points.map(p => p.amount), 0.0001);
  const maxCalls = Math.max(...points.map(p => p.calls), 1);
  const barW = Math.max(4, Math.min(24, plotW / Math.max(points.length, 1) * 0.56));
  const xAt = (i: number) => points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  const yAmt = (v: number) => padT + plotH - (v / maxAmt) * plotH;
  const yCalls = (v: number) => padT + plotH - (v / maxCalls) * plotH;
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xAt(i).toFixed(1)} ${yCalls(p.calls).toFixed(1)}`).join(' ');
  const step = Math.max(1, Math.ceil(points.length / 7));

  return <div className="trend-wrap">
    <div className="trend-legend">
      <span><i className="legend-dot" style={{ background: 'var(--blue)' }} />已确认费用（左轴）</span>
      <span><i className="legend-dot" style={{ background: 'var(--teal)' }} />已结束请求数（右轴）</span>
    </div>
    <svg viewBox={`0 0 ${W} ${H}`} className="trend-svg" role="img"
      aria-label={`${label}：共 ${points.length} 天，峰值费用 ${formatAmount(maxAmt)}，峰值请求 ${formatCalls(maxCalls)}`}>
      <title>{label}</title>
      {[0, 0.5, 1].map(t => {
        const y = padT + plotH * (1 - t);
        return <g key={t}>
          <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="var(--line)" strokeDasharray={t === 0 ? undefined : '3 3'} />
          <text x={padL - 6} y={y + 4} textAnchor="end" className="trend-axis">{formatAmount(maxAmt * t)}</text>
          <text x={W - padR + 6} y={y + 4} textAnchor="start" className="trend-axis">{formatCalls(Math.round(maxCalls * t))}</text>
        </g>;
      })}
      {points.map((p, i) => {
        const x = xAt(i) - barW / 2;
        const y = yAmt(p.amount);
        const h = Math.max(p.amount > 0 ? 2 : 0, padT + plotH - y);
        return <g key={p.day}>
          <rect x={x} y={y} width={barW} height={h} rx="3" fill="var(--blue)" fillOpacity="0.72">
            <title>{`${p.day}：费用 ${formatAmount(p.amount)} · 请求 ${formatCalls(p.calls)}`}</title>
          </rect>
          {(i % step === 0 || i === points.length - 1) && (
            <text x={xAt(i)} y={H - 8} textAnchor="middle" className="trend-axis">{p.day.slice(5)}</text>
          )}
        </g>;
      })}
      {points.length > 1 && <path d={linePath} fill="none" stroke="var(--teal)" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />}
      {points.map((p, i) => <circle key={`pt-${p.day}`} cx={xAt(i)} cy={yCalls(p.calls)} r="3" fill="var(--teal)" stroke="var(--surface)" strokeWidth="1.2">
        <title>{`${p.day}：请求 ${formatCalls(p.calls)}`}</title>
      </circle>)}
    </svg>
  </div>;
}
