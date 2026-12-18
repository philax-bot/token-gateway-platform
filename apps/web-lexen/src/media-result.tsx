import { useState } from 'react';
import type { ModelKind } from '@ai-gateway/contracts';
import { safeMediaUrl } from './format';

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function MediaResultView({ kind, result, audioUrl, documents, requestId, onOpenMediaTasks, onToast }: {
  kind: ModelKind;
  result: Record<string, unknown>;
  audioUrl?: string;
  documents?: string[];
  requestId?: string;
  onOpenMediaTasks?: (taskId: string) => void;
  onToast?: (msg: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  function downloadJson() {
    downloadBlob(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json;charset=utf-8' }), `${kind}-${requestId || 'result'}.json`);
  }

  let primary: React.ReactNode = null;

  if (kind === 'image') {
    const items = Array.isArray(result.data) ? result.data as { b64_json?: string; url?: string; revised_prompt?: string }[] : [];
    primary = items.length ? <div className="media-image-grid">
      {items.map((item, idx) => {
        const src = item.b64_json ? `data:image/png;base64,${item.b64_json}` : safeMediaUrl(item.url);
        return <figure key={idx} className="media-image-card">
          {src ? <img src={src} alt={item.revised_prompt || `生成图片 ${idx + 1}`} /> : <p className="secondary">图片地址不受支持</p>}
          <figcaption>
            <span>图片 {idx + 1}</span>
            {src && <a href={src} download={`image-${idx + 1}.png`} target="_blank" rel="noopener noreferrer" className="link-btn">打开或下载图片 {idx + 1}</a>}
          </figcaption>
        </figure>;
      })}
    </div> : <p className="secondary">未返回图片数据，可展开原始结果核对。</p>;
  } else if (kind === 'embeddings') {
    const rows = Array.isArray(result.data) ? result.data as { index?: number; embedding?: number[] }[] : [];
    const dim = rows[0]?.embedding?.length ?? 0;
    primary = <div className="stack">
      <p>共生成 <b className="mono">{rows.length}</b> 条向量，每条维度 <b className="mono">{dim}</b>。</p>
      {rows.length > 0 && <div className="table-scroll"><table>
        <thead><tr><th>序号</th><th>向量维度</th><th>前 6 维预览</th></tr></thead>
        <tbody>{rows.slice(0, 3).map((row, idx) => <tr key={row.index ?? idx}>
          <td className="mono">{row.index ?? idx}</td>
          <td className="mono">{row.embedding?.length ?? 0}</td>
          <td className="mono">{(row.embedding ?? []).slice(0, 6).map(v => Number(v).toFixed(4)).join(', ')}{(row.embedding?.length ?? 0) > 6 ? ' …' : ''}</td>
        </tr>)}</tbody>
      </table></div>}
    </div>;
  } else if (kind === 'rerank') {
    const rows = Array.isArray(result.results) ? result.results as { index: number; relevance_score: number; document?: { text?: string } | string }[] : [];
    primary = rows.length ? <ol className="rerank-list">
      {rows.map((row, idx) => {
        const score = Number(row.relevance_score ?? 0);
        const pct = Math.max(0, Math.min(100, score <= 1 ? score * 100 : score));
        const text = typeof row.document === 'string' ? row.document : row.document?.text ?? documents?.[row.index] ?? `文档 #${row.index}`;
        return <li key={`${row.index}-${idx}`} className="rerank-row">
          <div className="rerank-head">
            <span className="mono">#{idx + 1} · 原序号 {row.index}</span>
            <b className="mono">{score.toFixed(4)}</b>
          </div>
          <div className="rerank-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
          <p className="rerank-text">{text}</p>
        </li>;
      })}
    </ol> : <p className="secondary">未返回重排结果。</p>;
  } else if (kind === 'asr') {
    const text = typeof result.text === 'string' ? result.text : '';
    primary = <div className="stack">
      <div className="transcript-box">{text || '（转写文本为空）'}</div>
      <div className="inline-actions">
        <button type="button" className="btn btn-sm" disabled={!text} onClick={() => {
          navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            onToast?.('已复制转写文本');
            window.setTimeout(() => setCopied(false), 1800);
          }).catch(() => onToast?.('复制失败，请手动选中复制'));
        }}>{copied ? '已复制' : '复制转写文本'}</button>
        <span className="secondary">实际计费以音频时长结算为准。</span>
      </div>
    </div>;
  } else if (kind === 'tts') {
    primary = <div className="stack">
      {audioUrl ? <>
        <audio controls src={audioUrl} className="media-audio" />
        <div className="inline-actions">
          <a href={audioUrl} download={`${requestId || 'speech'}.wav`} className="btn btn-sm">下载音频</a>
          <span className="secondary">音频按合成字符数计费，离开页面后临时播放链接会释放。</span>
        </div>
      </> : <p className="secondary">未返回音频流。</p>}
    </div>;
  } else if (kind === 'video') {
    const taskId = typeof result.id === 'string' ? result.id : '';
    const status = typeof result.status === 'string' ? result.status : 'queued';
    primary = <div className="stack">
      <p>视频任务已提交：任务编号 <code className="mono">{taskId || '—'}</code> · 当前状态 <b>{status}</b>。</p>
      {onOpenMediaTasks && <div className="inline-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => onOpenMediaTasks(taskId)}>查看任务进度与结果</button>
      </div>}
    </div>;
  }

  return <div className="stack">
    {primary}
    <div className="inline-actions">
      <button type="button" className="btn btn-sm" onClick={downloadJson}>下载结果 JSON</button>
    </div>
    <details className="disclosure">
      <summary>查看原始结果与用量</summary>
      <pre className="code-block">{JSON.stringify(result, null, 2)}</pre>
    </details>
  </div>;
}
