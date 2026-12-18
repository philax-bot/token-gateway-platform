import { useEffect, useRef, useState } from 'react';
import { MODEL_KINDS, type ModelKind, type PlatformSnapshot } from '@ai-gateway/contracts';
import { api, gatewayBaseUrl, gatewayErrorCode, gatewayFailureMessage, onlineCredential, type OnlineQuote } from '../api';
import { AreaNav, EmptyState, Field, PageHead, Pill } from '../ui';
import { Select } from '../select';
import { areaOf, pageBadges, type Space } from '../nav';
import { money } from '../format';
import { pricingWindowLabel } from '../time-pricing';

type MediaKind = Exclude<ModelKind, 'chat'>;
const paths: Record<MediaKind, string> = {
  embeddings: 'embeddings', rerank: 'rerank', image: 'images/generations',
  asr: 'audio/transcriptions', tts: 'audio/speech', video: 'videos',
};
const kindOrder: MediaKind[] = ['image', 'embeddings', 'rerank', 'asr', 'tts', 'video'];
const kindHints: Record<MediaKind, string> = {
  image: '填写生成提示词与数量；返回图片地址或 Base64。',
  embeddings: '一行一条文本，批量编码为向量。',
  rerank: '一条检索查询 + 候选文档，返回相关性排序与得分。',
  asr: '上传音频文件，通过网关转发识别。',
  tts: '填写朗读文字与音色，返回音频播放器与下载。',
  video: '提交异步任务，后台持续查询进度，关闭页面不会中断。',
};

