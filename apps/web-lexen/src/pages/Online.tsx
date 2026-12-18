import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { PlatformSnapshot } from '@ai-gateway/contracts';
import { Icon } from '../icons';
import { Select } from '../select';
import { AreaNav, EmptyState, Field, PageHead, Pill } from '../ui';
import { callRelations, gatewayBaseUrl, gatewayErrorCode, gatewayFailureMessage, onlineCredential, quoteOnline, type OnlineQuote } from '../api';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { money, todayStamp } from '../format';
import { fundingSources, fundingSourceSummary } from '../model-readiness';
import { pricingWindowLabel } from '../time-pricing';

export interface OnlineRequest { purposeId: string; modelId: string; token: string }

interface Turn {
  id: string;
  modelName: string;
  prompt: string;
  reply: string;
  state: 'streaming' | 'done' | 'error' | 'unknown';
  message?: string;
}
interface Receipt { requestId: string; sourceName?: string; reservedAmount?: number; state: 'streaming' | 'done' | 'unknown' }

const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};
const DENY: Record<string, string> = {
  quota_insufficient: '本次预计费用超过单个来源余额。可降低输出上限，或到我的额度申请追加。',
  price_unconfigured: '模型价格尚未确认，请联系企业运营处理。',
  request_limit_exceeded: '输入过长或输出上限超过保护范围，请减少输入或调整输出上限。',
  no_quota: '当前用途没有有效额度，请到我的额度查看并申请。',
  model_unavailable: '所选模型当前暂不可用，请切换其他可用模型或稍后再试。',
  not_open: '当前用途尚未开通此模型，请切换模型或联系运营开通。',
};
const EXAMPLES = [
  '用三句话解释什么是 API，并举一个办公场景的例子。',
  '把这段需求拆成可验收的任务清单。',
  '解释这段报错的原因，并给出最小修复步骤。',
];

function streamDelta(line: string): string | null {
  if (!line.startsWith('data:') || line.includes('[DONE]')) return null;
  try {
    const value = JSON.parse(line.slice(5)) as { choices?: { delta?: { content?: string } }[] };
    return value.choices?.[0]?.delta?.content ?? null;
  } catch { return null; }
}

