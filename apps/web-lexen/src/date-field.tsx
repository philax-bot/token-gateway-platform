import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFloatingPanel } from './floating';
import { Icon } from './icons';
import { Select } from './select';
import { useEscapeLayer } from './ui';

const WEEK = ['一', '二', '三', '四', '五', '六', '日'];
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));
const HOUR_OPTIONS = HOURS.map(item => ({ value: item, label: item }));
const MINUTE_OPTIONS = MINUTES.map(item => ({ value: item, label: item }));
const pad = (value: number) => String(value).padStart(2, '0');
const keyOf = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

function parseDatePart(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseTimePart(value: string): { hour: string; minute: string } {
  const match = /[T ](\d{2}):(\d{2})/.exec(value);
  return match ? { hour: match[1], minute: match[2] } : { hour: '09', minute: '00' };
}

function grid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  const offset = (first.getDay() + 6) % 7;
  const start = new Date(year, month, 1 - offset);
  return Array.from({ length: 42 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index));
}

export function DateField({ id, value, onChange, mode = 'date', placeholder, required, invalid, disabled, describedBy, compact }: {
  id: string; value: string; onChange: (value: string) => void;
  mode?: 'date' | 'datetime';
  placeholder?: string; required?: boolean; invalid?: boolean; disabled?: boolean; describedBy?: string; compact?: boolean;
}) {
  const isDateTime = mode === 'datetime';
  const defaultPlaceholder = placeholder ?? (isDateTime ? '选择日期与时间' : '选择日期');
  const [open, setOpen] = useState(false);
  const today = keyOf(new Date());
  const datePart = value ? value.slice(0, 10) : '';
  const [cursor, setCursor] = useState(() => datePart || today);
  const [draftDate, setDraftDate] = useState(() => datePart);
  const [hour, setHour] = useState(() => parseTimePart(value).hour);
  const [minute, setMinute] = useState(() => parseTimePart(value).minute);
  const [month, setMonth] = useState(() => {
    const seed = parseDatePart(value) ?? new Date();
    return { year: seed.getFullYear(), month: seed.getMonth() };
  });

  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const dismiss = useCallback(() => setOpen(false), []);

  const floating = useFloatingPanel(open, trigger, panel, {
    preferredHeight: isDateTime ? 380 : 330,
    fixedWidth: 288,
    onDismiss: dismiss,
  });

  const closeAndFocus = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEscapeLayer(open, closeAndFocus);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (wrap.current?.contains(target) || panel.current?.contains(target)) return;
      if (target instanceof Element && target.closest('[data-floating-panel="select"]')) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  function openPanel() {
    if (disabled) return;
    const seed = parseDatePart(value) ?? new Date();
    setCursor(datePart || today);
    setDraftDate(datePart || today);
    const parsedTime = parseTimePart(value);
    setHour(parsedTime.hour);
    setMinute(parsedTime.minute);
    setMonth({ year: seed.getFullYear(), month: seed.getMonth() });
    setOpen(true);
  }

  const cells = useMemo(() => grid(month.year, month.month), [month]);

  function choose(nextDate: string) {
    if (isDateTime) {
      setDraftDate(nextDate);
      setCursor(nextDate);
      return;
    }
    onChange(nextDate);
    closeAndFocus();
  }

  function confirmDateTime() {
    const target = draftDate || today;
    onChange(`${target} ${hour}:${minute}`);
    closeAndFocus();
  }

  const move = (event: React.KeyboardEvent) => {
    if ((event.target as HTMLElement).closest('.date-time')) return;
    const shifts: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key in shifts) {
      event.preventDefault();
      const base = parseDatePart(cursor) ?? new Date();
      const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + shifts[event.key]);
      setCursor(keyOf(next));
      setMonth({ year: next.getFullYear(), month: next.getMonth() });
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      setMonth(current => {
        const next = new Date(current.year, current.month + (event.key === 'PageUp' ? -1 : 1), 1);
        return { year: next.getFullYear(), month: next.getMonth() };
      });
    } else if (event.key === 'Enter' || event.key === ' ') {
      if ((event.target as HTMLElement).classList.contains('date-cell')) {
        event.preventDefault();
        choose(cursor);
      }
    }
  };

  const displayValue = value ? (isDateTime ? value.replace('T', ' ').slice(0, 16) : value.slice(0, 10)) : '';
  const selectedKey = isDateTime ? draftDate : datePart;

  return <div className="date-field" ref={wrap}>
    <div className="date-trigger-wrap">
      <button type="button" id={id} ref={trigger}
        className={`date-trigger ${open ? 'is-open' : ''} ${compact ? 'is-compact' : ''} ${invalid ? 'is-invalid' : ''} ${value && !disabled ? 'has-clear' : ''}`}
        aria-haspopup="dialog" aria-expanded={open} aria-required={required} aria-invalid={invalid || undefined}
        aria-describedby={describedBy} disabled={disabled}
        onClick={() => open ? setOpen(false) : openPanel()}
        onKeyDown={event => {
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            openPanel();
          }
        }}>
        <span className={displayValue ? 'date-value' : 'date-placeholder'}>{displayValue || defaultPlaceholder}</span>
        <Icon name="calendar" size={15} />
      </button>
      {value && !disabled && <button type="button" className="date-clear-btn" aria-label="清除日期"
        onClick={event => { event.stopPropagation(); onChange(''); trigger.current?.focus(); }}>×</button>}
    </div>
    {open && createPortal(<div className={`date-panel is-portaled ${floating.flipUp ? 'is-up' : ''}`}
      data-floating-panel="date" style={floating.style}
      role="dialog" aria-label={`${month.year} 年 ${month.month + 1} 月`} ref={panel} onKeyDown={move}>
      <div className="date-head">
        <button type="button" className="icon-btn" aria-label="上个月" onClick={() => setMonth(current => {
          const next = new Date(current.year, current.month - 1, 1);
          return { year: next.getFullYear(), month: next.getMonth() };
        })}><span aria-hidden="true">‹</span></button>
        <b>{month.year} 年 {month.month + 1} 月</b>
        <button type="button" className="icon-btn" aria-label="下个月" onClick={() => setMonth(current => {
          const next = new Date(current.year, current.month + 1, 1);
          return { year: next.getFullYear(), month: next.getMonth() };
        })}><span aria-hidden="true">›</span></button>
      </div>
      <div className="date-grid" role="grid">
        <div className="date-week" role="row">{WEEK.map(day => <span key={day} role="columnheader">{day}</span>)}</div>
        {Array.from({ length: 6 }, (_, week) => <div className="date-row" role="row" key={week}>
          {cells.slice(week * 7, week * 7 + 7).map(date => {
            const key = keyOf(date), outside = date.getMonth() !== month.month;
            return <button type="button" key={key} role="gridcell" aria-selected={key === selectedKey}
              className={`date-cell ${outside ? 'is-outside' : ''} ${key === today ? 'is-today' : ''} ${key === selectedKey ? 'is-selected' : ''} ${key === cursor ? 'is-cursor' : ''}`}
              tabIndex={key === cursor ? 0 : -1} onClick={() => choose(key)}>{date.getDate()}</button>;
          })}
        </div>)}
      </div>
      {isDateTime && <div className="date-time">
        <span>时间</span>
        <Select ariaLabel="小时" value={hour} options={HOUR_OPTIONS} onChange={setHour} mini searchable={false} menuMinWidth={72} />
        <span>:</span>
        <Select ariaLabel="分钟" value={minute} options={MINUTE_OPTIONS} onChange={setMinute} mini searchable={false} menuMinWidth={72} />
        <small>24 小时</small>
      </div>}
      <div className="date-foot">
        <button type="button" className="link-btn" onClick={() => { onChange(''); closeAndFocus(); }}>清除</button>
        <div className="date-foot-right">
          <button type="button" className="link-btn" onClick={() => {
            if (isDateTime) {
              setDraftDate(today);
              setCursor(today);
              const now = new Date();
              setMonth({ year: now.getFullYear(), month: now.getMonth() });
            } else {
              choose(today);
            }
          }}>今天</button>
          {isDateTime && <button type="button" className="btn btn-sm btn-primary" onClick={confirmDateTime}>确定</button>}
        </div>
      </div>
    </div>, document.body)}
  </div>;
}
