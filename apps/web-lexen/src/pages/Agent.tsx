import { useEffect, useRef, useState } from 'react';
import type { ManagedAgentView, PlatformSnapshot } from '@ai-gateway/contracts';
import { api, ApiError } from '../api';
import { AreaNav, EmptyState, Modal, PageHead, Pill } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { todayStamp } from '../format';

const endpoint = '/api/v1/platform/agent-instances';
const statuses: Record<string, string> = {
  running: '可使用', stopped: '已停止', provisioning: '正在启动', stopping: '正在停止', failed: '需要恢复',
};
interface Message { role: 'user' | 'assistant'; text: string }

export function AgentPage({ data, page, space, onNavigate, onRefresh, onToast }: {
  data: PlatformSnapshot; page: string; space: Space;
  onNavigate: (page: string) => void; onRefresh: () => Promise<boolean>; onToast: (message: string) => void;
}) {
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [view, setView] = useState<ManagedAgentView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [chatting, setChatting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [text, setText] = useState('');
  const [threadId, setThreadId] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [confirm, setConfirm] = useState<'stop' | 'rotate-key' | null>(null);
  const abort = useRef<AbortController | null>(null);
  const alive = useRef(true);

  const instance = view?.instance;
  const ready = Boolean(view?.enabled && instance?.status === 'running' && instance.key?.status === 'active');
  const needsRecovery = Boolean(instance && (instance.status === 'failed' || (instance.status === 'running' && !ready)));

  const statusText = busy
    ? '处理中…'
    : !instance
      ? '未启动'
      : needsRecovery
        ? '需要恢复'
        : (statuses[instance.status] ?? '待确认');

  async function load() {
    setLoading(true); setError('');
    try {
      const next = await api<ManagedAgentView>(`${endpoint}/self`);
      if (alive.current) setView(next);
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message : 'Agent 状态读取失败');
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) await onRefresh();
    } finally {
      if (alive.current) setLoading(false);
    }
  }

  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; abort.current?.abort(); };
  }, []);

  async function change(action: 'ensure' | 'stop' | 'rotate-key') {
    if (busy || chatting) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const path = action === 'ensure' ? 'self/ensure' : `${instance!.id}/${action}`;
      const next = await api<ManagedAgentView>(`${endpoint}/${path}`, { idempotencyKey: crypto.randomUUID() });
      if (alive.current) {
        setView(next);
        const msg = action === 'stop' ? 'Agent 已停止，专用密钥已吊销。' : action === 'rotate-key' ? '专用密钥已轮换并立即生效。' : 'Agent 已就绪。';
        setNotice(msg);
        onToast(msg);
      }
    } catch (cause) {
      if (cause instanceof ApiError && [401, 403].includes(cause.status)) {
        await onRefresh();
      } else {
        try {
          const latest = await api<ManagedAgentView>(`${endpoint}/self`);
          if (alive.current) setView(latest);
        } catch { /* keep error visible */ }
      }
      if (alive.current) setError(cause instanceof Error ? cause.message : '操作失败，请核对最新实例状态后重试。');
    } finally {
      if (alive.current) { setBusy(false); setConfirm(null); }
    }
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || chatting || busy || !text.trim()) return;
    const controller = new AbortController();
    abort.current = controller;
    const input = text.trim();
    setText(''); setChatting(true); setError(''); setNotice('');
    setMessages(m => [...m.slice(-48), { role: 'user', text: input }, { role: 'assistant', text: '' }]);
    let done = false;
    try {
      const res = await fetch(`${endpoint}/self/chat`, {
        method: 'POST', credentials: 'include', signal: controller.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: input, ...(threadId ? { threadId } : {}) }),
      });
      if (!res.ok) {
        if ([401, 403].includes(res.status)) await onRefresh();
        let serverMsg = '';
        try {
          const body = await res.json() as { message?: string | string[] };
          serverMsg = Array.isArray(body.message) ? body.message.join('；') : (body.message ?? '');
        } catch { /* ignore non-JSON */ }
        throw new Error(serverMsg || (res.status === 409 ? 'Agent 状态已变化或任务仍在进行。' : '任务暂时无法发送，请稍后重试。'));
      }
      if (!res.body) throw new Error('响应流不可用');
      const reader = res.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const frame = JSON.parse(line.slice(5)) as { type: string; threadId?: string; content?: string; message?: string; cancelled?: boolean };
          if (!alive.current) continue;
          if (frame.type === 'session' && frame.threadId) setThreadId(frame.threadId);
          else if (frame.type === 'token' && frame.content) {
            setNotice('');
            setMessages(m => m.map((msg, i) => i === m.length - 1 ? { ...msg, text: msg.text + frame.content } : msg));
          } else if (frame.type === 'tool') setNotice('Agent 正在调用工具…');
          else if (frame.type === 'error' && frame.message) setError(frame.message);
          else if (frame.type === 'done') { done = true; setNotice(frame.cancelled ? '任务已取消，已产生用量仍会结算。' : '任务已完成，费用可在调用记录查看。'); }
        }
      }
      if (!done && !controller.signal.aborted) throw new Error('响应已中断，请查看调用记录。');
    } catch (cause) {
      if (alive.current) setError(controller.signal.aborted ? '已请求取消，已产生用量仍会结算。' : cause instanceof Error ? cause.message : '任务失败');
    } finally {
      abort.current = null;
      if (alive.current) { setChatting(false); await onRefresh(); }
    }
  }

  const content = <div className="stack">
    <PageHead icon="bot" title="在线 Agent" sub="使用个人额度完成多步任务，每次模型调用均按平台规则预占结算并可在调用记录追溯。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />个人空间<span className="meta-right">{todayStamp()}</span></div>}
      actions={<button type="button" className="btn" disabled={loading || busy || chatting} onClick={() => void load()}><Icon name="refresh" size={15} />刷新状态</button>} />

    <section className="card">
      <div className="card-head">
        <h2>实例状态</h2>
        {view?.enabled && <Pill tone={ready ? 'ok' : needsRecovery ? 'bad' : 'warn'}>{statusText}</Pill>}
        {instance?.key && <span className="card-sub mono">专用密钥 {instance.key.masked}</span>}
      </div>
      <div className="card-body">
        {loading && <p className="secondary" role="status">正在读取 Agent 实例状态…</p>}
        {!loading && view && !view.enabled && <div className="notice is-warn">当前环境暂未开放在线 Agent，请联系平台管理员。</div>}
        {!loading && needsRecovery && <div className="notice is-warn" style={{ marginBottom: 12 }} role="alert">
          当前 Agent 实例状态异常或专用密钥已失效，请点击「恢复并重启 Agent」重新拉起实例并签发有效专用密钥。
        </div>}
        {!loading && view?.enabled && <div className="row" style={{ flexWrap: 'wrap' }}>
          {!ready && <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void change('ensure')}>
            {busy ? '启动中…' : needsRecovery ? '恢复并重启 Agent' : instance ? '重新启动 Agent' : '启动 Agent'}
          </button>}
          {ready && <>
            <button type="button" className="btn btn-danger" disabled={busy || chatting} onClick={() => setConfirm('stop')}>停止 Agent</button>
            <button type="button" className="btn btn-danger" disabled={busy || chatting} onClick={() => setConfirm('rotate-key')}>轮换专用密钥</button>
          </>}
          <button type="button" className="btn" onClick={() => onNavigate('quota')}>查看个人额度</button>
          <button type="button" className="btn" onClick={() => onNavigate('calls')}>查看调用记录</button>
        </div>}
        {error && <div className="notice is-danger" style={{ marginTop: 12 }} role="alert">{error}</div>}
        {notice && <div className="notice is-info" style={{ marginTop: 12 }} role="status">{notice}</div>}
      </div>
    </section>

    {ready && <section className="card online-main">
      <div className="card-head">
        <h2>当前会话</h2>
        <div className="card-actions">
          <button type="button" className="btn btn-sm" disabled={chatting || busy || !messages.length} onClick={() => {
            setThreadId(undefined); setMessages([]); setError(''); setNotice('已开始新会话。');
          }}>新建会话</button>
        </div>
      </div>
      <div className="thread" aria-live="polite">
        {!messages.length && <EmptyState icon="bot" title="描述你的任务目标">Agent 会分步调用工具与模型，费用按个人额度实时结算。</EmptyState>}
        {messages.map((m, idx) => <div key={idx} className={`turn ${m.role === 'user' ? 'turn-user' : 'turn-assistant'}`}>
          <span className="turn-meta">{m.role === 'user' ? '你' : 'Agent'}</span>
          <div className="bubble">{m.text || (chatting && idx === messages.length - 1 ? '正在处理…' : '—')}</div>
        </div>)}
      </div>
      <form className="composer" onSubmit={e => void send(e)}>
        <textarea className="textarea" aria-label="Agent 任务内容" required value={text} disabled={chatting || busy}
          placeholder="描述任务内容（最多 16000 字）…"
          onChange={e => setText(e.target.value.slice(0, 16000))} />
        <div className="composer-side">
          <span className="composer-hint">取消任务时，已产生的模型调用仍会按实际用量结算。</span>
          {chatting
            ? <button type="button" className="btn btn-danger" onClick={() => abort.current?.abort()}>取消任务</button>
            : <button type="submit" className="btn btn-primary" disabled={busy || !text.trim()}>发送任务</button>}
        </div>
      </form>
    </section>}

    {confirm && <Modal title={confirm === 'stop' ? '停止在线 Agent' : '轮换专用密钥'} icon="shield" tone="danger" size="sm" onClose={() => !busy && setConfirm(null)}
      footer={<div className="foot-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => setConfirm(null)}>返回</button>
        <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void change(confirm)}>
          {busy ? '处理中…' : confirm === 'stop' ? '确认停止' : '确认轮换'}
        </button>
      </div>}>
      <div className="stack">
        <p>{confirm === 'stop'
          ? '停止后将吊销专用密钥，Agent 无法继续发起调用；历史调用记录与你的个人额度不会受影响，重新启动时将签发新密钥。'
          : '旧专用密钥将立即失效并替换为新密钥。若轮换期间发生异常，可点击「恢复并重启 Agent」重新拉起并签发有效密钥。'}</p>
      </div>
    </Modal>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} /><div>{content}</div></div>
    : content;
}
