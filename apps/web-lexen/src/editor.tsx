import { Fragment, useId, useState, type ReactNode } from 'react';
import { DateField } from './date-field';
import { type IconName } from './icons';
import { MultiSelect, type Option } from './multi-select';
import { PersonField } from './person-picker';
import { Select } from './select';
import { PasswordInput, Modal } from './ui';
import type { PersonQuery } from './api';

export type FieldSpec = {
  key: string;
  label: string;
  section?: string;
  sectionNote?: ReactNode;
  type?: 'text' | 'number' | 'textarea' | 'select' | 'date' | 'datetime' | 'multiple' | 'person' | 'password' | 'choice' | 'import' | 'checkbox';
  required?: boolean;
  disabled?: boolean;
  options?: Option[];
  emptyText?: string;
  help?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: string;
  accept?: string;
  full?: boolean;
  personScope?: PersonQuery['scope'];
  projectId?: string;
  multiplePeople?: boolean;
  excludeIds?: string[];
  action?: { label: string; onClick: (values: FormValues) => void };
  show?: (values: FormValues) => boolean;
  onChange?: (value: string | string[], values: FormValues, previous: FormValues) => Partial<FormValues> | void;
};
export type FormValues = Record<string, string | string[]>;

export function EditorDialog({ title, subtitle, icon, mark, top, bottom, fields, initial, submitLabel = '保存', submitTone = 'primary', note, onSubmit, onClose, wide, size }: {
  title: string | ((values: FormValues) => string); subtitle?: string; icon?: IconName;
  mark?: ReactNode | ((values: FormValues) => ReactNode);
  top?: ReactNode | ((values: FormValues) => ReactNode);
  bottom?: (values: FormValues, patch: (updates: Partial<FormValues>) => void) => ReactNode;
  fields: FieldSpec[] | ((values: FormValues, patch: (updates: Partial<FormValues>) => void) => FieldSpec[]);
  initial: FormValues;
  submitLabel?: string | ((values: FormValues) => string);
  submitTone?: 'primary' | 'danger' | ((values: FormValues) => 'primary' | 'danger');
  note?: ReactNode;
  onSubmit: (values: FormValues) => Promise<unknown> | unknown; onClose: () => void; wide?: boolean; size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  const formId = useId();
  const [values, setValues] = useState<FormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = (key: string) => values[key] ?? '';
  const patchValues = (updates: Partial<FormValues>) => {
    setValues(previous => {
      const next: FormValues = { ...previous };
      for (const [k, v] of Object.entries(updates)) {
        if (v !== undefined) next[k] = v;
      }
      return next;
    });
  };
  const allFields = typeof fields === 'function' ? fields(values, patchValues) : fields;
  const visible = allFields.filter(field => !field.show || field.show(values));

  const setValue = (field: FieldSpec, value: string | string[]) => {
    setValues(previous => {
      const next: FormValues = { ...previous, [field.key]: value };
      const patch = field.onChange?.(value, next, previous);
      if (patch) {
        for (const [k, v] of Object.entries(patch)) {
          if (v !== undefined) next[k] = v;
        }
      }
      return next;
    });
    setErrors(previous => ({ ...previous, [field.key]: '' }));
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    for (const field of visible) {
      const value = values[field.key];
      if (field.required && (value === undefined || value === '' || (Array.isArray(value) && value.length === 0))) {
        nextErrors[field.key] = `请填写${field.label}`;
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    setBusy(true); setError('');
    try {
      await onSubmit(values);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  const resolvedTitle = typeof title === 'function' ? title(values) : title;
  const resolvedMark = typeof mark === 'function' ? mark(values) : mark;
  const resolvedTop = typeof top === 'function' ? top(values) : top;
  const resolvedSubmitLabel = typeof submitLabel === 'function' ? submitLabel(values) : submitLabel;
  const resolvedTone = typeof submitTone === 'function' ? submitTone(values) : submitTone;

  return <Modal title={resolvedTitle} subtitle={subtitle} icon={icon ?? (resolvedTone === 'danger' ? 'shield' : 'sliders')} mark={resolvedMark}
    tone={resolvedTone === 'danger' ? 'danger' : 'default'} onClose={onClose} wide={wide} size={size} footer={
    <>
      <span className="foot-note">{note ?? '保存前会先预览权限与影响范围。'}</span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" form={formId} className={`btn ${resolvedTone === 'danger' ? 'btn-danger' : 'btn-primary'}`} disabled={busy}>
          {busy ? '正在处理…' : resolvedSubmitLabel}
        </button>
      </div>
    </>
  }>
    {resolvedTop}
    <form id={formId} className="editor-grid" onSubmit={event => void submit(event)}>
      {!visible.length && <p className="secondary is-full">没有可填写的字段。</p>}
      {visible.map((field, index) => {
        const value = current(field.key);
        const fieldError = errors[field.key];
        const fieldId = `${formId}-${field.key}`;
        const describedBy = fieldError ? `${fieldId}-error` : field.help ? `${fieldId}-help` : undefined;
        const full = field.full ?? (['textarea', 'date', 'datetime', 'multiple', 'person', 'choice', 'import', 'checkbox'].includes(field.type ?? 'text'));
        const showSection = field.section && (index === 0 || visible[index - 1]?.section !== field.section);
        return <Fragment key={field.key}>
          {showSection && <div className="editor-section">{field.section}</div>}
          {showSection && field.sectionNote && <div className="editor-section-note is-full">{field.sectionNote}</div>}
          <div className={`field ${full ? 'is-full' : ''}`}>
          <div className="field-label-row">
            <label className="label" htmlFor={fieldId}>{field.label}{field.required && <span className="req" aria-hidden="true">*</span>}</label>
            {field.action && <button type="button" className="link-btn" onClick={() => field.action!.onClick(values)}>{field.action.label}</button>}
          </div>
          {field.type === 'textarea' && <textarea id={fieldId} className={`textarea ${fieldError ? 'is-invalid' : ''}`} value={String(value)}
            placeholder={field.placeholder} disabled={field.disabled} aria-invalid={fieldError ? true : undefined} aria-describedby={describedBy}
            onChange={event => setValue(field, event.target.value)} />}
          {field.type === 'import' && <div className="stack">
            <input type="file" accept={field.accept ?? '.csv,.tsv,.txt,text/csv,text/plain'} disabled={field.disabled}
              onChange={event => {
                const file = event.target.files?.[0];
                if (!file) return;
                void file.text().then(text => setValue(field, text));
              }} />
            <textarea id={fieldId} className={`textarea mono ${fieldError ? 'is-invalid' : ''}`} rows={6} value={String(value)}
              placeholder={field.placeholder ?? '粘贴 CSV / TSV 内容，或通过上方按钮选择文件'} disabled={field.disabled}
              aria-invalid={fieldError ? true : undefined} aria-describedby={describedBy}
              onChange={event => setValue(field, event.target.value)} />
          </div>}
          {field.type === 'checkbox' && <label className="check-inline">
            <input id={fieldId} type="checkbox" checked={value === 'true'} disabled={field.disabled}
              onChange={event => setValue(field, event.target.checked ? 'true' : 'false')} />
            <span>{field.placeholder ?? field.label}</span>
          </label>}
          {field.type === 'select' && <Select id={fieldId} options={field.options ?? []}
            value={String(value)} placeholder={field.placeholder ?? '请选择'} emptyText={field.emptyText}
            required={field.required} clearable={!field.required && !(field.options ?? []).some(o => o.value === '')}
            invalid={!!fieldError} disabled={field.disabled} describedBy={describedBy}
            onChange={next => setValue(field, next)} />}
          {field.type === 'multiple' && <MultiSelect id={fieldId} options={field.options ?? []}
            value={Array.isArray(value) ? value : []} onChange={next => setValue(field, next)}
            emptyText={field.emptyText}
            required={field.required} invalid={!!fieldError} disabled={field.disabled} describedBy={describedBy} />}
          {field.type === 'person' && <PersonField id={fieldId} scope={field.personScope ?? 'directory'} projectId={field.projectId}
            multiple={field.multiplePeople ?? true} value={Array.isArray(value) ? value : value ? [String(value)] : []}
            excludeIds={field.excludeIds} disabled={field.disabled}
            onChange={next => setValue(field, field.multiplePeople === false ? next.slice(0, 1) : next)}
            required={field.required} invalid={!!fieldError} describedBy={describedBy} />}
          {(field.type === 'date' || field.type === 'datetime') && <DateField id={fieldId} mode={field.type} value={String(value)}
            onChange={next => setValue(field, next)} required={field.required} invalid={!!fieldError}
            disabled={field.disabled} describedBy={describedBy} placeholder={field.placeholder} />}
          {field.type === 'password' && <PasswordInput id={fieldId} value={String(value)} onChange={next => setValue(field, next)}
            required={field.required} invalid={!!fieldError} autoComplete="new-password" />}
          {field.type === 'choice' && <div className="choice-list" role="radiogroup" aria-labelledby={fieldId}>
            <span id={fieldId} className="sr-only">{field.label}</span>
            {field.options?.map(option => <label key={option.value} className={`choice-row ${value === option.value ? 'is-selected' : ''} ${option.disabled ? 'is-disabled' : ''}`}>
              <input type="radio" name={fieldId} checked={value === option.value} value={option.value} disabled={option.disabled || field.disabled}
                onChange={() => setValue(field, option.value)} />
              <span><b>{option.label}</b>{option.help && <small>{option.help}</small>}</span>
            </label>)}
          </div>}
          {(!field.type || ['text', 'number'].includes(field.type)) && <input id={fieldId} className={`input ${fieldError ? 'is-invalid' : ''}`}
            type={field.type === 'number' ? 'number' : 'text'} min={field.min} max={field.max} step={field.step} value={String(value)}
            placeholder={field.placeholder} disabled={field.disabled} aria-invalid={fieldError ? true : undefined} aria-describedby={describedBy}
            onChange={event => setValue(field, event.target.value)} />}
          {fieldError ? <span className="error" id={`${fieldId}-error`} role="alert">{fieldError}</span>
            : field.help ? <span className="help" id={`${fieldId}-help`}>{field.help}</span> : null}
        </div>
        </Fragment>;
      })}
      {bottom && <div className="is-full">{bottom(values, patchValues)}</div>}
      {error && <div className="notice is-danger is-full" role="alert">{error}</div>}
    </form>
  </Modal>;
}