export function OnlinePage({ data, page, space, onNavigate, onRefresh, request, onConsume }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void;
  onRefresh: () => Promise<boolean>; request?: OnlineRequest; onConsume: () => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const allPurposes = data.purposes;
  const purpose = allPurposes.find(item => item.id === nav.purposeId) ?? allPurposes[0];
  const models = purpose ? purpose.models.filter(model => isChat(data, model.modelId)) : [];
  const nonChatCount = purpose ? purpose.models.filter(model => !isChat(data, model.modelId) && model.status === 'ready').length : 0;

  const [model, setModel] = useState(request?.modelId ?? models.find(item => item.status === 'ready')?.modelId ?? models[0]?.modelId ?? '');
  const [input, setInput] = useState('');
  const [maxOutput, setMaxOutput] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [quote, setQuote] = useState<OnlineQuote | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [settled, setSettled] = useState<{ actual: number; reserved: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const selected = models.find(item => item.modelId === model);
  const history = useMemo(() => turns
    .filter(turn => turn.state === 'done' || turn.state === 'streaming')
    .flatMap(turn => [
      { role: 'user' as const, content: turn.prompt },
      ...(turn.reply ? [{ role: 'assistant' as const, content: turn.reply }] : []),
    ]), [turns]);

  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    if (!request || busy) return;
    const target = data.purposes.find(item => item.id === request.purposeId);
    if (target) nav.setPurposeId(target.id);
    setModel(request.modelId);
    setQuote(null); setReceipt(null); setSettled(null); setError('');
    onConsume();
  }, [request?.token, busy]);

  useEffect(() => {
    if (!purpose || busy) return;
    const available = purpose.models.filter(item => isChat(data, item.modelId));
    if (!available.some(item => item.modelId === model && item.status === 'ready')) {
      setModel(available.find(item => item.status === 'ready')?.modelId ?? available[0]?.modelId ?? '');
      setQuote(null); setReceipt(null); setSettled(null);
    }
  }, [purpose?.id, busy]);

  useEffect(() => {
    setQuote(null);
    if (!model || !input.trim() || !purpose || busy) return;
    if (maxOutput !== '' && (!Number.isSafeInteger(Number(maxOutput)) || Number(maxOutput) < 1)) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void quoteOnline({
        purpose: purpose.purpose, projectId: purpose.projectId, model,
        messages: [...history, { role: 'user', content: input.trim() }],
        ...(maxOutput === '' ? {} : { max_tokens: Number(maxOutput) }),
      }).then(value => { if (!cancelled) setQuote(value); })
        .catch(cause => { if (!cancelled) setError(cause instanceof Error ? cause.message : '报价失败'); });
    }, 300);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [purpose?.id, model, input, maxOutput, turns.length, data.revision, busy]);

  useEffect(() => {
    if (!busy) return;
    threadRef.current?.querySelector('[data-turn="streaming"]')?.scrollIntoView({ block: 'nearest' });
  }, [turns, busy]);

  function startNewSession() {
    if (busy) return;
    setTurns([]);
    setQuote(null);
    setReceipt(null);
    setSettled(null);
    setError('');
    inputRef.current?.focus();
  }

  const head = <PageHead icon="spark" title="在线使用" sub="直接发起一次调用，结果与费用可在调用记录中追溯到同一请求编号。"
    meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />个人空间<span className="meta-right">{todayStamp()}</span></div>}
    actions={<>
      <button type="button" className="btn" disabled={busy || !turns.length} onClick={startNewSession}>开始新会话</button>
      <button type="button" className="btn" onClick={() => onNavigate('calls')}>调用记录</button>
    </>} />;

  if (!purpose) {
    const empty = <div className="stack">{head}<div className="card"><EmptyState icon="spark" title="当前没有可用的用途"
      actions={<button type="button" className="btn" onClick={() => onNavigate('home')}>回到开始使用</button>}>
      开通个人或项目额度后，可在线发起调用；模型与余额由运营维护。
    </EmptyState></div></div>;
    return area && area.pages.length > 1
      ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{empty}</div></div>
      : empty;
  }

  const selectedSources = selected ? fundingSources(data, purpose, selected.modelId) : [];
  const selectedSourceText = selected ? (fundingSourceSummary(selectedSources) || '无可用来源') : '—';
  const selectedAvailable = selected?.availableAmount ?? 0;
  const selectedSingleLimit = selected?.largestBatchAmount ?? 0;
  const hasSharedBatchWarning = Boolean(selected && (
    purpose.availableAmount > selectedSingleLimit
    || selectedSources.some(s => s.batch.modelIds.length > 1)
  ));

  function update(id: string, patch: Partial<Turn>) {
    setTurns(previous => previous.map(turn => turn.id === id ? { ...turn, ...patch } : turn));
  }

  async function send() {
    if (!selected || quote?.decision !== 'allow' || !quote.price || busy) return;
    const controller = new AbortController();
    const id = crypto.randomUUID();
    const prompt = input.trim();
    const messages = [...history, { role: 'user' as const, content: prompt }];
    abort.current = controller;
    setBusy(true); setError(''); setInput('');
    setTurns(previous => [...previous, { id, modelName: selected.name, prompt, reply: '', state: 'streaming' }]);
    setSettled(null);
    setReceipt({ requestId: id, sourceName: quote.sourceName, reservedAmount: quote.reservedAmount, state: 'streaming' });
    let received = false, started = false;
    try {
      const credential = await onlineCredential({ purpose: purpose.purpose, projectId: purpose.projectId });
      started = true;
      const response = await fetch(`${gatewayBaseUrl}/v1/chat/completions`, {
        method: 'POST', signal: controller.signal,
        headers: {
          'content-type': 'application/json', authorization: `Bearer ${credential.token}`,
          'idempotency-key': id, 'x-request-id': id, 'x-price-version': quote.price.version,
        },
        body: JSON.stringify({ model, messages, ...(maxOutput === '' ? {} : { max_tokens: Number(maxOutput) }), stream: true }),
      });
      received = true;
      if (!response.ok) {
        const raw = await response.text();
        if (gatewayErrorCode(raw) === 'policy_stale') {
          setReceipt(null);
          setTurns(previous => previous.filter(turn => turn.id !== id));
          setInput(prompt);
          setError(gatewayFailureMessage(raw));
          return;
        }
        throw new Error(gatewayFailureMessage(raw));
      }
      if (!response.body) throw new Error('响应流不可用');
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '', text = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('event: error')) throw new Error('响应中断，请核对调用记录。');
          const delta = streamDelta(line);
          if (delta) { text += delta; update(id, { reply: text }); }
        }
      }
      update(id, { state: 'done' });
      setReceipt(previous => previous ? { ...previous, state: 'done' } : previous);
      try {
        const relations = await callRelations(id);
        if (relations.original) setSettled({ actual: relations.original.actualAmount, reserved: relations.original.admission?.reservedAmount ?? 0 });
      } catch { /* the receipt keeps the reserved amount until the record is readable */ }
    } catch (cause) {
      const aborted = controller.signal.aborted;
      const uncertain = (started && !received) || aborted;
      const message = aborted ? '已取消。用量未完整返回时保留预占并进入待核对。'
        : cause instanceof Error ? cause.message : '请求失败';
      update(id, { state: uncertain ? 'unknown' : 'error', message });
      setReceipt(previous => previous ? { ...previous, state: 'unknown' } : previous);
      setError(message);
    } finally {
      if (controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 350));
      await onRefresh();
      setBusy(false);
      abort.current = null;
    }
  }

  const showingQuote = !busy && !receipt && quote !== null;
  const ticketState = busy ? 'pending'
    : quote?.decision === 'deny' ? 'deny'
    : quote?.decision === 'allow' && !receipt ? 'allow'
    : receipt ? (receipt.state === 'done' ? 'settled' : 'unknown')
    : 'pending';
  const ticketAmount = receipt
    ? (settled?.actual ?? receipt.reservedAmount)
    : (quote?.decision === 'allow' ? quote.reservedAmount : undefined);
  const ticketTone = ticketState === 'deny' ? 'bad' : ticketState === 'allow' ? 'ok' : ticketState === 'settled' ? 'teal' : 'neutral';

  const content = <div className="online">
    <section className="card online-settings" aria-labelledby="online-settings-title">
      <div className="card-head"><h2 id="online-settings-title">会话设置</h2></div>
      <div className="card-body">
        <Field label="使用用途" required htmlFor="online-purpose">
          <Select id="online-purpose" value={purpose.id} disabled={busy}
            options={allPurposes.map(item => ({ value: item.id, label: item.name }))}
            onChange={value => {
              nav.setPurposeId(value); setQuote(null); setReceipt(null); setSettled(null); setError('');
            }} />
        </Field>
        <Field label="模型" required htmlFor="online-model" help={selected ? undefined : '当前用途没有可直接使用的对话模型。'}>
          <Select id="online-model" value={selected ? model : ''} disabled={busy} emptyText="当前用途没有可用的对话模型"
            options={models.map(item => ({
              value: item.modelId,
              label: `${item.name} · ${STATUS_LABEL[item.status] ?? item.status}`,
            }))}
            onChange={value => {
              setModel(value); setQuote(null); setReceipt(null); setSettled(null); setError('');
            }} />
        </Field>
        {!models.length && nonChatCount > 0 && <div className="notice is-info" style={{ marginBottom: 12 }}>
          当前用途有 {nonChatCount} 个非对话多模态模型。
          <button type="button" className="link-btn" onClick={() => onNavigate('multimodal')}>前往多模态工作台 →</button>
        </div>}
        <Field label="最多输出 Token（可选）" htmlFor="online-max" help="留空使用上游默认值，仍受管理员设置的输出限制约束。">
          <input id="online-max" className="input" type="number" min={1} inputMode="numeric" disabled={busy} value={maxOutput}
            onChange={event => { setMaxOutput(event.target.value); setQuote(null); setReceipt(null); setSettled(null); }} />
        </Field>
        <div className="online-facts">
          <span>用途总余额<b>{money(purpose.availableAmount)}</b></span>
          <span>当前模型可用<b>{money(selectedAvailable)}</b></span>
          <span>单次可用上限<b>{money(selectedSingleLimit)}</b></span>
          <span>可用来源<b>{selectedSourceText}</b></span>
        </div>
        {hasSharedBatchWarning && <p className="secondary" style={{ fontSize: 12, margin: '8px 0' }}>
          提示：同一额度批次可能被多个模型共享，单次调用只能由单个有效批次扣费。
        </p>}
        <button type="button" className="btn btn-block" onClick={() => { nav.setPurposeId(purpose.id); onNavigate('quota'); }}>查看我的额度</button>
        <p className="secondary section-note">对话内容仅保留在当前浏览器会话中，刷新页面不会保留；完整请求与费用可在调用记录追溯。</p>
      </div>
    </section>

    <section className="card online-main" aria-label="在线对话">
      <div className="thread" ref={threadRef} aria-live="polite">
        {turns.length === 0 && <EmptyState icon="spark" title="直接发起一次调用"
          actions={<div className="row example-row">
            {EXAMPLES.map(example => <button key={example} type="button" className="chip-example" onClick={() => {
              setInput(example); setReceipt(null); setSettled(null); inputRef.current?.focus();
            }}>{example}</button>)}
          </div>}>
          不需要先创建密钥。发送前会显示预占金额、来源和价格版本。
        </EmptyState>}
        {turns.map(turn => <Fragment key={turn.id}>
          <div className="turn turn-user">
            <span className="turn-meta">你</span>
            <div className="bubble">{turn.prompt}</div>
          </div>
          {turn.state === 'error' || turn.state === 'unknown' ? (
            <div className="turn turn-assistant turn-error">
              <span className="turn-meta">{turn.modelName} · {turn.state === 'error' ? '调用失败' : '结果待确认'}</span>
              <div className="bubble">
                <div>{turn.message}</div>
                {turn.state === 'unknown' && <div className="cell-sub" style={{ marginTop: 6 }}>
                  本次请求状态尚未确认，请先核对调用记录，避免重复发送导致重复扣费。
                </div>}
                <div style={{ marginTop: 6 }}>
                  <button type="button" className="link-btn" onClick={() => nav.navigate('calls', { space: 'personal', targetId: turn.id })}>
                    核对本次调用 →
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="turn turn-assistant" data-turn={turn.state === 'streaming' ? 'streaming' : undefined}>
              <span className="turn-meta">
                {turn.modelName}
                {turn.state === 'done' && <> · <button type="button" className="link-btn" onClick={() => nav.navigate('calls', { space: 'personal', targetId: turn.id })}>核对本次调用</button></>}
              </span>
              <div className="bubble">{turn.reply}{turn.state === 'streaming' && <span className="caret" aria-hidden="true" />}</div>
            </div>
          )}
        </Fragment>)}
      </div>

      <div className="ticket" aria-label="本次准入" aria-live="polite">
        <div className="ticket-head">
          <Pill tone={ticketTone}>{ticketLabel(ticketState)}</Pill>
          {ticketAmount !== undefined && <span className="ticket-amount">{ticketState === 'allow' || ticketState === 'pending' ? `${money(ticketAmount)} 预占` : money(ticketAmount)}</span>}
          {ticketState === 'pending' && !busy && <span className="secondary">输入后自动预估</span>}
          {ticketState === 'settled' && <span className="secondary">已按实际用量结算</span>}
          {ticketState === 'unknown' && <span className="secondary">请核对调用记录确认最终扣费</span>}
        </div>
        {showingQuote && quote?.decision === 'allow' && <div className="ticket-rows">
          <div className="ticket-row"><span>来源</span><b>{quote.sourceName ?? '未标注'}</b></div>
          <div className="ticket-row"><span>估算</span><b>输入 {quote.estimatedInputTokens} · 输出 {quote.estimatedOutputTokens} Token</b></div>
          <div className="ticket-row"><span>价格</span><b>版本 {quote.price?.version ?? '未知'}{quote.maxOutputTokens === undefined ? ' · 上游默认输出上限' : ` · 生成上限 ${quote.maxOutputTokens} Token`}</b></div>
          {quote.price?.pricingWindow && <div className="ticket-row"><span>计费时段</span><b>{pricingWindowLabel(quote.price.pricingWindow)}</b></div>}
        </div>}
        {receipt && <div className="ticket-rows">
          <div className="ticket-row"><span>来源</span><b>{receipt.sourceName ?? '未标注'}</b></div>
          <div className="ticket-row"><span>请求编号</span><b className="mono">{receipt.requestId}</b></div>
          {settled && <div className="ticket-row"><span>预占 / 差额</span><b>{money(settled.reserved)} / {money(settled.actual - settled.reserved)}</b></div>}
          {receipt.state !== 'done' && <div className="ticket-row"><span>状态</span><b>{receipt.state === 'streaming' ? '正在生成，用量完成后结算' : '结果未确认，可能进入待核对'}</b></div>}
        </div>}
        {receipt && (ticketState === 'settled' || ticketState === 'unknown') && <div className="ticket-actions">
          <button type="button" className="btn btn-sm" onClick={() => nav.navigate('calls', { space: 'personal', targetId: receipt.requestId })}>
            {ticketState === 'settled' ? '查看调用记录' : '核对调用记录'}
          </button>
        </div>}
        {quote?.decision === 'deny' && <div className="ticket-rows">
          <div className="ticket-row"><span>原因</span><b>{quote.reasonMessage || DENY[quote.reasonCode] || quote.reasonCode}</b></div>
        </div>}
        {quote?.decision === 'deny' && <div className="ticket-actions">
          {(quote.reasonCode === 'quota_insufficient' || quote.reasonCode === 'no_quota') && (
            <button type="button" className="btn btn-sm" onClick={() => { nav.setPurposeId(purpose.id); onNavigate('quota'); }}>查看我的额度</button>
          )}
          {(quote.reasonCode === 'quota_insufficient' || quote.reasonCode === 'request_limit_exceeded') && (
            <button type="button" className="btn btn-sm" onClick={() => document.querySelector<HTMLInputElement>('#online-max')?.focus()}>降低输出上限</button>
          )}
          {['price_unconfigured', 'model_unavailable', 'not_open'].includes(quote.reasonCode) && (
            <button type="button" className="btn btn-sm" onClick={() => onNavigate('available')}>查看可用模型</button>
          )}
        </div>}
      </div>

      {error && <div className="notice is-danger composer-notice" role="alert">{error}</div>}

      <form className="composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <label className="sr-only" htmlFor="online-input">消息内容</label>
        <textarea id="online-input" className="textarea" ref={inputRef} value={input} disabled={busy}
          placeholder="描述任务或提出问题。发送前会先显示预占与来源。"
          onChange={event => {
            setInput(event.target.value);
            setError('');
            if (receipt) { setReceipt(null); setSettled(null); }
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }} />
        <div className="composer-side">
          <span className="composer-hint">Enter 发送 · Shift+Enter 换行</span>
          {busy
            ? <button type="button" className="btn btn-danger" onClick={() => abort.current?.abort()}>取消</button>
            : <button type="submit" className="btn btn-primary" disabled={!selected || quote?.decision !== 'allow' || !input.trim()}>
              <Icon name="spark" size={15} />发送
            </button>}
        </div>
      </form>
    </section>
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav">
      <AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />
      <div>{head}{content}</div>
    </div>
    : <div>{head}{content}</div>;
}

function ticketLabel(state: string): string {
  return state === 'allow' ? '可调用' : state === 'deny' ? '不可调用' : state === 'settled' ? '已结算'
    : state === 'unknown' ? '结果未确认' : '等待预估';
}

function isChat(data: PlatformSnapshot, modelId: string): boolean {
  return (data.definitions.find(definition => definition.modelId === modelId)?.kind ?? 'chat') === 'chat';
}
