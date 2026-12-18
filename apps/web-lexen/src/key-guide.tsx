import { useEffect, useState } from 'react';
import type { PlatformSnapshot, UsageLimits } from '@ai-gateway/contracts';
import { gatewayDisplayBaseUrl, keyDetail, openAiDisplayBaseUrl, type KeyDetail } from './api';
import { auditActionLabel, date, money } from './format';
import { formatLimitsSummary } from './limit-fields';
import { Select } from './select';
import { BillablePill, Modal, OutcomePill, Pill } from './ui';

type ToolTab = 'claude' | 'codex' | 'workbuddy' | 'deepseek' | 'openai-chat' | 'openai-responses' | 'anthropic';

const TOOL_TABS: { id: ToolTab; label: string; group: 'tool' | 'api' }[] = [
  { id: 'claude', label: 'Claude Code', group: 'tool' },
  { id: 'codex', label: 'Codex CLI', group: 'tool' },
  { id: 'workbuddy', label: 'WorkBuddy', group: 'tool' },
  { id: 'deepseek', label: 'DeepSeek Harness', group: 'tool' },
  { id: 'openai-chat', label: 'OpenAI Chat', group: 'api' },
  { id: 'openai-responses', label: 'OpenAI Responses', group: 'api' },
  { id: 'anthropic', label: 'Anthropic Messages', group: 'api' },
];

export function ProtocolConnectionGuide({ models, selected, onSelect, onToast }: {
  models: { modelId: string; name: string }[];
  selected: string;
  onSelect: (modelId: string) => void;
  onToast?: (msg: string) => void;
}) {
  const [tab, setTab] = useState<ToolTab>('claude');
  const [copied, setCopied] = useState(false);
  const model = selected || models[0]?.modelId || 'demo-chat';
  const baseUrl = gatewayDisplayBaseUrl;
  const openAiUrl = openAiDisplayBaseUrl;

  const snippet: Record<ToolTab, { title: string; note: string; code: string }> = {
    claude: {
      title: 'Claude Code（Anthropic Messages 协议）',
      note: 'Claude Code 自动拼接 /v1/messages，因此 ANTHROPIC_BASE_URL 不要带 /v1。',
      code: `# 1. 先在终端设置环境变量 AI_API_KEY
export ANTHROPIC_BASE_URL="${baseUrl}"
export ANTHROPIC_AUTH_TOKEN="$AI_API_KEY"
claude --model "${model}"`,
    },
    codex: {
      title: 'Codex CLI（OpenAI Responses / Chat 协议）',
      note: 'Codex CLI 读取 OpenAI 兼容端点，需保留 /v1。',
      code: `# ~/.codex/config.toml
model = "${model}"
model_provider = "signal_atlas"

[model_providers.signal_atlas]
name = "Signal Atlas"
base_url = "${openAiUrl}"
env_key = "AI_API_KEY"
wire_api = "responses"`,
    },
    workbuddy: {
      title: 'WorkBuddy（OpenAI 兼容接入）',
      note: '在 WorkBuddy 模型设置中选择「自定义 OpenAI 兼容服务」填入以下地址与模型。',
      code: `Base URL: ${openAiUrl}
API Key:  $AI_API_KEY（粘贴签发时保存的密钥）
Model ID: ${model}`,
    },
    deepseek: {
      title: 'DeepSeek Harness / 通用 OpenAI CLI',
      note: '支持 OPENAI_BASE_URL + OPENAI_API_KEY 的命令行工具均可直接接入。',
      code: `export OPENAI_BASE_URL="${openAiUrl}"
export OPENAI_API_KEY="$AI_API_KEY"
export OPENAI_MODEL="${model}"`,
    },
    'openai-chat': {
      title: 'OpenAI Chat Completions（/v1/chat/completions）',
      note: '标准对话补全接口，支持流式输出与工具调用。',
      code: `# curl
curl "${openAiUrl}/chat/completions" \\
  -H "Authorization: Bearer $AI_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${model}","messages":[{"role":"user","content":"你好"}]}'

# Python (openai SDK)
from openai import OpenAI
import os
client = OpenAI(base_url="${openAiUrl}", api_key=os.environ["AI_API_KEY"])
resp = client.chat.completions.create(model="${model}", messages=[{"role":"user","content":"你好"}])
print(resp.choices[0].message.content)`,
    },
    'openai-responses': {
      title: 'OpenAI Responses API（/v1/responses）',
      note: '新一代 Responses 协议；若上游未原生支持将自动通过 Chat 协议适配。',
      code: `curl "${openAiUrl}/responses" \\
  -H "Authorization: Bearer $AI_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${model}","input":"请用一句话介绍 Signal Atlas"}'`,
    },
    anthropic: {
      title: 'Anthropic Messages API（/v1/messages）',
      note: '需传入 x-api-key（或 Authorization: Bearer）与 anthropic-version 头。',
      code: `curl "${baseUrl}/v1/messages" \\
  -H "x-api-key: $AI_API_KEY" \\
  -H "anthropic-version: 2023-06-01" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"${model}","max_tokens":512,"messages":[{"role":"user","content":"你好"}]}'`,
    },
  };

  const active = snippet[tab];
  function copyCode() {
    navigator.clipboard?.writeText(active.code).then(() => {
      setCopied(true);
      onToast?.('已复制接入示例');
      window.setTimeout(() => setCopied(false), 1800);
    }).catch(() => onToast?.('复制失败，请手动选择文本复制'));
  }

  return <div className="stack">
    <div className="guide-head">
      <div className="seg" role="tablist" aria-label="接入方式">
        {TOOL_TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
          onClick={() => setTab(item.id)}>{item.label}</button>)}
      </div>
      {models.length > 0 && <div className="guide-model-pick">
        <Select value={model} onChange={onSelect} options={models.map(m => ({ value: m.modelId, label: `${m.name} (${m.modelId})` }))} />
      </div>}
    </div>
    <div className="guide-box">
      <div className="guide-box-head">
        <div>
          <b>{active.title}</b>
          <div className="cell-sub">{active.note}</div>
        </div>
        <button type="button" className="btn btn-sm" onClick={copyCode}>{copied ? '已复制' : '复制代码'}</button>
      </div>
      <pre className="code-block">{active.code}</pre>
    </div>
    <details className="disclosure">
      <summary>在终端安全设置 AI_API_KEY 环境变量</summary>
      <pre className="code-block">{`# macOS / Linux (Bash / Zsh，不写入命令历史)
read -rsp "AI_API_KEY: " AI_API_KEY && echo && export AI_API_KEY

# Windows PowerShell（输入时掩码隐藏）
$sec = Read-Host -Prompt "AI_API_KEY" -AsSecureString
$env:AI_API_KEY = [Net.NetworkCredential]::new('', $sec).Password`}</pre>
    </details>
    <p className="secondary">
      OpenAI Base URL <code className="mono">{openAiUrl}</code> · Anthropic Base URL <code className="mono">{baseUrl}</code>。
      调用失败时请保留请求编号并核对 <code className="mono">error.code</code>：<b>401</b> 检查密钥是否有效或已停用/吊销，<b>403</b> 核对用途权益、模型范围与余额，<b>429</b> 检查使用保护限制。
    </p>
  </div>;
}

