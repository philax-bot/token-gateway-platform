import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  PRICING_CALENDAR_SOURCES,
  type PricingCalendar, type PricingCalendarDay, type PricingCalendarYear,
} from '@ai-gateway/contracts';
import {
  importPricingCalendar, loadPricingCalendars, publishPricingCalendar, savePricingCalendar, syncPricingCalendar,
} from './api';
import { dateTime } from './format';
import { Icon } from './icons';
import { Select } from './select';
import { Field, Modal, Pill } from './ui';

type CalendarForm = { id?: string; name: string; source: string; syncDays: string; autoPublish: string };
const blankForm: CalendarForm = { name: '', source: 'holiday_cn', syncDays: '1', autoPublish: 'no' };
const errText = (error: unknown) => error instanceof Error ? error.message : '计费日历操作失败，请重试。';
const dayLabel = (day: PricingCalendarDay) => day.kind === 'holiday' ? '放假' : '补班';

function diffYearRows(current: PricingCalendarYear | undefined, draft: PricingCalendarYear) {
  const before = new Map(current?.days.map(day => [day.date, day]));
  const after = new Map(draft.days.map(day => [day.date, day]));
  return [...new Set([...before.keys(), ...after.keys()])].sort().map(d => {
    const old = before.get(d);
    const next = after.get(d);
    const change = !old ? '新增' : !next ? '移除' : old.kind !== next.kind || old.name !== next.name ? '调整' : '一致';
    return {
      date: d,
      before: old ? `${dayLabel(old)} · ${old.name}` : '—',
      after: next ? `${dayLabel(next)} · ${next.name}` : '—',
      change,
    };
  });
}

