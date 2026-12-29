import { GithubOutlined, HistoryOutlined, PoweroffOutlined, SendOutlined, SettingOutlined } from '@ant-design/icons';
import BrandMark from './BrandMark';

const tabs = [
  { id: 'publish', label: '发 布', Icon: SendOutlined },
  { id: 'history', label: '历史记录', Icon: HistoryOutlined },
  { id: 'settings', label: '设 置', Icon: SettingOutlined },
] as const;

export type Tab = typeof tabs[number]['id'];

export default function Masthead({
  connected,
  today,
  tab,
  onTab,
  onShutdown,
}: {
  connected: boolean;
  today: string;
  tab: Tab;
  onTab: (t: Tab) => void;
  onShutdown: () => void;
}) {
  return (
    <header className="masthead">
      <div className="masthead__brand">
        <BrandMark size={36} />
        <h1 className="brand__word">md-publisher</h1>
      </div>

      <nav className="nav" role="tablist" aria-label="主视图切换">
        {tabs.map(({ id: t, label, Icon }, i, all) => (
          <button
            key={t}
            id={`tab-${t}`}
            role="tab"
            aria-selected={tab === t}
            aria-controls={`panel-${t}`}
            // A tablist is a single tab stop; arrows move between its tabs.
            // Without this all buttons land in the tab order and the pattern
            // is only half-implemented.
            tabIndex={tab === t ? 0 : -1}
            className={`nav__tab${tab === t ? ' nav__tab--active' : ''}`}
            onClick={() => onTab(t)}
            onKeyDown={(e) => {
              const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
              if (!dir) return;
              e.preventDefault();
              const next = all[(i + dir + all.length) % all.length].id;
              onTab(next);
              document.getElementById(`tab-${next}`)?.focus();
            }}
          >
            <Icon aria-hidden="true" />
            {label}
          </button>
        ))}
      </nav>

      <div className="masthead__meta">
        <span className="meta__date">{today}</span>
        <span className="wire" title="实时连接状态 (SSE)">
          <span className={`wire__dot${connected ? ' wire__dot--on' : ''}`} />
          {connected ? '已连接' : '未连接'}
        </span>
        <a
          className="meta__link"
          href="https://github.com/rockbenben/md-publisher"
          target="_blank"
          rel="noopener"
          title="GitHub"
          aria-label="在 GitHub 打开 md-publisher 仓库"
        >
          <GithubOutlined />
        </a>
        <button className="meta__exit" onClick={onShutdown} title="退出 md-publisher">
          <PoweroffOutlined /> 退出
        </button>
      </div>
    </header>
  );
}
