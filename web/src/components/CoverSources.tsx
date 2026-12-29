import { useEffect, useState } from 'react';
import { Button, Input } from 'antd';
import { api } from '../api/client';
import type { BodyImage } from '../api/types';

type Pick = (src: string, file?: File) => void;

function Candidate({ item, filePath, index, disabled, onPick }: {
  item: BodyImage;
  filePath: string;
  index: number;
  disabled: boolean;
  onPick: Pick;
}) {
  const [file, setFile] = useState<File>();
  const [src, setSrc] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const label = item.alt || item.src.split(/[\\/]/).pop()?.split('?')[0] || `图片 ${index}`;

  useEffect(() => {
    if (/^https?:\/\//i.test(item.src)) {
      setSrc(item.src);
      return;
    }
    let disposed = false;
    let url = '';
    api.previewCover(filePath, item.src).then(blob => {
      if (disposed) return;
      const image = new File([blob], item.src.split(/[\\/]/).pop()!, { type: blob.type });
      setFile(image);
      url = URL.createObjectURL(image);
      setSrc(url);
    }).catch(() => { if (!disposed) setState('failed'); });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [filePath, item.src]);

  return (
    <button type="button" className="cover-candidate" title={item.src}
      disabled={disabled || state !== 'ready'} aria-label={`选择第 ${index} 张图片 ${label}`}
      onClick={() => onPick(item.src, file)}>
      {src && state !== 'failed'
        ? <img src={src} alt="" referrerPolicy="no-referrer"
            onLoad={() => setState('ready')} onError={() => setState('failed')} />
        : <span>{state === 'failed' ? '无法预览' : '加载中…'}</span>}
      <span>{index}. {label}</span>
    </button>
  );
}

export function BodyGallery({ filePath, disabled, onPick }: {
  filePath: string;
  disabled: boolean;
  onPick: Pick;
}) {
  const [items, setItems] = useState<BodyImage[]>();
  const [error, setError] = useState('');
  const [start, setStart] = useState(0);
  // Bound the number of full-resolution images decoded at once.
  const size = 6;
  useEffect(() => {
    let disposed = false;
    api.bodyImages(filePath).then(images => {
      if (!disposed) setItems(images);
    }).catch(err => { if (!disposed) setError(err.message); });
    return () => { disposed = true; };
  }, [filePath]);

  if (error) return <p role="alert">{error}</p>;
  if (!items) return <p role="status">正在读取正文图片…</p>;
  if (!items.length) return <p>正文里没有可选的 Markdown 图片，可从电脑上传或输入图片链接。</p>;
  return (
    <>
      <p>点击图片设为封面，正文保留原图。</p>
      <div className="cover-gallery">
        {items.slice(start, start + size).map((item, i) => (
          <Candidate key={item.src} item={item} index={start + i + 1}
            filePath={filePath} disabled={disabled} onPick={onPick} />
        ))}
      </div>
      {items.length > size && (
        <div className="cover-pages">
          <Button size="small" disabled={disabled || !start} onClick={() => setStart(start - size)}>上一页</Button>
          <span>{start + 1}–{Math.min(items.length, start + size)} / {items.length}</span>
          <Button size="small" disabled={disabled || start + size >= items.length} onClick={() => setStart(start + size)}>下一页</Button>
        </div>
      )}
    </>
  );
}

export function CoverLink({ disabled, onPick }: { disabled: boolean; onPick: (src: string) => void }) {
  const [value, setValue] = useState('');
  const [preview, setPreview] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed' | 'invalid'>('idle');
  function checkLink() {
    const src = value.trim();
    if (!/^https?:\/\//i.test(src) || !URL.canParse(src)) return setState('invalid');
    const url = new URL(src);
    if (url.username || url.password) return setState('invalid');
    setState('loading');
    setPreview(url.href);
  }
  return (
    <>
      <p>请输入无需登录即可访问的图片直链。发布时会重新读取该链接。</p>
      <div className="cover-url">
        <Input autoFocus aria-label="图片链接" placeholder="https://example.com/cover.jpg"
          value={value} disabled={disabled} allowClear
          onChange={e => { setValue(e.target.value); setPreview(''); setState('idle'); }}
          onPressEnter={e => { if (!e.nativeEvent.isComposing && !preview) checkLink(); }} />
        {state === 'ready'
          ? <Button type="primary" disabled={disabled} onClick={() => onPick(preview)}>用作封面</Button>
          : <Button disabled={disabled || !value.trim()} loading={state === 'loading'} onClick={checkLink}>预览链接</Button>}
      </div>
      {state === 'invalid' && <p role="alert">请输入不含用户名和密码的 HTTP 或 HTTPS 图片链接。</p>}
      {state === 'failed' && <p role="alert">无法加载图片，请检查链接或改用本地图片。</p>}
      {preview && <div className="cover-preview">
        <img key={preview} src={preview} alt="链接封面预览" referrerPolicy="no-referrer"
          onLoad={() => setState('ready')} onError={() => { setPreview(''); setState('failed'); }} />
      </div>}
    </>
  );
}
