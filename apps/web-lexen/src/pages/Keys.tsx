import { useMemo, useState } from 'react';
import { hasPermission, type Member, type PlatformSnapshot } from '@ai-gateway/contracts';
import { EditorDialog, type FormValues } from '../editor';
import { useCommands } from '../commands';
import { AreaNav, EmptyState, Modal, PageHead, Pill } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { date, dateTime, relative, todayStamp } from '../format';

type PublicKey = PlatformSnapshot['keys'][number];

const endOfDay = (value: string) => new Date(`${value}T23:59:59`).toISOString();
const purposeLabel: Record<string, string> = { personal: '个人日常', project: '项目成员', application: '独立应用' };

function gatewayOrigin(): string {
  const configured = (import.meta.env.VITE_GATEWAY_URL as string | undefined)?.replace(/\/+$/, '');
  if (configured) return configured;
  return typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:4002';
}

export function KeysPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const { run, dialog, previewing } = useCommands({ data, refresh: onRefresh, notify: onToast });
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [purpose, setPurpose] = useState('');
  const [issuing, setIssuing] = useState<{ draft: FormValues } | null>(null);
  const [secret, setSecret] = useState<{ secret: string; key: PublicKey } | null>(null);
  const [managing, setManaging] = useState<{ key: PublicKey; status: 'active' | 'disabled' | 'revoked'; draft: FormValues } | null>(null);
  const [guideTool, setGuideTool] = useState<'claude' | 'codex' | 'python' | 'curl'>('claude');

  const admin = hasPermission(data.actor as Member, 'administration.manage');
  const projects = data.projects.filter(project => project.status === 'active'
    && (project.memberIds.includes(data.actor.id) || project.managerId === data.actor.id));
  const applications = data.applications.filter(application => application.active
    && (application.ownerId === data.actor.id || admin));
  const entitlements = data.entitlements.filter(entitlement => entitlement.memberId === data.actor.id
    && entitlement.status === 'active' && Date.parse(entitlement.expiresAt) > Date.now());
  const chatModels = useMemo(() => data.definitions.filter(d => d.active && (d.kind ?? 'chat') === 'chat'), [data.definitions]);
  const [guideModel, setGuideModel] = useState(() => chatModels[0]?.modelId ?? '');
  const selectedModel = chatModels.some(m => m.modelId === guideModel) ? guideModel : (chatModels[0]?.modelId ?? '<model-id>');

  const memberName = (id: string) => data.members.find(member => member.id === id)?.name ?? id;
  const objectName = (key: PublicKey) => key.purpose === 'application'
    ? data.applications.find(application => application.id === key.projectId || application.id === key.subjectId)?.name
    : key.purpose === 'project'
      ? data.projects.find(project => project.id === key.projectId)?.name
      : undefined;

  const visibleKeys = useMemo(() => space === 'personal'
    ? data.keys.filter(key => key.ownerId === data.actor.id)
    : data.keys, [data.keys, space, data.actor.id]);

  const filterCount = [query.trim(), status, purpose].filter(Boolean).length;
  const rows = useMemo(() => visibleKeys
    .filter(key => !status || (status === 'expired' ? Date.parse(key.expiresAt) <= Date.now() : key.status === status))
    .filter(key => !purpose || key.purpose === purpose)
    .filter(key => {
      const needle = query.trim().toLowerCase();
      return !needle || [key.name, key.masked, memberName(key.ownerId), objectName(key) ?? ''].some(value => value.toLowerCase().includes(needle));
    })
    .slice()
    .sort((a, b) => Number(a.status === 'revoked') - Number(b.status === 'revoked') || b.createdAt.localeCompare(a.createdAt)),
    [visibleKeys, status, purpose, query]);

  function startIssue() {
    setIssuing({
      draft: {
        name: '', purpose: 'personal', entitlementMode: 'all', entitlementIds: [],
        projectId: projects[0]?.id ?? '', applicationId: applications[0]?.id ?? '',
        expiresAt: new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10),
      },
    });
  }

  async function issue(values: FormValues) {
    setIssuing({ draft: values });
    const target = String(values.purpose);
    const payload: Record<string, unknown> = {
      name: String(values.name).trim(), purpose: target, expiresAt: endOfDay(String(values.expiresAt)),
    };
    if (target === 'personal') {
      if (values.entitlementMode === 'specific') {
        const ids = Array.isArray(values.entitlementIds) ? values.entitlementIds : [];
        if (!ids.length) throw new Error('请至少选择一个允许使用的套餐。');
        payload.entitlementIds = ids;
      }
    } else if (target === 'project') payload.projectId = values.projectId;
    else payload.applicationId = values.applicationId;
    const outcome = await run('key.issue', payload, { success: '密钥已签发。' });
    if (outcome.executed) {
      setIssuing(null);
      if (outcome.result && typeof outcome.result === 'object' && 'secret' in outcome.result) {
        setSecret(outcome.result as { secret: string; key: PublicKey });
      }
    }
  }

  async function changeStatus(values: FormValues) {
    if (!managing) return;
    setManaging({ ...managing, draft: values });
    const { key, status: next } = managing;
    const outcome = await run('key.status', { id: key.id, status: next, reason: String(values.reason).trim() }, {
      success: next === 'revoked' ? '密钥已吊销。' : next === 'disabled' ? '密钥已停用。' : '密钥已恢复。',
      danger: next === 'revoked',
    });
    if (outcome.executed) setManaging(null);
  }

  const origin = gatewayOrigin();
  const openAiBase = `${origin}/v1`;
  const snippet = guideTool === 'claude'
    ? `$env:ANTHROPIC_BASE_URL = "${origin}"\n$env:ANTHROPIC_AUTH_TOKEN = $env:AI_API_KEY\nclaude --model '${selectedModel}'`
    : guideTool === 'codex'
      ? `model = "${selectedModel}"\nmodel_provider = "signal_atlas"\n\n[model_providers.signal_atlas]\nname = "Signal Atlas"\nbase_url = "${openAiBase}"\nenv_key = "AI_API_KEY"\nwire_api = "responses"`
      : guideTool === 'python'
        ? `import json, os\nfrom urllib.request import Request, urlopen\n\nreq = Request(\n    "${openAiBase}/chat/completions",\n    data=json.dumps({"model": "${selectedModel}", "messages": [{"role": "user", "content": "你好"}], "max_tokens": 64}).encode("utf-8"),\n    headers={"Content-Type": "application/json", "Authorization": "Bearer " + os.environ["AI_API_KEY"]},\n    method="POST",\n)\nwith urlopen(req, timeout=60) as resp:\n    print(resp.read().decode("utf-8"))`
        : `curl -sS -X POST "${openAiBase}/chat/completions" \\\n  -H "Authorization: Bearer $AI_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${selectedModel}","messages":[{"role":"user","content":"你好"}],"max_tokens":64}'`;

  const hasKeys = visibleKeys.length > 0;
  const list = <div className="stack">
    <PageHead icon="key" title="密钥与接入" sub="在线使用不需要密钥；连接编辑器、脚本或工作流时再签发。完整值只在签发后展示一次。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={hasKeys ? <button type="button" className="btn btn-primary" onClick={startIssue}>签发密钥</button> : undefined} />

    <section className="card">
      <div className="card-head">
        <h2>接入密钥</h2>
        <span className="card-sub" role="status">即时筛选 · 显示 {rows.length} / {visibleKeys.length} 把 · 过期或吊销的密钥保留记录。</span>
        {filterCount > 0 && <div className="card-actions"><button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setStatus(''); setPurpose(''); }}>清除筛选</button></div>}
      </div>
      <div className="filter-bar">
        <label className="field grow"><span className="label">搜索</span>
          <input className="input" value={query} placeholder="名称、脱敏标识、所有者或对象" onChange={event => setQuery(event.target.value)} /></label>
        <label className="field"><span className="label">用途</span>
          <select className="select" value={purpose} onChange={event => setPurpose(event.target.value)}>
            <option value="">全部用途</option><option value="personal">个人日常</option><option value="project">项目成员</option><option value="application">独立应用</option>
          </select></label>
        <label className="field"><span className="label">状态</span>
          <select className="select" value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">全部状态</option><option value="active">有效</option><option value="disabled">已停用</option><option value="revoked">已吊销</option><option value="expired">已过期</option>
          </select></label>
      </div>
      <div className="card-body tight">
        {rows.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">名称</th><th scope="col">用途 / 对象</th><th scope="col">密钥</th><th scope="col">状态</th><th scope="col">到期</th><th scope="col">最近使用</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{rows.map(key => {
            const expired = Date.parse(key.expiresAt) <= Date.now();
            const owner = key.purpose === 'application' ? objectName(key) ?? memberName(key.ownerId) : `${memberName(key.ownerId)}${objectName(key) ? ` · ${objectName(key)}` : ''}`;
            const manageable = admin || key.ownerId === data.actor.id;
            return <tr key={key.id}>
              <td><div className="cell-main">{key.name}</div><div className="cell-sub mono">{key.id.slice(0, 10)}</div></td>
              <td><div className="cell-main">{purposeLabel[key.purpose] ?? key.purpose}</div><div className="cell-sub">{owner}</div></td>
              <td><code className="mono">{key.masked}</code></td>
              <td><Pill tone={key.status === 'revoked' ? 'bad' : key.status === 'disabled' ? 'neutral' : expired ? 'warn' : 'ok'}>
                {key.status === 'revoked' ? '已吊销' : key.status === 'disabled' ? '已停用' : expired ? '已过期' : '有效'}
              </Pill></td>
              <td className="nowrap"><div className="mono">{date(key.expiresAt)}</div><div className="cell-sub">{expired ? '已过期' : relative(key.expiresAt)}</div></td>
              <td className="nowrap"><div className="cell-sub">{key.lastUsedAt ? dateTime(key.lastUsedAt) : '从未使用'}</div></td>
              <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                {key.status === 'active' && manageable && <button type="button" className="link-btn" onClick={() => setManaging({ key, status: 'disabled', draft: { reason: '' } })}>停用</button>}
                {key.status === 'disabled' && manageable && <button type="button" className="link-btn" onClick={() => setManaging({ key, status: 'active', draft: { reason: '' } })}>恢复</button>}
                {key.status !== 'revoked' && manageable && <button type="button" className="link-btn is-danger" onClick={() => setManaging({ key, status: 'revoked', draft: { reason: '' } })}>吊销</button>}
                {!manageable && <span className="cell-sub">仅所有者可管理</span>}
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : <EmptyState icon="key" title={hasKeys ? '没有符合条件的密钥' : '还没有接入密钥'}
          actions={hasKeys ? <button type="button" className="btn" onClick={() => { setQuery(''); setStatus(''); setPurpose(''); }}>清除筛选</button>
            : <button type="button" className="btn btn-primary" onClick={startIssue}>签发第一把密钥</button>}>
          {hasKeys ? '调整筛选条件，或清除后查看全部密钥。' : '在线使用无需创建；需要连接编辑器、脚本或工作流时再签发。密钥只在签发后展示一次完整值。'}
        </EmptyState>}
      </div>
    </section>

    <section className="card" aria-labelledby="guide-title">
      <div className="card-head">
        <h2 id="guide-title">工具与 API 接入指引</h2>
        <span className="card-sub">示例从环境变量 <code>AI_API_KEY</code> 读取密钥，避免硬编码泄露。</span>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" onClick={() => { void navigator.clipboard?.writeText(snippet); onToast('已复制接入示例。'); }}>
            <Icon name="copy" size={14} />复制示例
          </button>
        </div>
      </div>
      <div className="card-body">
        <div className="row guide-tabs">
          <div className="segmented" role="tablist" aria-label="接入方式">
            {([['claude', 'Claude Code'], ['codex', 'Codex CLI'], ['python', 'Python'], ['curl', 'curl']] as const).map(([id, label]) =>
              <button key={id} type="button" role="tab" aria-selected={guideTool === id} className={guideTool === id ? 'is-active' : ''}
                onClick={() => setGuideTool(id)}>{label}</button>)}
          </div>
          {chatModels.length > 0 && <label className="field" style={{ margin: 0, minWidth: 220 }}>
            <select className="select" aria-label="示例模型" value={selectedModel} onChange={event => setGuideModel(event.target.value)}>
              {chatModels.map(model => <option key={model.id} value={model.modelId}>{model.name} · {model.modelId}</option>)}
            </select>
          </label>}
        </div>
        <pre className="code-block">{snippet}</pre>
      </div>
    </section>
  </div>;

  return <>{area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{list}</div></div>
    : list}
    {issuing && !previewing && <EditorDialog title="签发用途密钥" fields={[
      { key: 'name', label: '密钥名称', required: true, placeholder: '例如：VS Code 接入', help: '用于识别密钥用途，不会展示给调用方。' },
      { key: 'purpose', label: '扣费用途', type: 'choice', required: true, onChange: () => ({ entitlementMode: 'all', entitlementIds: [] }), options: [
        { value: 'personal', label: '个人日常', help: '使用你自己的个人额度与模型范围。' },
        { value: 'project', label: '项目成员', help: `从项目预算扣费；当前可签发 ${projects.length} 个项目。`, disabled: projects.length === 0 },
        { value: 'application', label: '独立应用', help: `应用独立额度；当前可签发 ${applications.length} 个应用。`, disabled: applications.length === 0 },
      ] },
      { key: 'projectId', label: '项目', type: 'select', required: true, show: values => values.purpose === 'project',
        options: projects.map(project => ({ value: project.id, label: project.name })) },
      { key: 'applicationId', label: '应用', type: 'select', required: true, show: values => values.purpose === 'application',
        options: applications.map(application => ({ value: application.id, label: `${application.name}（${application.billingMode === 'accounting' ? '记账' : '独立额度'}）` })) },
      { key: 'entitlementMode', label: '套餐范围', type: 'choice', required: true, show: values => values.purpose === 'personal', options: [
        { value: 'all', label: '全部有效套餐', help: '包含后续新开通的套餐，自动跟随。' },
        { value: 'specific', label: '仅指定套餐', help: '密钥只使用选中的套餐，适合隔离用途。' },
      ] },
      { key: 'entitlementIds', label: '套餐', type: 'multiple', required: true, show: values => values.purpose === 'personal' && values.entitlementMode === 'specific',
        options: entitlements.map(entitlement => ({ value: entitlement.id, label: entitlement.planSnapshot.name, help: `到期 ${date(entitlement.expiresAt)}` })),
        help: entitlements.length ? '只列出你名下仍然有效的权益。' : '当前账号暂无有效个人套餐，请先开通。' },
      { key: 'expiresAt', label: '到期日', type: 'date', required: true, help: '到期日 23:59 失效；到期后密钥不能恢复，只能重新签发。' },
    ]} initial={issuing.draft} submitLabel="签发密钥" note="签发后会展示一次完整密钥；取消影响预览可返回修改。"
      onSubmit={issue} onClose={() => setIssuing(null)} wide />}

    {managing && !previewing && <EditorDialog title={managing.status === 'revoked' ? '吊销密钥' : managing.status === 'disabled' ? '停用密钥' : '恢复密钥'}
      fields={[{ key: 'reason', label: '处理原因', type: 'textarea', required: true, help: '原因会写入审计记录，同事与后续运营会看到。' }]}
      initial={managing.draft}
      submitLabel={managing.status === 'revoked' ? '预览吊销影响' : managing.status === 'disabled' ? '停用密钥' : '恢复密钥'}
      submitTone={managing.status === 'revoked' ? 'danger' : 'primary'}
      note={managing.status === 'revoked' ? '吊销不可恢复。' : '变更立即生效。'}
      onSubmit={changeStatus} onClose={() => setManaging(null)} />}

    {secret && <Modal title="密钥已签发" subtitle="完整密钥仅显示这一次，请立即保存到凭据管理工具。" icon="key" onClose={() => setSecret(null)} footer={<>
      <span className="foot-note">关闭后无法再次查看完整值。</span>
      <div className="foot-actions">
        <button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(secret.secret); onToast('已复制完整密钥。'); }}>复制密钥</button>
        <button type="button" className="btn btn-primary" onClick={() => setSecret(null)}>我已保存</button>
      </div>
    </>}>
      <code className="key-secret">{secret.secret}</code>
      <section className="detail-group">
        <div className="detail-head">密钥摘要</div>
        <dl className="detail-list">
          <div><dt>名称</dt><dd>{secret.key.name}</dd></div>
          <div><dt>扣费用途</dt><dd>{purposeLabel[secret.key.purpose]}</dd></div>
          <div><dt>脱敏标识</dt><dd className="mono">{secret.key.masked}</dd></div>
          <div><dt>到期时间</dt><dd className="mono">{date(secret.key.expiresAt)}</dd></div>
        </dl>
      </section>
      <div className="notice is-warn">不要将密钥写入代码仓库、聊天记录或截图；怀疑泄露时请立即吊销并重新签发。</div>
    </Modal>}
    {dialog}
  </>;
}
