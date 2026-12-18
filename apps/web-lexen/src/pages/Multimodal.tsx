import { useEffect, useRef, useState } from 'react';
import { MODEL_KINDS, type ModelKind, type PlatformSnapshot } from '@ai-gateway/contracts';
import { api, gatewayBaseUrl, gatewayErrorCode, gatewayFailureMessage, onlineCredential, type OnlineQuote } from '../api';
import { AreaNav, EmptyState, Field, PageHead, Pill } from '../ui';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { money } from '../format';
import { MediaResultView } from '../media-result';
import { pricingWindowLabel } from '../time-pricing';

type MediaKind = Exclude<ModelKind, 'chat'>;
const MAX_ASR_BYTES = 19 * 1024 * 1024;
const paths: Record<MediaKind, string> = {
  embeddings: 'embeddings', rerank: 'rerank', image: 'images/generations',
  asr: 'audio/transcriptions', tts: 'audio/speech', video: 'videos',
};
const kindOrder: MediaKind[] = ['image', 'embeddings', 'rerank', 'asr', 'tts', 'video'];
const kindHints: Record<MediaKind, string> = {
  image: '填写生成提示词与数量；支持预览与下载图片。',
  embeddings: '一行一条文本，批量编码为向量。',
  rerank: '一条检索查询 + 候选文档，返回相关性排序与得分。',
  asr: '上传音频文件（最大 19 MiB），通过网关转发识别。',
  tts: '填写朗读文字与音色，返回音频播放器与下载。',
  video: '提交异步任务，后台持续查询进度，关闭页面不会中断。',
};
const STATUS_LABEL: Record<string, string> = {
  ready: '可使用', quota_insufficient: '额度不足', no_quota: '无有效额度',
  model_unavailable: '模型暂不可用', price_unconfigured: '价格未确认', not_open: '未开通模型',
};

