import { useEffect, useState } from 'react';
import { hasPermission, type GuardrailAssessment, type Member, type PlatformSnapshot, type SafetyQuery } from '@ai-gateway/contracts';
import { querySafety, trialSafety, type SafetyReport } from '../api';
import { DateField } from '../date-field';
import { EditorDialog, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, PageHead, Pill, StatStrip } from '../ui';
import { Icon } from '../icons';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { dateTime, integer, labelPurpose, todayStamp } from '../format';

const modes: Record<string, string> = { off: '关闭', observe: '仅记录', block: '拦截' };
const categories: Record<string, string> = { phone: '疑似手机号', identity_card: '疑似身份证号', api_key: '疑似密钥', custom_word: '自定义禁用词' };
const emptyFilters = { from: '', to: '', modelId: '', requestId: '', subjectId: '', category: '', action: '' };

export function SafetyPage({ data, page, space, active, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space; active: boolean;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const actor = data.actor as Member;
  const canRead = hasPermission(actor, 'security.read');
  const canWrite = hasPermission(actor, 'security.write');
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });

  const [report, setReport] = useState<SafetyReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  const [filters, setFilters] = useState(emptyFilters);
  const [query, setQuery] = useState<SafetyQuery>({});
  const [prevCursors, setPrevCursors] = useState<(string | undefined)[]>([]);
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<FormValues | null>(null);
  const [trying, setTrying] = useState<FormValues | null>(null);
  const [trialResult, setTrialResult] = useState<GuardrailAssessment | null>(null);

  useEffect(() => {
    if (!canRead || !active) return;
    let alive = true;
    setBusy(true); setError('');
    querySafety(query)
      .then(v => { if (alive) setReport(v); })
      .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : '读取安全围栏失败'); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [canRead, active, query, tick, data.revision]);

  if (!canRead) return <div className="card"><EmptyState icon="lock" title="没有安全围栏权限"
    actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>返回首页</button>}>
    安全围栏配置与事件仅供具备安全权限的运营人员查看。
  </EmptyState></div>;

  const policy = report?.policy;
  const modelOptions = data.definitions.map(m => ({ value: m.modelId, label: `${m.name} · ${m.modelId}` }));
  const modelName = (id: string) => data.definitions.find(d => d.modelId === id || d.id === id)?.name ?? id;
  const presetOptions = Object.entries(categories).filter(([v]) => v !== 'custom_word').map(([value, label]) => ({ value, label }));
  const filterCount = Object.values(filters).filter(Boolean).length;

  function applySearch() {
    const q: SafetyQuery = {};
    if (filters.action) q.action = filters.action as SafetyQuery['action'];
    if (filters.category) q.category = filters.category as SafetyQuery['category'];
    if (filters.modelId) q.modelId = filters.modelId;
    if (filters.requestId.trim()) q.requestId = filters.requestId.trim();
    if (filters.subjectId.trim()) q.subjectId = filters.subjectId.trim();
    if (filters.from) q.from = new Date(filters.from.replace(' ', 'T')).toISOString();
    if (filters.to) q.to = new Date(filters.to.replace(' ', 'T')).toISOString();
    setPrevCursors([]);
    setQuery(q);
  }

  async function savePolicy(values: FormValues) {
    if (!policy) return;
    setEditing(values);
    const outcome = await run('guardrail.update', {
      expectedVersion: policy.version,
      mode: values.mode,
      modelIds: values.scope === 'all' ? null : values.modelIds,
      presets: values.presets,
      words: String(values.words ?? '').split(/\r?\n/).map(w => w.trim()).filter(Boolean),
      reason: String(values.reason).trim(),
    }, { success: '输入安全策略已更新，后续请求按新版本检查。' });
    if (outcome.executed) { setEditing(null); setTrialResult(null); setTick(t => t + 1); }
  }

  async function runTrial(values: FormValues) {
    const res = await trialSafety({ text: String(values.text), modelId: String(values.modelId) });
    setTrialResult(res.result);
    setTrying(null);
  }

  const subjectName = (id: string) => data.members.find(m => m.id === id)?.name ?? data.applications.find(a => a.id === id)?.name ?? id;

  const content = <div className="stack">
    <PageHead icon="shield" title="安全围栏" sub="企业统一的输入规则（检查用户输入、历史消息与工具参数），不保存正文内容。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />运营空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        {canWrite && modelOptions.length > 0 && <button type="button" className="btn" onClick={() => setTrying({ modelId: policy?.modelIds?.[0] ?? modelOptions[0]?.value ?? '', text: '' })}>规则试测</button>}
        {canWrite && policy && <button type="button" className="btn btn-primary" onClick={() => setEditing({
          mode: policy.mode, scope: policy.modelIds === null ? 'all' : 'specific',
          modelIds: policy.modelIds ?? [], presets: policy.presets, words: policy.words.join('\n'), reason: '',
        })}>调整策略</button>}
      </>} />

    {error && <div className="notice is-danger" role="alert">{error}<button type="button" className="link-btn" onClick={() => setTick(t => t + 1)}>重试</button></div>}
    {policy?.mode === 'off' && <div className="notice is-warn" role="status">
      当前未启用输入防护。配置规则并选择「仅记录」或「拦截」后生效（当前仍可使用「规则试测」验证已保存规则）。
    </div>}
    {!modelOptions.length && <div className="notice is-warn">请先在「模型登记」配置至少一个逻辑模型，再执行规则试测。</div>}

    {policy && <section className="card">
      <div className="card-head">
        <h2>输入安全策略</h2>
        <Pill tone={policy.mode === 'block' ? 'ok' : policy.mode === 'observe' ? 'info' : 'warn'}>{modes[policy.mode]}</Pill>
        <span className="card-sub">版本 v{policy.version} · 仅检查输入（单次试测上限 16,384 字符），不保存正文</span>
      </div>
      <div className="card-body">
        <dl className="kv-grid">
          <div><dt>模型范围</dt><dd>{policy.modelIds === null ? '全部模型（含后续新增）' : policy.modelIds.map(modelName).join('、')}</dd></div>
          <div><dt>预置格式规则</dt><dd>{policy.presets.map(p => categories[p]).join('、') || '未启用'}</dd></div>
          <div><dt>自定义禁用词</dt><dd className="mono">{policy.words.length} 条</dd></div>
          <div><dt>最近修改</dt><dd className="mono">{policy.updatedAt ? dateTime(policy.updatedAt) : '尚未配置'}</dd></div>
        </dl>
        {trialResult && <div className={`notice ${trialResult.matches.length ? 'is-warn' : 'is-ok'}`} style={{ marginTop: 12 }} role="status">
          试测结果：{trialResult.error ? '文本超出检测边界（上限 16,384 字符）' : trialResult.matches.length
            ? `命中 ${trialResult.matches.length} 条（${[...new Set(trialResult.matches.map(m => `${categories[m.category] ?? m.category} [${m.ruleId}]`))].join('、')}）`
            : '未命中已保存规则'}（不调用模型，不扣费）
        </div>}
      </div>
    </section>}

    {report && <>
      <StatStrip cells={[
        { label: '拦截事件', value: integer(report.counts.block), note: '拒绝外发且未扣费', tone: report.counts.block > 0 ? 'alert' : undefined },
        { label: '仅记录事件', value: integer(report.counts.observe), note: '命中留痕但继续调用' },
        { label: '当前策略版本', value: `v${report.policy.version}`, note: modes[report.policy.mode] },
      ]} />

      <section className="card">
        <div className="card-head">
          <h2>安全命中事件</h2>
          <span className="card-sub">不含正文与规则试测结果</span>
          <div className="card-actions"><button type="button" className="btn btn-sm" disabled={busy} onClick={() => setTick(t => t + 1)}><Icon name="refresh" size={14} />刷新</button></div>
        </div>
        <form className="filter-bar" onSubmit={e => { e.preventDefault(); applySearch(); }}>
          <div className="field"><span className="label">处理结果</span>
            <Select value={filters.action} onChange={value => setFilters(f => ({ ...f, action: value }))} options={[
              { value: '', label: '全部结果' },
              { value: 'block', label: '拦截' },
              { value: 'observe', label: '仅记录' },
            ]} /></div>
          <div className="field"><span className="label">命中类别</span>
            <Select value={filters.category} onChange={value => setFilters(f => ({ ...f, category: value }))} options={[
              { value: '', label: '全部类别' },
              ...Object.entries(categories).map(([v, l]) => ({ value: v, label: l })),
            ]} /></div>
          <div className="field"><span className="label">模型</span>
            <Select value={filters.modelId} onChange={value => setFilters(f => ({ ...f, modelId: value }))} options={[
              { value: '', label: '全部模型' },
              ...modelOptions,
            ]} /></div>
          <label className="field"><span className="label">请求编号</span>
            <input className="input" value={filters.requestId} placeholder="精确匹配" onChange={e => setFilters(f => ({ ...f, requestId: e.target.value }))} /></label>
          <label className="field"><span className="label">主体编号</span>
            <input className="input" value={filters.subjectId} placeholder="成员或应用 ID" onChange={e => setFilters(f => ({ ...f, subjectId: e.target.value }))} /></label>
          <div className="field"><span className="label">开始时间</span>
            <DateField id="safety-from" mode="datetime" value={filters.from} onChange={v => setFilters(f => ({ ...f, from: v }))} compact /></div>
          <div className="field"><span className="label">截止时间</span>
            <DateField id="safety-to" mode="datetime" value={filters.to} onChange={v => setFilters(f => ({ ...f, to: v }))} compact /></div>
          <div className="filter-bar-foot">
            <span>{filterCount ? `已设置 ${filterCount} 项条件` : '显示全部命中事件'}</span>
            <span className="grow" />
            <button type="button" className="btn btn-sm" disabled={!filterCount} onClick={() => { setFilters(emptyFilters); setPrevCursors([]); setQuery({}); }}>清除筛选</button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={busy}>查询</button>
          </div>
        </form>
        <div className="card-body tight">
          {report.items.length ? <div className="table-scroll"><table>
            <thead><tr><th scope="col">时间 / 请求编号</th><th scope="col">主体 / 用途</th><th scope="col">模型</th><th scope="col">结果</th><th scope="col">命中类别 / 规则编号</th><th scope="col">版本</th></tr></thead>
            <tbody>{report.items.map(e => <tr key={`${e.requestId}-${e.createdAt}`}>
              <td><div className="mono">{dateTime(e.createdAt)}</div><div className="cell-sub mono">{e.requestId}</div></td>
              <td><div className="cell-main">{subjectName(e.subjectId)}</div><div className="cell-sub">{labelPurpose(e.purpose)} · <span className="mono">{e.subjectId}</span></div></td>
              <td>{modelName(e.modelId)}</td>
              <td><Pill tone={e.action === 'block' ? 'bad' : 'warn'}>{e.action === 'block' ? '已拦截' : '仅记录'}</Pill></td>
              <td>
                <div>{[...new Set(e.matches.map(m => categories[m.category] ?? m.category))].join('、')}</div>
                <div className="cell-sub mono">{e.matches.map(m => m.ruleId).join('、') || '—'}</div>
              </td>
              <td className="mono">v{e.policyVersion}</td>
            </tr>)}</tbody>
          </table></div> : <p className="empty-note">{filterCount ? '没有符合筛选条件的安全事件。' : '尚无命中事件。'}</p>}
        </div>
      </section>
      {(prevCursors.length > 0 || report.nextCursor) && <div className="row">
        <button type="button" className="btn btn-sm" disabled={busy || !prevCursors.length} onClick={() => {
          const last = prevCursors[prevCursors.length - 1];
          setPrevCursors(p => p.slice(0, -1));
          setQuery(q => ({ ...q, before: last }));
        }}>上一页</button>
        <button type="button" className="btn btn-sm" disabled={busy || !report.nextCursor} onClick={() => {
          setPrevCursors(p => [...p, query.before]);
          setQuery(q => ({ ...q, before: report.nextCursor! }));
        }}>下一页</button>
      </div>}
    </>}
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content}

    {editing && !previewing && <EditorDialog title="调整输入安全策略" wide
      fields={[
        { key: 'mode', label: '处理模式', type: 'choice', required: true, options: [
          { value: 'off', label: '关闭', help: '不执行输入规则检查。' },
          { value: 'observe', label: '仅记录', help: '命中后记录事件但继续调用。' },
          { value: 'block', label: '拦截', help: '命中后拒绝外发且不扣费。' },
        ] },
        { key: 'scope', label: '模型范围', type: 'choice', required: true, options: [{ value: 'all', label: '全部模型' }, { value: 'specific', label: '仅指定模型' }] },
        { key: 'modelIds', label: '指定逻辑模型', type: 'multiple', required: true, show: v => v.scope === 'specific', options: modelOptions },
        { key: 'presets', label: '预置格式规则', type: 'multiple', options: presetOptions },
        { key: 'words', label: '自定义禁用词（每行一条）', type: 'textarea', help: '每行 2–128 字符，最多 200 条。' },
        { key: 'reason', label: '变更原因', type: 'textarea', required: true },
      ]} initial={editing} submitLabel="预览策略影响" onSubmit={savePolicy} onClose={() => setEditing(null)} />}

    {trying && <EditorDialog title="试测已保存的安全规则" wide
      subtitle="策略处于关闭状态时也可试测已保存规则；单次文本上限 16,384 字符。"
      fields={[
        { key: 'modelId', label: '测试模型', type: 'select', required: true, options: modelOptions },
        { key: 'text', label: '合成测试文本', type: 'textarea', required: true, help: '请勿填写真实隐私或真实密钥。试测不调用模型、不扣费。' },
      ]} initial={trying} submitLabel="执行试测" onSubmit={runTrial} onClose={() => setTrying(null)} />}
    {dialog}
  </>;
}
