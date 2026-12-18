import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFloatingPanel } from './floating';
import { Icon } from './icons';
import { useEscapeLayer } from './ui';

export interface SelectOption {
  value: string;
  label: string;
  help?: string;
  disabled?: boolean;
  group?: string;
}

export interface SelectProps {
  id?: string;
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
  ariaLabel?: string;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
  disabled?: boolean;
  clearable?: boolean;
  searchable?: boolean;
  compact?: boolean;
  mini?: boolean;
  className?: string;
  menuMinWidth?: number;
}

export function Select({
  id,
  options,
  value,
  onChange,
  placeholder = '请选择',
  emptyText = '暂无可选项',
  ariaLabel,
  required,
  invalid,
  describedBy,
  disabled,
  clearable,
  searchable,
  compact,
  mini,
  className,
  menuMinWidth,
}: SelectProps) {
  const fallbackId = useId();
  const controlId = id ?? fallbackId;
  const listId = `${controlId}-listbox`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const suppressClickRef = useRef(false);

  const showSearch = searchable ?? options.length > 7;
  const selectedOption = useMemo(() => options.find(opt => opt.value === value), [options, value]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter(opt => `${opt.label} ${opt.help ?? ''} ${opt.group ?? ''}`.toLowerCase().includes(needle));
  }, [options, query]);

  const close = useCallback((refocus = false) => {
    setOpen(false);
    setQuery('');
    setActive(-1);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const dismiss = useCallback(() => close(false), [close]);

  const floating = useFloatingPanel(open, triggerRef, panelRef, {
    preferredHeight: showSearch ? 316 : 268,
    minWidth: menuMinWidth ?? 0,
    onDismiss: dismiss,
  });

  useEscapeLayer(open, () => close(true));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (wrapRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const currentIndex = filtered.findIndex(opt => opt.value === value && !opt.disabled);
    const firstEnabled = filtered.findIndex(opt => !opt.disabled);
    setActive(currentIndex >= 0 ? currentIndex : firstEnabled);
    if (showSearch) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open, showSearch]);

  useEffect(() => {
    if (!open || active < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-opt-index="${active}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  function findNextEnabled(start: number, delta: 1 | -1): number {
    if (!filtered.length) return -1;
    let index = start;
    for (let step = 0; step < filtered.length; step++) {
      index = (index + delta + filtered.length) % filtered.length;
      if (!filtered[index].disabled) return index;
    }
    return -1;
  }

  function pick(option: SelectOption) {
    if (option.disabled) return;
    onChange(option.value);
    close(true);
  }

  function onKeyNavigation(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive(current => findNextEnabled(current < 0 ? -1 : current, 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      setActive(current => findNextEnabled(current < 0 ? 0 : current, -1));
    } else if (event.key === 'Home' && open) {
      event.preventDefault();
      setActive(filtered.findIndex(opt => !opt.disabled));
    } else if (event.key === 'End' && open) {
      event.preventDefault();
      for (let i = filtered.length - 1; i >= 0; i--) {
        if (!filtered[i].disabled) { setActive(i); break; }
      }
    } else if (event.key === 'Enter' && open) {
      if (active >= 0 && filtered[active] && !filtered[active].disabled) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickRef.current = true;
        setTimeout(() => { suppressClickRef.current = false; }, 0);
        pick(filtered[active]);
      }
    } else if (event.key === ' ' && !showSearch && open) {
      if (active >= 0 && filtered[active] && !filtered[active].disabled) {
        event.preventDefault();
        event.stopPropagation();
        suppressClickRef.current = true;
        setTimeout(() => { suppressClickRef.current = false; }, 0);
        pick(filtered[active]);
      }
    } else if (event.key === 'Tab' && open) {
      close(false);
    }
  }

  const canClear = Boolean(clearable && value !== '' && !disabled);
  const displayText = selectedOption?.label ?? (value ? value : '');
  const listMaxHeight = Math.max(100, floating.maxHeight - (showSearch ? 44 : 12));

  const panel = open ? createPortal(
    <div
      ref={panelRef}
      id={listId}
      role="listbox"
      data-floating-panel="select"
      aria-label={ariaLabel || placeholder}
      className={`select-panel ${floating.flipUp ? 'is-up' : ''}`}
      style={floating.style}
      onKeyDown={showSearch ? undefined : onKeyNavigation}
    >
      {showSearch && (
        <div className="select-search-wrap">
          <Icon name="search" size={14} />
          <input
            ref={searchRef}
            className="select-search"
            value={query}
            placeholder="搜索选项"
            aria-label="搜索选项"
            onChange={event => {
              const nextQuery = event.target.value;
              setQuery(nextQuery);
              const needle = nextQuery.trim().toLowerCase();
              const nextFiltered = needle
                ? options.filter(opt => `${opt.label} ${opt.help ?? ''} ${opt.group ?? ''}`.toLowerCase().includes(needle))
                : options;
              setActive(nextFiltered.findIndex(opt => !opt.disabled));
            }}
            onKeyDown={onKeyNavigation}
          />
        </div>
      )}
      <div className="select-list" ref={listRef} style={{ maxHeight: listMaxHeight }}>
        {filtered.map((option, index) => {
          const isSelected = option.value === value;
          const isActive = index === active;
          const showGroup = option.group && (index === 0 || filtered[index - 1]?.group !== option.group);
          return <Fragment key={`${option.value}-${index}`}>
            {showGroup && <div className="select-group-label">{option.group}</div>}
            <button
              type="button"
              role="option"
              id={`${controlId}-opt-${index}`}
              data-opt-index={index}
              aria-selected={isSelected}
              disabled={option.disabled}
              className={`select-option ${isSelected ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}`}
              onMouseEnter={() => { if (!option.disabled) setActive(index); }}
              onClick={event => { event.stopPropagation(); pick(option); }}
            >
              <span className="select-option-text">
                <span className="select-option-label">{option.label}</span>
                {option.help && <small className="select-option-help">{option.help}</small>}
              </span>
              {isSelected && <Icon name="check" size={14} className="select-option-check" />}
            </button>
          </Fragment>;
        })}
        {!filtered.length && <p className="select-empty">{query ? '没有匹配的选项' : emptyText}</p>}
      </div>
    </div>,
    document.body,
  ) : null;

  return <div ref={wrapRef} className={`select-wrap ${className ?? ''}`}>
    <button
      type="button"
      id={controlId}
      ref={triggerRef}
      className={[
        'select-trigger',
        open ? 'is-open' : '',
        invalid ? 'is-invalid' : '',
        compact ? 'is-compact' : '',
        mini ? 'is-mini' : '',
        canClear ? 'has-clear' : '',
      ].filter(Boolean).join(' ')}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open && active >= 0 ? `${controlId}-opt-${active}` : undefined}
      aria-label={ariaLabel}
      aria-required={required}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => {
        if (suppressClickRef.current) { suppressClickRef.current = false; return; }
        if (open) close(true); else setOpen(true);
      }}
      onKeyDown={onKeyNavigation}
    >
      <span className={displayText ? 'select-value' : 'select-placeholder'}>
        {displayText || placeholder}
      </span>
      <Icon name="chevronDown" size={15} className="select-chevron" />
    </button>
    {canClear && (
      <button
        type="button"
        className="select-clear-btn"
        aria-label="清空选项"
        onClick={event => {
          event.stopPropagation();
          onChange('');
          triggerRef.current?.focus();
        }}
      >
        ×
      </button>
    )}
    {panel}
  </div>;
}
