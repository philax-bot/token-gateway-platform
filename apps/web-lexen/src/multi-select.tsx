import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './icons';
import { useEscapeLayer } from './ui';

export interface Option { value: string; label: string; help?: string; disabled?: boolean }

export function MultiSelect({ id, options, value, onChange, placeholder = '请选择', required, invalid, describedBy, disabled }: {
  id: string; options: Option[]; value: string[]; onChange: (value: string[]) => void;
  placeholder?: string; required?: boolean; invalid?: boolean; describedBy?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [flipUp, setFlipUp] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const selected = new Set(value);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter(option => `${option.label} ${option.help ?? ''}`.toLowerCase().includes(needle)) : options;
  }, [options, query]);
  const visible = value.slice(0, 2);

  const closeAndFocus = () => {
    setOpen(false);
    setQuery('');
    trigger.current?.focus();
  };

  useEscapeLayer(open, closeAndFocus);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) { setOpen(false); setQuery(''); }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    setFlipUp(spaceBelow < 310 && rect.top > spaceBelow);
  }, [open]);

  useEffect(() => { if (open && options.length > 5) search.current?.focus(); }, [open, options.length]);

  function toggle(optionValue: string) {
    onChange(selected.has(optionValue) ? value.filter(item => item !== optionValue) : [...value, optionValue]);
  }

  return <div className="multi" ref={wrap}>
    <div className="date-trigger-wrap">
      <button type="button" id={id} ref={trigger}
        className={`multi-trigger ${invalid ? 'is-invalid' : ''} ${value.length > 0 && !disabled ? 'has-clear' : ''}`}
        aria-haspopup="listbox" aria-expanded={open} aria-required={required} aria-invalid={invalid || undefined}
        aria-describedby={describedBy} disabled={disabled}
        onClick={() => !disabled && setOpen(current => !current)}>
        <span className="multi-value">
          {visible.map(item => <span key={item} className="multi-chip">{options.find(option => option.value === item)?.label ?? item}</span>)}
          {value.length === 0 && <span className="date-placeholder">{placeholder}</span>}
          {value.length > 2 && <span className="multi-more">+{value.length - 2}</span>}
        </span>
        <Icon name="chevronDown" size={15} />
      </button>
      {value.length > 0 && !disabled && <button type="button" className="multi-clear-btn" aria-label="清空已选项"
        onClick={event => { event.stopPropagation(); onChange([]); trigger.current?.focus(); }}>×</button>}
    </div>
    {open && <div className={`multi-panel ${flipUp ? 'is-up' : ''}`} role="listbox" aria-multiselectable="true" aria-labelledby={id}>
      {options.length > 5 && <input ref={search} className="multi-search" value={query} placeholder="搜索选项"
        aria-label="搜索选项" onChange={event => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(index + 1, filtered.length - 1)); }
          if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)); }
          if (event.key === 'Enter' && filtered[active] && !filtered[active].disabled) { event.preventDefault(); toggle(filtered[active].value); }
        }} />}
      <div className="multi-list">
        {filtered.map((option, index) => <button type="button" key={option.value} role="option"
          aria-selected={selected.has(option.value)} disabled={option.disabled}
          className={`multi-option ${selected.has(option.value) ? 'is-selected' : ''} ${index === active ? 'is-active' : ''}`}
          onMouseEnter={() => setActive(index)}
          onClick={() => toggle(option.value)}>
          <span className="multi-check" aria-hidden="true">{selected.has(option.value) ? '✓' : ''}</span>
          <span className="multi-label">{option.label}{option.help && <small>{option.help}</small>}</span>
        </button>)}
        {!filtered.length && <p className="multi-empty">{query ? '没有匹配的选项' : '暂无可选项'}</p>}
      </div>
      <div className="multi-foot">
        <span>已选 {value.length} 项</span>
        <span className="grow" />
        <button type="button" className="link-btn" disabled={!filtered.length}
          onClick={() => onChange([...new Set([...value, ...filtered.filter(option => !option.disabled).map(option => option.value)])])}>
          {query ? '全选结果' : '全选'}
        </button>
        <button type="button" className="link-btn" disabled={!value.length} onClick={() => onChange([])}>清空</button>
      </div>
    </div>}
  </div>;
}