export function MultimodalPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [kind, setKind] = useState<MediaKind>('image');
  const purpose = data.purposes.find(item => item.id === nav.purposeId) ?? data.purposes[0];
  const models = (purpose?.models ?? []).filter(item => (data.definitions.find(d => d.modelId === item.modelId)?.kind ?? 'chat') === kind);
  const [model, setModel] = useState('');
  const [text, setText] = useState('');
  const [documents, setDocuments] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [voice, setVoice] = useState('alloy');
  const [file, setFile] = useState<File | null>(null);
  const [quote, setQuote] = useState<OnlineQuote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertainLocked, setUncertainLocked] = useState(false);
  const [output, setOutput] = useState<{
    kind: MediaKind;
    result: Record<string, unknown>;
    documents?: string[];
    audioUrl?: string;
    requestId: string;
  } | null>(null);
  const [receipt, setReceipt] = useState<{ requestId: string; sourceName?: string; reservedAmount?: number; state: 'done' | 'unknown' } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string>('');

  useEffect(() => () => {
    abort.current?.abort();
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
  }, []);

  useEffect(() => {
    const req = nav.multimodalRequest;
    if (!req || busy) return;
    if (req.purposeId) nav.setPurposeId(req.purposeId);
    if (req.kind && req.kind !== 'chat') setKind(req.kind as MediaKind);
    if (req.modelId) setModel(req.modelId);
    setQuote(null); setReceipt(null); setError('');
    nav.consumeMultimodalRequest();
  }, [nav.multimodalRequest?.token, busy]);

  useEffect(() => {
    if (busy) return;
    setModel(current => models.some(m => m.modelId === current) ? current : models.find(m => m.status === 'ready')?.modelId ?? models[0]?.modelId ?? '');
    setQuote(null); setError('');
  }, [purpose?.id, kind, busy]);

  const selected = models.find(m => m.modelId === model);

  function resetQuote() { setQuote(null); setReceipt(null); setError(''); }

  function replaceAudioUrl(nextUrl: string) {
    if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    audioUrlRef.current = nextUrl;
  }

  async function estimate(event: React.FormEvent) {
    event.preventDefault();
    if (!purpose || !selected || busy || uncertainLocked) return;
    setBusy(true); setError(''); setQuote(null);
    try {
      if (kind === 'asr') {
        if (!file) throw new Error('请选择音频文件。');
        if (file.size > MAX_ASR_BYTES) throw new Error('音频文件大小超过 19 MiB 上限，请压缩或裁剪后重试。');
      }
      if ((kind === 'image' || kind === 'video') && (!Number.isInteger(Number(quantity)) || Number(quantity) < 1)) {
        throw new Error(kind === 'image' ? '图片数量需为正整数。' : '视频时长需为正整数秒。');
      }
      const quoteText = kind === 'rerank' ? `${text}\n${documents}` : kind === 'asr' ? '' : text;
      const estimatedUnits = kind === 'image' || kind === 'video' ? Number(quantity) : kind === 'tts' ? Array.from(text).length : undefined;
      const value = await api<OnlineQuote>('/api/v1/platform/quote', {
        purpose: purpose.purpose, projectId: purpose.projectId, model,
        messages: [{ role: 'user', content: quoteText }], estimatedUnits,
      });
      setQuote(value);
      if (value.decision !== 'allow') setError(value.reasonMessage || '当前用途无法调用该模型，请核对余额或开放范围。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '预估失败');
    } finally {
      setBusy(false);
    }
  }

  async function execute() {
    if (!purpose || !selected || quote?.decision !== 'allow' || !quote.price || busy || uncertainLocked) return;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    const snapKind = kind;
    const snapDocs = kind === 'rerank' ? documents.split('\n').filter(l => l.trim()) : undefined;
    abort.current = controller;
    setBusy(true); setError(''); setOutput(null); replaceAudioUrl('');
    setReceipt({ requestId: id, sourceName: quote.sourceName, reservedAmount: quote.reservedAmount, state: 'unknown' });
    let started = false;
    let received = false;
    try {
      const cred = await onlineCredential({ purpose: purpose.purpose, projectId: purpose.projectId });
      const headers: Record<string, string> = {
        authorization: `Bearer ${cred.token}`, 'x-request-id': id, 'idempotency-key': id, 'x-price-version': quote.price.version,
      };
      let body: BodyInit;
      if (snapKind === 'asr') {
        if (!file || file.size > MAX_ASR_BYTES) throw new Error('请选择不超过 19 MiB 的音频文件。');
        const form = new FormData();
        form.set('model', model);
        form.set('file', file);
        body = form;
      } else {
        headers['Content-Type'] = 'application/json';
        const payload: Record<string, unknown> = { model };
        if (snapKind === 'embeddings') payload.input = text.split('\n').filter(l => l.trim());
        if (snapKind === 'rerank') Object.assign(payload, { query: text, documents: snapDocs });
        if (snapKind === 'image') Object.assign(payload, { prompt: text, n: Number(quantity) });
        if (snapKind === 'video') Object.assign(payload, { prompt: text, seconds: Number(quantity) });
        if (snapKind === 'tts') Object.assign(payload, { input: text, voice, response_format: 'wav' });
        body = JSON.stringify(payload);
      }
      started = true;
      const res = await fetch(`${gatewayBaseUrl}/v1/${paths[snapKind]}`, { method: 'POST', body, headers, signal: controller.signal });
      received = true;
      if (!res.ok) {
        const raw = await res.text();
        if (gatewayErrorCode(raw) === 'policy_stale') {
          setReceipt(null);
          setError(gatewayFailureMessage(raw));
          return;
        }
        throw new Error(gatewayFailureMessage(raw));
      }
      if (snapKind === 'tts') {
        const blobUrl = URL.createObjectURL(await res.blob());
        replaceAudioUrl(blobUrl);
        setOutput({ kind: snapKind, result: { format: 'wav', voice }, audioUrl: blobUrl, requestId: id });
      } else {
        const json = await res.json() as Record<string, unknown>;
        setOutput({ kind: snapKind, result: json, documents: snapDocs, requestId: id });
      }
      setReceipt(prev => prev ? { ...prev, state: 'done' } : prev);
      await onRefresh();
      onToast(snapKind === 'video' ? '视频任务已提交，可在视频任务中心跟踪进度。' : '多模态调用已完成。');
    } catch (cause) {
      if (started && !received) {
        setUncertainLocked(true);
        setError('请求已发出但未收到完整响应。为避免重复扣费，已锁定再次提交，请先核对调用记录后再决定是否继续。');
      } else {
        setError(cause instanceof Error ? cause.message : '调用失败');
      }
    } finally {
      setBusy(false); setQuote(null); abort.current = null;
    }
  }

  const head = <PageHead icon="image" title="多模态工作台" sub="用同一份额度处理图片、向量、重排、语音与异步视频生成，先预估再执行。"
    actions={<button type="button" className="btn" onClick={() => onNavigate('media-tasks')}>视频任务中心</button>} />;

  if (!purpose) {
    const empty = <div className="stack">{head}<div className="card"><EmptyState icon="image" title="当前没有可用用途"
      actions={<button type="button" className="btn" onClick={() => onNavigate('quota')}>查看我的额度</button>}>
      开通模型与额度后即可使用多模态工作台。
    </EmptyState></div></div>;
    return area && area.pages.length > 1
      ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{empty}</div></div>
      : empty;
  }

  const ticketState = busy ? 'pending'
    : receipt ? (receipt.state === 'done' ? 'settled' : 'unknown')
    : quote?.decision === 'deny' ? 'deny'
    : quote?.decision === 'allow' ? 'allow'
    : 'pending';

  const content = <div className="stack">
    {head}

    <div className="segmented" role="group" aria-label="选择模态类型">
      {kindOrder.map(item => <button key={item} type="button" aria-pressed={kind === item}
        className={kind === item ? 'is-active' : ''} disabled={busy} onClick={() => { setKind(item); resetQuote(); }}>
        {MODEL_KINDS[item]}
      </button>)}
    </div>

    {uncertainLocked && receipt && <div className="notice is-danger" role="alert">
      <b>防止重复扣费保护</b>：请求 <code className="mono">{receipt.requestId}</code> 结果尚未确认，已暂时锁定新提交。
      <div className="row-actions" style={{ marginTop: 8 }}>
        <button type="button" className="btn btn-sm" onClick={() => nav.navigate('calls', { space: 'personal', targetId: receipt.requestId })}>核对调用记录</button>
        <button type="button" className="btn btn-sm" onClick={() => { setUncertainLocked(false); setError(''); }}>已核对，允许新请求</button>
      </div>
    </div>}

    <div className="online">
      <section className="card online-settings">
        <div className="card-head"><h2>调用参数</h2><span className="card-sub">{kindHints[kind]}</span></div>
        <div className="card-body">
          <form onSubmit={e => void estimate(e)}>
            <fieldset disabled={busy || uncertainLocked} style={{ border: 'none', padding: 0, margin: 0 }}>
              <Field label="使用用途" required htmlFor="mm-purpose">
                <Select id="mm-purpose" value={purpose.id} disabled={busy || uncertainLocked}
                  options={data.purposes.map(item => ({ value: item.id, label: item.name }))}
                  onChange={value => { nav.setPurposeId(value); resetQuote(); }} />
              </Field>
              <Field label="模型" required htmlFor="mm-model" help={!models.length ? '当前用途暂无此类开放模型。' : undefined}>
                <Select id="mm-model" value={selected ? model : ''} disabled={busy || uncertainLocked} emptyText="当前用途暂无此类开放模型"
                  options={models.map(item => ({ value: item.modelId, label: `${item.name} · ${STATUS_LABEL[item.status] ?? item.status}` }))}
                  onChange={value => { setModel(value); resetQuote(); }} />
              </Field>
              {!models.length && <div className="notice is-warn" style={{ marginBottom: 12 }}>
                当前用途尚未开放「{MODEL_KINDS[kind]}」模型。可切换其他用途或前往「可用模型」查看开放范围。
              </div>}
              {kind === 'asr' ? <Field label="音频文件" required htmlFor="mm-file" help="支持常见音频格式，文件不超过 19 MiB。">
                <input id="mm-file" className="input" type="file" accept="audio/*" onChange={e => {
                  const picked = e.target.files?.[0] ?? null;
                  setFile(picked);
                  resetQuote();
                  if (picked && picked.size > MAX_ASR_BYTES) setError('所选音频文件超过 19 MiB，请更换较小的文件。');
                }} />
              </Field> : <Field label={kind === 'rerank' ? '检索查询' : kind === 'embeddings' ? '待编码文本（每行一条）' : kind === 'tts' ? '朗读文字' : '生成提示词'} required htmlFor="mm-text">
                <textarea id="mm-text" className="textarea" value={text} onChange={e => { setText(e.target.value); resetQuote(); }} />
              </Field>}
              {kind === 'rerank' && <Field label="候选文档（每行一条）" required htmlFor="mm-docs">
                <textarea id="mm-docs" className="textarea" value={documents} onChange={e => { setDocuments(e.target.value); resetQuote(); }} />
              </Field>}
              {(kind === 'image' || kind === 'video') && <Field label={kind === 'image' ? '图片数量（1–10）' : '视频时长（秒）'} required htmlFor="mm-qty">
                <input id="mm-qty" className="input" type="number" min={1} max={kind === 'image' ? 10 : undefined} value={quantity} onChange={e => { setQuantity(e.target.value); resetQuote(); }} />
              </Field>}
              {kind === 'tts' && <Field label="音色标识" required htmlFor="mm-voice">
                <input id="mm-voice" className="input" value={voice} onChange={e => { setVoice(e.target.value); resetQuote(); }} />
              </Field>}
              {selected && <div className="online-facts">
                <span>适用余额<b>{money(selected.availableAmount)}</b></span>
                <span>单次上限<b>{money(selected.largestBatchAmount)}</b></span>
              </div>}
              <div className="row">
                <button type="submit" className="btn" disabled={busy || uncertainLocked || !selected || selected.status !== 'ready'}>预估费用</button>
                {quote?.decision === 'allow' && <button type="button" className="btn btn-primary" disabled={busy || uncertainLocked} onClick={() => void execute()}>
                  {kind === 'video' ? '提交视频任务' : '执行调用'}
                </button>}
              </div>
            </fieldset>
          </form>
        </div>
      </section>

      <section className="card online-main">
        <div className="card-head"><h2>准入与结果</h2></div>
        <div className="card-body stack">
          <div className="ticket" style={{ margin: 0 }}>
            <div className="ticket-head">
              <Pill tone={ticketState === 'deny' ? 'bad' : ticketState === 'allow' ? 'ok' : ticketState === 'settled' ? 'teal' : 'neutral'}>
                {ticketState === 'allow' ? '可调用' : ticketState === 'deny' ? '不可调用' : ticketState === 'settled' ? '已完成' : ticketState === 'unknown' ? '结果待确认' : '等待预估'}
              </Pill>
              {(receipt?.reservedAmount ?? quote?.reservedAmount) !== undefined && (
                <span className="ticket-amount">
                  {ticketState === 'settled'
                    ? `${money(receipt?.reservedAmount ?? quote?.reservedAmount)}（结算以调用记录为准）`
                    : `${money(receipt?.reservedAmount ?? quote?.reservedAmount)} 预占`}
                </span>
              )}
            </div>
            {(receipt || quote?.decision === 'allow') && <div className="ticket-rows">
              <div className="ticket-row"><span>来源</span><b>{receipt?.sourceName ?? quote?.sourceName ?? '未标注'}</b></div>
              {quote?.estimatedUnits !== undefined && <div className="ticket-row"><span>预估用量</span><b className="mono">{quote.estimatedUnits}</b></div>}
              {quote?.price && <div className="ticket-row"><span>价格版本</span><b className="mono">v{quote.price.version}</b></div>}
              {quote?.price?.pricingWindow && <div className="ticket-row"><span>计费时段</span><b>{pricingWindowLabel(quote.price.pricingWindow)}</b></div>}
              {receipt && <div className="ticket-row"><span>请求编号</span><b className="mono">{receipt.requestId}</b></div>}
            </div>}
            {receipt && <div className="ticket-actions">
              <button type="button" className="btn btn-sm" onClick={() => nav.navigate('calls', { space: 'personal', targetId: receipt.requestId })}>
                {ticketState === 'settled' ? '查看调用记录' : '核对调用记录'}
              </button>
            </div>}
          </div>

          {error && <div className="notice is-danger" role="alert">{error}</div>}
          {output && <MediaResultView
            kind={output.kind}
            result={output.result}
            audioUrl={output.audioUrl}
            documents={output.documents}
            requestId={output.requestId}
            onOpenMediaTasks={taskId => nav.navigate('media-tasks', { targetId: taskId })}
            onToast={onToast}
          />}
          {!output && <p className="secondary">填写参数并预估后即可执行；生成结果、下载入口与请求编号会展示在这里。</p>}
        </div>
      </section>
    </div>
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content;
}
