import { useCallback, useEffect, useRef, useState } from 'react';
import { App, Button, Empty, Input, Pagination, Select } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { api } from '../api/client';
import type { HistoryRow, Platform } from '../api/types';
import SectionLabel from './SectionLabel';

const labels = { filled: '已填入', review: '待确认', failed: '失败', cancelled: '已取消' };
const pageSize = 15;

function draftHint(ref: string) {
  return ref === 'unknown' ? '平台可能已有草稿' : '草稿编号 ' + ref;
}

function localDay(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export default function History({ platforms, publishing, loginChecking }: {
  platforms: Platform[];
  publishing: boolean;
  loginChecking: boolean;
}) {
  const { modal, message } = App.useApp();
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [platform, setPlatform] = useState('');
  const [status, setStatus] = useState('');
  const [date, setDate] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const data = await api.history();
      if (n === seq.current) { setRows(data); setError(''); }
    } catch (err) {
      if (n === seq.current) setError('读取历史失败：' + (err as Error).message);
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, []);
  useEffect(() => { if (!publishing) void refresh(); }, [publishing, refresh]);
  const name = (id: string) => platforms.find(p => p.id === id)?.name || id;
  const text = query.trim().toLowerCase();
  const filtered = rows.filter(r => (!platform || r.platformId === platform)
    && (!status || status === r.status) && (!date || localDay(r.at) === date)
    && (!text || (r.title + ' ' + r.filePath).toLowerCase().includes(text)));
  const failed = filtered.filter(r => r.retryable);
  const start = (page - 1) * pageSize;
  const disabled = publishing || loginChecking || busy || loading || !!error;

  async function retry(items: HistoryRow[]) {
    const hasDraft = items.some(r => r.draftRef);
    if (!await modal.confirm({
      title: '重试 ' + items.length + ' 个失败项？',
      content: <div className="report-list">
        {hasDraft && <p><strong>平台可能已有草稿。重试只会新建草稿，原稿会保留。请先检查平台草稿箱，避免重复。</strong></p>}
        <p>将重新读取当前文件，沿用上次的项目配置和封面选项。</p>
        {items.map(r => <div key={r.id}>{r.title} · {name(r.platformId)}
          {r.draftRef && <div>{draftHint(r.draftRef)}</div>}
          <div className="history-path">{r.filePath}</div></div>)}
      </div>,
      okText: hasDraft ? '新建草稿并重试' : '开始重试', cancelText: '取消', autoFocusButton: 'cancel',
    })) return;
    setBusy(true);
    try {
      await api.retry(items.map(r => r.id), hasDraft);
      setPage(1);
    } catch (err) {
      message.error((err as Error).message);
    } finally {
      setBusy(false);
      void refresh();
    }
  }

  async function clear() {
    if (!await modal.confirm({
      title: '清空全部历史记录？',
      content: '包括筛选范围外的记录。清空后无法从历史重试，也不再提示此前的重复填写。原稿和平台草稿不受影响。',
      okText: '清空全部', cancelText: '取消', okButtonProps: { danger: true }, autoFocusButton: 'cancel',
    })) return;
    setBusy(true);
    try {
      await api.clearHistory();
      setRows([]);
      reset();
    } catch (err) {
      message.error((err as Error).message);
    } finally { setBusy(false); }
  }

  function reset() {
    setStatus(''); setPlatform(''); setDate(''); setQuery(''); setPage(1);
  }

  return (
    <section style={{ marginTop: 26 }}>
      <SectionLabel cn="填写历史" en="HISTORY" action={<div className="kicker__actions">
        <button onClick={() => void refresh()} disabled={loading || busy}><ReloadOutlined spin={loading} /> 刷新</button>
        <button onClick={clear} disabled={disabled || !rows.length}>清空记录</button>
      </div>} />
      <div className="history-filters">
        <Input allowClear prefix={<SearchOutlined />} aria-label="搜索历史稿件" placeholder="搜索标题或路径"
          value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} />
        <Select aria-label="筛选平台" value={platform} onChange={v => { setPlatform(v); setPage(1); }}
          options={[{ value: '', label: '全部平台' }, ...platforms.map(p => ({ value: p.id, label: p.name }))]} />
        <Select aria-label="筛选状态" value={status} onChange={v => { setStatus(v); setPage(1); }}
          options={[{ value: '', label: '全部状态' }, ...Object.entries(labels).map(([value, label]) => ({ value, label }))]} />
        <Input type="date" aria-label="筛选填写日期" value={date} onChange={e => { setDate(e.target.value); setPage(1); }} />
        <Button onClick={reset}>重置</Button>
      </div>
      <div className="history-actions">
        <span>共 {filtered.length} 条 · 仅记录编辑器填写结果，最终发布由你确认</span>
        <Button type="primary" disabled={disabled || !failed.length} onClick={() => retry(failed)}>
          重试{status || platform || date || text ? '筛选内' : '全部'}失败项（{failed.length}）
        </Button>
      </div>
      {error ? <p role="alert" className="report-note">{error}</p> : !filtered.length ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={loading ? '正在读取历史…' : rows.length ? '没有匹配的记录' : '暂无填写记录'} />
      ) : (
        <div className="sheet history-table">
          <table>
            <thead><tr><th>稿件</th><th>平台</th><th>填写时间</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>{filtered.slice(start, start + pageSize).map(r => (
              <tr key={r.id}>
                <td><strong>{r.title}</strong><div className="manuscript__path" title={r.filePath}>{r.filePath}</div></td>
                <td>{name(r.platformId)}</td>
                <td><time dateTime={new Date(r.at).toISOString()}>{localDay(r.at)} {new Date(r.at).toTimeString().slice(0, 8)}</time></td>
                <td><span className={'history-status history-status--' + r.status}>{labels[r.status]}</span></td>
                <td>
                  <Button size="small" onClick={() => modal.info({
                    title: r.title + ' · ' + name(r.platformId), okText: '关闭',
                    content: <div className="report-list"><div className="history-path">{r.filePath}</div>
                      <div>{new Date(r.at).toLocaleString()} · {labels[r.status]}</div>
                      <div>{r.message}</div>
                      {r.draftRef && <div>{draftHint(r.draftRef)}</div>}
                      {r.status === 'failed' && !r.retryable && <p>该稿件和平台已有更新记录或平台不可用。</p>}
                    </div>,
                  })}>查看</Button>
                  {r.retryable && <Button size="small" disabled={disabled} onClick={() => retry([r])}>重试</Button>}
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <Pagination size="small" hideOnSinglePage showSizeChanger={false} current={page} pageSize={pageSize}
        total={filtered.length} onChange={setPage} style={{ marginTop: 16 }} />
    </section>
  );
}
