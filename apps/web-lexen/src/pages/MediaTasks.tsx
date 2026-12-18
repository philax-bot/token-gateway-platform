import { useEffect, useState } from 'react';
import type { MediaTask, MediaTaskPage, PlatformSnapshot } from '@ai-gateway/contracts';
import { gatewayBaseUrl, gatewayFailureMessage, onlineCredential, queryMediaTasks } from '../api';
import { downloadBlob } from '../media-result';
import { AreaNav, EmptyState, Modal, ModelIdentity, PageHead, Pill } from '../ui';
import { Icon } from '../icons';
import { areaOf, pageBadges, type Space } from '../nav';
import { useNav } from '../nav-context';
import { dateTime, safeMediaUrl, todayStamp } from '../format';

const statuses: Record<MediaTask['status'], string> = {
  submitting: '提交中', queued: '排队中', in_progress: '生成中', completed: '已完成', failed: '失败', cancelled: '已取消',
};
const toneOf = (s: MediaTask['status']): 'ok' | 'bad' | 'warn' | 'neutral' =>
  s === 'completed' ? 'ok' : s === 'failed' ? 'bad' : s === 'cancelled' ? 'neutral' : 'warn';

export function MediaTasksPage({ data, page, space, active, onNavigate, onToast }: {
  data: PlatformSnapshot; page: string; space: Space; active: boolean;
  onNavigate: (page: string) => void; onToast: (message: string) => void;
}) {
  const nav = useNav();
  const area = areaOf(page, space);
  const badges = pageBadges(data);
  const [result, setResult] = useState<MediaTaskPage | null>(null);
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);
  const [cancelling, setCancelling] = useState<MediaTask | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [downloading, setDownloading] = useState('');

  useEffect(() => {
    if (!active || paused) return;
    const timer = window.setInterval(() => setTick(v => v + 1), 5000);
    return () => window.clearInterval(timer);
  }, [active, paused]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    setBusy(true);
    queryMediaTasks({ limit: 50, cursor })
      .then(res => { if (alive) { setResult(res); setError(''); } })
      .catch(cause => { if (alive) setError(cause instanceof Error ? cause.message : '视频任务读取失败'); })
      .finally(() => { if (alive) setBusy(false); });
    return () => { alive = false; };
  }, [active, cursor, tick, data.revision]);

  async function download(task: MediaTask) {
    if (downloading) return;
    setDownloading(task.id);
    setError('');
    try {
      const purpose = data.purposes.find(item => item.id === task.purposeId);
      if (!purpose) throw new Error('当前用途已不可用，请核对权限或使用对应应用 Key 获取。');
      const cred = await onlineCredential({ purpose: purpose.purpose, projectId: purpose.projectId });
      const res = await fetch(`${gatewayBaseUrl}/v1/videos/${encodeURIComponent(task.id)}/content`, { headers: { authorization: `Bearer ${cred.token}` } });
      if (!res.ok) throw new Error(gatewayFailureMessage(await res.text()));
      const blob = await res.blob();
      downloadBlob(blob, `${task.id}.mp4`);
      setNotice(`已开始下载视频 ${task.id}.mp4`);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '视频下载失败';
      setError(msg);
      onToast(msg);
    } finally {
      setDownloading('');
    }
  }

  async function confirmCancel() {
    if (!cancelling || cancelBusy) return;
    setCancelBusy(true);
    setError('');
    try {
      const purpose = data.purposes.find(item => item.id === cancelling.purposeId);
      if (!purpose) throw new Error('当前用途已不可用，不能取消该任务。');
      const cred = await onlineCredential({ purpose: purpose.purpose, projectId: purpose.projectId });
      const res = await fetch(`${gatewayBaseUrl}/v1/videos/${encodeURIComponent(cancelling.id)}/cancel`, { method: 'POST', headers: { authorization: `Bearer ${cred.token}` } });
      if (!res.ok) throw new Error(gatewayFailureMessage(await res.text()));
      setNotice('已向供应商请求取消，最终状态以后台查询为准。');
      onToast('已向供应商请求取消，最终状态以后台查询为准。');
      setCancelling(null);
      setTick(v => v + 1);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '取消请求失败';
      setError(msg);
      onToast(msg);
      setCancelling(null);
    } finally {
      setCancelBusy(false);
    }
  }

  const content = <div className="stack">
    <PageHead icon="video" title="视频任务中心" sub="视频生成为异步任务：提交后后台持续查询进度，关闭页面不会中断任务。"
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">{todayStamp()}</span></div>}
      actions={<>
        <button type="button" className="btn" onClick={() => setPaused(p => !p)}>{paused ? '恢复自动刷新' : '暂停刷新'}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => setTick(v => v + 1)}><Icon name="refresh" size={15} />刷新</button>
        <button type="button" className="btn btn-primary" onClick={() => nav.navigate('multimodal', { space: 'personal' })}>发起多模态调用</button>
      </>} />

    {nav.targetId && <div className="notice is-info" role="status">
      本次提交任务 <code className="mono">{nav.targetId}</code> 已定位，后台将每 5 秒自动更新进度。
      <button type="button" className="link-btn" onClick={nav.clearTarget}>关闭提示</button>
    </div>}
    {notice && <div className="notice is-ok" role="status">{notice}</div>}
    {error && <div className="notice is-danger" role="alert">{error}{result ? '（下方保留上次读取结果。）' : ''}</div>}

    <section className="card">
      <div className="card-head">
        <h2>异步视频任务</h2>
        <span className="card-sub">{result ? `读取于 ${dateTime(result.collectedAt)}` : '正在读取…'}</span>
      </div>
      <div className="card-body tight">
        {result && result.items.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">任务 / 模型</th><th scope="col">状态 / 进度</th><th scope="col">用途 / 服务 / 模型池</th><th scope="col">费用状态</th><th scope="col">提交 / 结束</th><th scope="col" className="col-actions">操作</th></tr></thead>
          <tbody>{result.items.map(task => {
            const def = data.definitions.find(m => m.modelId === task.modelId);
            const done = task.status === 'completed' && task.canDownload;
            const extUrl = done && task.externalDownload && typeof task.result?.url === 'string' ? safeMediaUrl(task.result.url) : null;
            const cancelRequested = Boolean(task.result?.cancel_requested);
            const cancellationUnknown = Boolean(task.result?.cancel_uncertain);
            const cancelBlocked = cancelRequested && !cancellationUnknown;
            const highlighted = nav.targetId === task.id;
            return <tr key={task.id} className={highlighted ? 'is-row-selected' : undefined}>
              <td>
                <ModelIdentity kind="video" name={def?.name ?? task.modelId} modelId={task.modelId} />
                <div className="cell-sub mono">任务 {task.id} · 请求 {task.requestId}</div>
              </td>
              <td>
                <Pill tone={toneOf(task.status)}>{statuses[task.status]}</Pill>
                <div className="cell-sub">
                  {typeof task.result?.progress === 'number' ? `进度 ${task.result.progress}%` : '进度未知'}
                  {task.errorCode ? ` · ${task.errorCode}` : ''}
                  {cancellationUnknown ? ' · 取消结果待确认，可刷新后重试' : cancelRequested ? ' · 已请求取消' : ''}
                </div>
              </td>
              <td>
                <div className="cell-main">{data.purposes.find(p => p.id === task.purposeId)?.name ?? (task.purpose === 'application' ? '应用任务' : '其他范围')}</div>
                <div className="cell-sub">{task.serviceName ?? '来源未采集'}{task.poolName ? ` · ${task.poolName}` : ''}</div>
              </td>
              <td><Pill tone={task.reservationStatus === 'pending_review' ? 'warn' : task.settled ? 'ok' : 'neutral'}>
                {task.reservationStatus === 'pending_review' ? '待核对' : task.settled ? '已结算' : '预占中'}
              </Pill></td>
              <td><div className="mono">{dateTime(task.createdAt)}</div><div className="cell-sub mono">{task.finishedAt ? dateTime(task.finishedAt) : '进行中'}</div></td>
              <td className="col-actions"><div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                {done && extUrl && <a className="link-btn" href={extUrl} target="_blank" rel="noopener noreferrer">打开结果</a>}
                {done && !extUrl && task.purpose !== 'application' && <button type="button" className="link-btn" disabled={downloading === task.id} onClick={() => void download(task)}>
                  {downloading === task.id ? '下载中…' : '下载视频'}
                </button>}
                {done && !extUrl && task.purpose === 'application' && <span className="cell-sub" title="应用任务请使用对应应用 Key 下载">使用应用 Key</span>}
                {task.canCancel && (cancelBlocked
                  ? <button type="button" className="link-btn" disabled title="取消请求已提交">取消请求已提交</button>
                  : <button type="button" className="link-btn is-danger" onClick={() => setCancelling(task)}>
                    {cancellationUnknown ? '重新请求取消' : '取消任务'}
                  </button>)}
                <button type="button" className="link-btn" onClick={() => nav.navigate('calls', { space, filter: { requestId: task.requestId } })}>调用记录</button>
              </div></td>
            </tr>;
          })}</tbody>
        </table></div> : result ? <EmptyState icon="video" title="还没有视频任务"
          actions={<button type="button" className="btn btn-primary" onClick={() => nav.navigate('multimodal', { space: 'personal' })}>前往多模态工作台</button>}>
          提交视频生成任务后，进度、下载与结算状态会汇总在这里。
        </EmptyState> : <p className="empty-note">正在读取视频任务…</p>}
      </div>
    </section>

    {(cursor || result?.nextCursor) && <div className="row">
      {cursor && <button type="button" className="btn btn-sm" onClick={() => setCursor(undefined)}>返回最新</button>}
      {result?.nextCursor && <button type="button" className="btn btn-sm" onClick={() => setCursor(result.nextCursor!)}>加载更早任务</button>}
    </div>}

    {cancelling && <Modal title="请求供应商取消视频任务" icon="video" tone="danger" size="sm" onClose={() => !cancelBusy && setCancelling(null)}
      footer={<div className="foot-actions">
        <button type="button" className="btn" disabled={cancelBusy} onClick={() => setCancelling(null)}>返回</button>
        <button type="button" className="btn btn-danger" disabled={cancelBusy} onClick={() => void confirmCancel()}>{cancelBusy ? '请求中…' : '确认请求取消'}</button>
      </div>}>
      <p>将请求供应商停止任务 <code className="mono">{cancelling.id}</code>。已产生的费用仍按实际用量结算，用量未知时进入待核对。</p>
    </Modal>}
  </div>;

  return area && area.pages.length > 1
    ? <div className="page-with-nav"><AreaNav area={area} page={page} badges={badges} onNavigate={onNavigate} />{content}</div>
    : content;
}
