import { Icon } from '../icons';
import { EmptyState, PageHead } from '../ui';
import { IMPLEMENTED, PAGES, pageLabel, type Space } from '../nav';
import { legacyWebUrl } from '../api';

export function MigratingPage({ page, space, onNavigate }: { page: string; space: Space; onNavigate: (page: string) => void }) {
  const def = PAGES[page];
  const allIds = Object.keys(PAGES);
  const doneLabels = allIds.filter(id => IMPLEMENTED.has(id)).map(id => pageLabel(id));
  const pendingLabels = allIds.filter(id => !IMPLEMENTED.has(id)).map(id => pageLabel(id));

  return <div className="migrating">
    <PageHead icon={def?.icon ?? 'grid'} title={pageLabel(page)} sub={def?.lede}
      meta={<div className="page-meta"><span className="meta-dot" aria-hidden="true" />{space === 'operations' ? '运营空间' : '个人空间'}<span className="meta-right">迁移中</span></div>} />
    <div className="card">
      <EmptyState icon="layers" title="这一页还没有迁移到青蓝界面" actions={<>
        <a className="btn btn-primary" href={legacyWebUrl} target="_blank" rel="noreferrer">
          <Icon name="external" size={15} />在旧界面处理
        </a>
        <button type="button" className="btn" onClick={() => onNavigate(space === 'operations' ? 'overview' : 'home')}>回到已迁移页面</button>
      </>}>
        新界面按页面逐批迁移：业务数据、权限和命令沿用同一个工作区，这里的按钮只会打开旧入口，不会产生第二套数据。
      </EmptyState>
    </div>
    <div className="card">
      <div className="card-head">
        <h2>迁移进度</h2>
        <span className="card-sub">已完成 {doneLabels.length} / {allIds.length} 页</span>
      </div>
      <div className="card-body">
        <div className="planned">
          {doneLabels.map(label => <span key={`done-${label}`}><i className="is-done" aria-hidden="true" />{label}<span className="tag">已迁移</span></span>)}
          {pendingLabels.map(label => <span key={`next-${label}`}><i aria-hidden="true" />{label}<span className="tag">待迁移</span></span>)}
        </div>
      </div>
    </div>
  </div>;
}