export function PricingCalendarSettings({ onRefresh, onToast, focusOnOpen }: {
  onRefresh: () => Promise<boolean>;
  onToast: (message: string) => void;
  focusOnOpen?: boolean;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const [calendars, setCalendars] = useState<PricingCalendar[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState<CalendarForm | null>(null);
  const [review, setReview] = useState<{ id: string; year: number } | null>(null);
  const [importId, setImportId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [modalError, setModalError] = useState('');
  const [syncing, setSyncing] = useState<{ id: string; year: 'current' | 'next' } | null>(null);

  const calendar = calendars.find(item => item.id === review?.id);
  const reviewYear = review?.year;
  const draft = reviewYear === undefined ? undefined : calendar?.drafts[reviewYear];
  const published = reviewYear === undefined ? undefined : calendar?.published[reviewYear];
  const inspecting = draft ?? published;

  async function load() {
    setLoading(true);
    setError('');
    try {
      setCalendars(await loadPricingCalendars());
    } catch (cause) {
      setError(errText(cause));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (!focusOnOpen) return;
    const frame = requestAnimationFrame(() => {
      panelRef.current?.focus({ preventScroll: true });
      panelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusOnOpen]);

  async function work(execute: () => Promise<PricingCalendar>, after?: () => void, toast?: string) {
    if (busy) return;
    const inModal = Boolean(form || review || importId);
    setBusy(true);
    setError('');
    setModalError('');
    try {
      const updated = await execute();
      setCalendars(prev => prev.some(item => item.id === updated.id)
        ? prev.map(item => item.id === updated.id ? updated : item)
        : [...prev, updated]);
      after?.();
      await onRefresh();
      if (toast) onToast(toast);
    } catch (cause) {
      (inModal ? setModalError : setError)(errText(cause));
    } finally {
      setBusy(false);
    }
  }

  function openEdit(item?: PricingCalendar) {
    setModalError('');
    setForm(item
      ? { id: item.id, name: item.name, source: item.source, syncDays: String(item.syncDays), autoPublish: item.autoPublish ? 'yes' : 'no' }
      : { ...blankForm });
  }

  function runSync(id: string, year: 'current' | 'next') {
    if (busy) return;
    setSyncing({ id, year });
    void work(
      () => syncPricingCalendar(id, year),
      undefined,
      year === 'current' ? '已触发本年日历同步。' : '已触发次年日历同步。',
    ).finally(() => setSyncing(null));
  }

  function submitForm(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    if (!form.name.trim()) {
      setModalError('请填写日历名称。');
      return;
    }
    void work(
      () => savePricingCalendar({
        ...(form.id ? { id: form.id } : {}),
        name: form.name.trim(),
        source: form.source,
        syncDays: Number(form.syncDays),
        autoPublish: form.autoPublish === 'yes',
      }),
      () => setForm(null),
      form.id ? '计费日历已更新。' : '计费日历已创建。',
    );
  }

  function submitImport(event: FormEvent) {
    event.preventDefault();
    if (!file || !importId) return;
    void work(async () => {
      if (file.size > 256 * 1024) throw new Error('日历文件最大为 256 KiB。');
      let payload: unknown;
      try {
        payload = JSON.parse(await file.text());
      } catch {
        throw new Error('无法读取日历，请上传有效的 JSON 文件。');
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('日历 JSON 需要包含年份和日期列表。');
      }
      return importPricingCalendar(importId, payload);
    }, () => { setImportId(''); setFile(null); }, '已导入待核对年度日历，请核对后发布。');
  }

  return <section ref={panelRef} tabIndex={-1} className="card" aria-label="计费日历设置">
    <div className="card-head">
      <h2>计费日历</h2>
      <span className="card-sub">用于峰谷计价的法定工作日、节假日与补班判定。</span>
      <div className="card-actions">
        <button type="button" className="btn btn-sm" disabled={busy || loading} onClick={() => void load()}>
          <Icon name="refresh" size={14} />刷新
        </button>
        <button type="button" className="btn btn-sm" disabled={busy || loading} onClick={() => openEdit()}>
          新增日历
        </button>
      </div>
    </div>
    <div className="card-body stack">
      <div className="stack" style={{ gap: 4 }}>
        <p className="secondary">在这里核对同步或导入的日期。人工发布模式下，待核对版本须发布后才参与模型计费。</p>
        <p className="secondary">每年 12 月 1 日起，公共数据源日历缺少次年数据时会自动同步；12 月 30 日仍待核对的次年日历将自动发布（北京时间）。</p>
      </div>

      {loading && <p className="secondary" role="status">正在读取计费日历…</p>}
      {error && <div className="notice is-danger" role="alert">{error}</div>}
      {!loading && !error && calendars.length === 0 && (
        <p className="secondary">尚未配置计费日历。新增后可同步公共数据或导入年度 JSON 文件。</p>
      )}

      {calendars.map(item => {
        const years = [...new Set([...Object.keys(item.published), ...Object.keys(item.drafts)])].sort();
        const sourceLabel = PRICING_CALENDAR_SOURCES[item.source] ?? item.source;
        const syncDesc = item.source === 'manual' ? '' : ` · ${item.syncDays ? `每 ${item.syncDays} 天同步` : '手动同步'}`;
        return <section className="detail-group" key={item.id}>
          <div className="detail-head">
            <span>{item.name}</span>
            <div className="row-actions" style={{ marginLeft: 'auto' }}>
              <button type="button" className="link-btn" disabled={busy || loading} onClick={() => openEdit(item)}>编辑日历</button>
              {item.source !== 'manual' && <>
                <button type="button" className="link-btn" disabled={busy || loading} onClick={() => runSync(item.id, 'current')}>
                  {syncing?.id === item.id && syncing.year === 'current' ? '正在同步本年…' : '同步本年'}
                </button>
                <button type="button" className="link-btn" disabled={busy || loading} onClick={() => runSync(item.id, 'next')}>
                  {syncing?.id === item.id && syncing.year === 'next' ? '正在同步次年…' : '同步次年'}
                </button>
              </>}
              <button type="button" className="link-btn" disabled={busy || loading} onClick={() => {
                setModalError(''); setFile(null); setImportId(item.id);
              }}>导入年度文件</button>
            </div>
          </div>
          <div style={{ padding: '10px 14px 4px' }}>
            <div className="secondary">
              {sourceLabel}{syncDesc} · {item.autoPublish ? '双源一致后自动发布' : '人工核对后发布'}
            </div>
            {item.lastSyncAt && <div className="cell-sub" role="status">
              最近同步 <span className="mono">{dateTime(item.lastSyncAt)}</span>{item.syncMessage ? ` · ${item.syncMessage}` : ''}
            </div>}
          </div>
          <div className="table-scroll"><table>
            <thead><tr>
              <th scope="col">年份</th>
              <th scope="col">已发布</th>
              <th scope="col">待核对</th>
              <th scope="col" className="col-actions">操作</th>
            </tr></thead>
            <tbody>
              {years.map(value => {
                const y = Number(value);
                const cur = item.published[y];
                const dft = item.drafts[y];
                return <tr key={y}>
                  <td className="mono">{y} 年</td>
                  <td>{cur?.publishedAt ? <><Pill tone="ok">已发布</Pill> <span className="cell-sub mono">{dateTime(cur.publishedAt)}</span></> : <Pill tone="neutral">未发布</Pill>}</td>
                  <td>{dft ? <Pill tone="warn">{dft.days.length} 条日期待核对</Pill> : <span className="muted">—</span>}</td>
                  <td className="col-actions">
                    <button type="button" className="link-btn" disabled={busy || loading} onClick={() => {
                      setModalError(''); setReview({ id: item.id, year: y });
                    }}>{dft ? '核对日期' : '查看已发布日期'}</button>
                  </td>
                </tr>;
              })}
              {!years.length && <tr><td className="empty" colSpan={4}>尚无年度数据，同步公共数据或导入 JSON 文件后可核对。</td></tr>}
            </tbody>
          </table></div>
        </section>;
      })}
    </div>

    {form && <Modal
      title={form.id ? '编辑计费日历' : '新增计费日历'}
      subtitle="配置法定节假日数据源与发布方式。"
      icon="calendar"
      onClose={() => { if (!busy) setForm(null); }}
      footer={<div className="foot-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => setForm(null)}>取消</button>
        <button type="submit" form="pricing-calendar-form" className="btn btn-primary" disabled={busy}>
          {busy ? '正在保存…' : '保存日历'}
        </button>
      </div>}>
      <form id="pricing-calendar-form" className="stack" onSubmit={submitForm}>
        <div className="form-grid">
          <Field label="日历名称" required htmlFor="cal-name">
            <input id="cal-name" className="input" required value={form.name} placeholder="例如：中国法定节假日"
              disabled={busy} onChange={e => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="数据来源" required htmlFor="cal-source">
            <Select id="cal-source" value={form.source} disabled={busy}
              options={Object.entries(PRICING_CALENDAR_SOURCES).map(([value, label]) => ({ value, label }))}
              onChange={value => setForm({ ...form, source: value })} />
          </Field>
          {form.source !== 'manual' && <>
            <Field label="同步间隔（天）" required htmlFor="cal-sync" help="填 0 时仅用手动同步按钮更新。">
              <input id="cal-sync" className="input" type="number" min={0} max={30} step={1} required disabled={busy}
                value={form.syncDays} onChange={e => setForm({ ...form, syncDays: e.target.value })} />
            </Field>
            <Field label="发布方式" required htmlFor="cal-publish" help="自动发布会比对两处公开数据的日期和类型，核验失败时转为待核对。">
              <Select id="cal-publish" value={form.autoPublish} disabled={busy}
                options={[
                  { value: 'no', label: '人工核对后发布' },
                  { value: 'yes', label: '双源一致后自动发布' },
                ]}
                onChange={value => setForm({ ...form, autoPublish: value })} />
            </Field>
          </>}
        </div>
        {modalError && <div className="notice is-danger" role="alert">{modalError}</div>}
      </form>
    </Modal>}

    {importId && <Modal
      title="导入年度日历"
      subtitle="上传年度 JSON 文件生成待核对版本，核对发布后生效。"
      icon="calendar"
      onClose={() => { if (!busy) { setImportId(''); setFile(null); } }}
      footer={<div className="foot-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => { setImportId(''); setFile(null); }}>取消</button>
        <button type="submit" form="pricing-calendar-import" className="btn btn-primary" disabled={busy || !file}>
          {busy ? '正在导入…' : '导入待核对版本'}
        </button>
      </div>}>
      <form id="pricing-calendar-import" className="stack" onSubmit={submitImport}>
        <p className="secondary">
          JSON 文件包含 <code className="mono">year</code> 和 <code className="mono">days</code>。每条日期包含 <code className="mono">date</code>、<code className="mono">name</code> 和 <code className="mono">kind</code>（填 <code className="mono">holiday</code> 放假或 <code className="mono">makeup</code> 补班），可选 <code className="mono">reference</code> 填通知链接。
        </p>
        <Field label="年度日历 JSON 文件（最大 256 KiB）" required htmlFor="cal-file">
          <input id="cal-file" className="input" type="file" accept=".json,application/json" disabled={busy}
            onChange={e => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {modalError && <div className="notice is-danger" role="alert">{modalError}</div>}
      </form>
    </Modal>}

    {review && calendar && inspecting && <Modal
      title={`${calendar.name} · ${inspecting.year} 年${draft ? '核对日期' : '已发布日期'}`}
      subtitle={`来源 ${PRICING_CALENDAR_SOURCES[inspecting.source] ?? inspecting.source} · 版本 ${inspecting.version} · 获取于 ${dateTime(inspecting.fetchedAt)}`}
      icon="calendar"
      wide
      onClose={() => { if (!busy) setReview(null); }}
      footer={<div className="foot-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => setReview(null)}>关闭</button>
        {draft && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void work(
          () => publishPricingCalendar(calendar.id, draft.year, draft.version),
          () => setReview(null),
          `${calendar.name} ${draft.year} 年日历已发布。`,
        )}>{busy ? '正在发布…' : `发布 ${draft.year} 年日历`}</button>}
      </div>}>
      <div className="stack">
        {inspecting.reference && <p className="secondary">
          <a href={inspecting.reference} target="_blank" rel="noreferrer">查看官方日历依据 →</a>
        </p>}
        {modalError && <div className="notice is-danger" role="alert">{modalError}</div>}
        <section className="detail-group">
          <div className="table-scroll">
            {draft ? <table>
              <thead><tr>
                <th scope="col">日期</th><th scope="col">已发布</th><th scope="col">待发布</th><th scope="col">差异</th>
              </tr></thead>
              <tbody>
                {diffYearRows(published, draft).map(row => <tr key={row.date}>
                  <td className="mono">{row.date}</td>
                  <td>{row.before}</td>
                  <td>{row.after}</td>
                  <td><Pill tone={row.change === '一致' ? 'neutral' : row.change === '移除' ? 'bad' : 'warn'}>{row.change}</Pill></td>
                </tr>)}
                {!inspecting.days.length && !published?.days.length && <tr><td className="empty" colSpan={4}>此版本没有放假或补班日期。</td></tr>}
              </tbody>
            </table> : <table>
              <thead><tr>
                <th scope="col">日期</th><th scope="col">类型</th><th scope="col">名称</th>
              </tr></thead>
              <tbody>
                {inspecting.days.map(day => <tr key={day.date}>
                  <td className="mono">{day.date}</td>
                  <td><Pill tone={day.kind === 'holiday' ? 'info' : 'warn'}>{dayLabel(day)}</Pill></td>
                  <td>{day.name}</td>
                </tr>)}
                {!inspecting.days.length && <tr><td className="empty" colSpan={3}>此版本没有放假或补班日期。</td></tr>}
              </tbody>
            </table>}
          </div>
        </section>
      </div>
    </Modal>}
  </section>;
}
