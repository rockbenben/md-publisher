import { Button, Tooltip } from 'antd';
import { ExportOutlined, KeyOutlined, LoadingOutlined } from '@ant-design/icons';
import { AnimatePresence } from 'motion/react';
import type { DispatchInfo, LoginStatus, Platform } from '../api/types';
import SectionLabel from './SectionLabel';
import Postmark from './Postmark';

export default function Destinations({
  platforms,
  selected,
  loginStatus,
  dispatch,
  loginChecking,
  disabled,
  hasArticles,
  onToggle,
  onOpen,
  onCheckLogin,
}: {
  platforms: Platform[];
  selected: Set<string>;
  loginStatus: Record<string, LoginStatus>;
  dispatch: Record<string, DispatchInfo>;
  loginChecking: boolean;
  disabled: boolean;
  hasArticles: boolean;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
  onCheckLogin: () => void;
}) {
  const needsLogin = platforms.some(
    (p) => selected.has(p.id) && loginStatus[p.id]?.loggedIn !== true,
  );

  return (
    <section>
      <SectionLabel
        cn="选择平台"
        en={`已选 ${selected.size} / ${platforms.length}`}
        action={
          <Button
            size="small"
            icon={loginChecking ? <LoadingOutlined /> : <KeyOutlined />}
            disabled={loginChecking || disabled}
            onClick={onCheckLogin}
          >
            {loginChecking ? '检测中' : '检测登录'}
          </Button>
        }
      />

      <div className="dest-grid">
        {platforms.map((p) => {
          const ls = loginStatus[p.id];
          const info = dispatch[p.id];
          const sel = selected.has(p.id);
          const stamped = info?.status === 'done' || info?.status === 'review' || info?.status === 'error';
          return (
            <div
              key={p.id}
              className={`dest${sel ? ' dest--sel' : ''}${disabled ? ' dest--disabled' : ''}`}
              onClick={() => !disabled && onToggle(p.id)}
              role="checkbox"
              aria-checked={sel}
              aria-disabled={disabled}
              tabIndex={disabled ? -1 : 0}
              onKeyDown={(e) => {
                // Ignore the Enter/Space that confirms an IME candidate.
                if (e.target === e.currentTarget && !disabled && !e.nativeEvent.isComposing && (e.key === ' ' || e.key === 'Enter')) {
                  e.preventDefault();
                  onToggle(p.id);
                }
              }}
            >
              <div className="dest__row">
                <span className={`dest__tick${sel ? ' dest__tick--on' : ''}`} aria-hidden />
                {p.icon && <img className="dest__icon" src={p.icon} width={18} height={18} alt="" />}
                <span className="dest__name" title={p.name}>{p.name}</span>
              </div>

              <div className="dest__foot">
                {info?.status === 'skipped' ? (
                  <span className="dest__login dest__login--unknown">未执行</span>
                ) : info?.status === 'running' ? (
                  <span className="dest__login dest__login--run">
                    <LoadingOutlined /> 填写中
                  </span>
                ) : loginChecking && (!ls || ls.reason === 'unchecked') ? (
                  <span className="dest__login dest__login--unknown">检测中</span>
                ) : ls?.loggedIn === true ? (
                    <span className="dest__login dest__login--in" title={'上次检测：' + (ls.checkedAt ? new Date(ls.checkedAt).toLocaleString() : '')}>
                      <span className="dest__pip" /> {ls.username || '已登录'}
                    </span>
                ) : ls?.loggedIn === false ? (
                  <span className="dest__login dest__login--out">未登录</span>
                ) : (
                  <span className="dest__login dest__login--unknown"
                    title={ls?.reason === 'page-error' ? '页面加载失败，请重试' : ls?.reason === 'unexpected-page' ? '页面跳转异常，请手动核对' : ls?.reason === 'no-evidence' ? '未找到可靠的账号标识，请手动核对' : '尚未检测登录状态'}>
                    {ls?.reason && ls.reason !== 'unchecked' ? '待确认' : '未检测'}
                  </span>
                )}
              </div>

              {/* trigger includes focus: default is hover-only, so keyboard
                  users never saw the hint for this icon-only button. */}
              <Tooltip title="在自动化浏览器中打开" trigger={['hover', 'focus']}>
                <button
                  className="dest__open"
                  aria-label={`打开 ${p.name}`}
                  disabled={disabled || loginChecking}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(p.id);
                  }}
                >
                  <ExportOutlined />
                </button>
              </Tooltip>

              <AnimatePresence>
                {stamped && (
                  <div className="dest__stamp" key={info!.status}>
                    <Postmark
                      variant={info!.status === 'done' ? 'filled' : info!.status === 'review' ? 'review' : 'failed'}
                      label={p.name}
                      sub={info!.time || ''}
                      size={46}
                      rotate={-8}
                      animate
                    />
                  </div>
                )}
              </AnimatePresence>
            </div>
          );
        })}
      </div>

      {hasArticles && needsLogin && !disabled && (
        <p className="dest-hint">
          可先检测登录。状态待确认时，打开平台核对。
        </p>
      )}
    </section>
  );
}
