import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from 'antd';
import { PictureOutlined, UploadOutlined } from '@ant-design/icons';
import { BodyGallery, CoverLink } from './CoverSources';
import { api } from '../api/client';
import type { Article, CoverChoice } from '../api/types';

export default function CoverPicker({ article, choice, disabled, onChange }: {
  article: Article;
  choice?: CoverChoice;
  disabled: boolean;
  onChange: (path: string, choice?: CoverChoice) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'current' | 'body' | 'link'>('current');
  const source = choice ? choice.source : article.usesBodyCover ? '正文首图' : article.cover ? '指定封面' : '添加封面';
  const path = choice ? choice.file?.name || choice.id : article.cover;

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { rootMargin: '120px' });
    observer.observe(button.current!);
    return () => observer.disconnect();
  }, []);

  // Keep full-size local blobs only for rows near the viewport or in the dialog.
  const active = visible || open;
  useEffect(() => {
    setFailed(false);
    setSrc('');
    if (!active || (!choice && !article.cover)) return;
    if (!choice?.file && path && /^https?:\/\//i.test(path)) {
      setSrc(path);
      return;
    }
    let disposed = false;
    let url = '';
    (choice?.file ? Promise.resolve(choice.file) : api.previewCover(article.filePath)).then((blob) => {
      if (disposed) return;
      url = URL.createObjectURL(blob);
      setSrc(url);
    }).catch(() => { if (!disposed) setFailed(true); });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [article, choice, active, path]);

  function selectRemote(id: string, source: '正文选图' | '图片链接') {
    setError('');
    onChange(article.filePath, { id, source });
    setMode('current');
  }

  async function replace(file: File, source: CoverChoice['source'] = '手动封面') {
    setError('');
    if (file.size > 20 * 1024 * 1024) return setError('请选择不超过 20 MB 的图片');
    setBusy(true);
    try {
      const image = new Image();
      image.src = URL.createObjectURL(file);
      try {
        await image.decode();
      } catch {
        setError('无法读取图片，请重新选择');
        return;
      } finally {
        URL.revokeObjectURL(image.src);
      }
      const { id } = await api.uploadCover(file);
      onChange(article.filePath, { id, file, source });
      setMode('current');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const preview = src && !failed
    ? <img key={src} src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    : <PictureOutlined />;

  return (
    <>
      <button ref={button} type="button" className="cover-picker" disabled={disabled}
        aria-label={`管理封面 ${article.title}`} title="预览或更换封面"
        onClick={() => { setError(''); setMode('current'); setOpen(true); }}>
        {preview}
        <span>{failed ? '预览失败' : source}</span>
      </button>
      <Modal open={open} destroyOnHidden title="稿件封面" footer={null} centered width={540} closable={!busy}
        onCancel={() => { if (!busy) setOpen(false); }}>
        <div className="cover-title">{article.title}</div>
        <div className="cover-options">
          <Button disabled={busy || disabled} onClick={() => input.current?.click()} icon={<UploadOutlined />}>从电脑上传</Button>
          <Button disabled={busy || disabled} type={mode === 'body' ? 'primary' : 'default'}
            onClick={() => { setError(''); setMode('body'); }}>从正文选择</Button>
          <Button disabled={busy || disabled} type={mode === 'link' ? 'primary' : 'default'}
            onClick={() => { setError(''); setMode('link'); }}>输入图片链接</Button>
        </div>
        {mode === 'body' && (
          <BodyGallery filePath={article.filePath} disabled={busy || disabled}
            onPick={(src, file) => file ? void replace(file, '正文选图') : selectRemote(src, '正文选图')} />
        )}
        {mode === 'link' && <CoverLink disabled={busy || disabled} onPick={src => selectRemote(src, '图片链接')} />}
        {mode === 'current' && <>
          <div className="cover-preview">
            {preview}
            {(!src || failed) && <span>{failed ? '无法预览，可更换图片' : path ? '正在加载…' : '稿件暂无封面'}</span>}
          </div>
          <div className="cover-path">{path ? `${source} · ${path}` : '支持 JPG、PNG、WebP 和 GIF，最大 20 MB'}</div>
          <p>手动封面仅在当前页面生效，保留正文配图，不修改原文件。</p>
        </>}
        {busy && <p role="status">正在设置封面…</p>}
        {error && <p role="alert" className="scan-warning">{error}</p>}
        <input ref={input} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void replace(file);
          }} />
        <div className="cover-actions">
          {mode !== 'current' && <Button disabled={busy} onClick={() => {
            setError('');
            setMode('current');
          }}>返回当前封面</Button>}
          {mode === 'current' && choice && <Button disabled={disabled || busy} onClick={() => {
            setError('');
            onChange(article.filePath);
          }}>{article.cover ? '恢复原封面' : '移除封面'}</Button>}
          {mode === 'current' && <Button type="primary" disabled={busy} onClick={() => setOpen(false)}>完成</Button>}
        </div>
      </Modal>
    </>
  );
}