export function MultimodalPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [kind, setKind] = useState<MediaKind>('image');
  const [purposeId, setPurposeId] = useState(data.purposes[0]?.id ?? '');
  const purpose = data.purposes.find(item => item.id === purposeId) ?? data.purposes[0];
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
  const [result, setResult] = useState<Record<string, unknown> | null>(null);
  const [audioUrl, setAudioUrl] = useState('');
  const [receipt, setReceipt] = useState<{ requestId: string; sourceName?: string; reservedAmount?: number; state: 'done' | 'unknown' } | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);
  useEffect(() => {
    setModel(current => models.some(m => m.modelId === current) ? current : models.find(m => m.status === 'ready')?.modelId ?? models[0]?.modelId ?? '');
    setQuote(null); setError('');
  }, [purpose?.id, kind]);

  const selected = models.find(m => m.modelId === model);

  function resetQuote() { setQuote(null); setReceipt(null); setError(''); }

  async function estimate(event: React.FormEvent) {
    event.preventDefault();
    if (!purpose || !selected || busy) return;
    setBusy(true); setError(''); setQuote(null);
    try {
      if (kind === 'asr' && !file) throw new Error('请选择音频文件。');
      const quoteText = kind === 'rerank' ? `${text}\n${documents}` : kind === 'asr' ? '' : text;
      const estimatedUnits = kind === 'image' || kind === 'video' ? Number(quantity) : kind === 'tts' ? Array.from(text).length : undefined;
      const value = await api<OnlineQuote>('/api/v1/platform/quote', {
        purpose: purpose.purpose, projectId: purpose.projectId, model,
        messages: [{ role: 'user', content: quoteText }], estimatedUnits,
      });
      setQuote(value);
      if (value.decision !== 'allow') setError('当前用途无法调用该模型，请核对余额或开放范围。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '预估失败');
    } finally {
      setBusy(false);
    }
  }

  async function execute() {
    if (!purpose || !selected || quote?.decision !== 'allow' || !quote.price || busy) return;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true); setError(''); setResult(null); setAudioUrl('');
    setReceipt({ requestId: id, sourceName: quote.sourceName, reservedAmount: quote.reservedAmount, state: 'unknown' });
    try {
      const cred = await onlineCredential({ purpose: purpose.purpose, projectId: purpose.projectId });
      const headers: Record<string, string> = {
        authorization: `Bearer ${cred.token}`, 'x-request-id': id, 'idempotency-key': id, 'x-price-version': quote.price.version,
      };
      let body: BodyInit;
      if (kind === 'asr') {
        const form = new FormData();
        form.set('model', model);
        form.set('file', file!);
        body = form;
      } else {
        headers['Content-Type'] = 'application/json';
        const payload: Record<string, unknown> = { model };
        if (kind === 'embeddings') payload.input = text.split('\n').filter(l => l.trim());
        if (kind === 'rerank') Object.assign(payload, { query: text, documents: documents.split('\n').filter(l => l.trim()) });
        if (kind === 'image') Object.assign(payload, { prompt: text, n: Number(quantity) });
        if (kind === 'video') Object.assign(payload, { prompt: text, seconds: Number(quantity) });
        if (kind === 'tts') Object.assign(payload, { input: text, voice, response_format: 'wav' });
        body = JSON.stringify(payload);
      }
      const res = await fetch(`${gatewayBaseUrl}/v1/${paths[kind]}`, { method: 'POST', body, headers, signal: controller.signal });
      if (!res.ok) {
        const raw = await res.text();
        if (gatewayErrorCode(raw) === 'policy_stale') {
          setReceipt(null);
          setError(gatewayFailureMessage(raw));
          return;
        }
        throw new Error(gatewayFailureMessage(raw));
      }
      if (kind === 'tts') setAudioUrl(URL.createObjectURL(await res.blob()));
      else setResult(await res.json() as Record<string, unknown>);
      setReceipt(prev => prev ? { ...prev, state: 'done' } : prev);
      await onRefresh();
      onToast(kind === 'video' ? '视频任务已提交，可在视频任务中心跟踪进度。' : '多模态调用已完成。');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '调用失败');
    } finally {
      setBusy(false); setQuote(null); abort.current = null;
    }
  }

  const head = <PageHead icon="image" title="多模态工作台" sub="用同一份额度处理图片、向量、重排、语音与异步视频生成，先预估再执行。" />;

  if (!purpose) {
    const empty = <div className="stack">{head}<div className="card"><EmptyState icon="image" title="当前没有可用用途"
      actions={<button type="button" className="btn" onClick={() => onNavigate('quota')}>查看我的额度</button>}>
      开通模型与额度后即可使用多模态工作台。
    </EmptyState></div></div>;
    return area && area.pages.length > 1
      ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{empty}</div></div>
      : empty;
  }

  const ticketState = busy ? 'pending' : receipt ? (receipt.state === 'done' ? 'settled' : 'unknown') : quote?.decision === 'deny' ? 'deny' : quote?.decision === 'allow' ? 'allow' : 'pending';

  const content = <div className="stack">
    {head}

    <div className="segmented" role="tablist" aria-label="选择模态类型">
      {kindOrder.map(item => <button key={item} type="button" role="tab" aria-selected={kind === item}
        className={kind === item ? 'is-active' : ''} disabled={busy} onClick={() => { setKind(item); resetQuote(); }}>
        {MODEL_KINDS[item]}
      </button>)}
    </div>

    <div className="online">
      <section className="card online-settings">
        <div className="card-head"><h2>调用参数</h2><span className="card-sub">{kindHints[kind]}</span></div>
        <div className="card-body">
          <form onSubmit={e => void estimate(e)}>
            <Field label="使用用途" required htmlFor="mm-purpose">
              <Select id="mm-purpose" value={purpose.id}
                options={data.purposes.map(item => ({ value: item.id, label: item.name }))}
                onChange={value => { setPurposeId(value); resetQuote(); }} />
            </Field>
            <Field label="模型" required htmlFor="mm-model" help={!models.length ? '当前用途暂无此类开放模型。' : undefined}>
              <Select id="mm-model" value={selected ? model : ''} emptyText="当前用途暂无此类开放模型"
                options={models.map(item => ({ value: item.modelId, label: item.name }))}
                onChange={value => { setModel(value); resetQuote(); }} />
            </Field>
            {kind === 'asr' ? <Field label="音频文件" required htmlFor="mm-file" help="最大 19 MiB">
              <input id="mm-file" className="input" type="file" accept="audio/*" onChange={e => { setFile(e.target.files?.[0] ?? null); resetQuote(); }} />
            </Field> : <Field label={kind === 'rerank' ? '检索查询' : kind === 'embeddings' ? '待编码文本（每行一条）' : kind === 'tts' ? '朗读文字' : '生成提示词'} required htmlFor="mm-text">
              <textarea id="mm-text" className="textarea" value={text} onChange={e => { setText(e.target.value); resetQuote(); }} />
            </Field>}
            {kind === 'rerank' && <Field label="候选文档（每行一条）" required htmlFor="mm-docs">
              <textarea id="mm-docs" className="textarea" value={documents} onChange={e => { setDocuments(e.target.value); resetQuote(); }} />
            </Field>}
            {(kind === 'image' || kind === 'video') && <Field label={kind === 'image' ? '图片数量（1–10）' : '视频时长（秒）'} required htmlFor="mm-qty">
              <input id="mm-qty" className="input" type="number" min={1} max={kind === 'image' ? 10 : 60} value={quantity} onChange={e => { setQuantity(e.target.value); resetQuote(); }} />
            </Field>}
            {kind === 'tts' && <Field label="音色标识" required htmlFor="mm-voice">
              <input id="mm-voice" className="input" value={voice} onChange={e => { setVoice(e.target.value); resetQuote(); }} />
            </Field>}
            {selected && <div className="online-facts">
              <span>适用余额<b>{money(selected.availableAmount)}</b></span>
              <span>单次上限<b>{money(selected.largestBatchAmount)}</b></span>
            </div>}
            <div className="row">
              <button type="submit" className="btn" disabled={busy || !selected || selected.status !== 'ready'}>预估费用</button>
              {quote?.decision === 'allow' && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void execute()}>
                {kind === 'video' ? '提交视频任务' : '执行调用'}
              </button>}
            </div>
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
              {(receipt?.reservedAmount ?? quote?.reservedAmount) !== undefined && <span className="ticket-amount">{money(receipt?.reservedAmount ?? quote?.reservedAmount)} 预占</span>}
            </div>
            {(receipt || quote?.decision === 'allow') && <div className="ticket-rows">
              <div className="ticket-row"><span>来源</span><b>{receipt?.sourceName ?? quote?.sourceName ?? '未标注'}</b></div>
              {quote?.price && <div className="ticket-row"><span>价格版本</span><b className="mono">v{quote.price.version}</b></div>}
              {quote?.price?.pricingWindow && <div className="ticket-row"><span>计费时段</span><b>{pricingWindowLabel(quote.price.pricingWindow)}</b></div>}
              {receipt && <div className="ticket-row"><span>请求编号</span><b className="mono">{receipt.requestId}</b></div>}
            </div>}
          </div>

          {error && <div className="notice is-danger" role="alert">{error}</div>}
          {audioUrl && <audio controls src={audioUrl} style={{ width: '100%' }} />}
          {result && <div className="stack">
            {kind === 'video' && typeof result.id === 'string' && <div className="notice is-ok">
              视频任务已创建：<code className="mono">{result.id}</code>
              <button type="button" className="link-btn" onClick={() => onNavigate('media-tasks')}>查看进度 →</button>
            </div>}
            <pre className="code-block" style={{ maxHeight: 360 }}>{JSON.stringify(result, null, 2)}</pre>
          </div>}
          {!result && !audioUrl && <p className="secondary">填写参数并预估后即可执行；生成结果与请求编号会展示在这里。</p>}
        </div>
      </section>
    </div>
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content;
}
