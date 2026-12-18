import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFloatingPanel } from './floating';
import { Icon } from './icons';
import { useEscapeLayer } from './ui';

export interface Option { value: string; label: string; help?: string; disabled?: boolean; group?: string }

type MultiProps = {
  id: string; options: Option[]; value: string[]; onChange: (value: string[]) => void;
  placeholder?: string; emptyText?: string; required?: boolean; invalid?: boolean; describedBy?: string; disabled?: boolean;
  grouped?: boolean;
};

export function MultiSelect(props: MultiProps) {
  return props.grouped ? <GroupedChoices {...props} /> : <DropdownChoices {...props} />;
}

function GroupedChoices({ id, options, value, onChange, disabled, emptyText }: MultiProps) {
  const selected = new Set(value);
  const groups = new Map<string, Option[]>();
  for (const option of options) {
    const name = option.group || '其他';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(option);
  }
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  if (!options.length) return <p className="multi-empty">{emptyText}</p>;
  return <div className="multi-groups" id={id}>
    {[...groups].map(([name, rows], index) => {
      const groupId = id + '-' + index;
      const closed = collapsed.has(name);
      const members = new Set(rows.filter(r => !r.disabled).map(r => r.value));
      const count = rows.filter(r => selected.has(r.value)).length;
      const all = [...members].every(v => selected.has(v));
      return <section className="multi-section" key={name}>
        <div className="multi-section-head">
          <button type="button" aria-expanded={!closed} aria-controls={groupId} onClick={() => {
            const next = new Set(collapsed);
            if (closed) next.delete(name); else next.add(name);
            setCollapsed(next);
          }}>
            <Icon name="chevronDown" size={15} />{name}<small>已选 {count} / {rows.length}</small>
          </button>
          <button type="button" className="link-btn" disabled={disabled || !members.size}
            onClick={() => onChange(all ? value.filter(v => !members.has(v)) : [...new Set([...value, ...members])])}>
            {all ? '取消全选' : '全选本组'}
          </button>
        </div>
        <div id={groupId} hidden={closed}>
          {rows.map(row => {
            const isSelected = selected.has(row.value);
            return <label key={row.value} className={`multi-group-row ${isSelected ? 'is-selected' : ''} ${disabled || row.disabled ? 'is-disabled' : ''}`}>
              <input type="checkbox" checked={isSelected} disabled={disabled || row.disabled}
                onChange={event => onChange(event.target.checked ? [...value, row.value] : value.filter(v => v !== row.value))} />
              <span className="multi-label">
                <b>{row.label}</b>
                {row.help && <small className="mono">{row.help}</small>}
              </span>
            </label>;
          })}
        </div>
      </section>;
    })}
  </div>;
}

function DropdownChoices({ id, options, value, onChange, placeholder = '请选择', emptyText = '暂无可选项', required, invalid, describedBy, disabled }: MultiProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const selected = new Set(value);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? options.filter(option => `${option.label} ${option.help ?? ''}`.toLowerCase().includes(needle)) : options;
  }, [options, query]);
  const visible = value.slice(0, 2);

  const dismiss = useCallback(() => {
    setOpen(false);
    setQuery('');
    setActive(0);
  }, []);

  const floating = useFloatingPanel(open, trigger, panel, {
    preferredHeight: options.length > 5 ? 320 : 284,
    minWidth: 240,
    onDismiss: dismiss,
  });

  const closeAndFocus = () => {
    setOpen(false);
    setQuery('');
    setActive(0);
    trigger.current?.focus();
  };

  useEscapeLayer(open, closeAndFocus);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (wrap.current?.contains(target) || panel.current?.contains(target)) return;
      setOpen(false); setQuery(''); setActive(0);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  useEffect(() => { if (open && options.length > 5) requestAnimationFrame(() => search.current?.focus()); }, [open, options.length]);

  function toggle(optionValue: string) {
    onChange(selected.has(optionValue) ? value.filter(item => item !== optionValue) : [...value, optionValue]);
  }

  const listMaxHeight = Math.max(100, floating.maxHeight - (options.length > 5 ? 84 : 48));

  return <div className="multi" ref={wrap}>
    <div className="date-trigger-wrap">
      <button type="button" id={id} ref={trigger}
        className={`multi-trigger ${open ? 'is-open' : ''} ${invalid ? 'is-invalid' : ''} ${value.length > 0 && !disabled ? 'has-clear' : ''}`}
        aria-haspopup="listbox" aria-expanded={open} aria-required={required} aria-invalid={invalid || undefined}
        aria-describedby={describedBy} disabled={disabled}
        onClick={() => open ? closeAndFocus() : setOpen(true)}>
        <span className="multi-value">
          {visible.map(item => <span key={item} className="multi-chip">{options.find(option => option.value === item)?.label ?? item}</span>)}
          {value.length === 0 && <span className="date-placeholder">{placeholder}</span>}
          {value.length > visible.length && <span className="multi-more">+{value.length - visible.length}</span>}
        </span>
        <Icon name="chevronDown" size={15} className="select-chevron" />
      </button>
      {value.length > 0 && !disabled && <button type="button" className="multi-clear-btn" aria-label="清空已选项"
        onClick={event => { event.stopPropagation(); onChange([]); trigger.current?.focus(); }}>×</button>}
    </div>
    {open && createPortal(<div ref={panel} className={`multi-panel is-portaled ${floating.flipUp ? 'is-up' : ''}`}
      data-floating-panel="multi" role="listbox" aria-multiselectable="true" aria-labelledby={id} style={floating.style}>
      {options.length > 5 && <div className="select-search-wrap">
        <Icon name="search" size={14} />
        <input ref={search} className="select-search" value={query} placeholder="搜索选项"
          aria-label="搜索选项" onChange={event => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); setActive(index => Math.min(index + 1, filtered.length - 1)); }
            if (event.key === 'ArrowUp') { event.preventDefault(); setActive(index => Math.max(index - 1, 0)); }
            if (event.key === 'Enter' && filtered[active] && !filtered[active].disabled) { event.preventDefault(); toggle(filtered[active].value); }
          }} />
      </div>}
      <div className="multi-list" style={{ maxHeight: listMaxHeight }}>
        {filtered.map((option, index) => <button type="button" key={option.value} role="option"
          aria-selected={selected.has(option.value)} disabled={option.disabled}
          className={`multi-option ${selected.has(option.value) ? 'is-selected' : ''} ${index === active ? 'is-active' : ''}`}
          onMouseEnter={() => setActive(index)}
          onClick={() => toggle(option.value)}>
          <span className="multi-check" aria-hidden="true">{selected.has(option.value) ? '✓' : ''}</span>
          <span className="multi-label">{option.label}{option.help && <small>{option.help}</small>}</span>
        </button>)}
        {!filtered.length && <p className="multi-empty">{query ? '没有匹配的选项' : emptyText}</p>}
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
    </div>, document.body)}
  </div>;
}
