import { Button, Switch, Tooltip } from 'antd';
import { SendOutlined } from '@ant-design/icons';

export default function ActionsBar({
  canPublish,
  isPublishing,
  loginChecking,
  articleCount,
  bodyCoverCount,
  platformCount,
  autoCover,
  removeCoverImg,
  onPublish,
  onCloseBrowser,
  onAutoCover,
  onRemoveCoverImg,
}: {
  canPublish: boolean;
  isPublishing: boolean;
  loginChecking: boolean;
  articleCount: number;
  bodyCoverCount: number;
  platformCount: number;
  autoCover: boolean;
  removeCoverImg: boolean;
  onPublish: () => void;
  onCloseBrowser: () => void;
  onAutoCover: (v: boolean) => void;
  onRemoveCoverImg: (v: boolean) => void;
}) {
  const ready = articleCount > 0 && platformCount > 0;
  // The wait is per (article, platform) pair, not per article: four articles
  // to ten platforms is forty editors. `editors` is what the warning names.
  const editors = articleCount * platformCount;

  return (
    <div className="actions">
      <div className="dispatch-meta">
        {ready ? (
          <>
            <div>
              <b>{articleCount}</b> 篇稿件 <span className="arrow">→</span> <b>{platformCount}</b> 个平台
            </div>
            <div className="dispatch-meta__note">仅填写编辑器，需在各平台手动发布</div>
            {(articleCount > 20 || editors > 30) && (
              <div className="dispatch-meta__note dispatch-meta__note--warn">
                将逐个打开 {editors} 个平台编辑器，可能需要较长时间；可先少选几篇稿件或少选几个平台。
              </div>
            )}
          </>
        ) : (
          <span className="dispatch-meta--hint">{!articleCount ? '请选择稿件' : '请选择平台'}</span>
        )}
        {bodyCoverCount > 0 && (
          <div role="status" className={removeCoverImg ? 'dispatch-meta__note dispatch-meta__note--warn' : 'dispatch-meta__note'}>
            {bodyCoverCount} 篇稿件用首图作封面，{removeCoverImg ? '将从正文移除首图' : '正文保留首图'}
          </div>
        )}
      </div>

      <div className="options">
        {/* The Tooltip wraps the Switch itself, not the <label>: a label is not
            focusable, so a wrapper Tooltip never opened for keyboard users.
            Default trigger is hover-only — add focus explicitly. */}
        <label className="option">
          <Tooltip title="带裁剪步骤的平台（少数派 / 微信 / 什么值得买 / X）自动确认封面裁剪；知乎、掘金直接上传，不受影响" trigger={['hover', 'focus']}>
            <Switch size="small" checked={autoCover} onChange={onAutoCover} aria-label="封面自动确认" />
          </Tooltip>
          封面自动确认
        </label>
        <label className="option">
          <Tooltip title="开启后，填入编辑器时会移除用作封面的第一张独立成行的图片。教程配图建议保留。已指定 cover 的稿件不受影响。" trigger={['hover', 'focus']}>
            <Switch size="small" checked={removeCoverImg} onChange={onRemoveCoverImg} aria-label="正文去除首图" />
          </Tooltip>
          正文去除首图
        </label>
      </div>

      <Tooltip title="关闭自动化 Chrome 释放资源；其中已填写但还没发布的平台页面也会关闭（不影响本页）">
        <Button onClick={onCloseBrowser} disabled={isPublishing || loginChecking}>关闭浏览器</Button>
      </Tooltip>
      <button
        className="dispatch-btn"
        onClick={onPublish}
        disabled={!canPublish}
        aria-busy={isPublishing}
      >
        <SendOutlined />
        <span className="dispatch-btn__label">{isPublishing ? '填写中…' : loginChecking ? '检测登录中…' : '开始填写'}</span>
      </button>
    </div>
  );
}
