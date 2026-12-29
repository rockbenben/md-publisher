import { useState } from 'react';
import { Button, Modal } from 'antd';
import { FileSearchOutlined } from '@ant-design/icons';
import type { ManuscriptReport, PublishSelection } from '../api/types';
import { api } from '../api/client';

export default function Preflight({ selection, disabled }: { selection: PublishSelection; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [reports, setReports] = useState<ManuscriptReport[]>([]);
  const [error, setError] = useState('');
  const flagged = reports.filter(r => r.notes.length);

  async function check() {
    setChecking(true);
    setOpen(true);
    setError('');
    setReports([]);
    try {
      setReports(await api.preflight(selection));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setChecking(false);
    }
  }

  return (
    <>
      <button disabled={disabled || checking || !selection.filePaths.length} onClick={check}>
        <FileSearchOutlined /> 发布前检查
      </button>
      <Modal title="发布前检查" open={open} width={580} onCancel={() => setOpen(false)}
        footer={<Button type="primary" onClick={() => setOpen(false)}>返回稿件</Button>}>
        {checking && <p role="status">正在检查选中的稿件…</p>}
        {error && <p role="alert">{error}</p>}
        {!!reports.length && <>
          <p role="status">共 {reports.length} 篇稿件，{flagged.length} 篇需要留意</p>
          <div className="report-list">
            {[...flagged, ...reports.filter(r => !r.notes.length)].map(r => (
              <div key={r.filePath}>
                <strong>{r.title}</strong>
                <div className="manuscript__path" title={r.filePath}>{r.filePath}</div>
                {r.notes.map((note, i) => <div className="report-note" key={i}>{note}</div>)}
                <div>本地图片 {r.local} 张 · 网络图片 {r.remote} 张</div>
              </div>
            ))}
          </div>
          <p>仅检查本地文件可读性和稿件内容。未访问图片链接或平台，图片上传情况请在编辑器中确认。</p>
        </>}
      </Modal>
    </>
  );
}