const KEY_PURPOSES: Record<string, string> = { personal: '个人 · 日常办公', project: '项目成员', application: '独立应用' };

export function keyPackageNames(data: PlatformSnapshot, key: PlatformSnapshot['keys'][number]): string {
  if (key.entitlementIds === undefined) return '全部有效套餐';
  return key.entitlementIds.map(id => data.entitlements.find(e => e.id === id)?.planSnapshot.name ?? '已不可见套餐').join('、');
}

export function KeyDetailsContent({ keyId, data, guideOnly = false, onToast }: {
  keyId: string; data: PlatformSnapshot; guideOnly?: boolean; onToast?: (msg: string) => void;
}) {
  const [value, setValue] = useState<KeyDetail | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');

  useEffect(() => {
    let alive = true;
    setError('');
    keyDetail(keyId).then(v => {
      if (!alive) return;
      const chatModels = v.models.filter(m => (data.definitions.find(d => d.modelId === m.modelId)?.kind ?? 'chat') === 'chat');
      setValue({ ...v, models: chatModels });
      setSelected(curr => chatModels.some(m => m.modelId === curr) ? curr : chatModels[0]?.modelId ?? '');
    }).catch(e => { if (alive) setError(e instanceof Error ? e.message : '密钥详情读取失败'); });
    return () => { alive = false; };
  }, [keyId, data]);

  if (error) return <div className="notice is-danger" role="alert">{error}</div>;
  if (!value) return <p className="secondary" role="status">正在读取密钥用途与接入配置…</p>;

  const { key: k } = value;
  const active = k.status === 'active' && Date.parse(k.expiresAt) > Date.now() && value.sourceActive;
  const limitsText = (l: UsageLimits) => formatLimitsSummary(l);

  return <div className="stack">
    <div className="detail-lead">
      <div><span>密钥名称</span><b>{k.name}</b></div>
      <div><span>脱敏标识</span><b className="mono">{k.masked}</b></div>
      <div><span>扣费用途</span><b>{KEY_PURPOSES[k.purpose] ?? k.purpose}</b></div>
      <div><span>所有者</span><b>{value.ownerName}</b></div>
    </div>
    {!active && <div className="notice is-warn">密钥或对应用途当前已停用 / 到期，不能发起新调用。修改本地工具配置不会恢复权益。</div>}
    {k.purpose === 'personal' && <div className="notice">
      套餐范围：{k.entitlementIds === undefined ? '全部有效套餐（含后续新开通套餐）。' : `仅指定 ${k.entitlementIds.length} 个套餐（${keyPackageNames(data, k)}），范围外套餐不参与兜底。`}
    </div>}
    <ProtocolConnectionGuide models={value.models} selected={selected} onSelect={setSelected} onToast={onToast} />
    {!guideOnly && <>
      <section className="detail-group">
        <div className="detail-head">权益与账目来源</div>
        <div className="table-scroll"><table>
          <thead><tr><th>来源 / 版本</th><th>模型池与范围</th><th className="num">账面余额</th><th>权益期限</th><th>来源保护</th></tr></thead>
          <tbody>{value.sources.length ? value.sources.map((s, i) => <tr key={`${s.name}-${i}`}>
            <td>{s.name}{s.planVersion === null ? '' : ` · v${s.planVersion}`}</td>
            <td>{s.poolName} · {s.range.mode === 'follow' ? '跟随模型池' : '仅指定模型'}</td>
            <td className="num mono">{money(s.balance)}</td>
            <td className="mono">{date(s.expiresAt)}</td>
            <td>{limitsText(s.limits)}</td>
          </tr>) : <tr><td colSpan={5} className="muted">暂无有效来源</td></tr>}</tbody>
        </table></div>
        {value.protections.length > 0 && <div className="detail-subnote">
          叠加保护：{value.protections.map(p => `${p.name}（${limitsText(p.limits)}）`).join('；')}
        </div>}
      </section>
      <section className="detail-group">
        <div className="detail-head">最近调用（历史已结束 {value.calls.summary.ended} 次 · 待核对 {value.calls.summary.pendingReview} 次 · 确认费用 {money(value.calls.summary.confirmedAmount)}）</div>
        <div className="table-scroll"><table>
          <thead><tr><th>请求编号</th><th>模型</th><th>结果</th><th className="num">计费</th><th>结束时间</th></tr></thead>
          <tbody>{value.calls.items.length ? value.calls.items.map(c => <tr key={c.requestId}>
            <td className="mono">{c.requestId}</td>
            <td className="mono">{c.modelId}</td>
            <td><OutcomePill outcome={c.outcome} /></td>
            <td className="num mono">{c.billableState === 'confirmed' ? money(c.actualAmount) : <BillablePill state={c.billableState} />}</td>
            <td className="mono">{date(c.completedAt)}</td>
          </tr>) : <tr><td colSpan={5} className="muted">该密钥尚无已结束调用记录。</td></tr>}</tbody>
        </table></div>
      </section>
      <section className="detail-group">
        <div className="detail-head">管理记录</div>
        <div className="table-scroll"><table>
          <thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>说明</th></tr></thead>
          <tbody>{value.history.length ? value.history.map(h => <tr key={h.id}>
            <td className="mono">{date(h.createdAt)}</td>
            <td>{data.members.find(m => m.id === h.actorId)?.name ?? h.actorId}</td>
            <td><Pill tone="neutral">{auditActionLabel(h.action)}</Pill></td>
            <td>{h.reason || '—'}</td>
          </tr>) : <tr><td colSpan={4} className="muted">暂无管理记录。</td></tr>}</tbody>
        </table></div>
      </section>
    </>}
  </div>;
}

export function KeyDetailsModal({ keyId, data, guideOnly = false, onClose, onToast }: {
  keyId: string; data: PlatformSnapshot; guideOnly?: boolean; onClose: () => void; onToast?: (msg: string) => void;
}) {
  return <Modal title={guideOnly ? '工具与 API 接入指引' : '密钥详情与接入'} icon="key" size="xl" onClose={onClose}
    footer={<button type="button" className="btn" onClick={onClose}>关闭</button>}>
    <KeyDetailsContent keyId={keyId} data={data} guideOnly={guideOnly} onToast={onToast} />
  </Modal>;
}
