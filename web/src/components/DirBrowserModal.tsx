import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Modal } from 'antd';
import { ArrowUpOutlined, DesktopOutlined, FolderFilled, RightOutlined } from '@ant-design/icons';
import { api } from '../api/client';
import type { DirEntry } from '../api/types';

export default function DirBrowserModal({
  open,
  initialPath,
  onClose,
  onSelect,
}: {
  open: boolean;
  initialPath: string;
  onClose: () => void;
  onSelect: (path: string) => void;
}) {
  const [current, setCurrent] = useState('');
  const [parent, setParent] = useState('');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [picked, setPicked] = useState('');
  const [error, setError] = useState('');
  // Rapid clicks (a folder then 上一级) can land responses out of order; without
  // this the stale reply wins and the breadcrumb points at the wrong directory.
  const seq = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);

  // Move focus onto the first folder after a keyboard/mouse navigation, or onto
  // the empty listbox when there is nothing to focus. Without this, descending
  // into a folder unmounted the focused row and dropped focus to <body>.
  const focusEntry = useCallback((index = 0) => {
    requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) return;
      const items = list.querySelectorAll<HTMLElement>('.dir-item');
      (items[index] ?? list).focus();
    });
  }, []);

  const load = useCallback(async (path: string, opts: { focusList?: boolean } = {}) => {
    const mine = ++seq.current;
    setError('');
    try {
      const data = await api.browseDir(path);
      if (mine !== seq.current) return;
      // A bad path comes back as HTTP 400 with a populated `error`. Must be
      // checked here: otherwise a nonexistent directory is indistinguishable
      // from a genuinely empty one, and `current` would still name the bad
      // path, letting the user confirm it as the article directory.
      if (data.error) {
        // Clear the stale location too: leaving the previous directory in
        // `current` kept 「选择此目录」 enabled while an error was showing, and
        // confirming picked the old directory instead of the one that failed.
        setError(data.error);
        setCurrent('');
        setParent('');
        setEntries([]);
        setPicked('');
        if (opts.focusList) requestAnimationFrame(() => listRef.current?.focus());
        return;
      }
      setCurrent(data.current || '');
      setParent(data.parent || '');
      setEntries(data.entries || []);
      setPicked(data.current || '');
      if (opts.focusList) focusEntry(0);
    } catch (err) {
      if (mine !== seq.current) return;
      setError((err as Error).message || '读取目录失败');
      setCurrent('');
      setParent('');
      setEntries([]);
      setPicked('');
      if (opts.focusList) requestAnimationFrame(() => listRef.current?.focus());
    }
  }, [focusEntry]);

  useEffect(() => {
    if (open) load(initialPath || '');
  }, [open, initialPath, load]);

  // Roving tab stop: the list is one Tab stop; arrows move between folders.
  const rovingPath = entries.some((e) => e.path === picked) ? picked : entries[0]?.path;

  const moveTo = (index: number) => {
    const next = entries[(index + entries.length) % entries.length];
    if (!next) return;
    setPicked(next.path);
    focusEntry((index + entries.length) % entries.length);
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      // A visually hidden title gives the dialog its accessible name (rc-dialog
      // only wires aria-labelledby when `title` is set) without adding a header
      // row the design does not use.
      title={<span className="sr-only">选择目录</span>}
      classNames={{ header: 'sr-only' }}
      footer={null}
      width={560}
      styles={{ body: { padding: 0 } }}
      className="dir-modal"
    >
      <div className="dir-modal__head">
        <button className="dir-modal__nav" onClick={() => load(parent || '', { focusList: true })} title="上一级" aria-label="上一级">
          <ArrowUpOutlined />
        </button>
        <span className="dir-modal__path" title={current || '选择驱动器'}>{current || '选择驱动器'}</span>
        <button className="dir-modal__nav" onClick={() => load('', { focusList: true })} title="根目录" aria-label="根目录">
          <DesktopOutlined />
        </button>
      </div>

      <div
        className="dir-modal__list"
        ref={listRef}
        role="listbox"
        aria-label="目录（上下方向键选择，右方向键进入，左方向键返回上级）"
        tabIndex={-1}
        // The listbox itself takes focus when there is no row to focus (empty
        // directory / error). Left still has to go back up from there.
        onKeyDown={(ev) => {
          if (ev.target !== ev.currentTarget || ev.nativeEvent.isComposing) return;
          if (ev.key === 'ArrowLeft') {
            ev.preventDefault();
            load(parent || '', { focusList: true });
          }
        }}
      >
        {error ? (
          <div className="dir-modal__empty" role="alert">{error}</div>
        ) : entries.length === 0 ? (
          <div className="dir-modal__empty">空目录</div>
        ) : (
          entries.map((e, i) => (
            <div
              key={e.path}
              className={`dir-item${picked === e.path ? ' dir-item--active' : ''}`}
              role="option"
              aria-selected={picked === e.path}
              tabIndex={e.path === rovingPath ? 0 : -1}
              onClick={() => setPicked(e.path)}
              onDoubleClick={() => load(e.path, { focusList: true })}
              // File-manager keys: Enter/Space pick the folder (what a single
              // click does), Right descends, Left goes back up, Up/Down move
              // between rows (roving tab stop keeps the list one Tab stop).
              onKeyDown={(ev) => {
                if (ev.nativeEvent.isComposing) return;
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  setPicked(e.path);
                } else if (ev.key === 'ArrowRight') {
                  ev.preventDefault();
                  load(e.path, { focusList: true });
                } else if (ev.key === 'ArrowLeft') {
                  ev.preventDefault();
                  load(parent || '', { focusList: true });
                } else if (ev.key === 'ArrowDown') {
                  ev.preventDefault();
                  moveTo(i + 1);
                } else if (ev.key === 'ArrowUp') {
                  ev.preventDefault();
                  moveTo(i - 1);
                } else if (ev.key === 'Home') {
                  ev.preventDefault();
                  moveTo(0);
                } else if (ev.key === 'End') {
                  ev.preventDefault();
                  moveTo(entries.length - 1);
                }
              }}
            >
              <FolderFilled className="dir-item__icon" />
              <span>{e.name}</span>
              {/* Clickable for the mouse, hidden from assistive tech: the row
                  above exposes the same action as ArrowRight, and a second tab
                  stop per folder would make a long listing unusable by
                  keyboard. */}
              <RightOutlined
                className="dir-item__enter"
                aria-hidden
                onClick={(ev) => { ev.stopPropagation(); load(e.path, { focusList: true }); }}
              />
            </div>
          ))
        )}
      </div>

      <div className="dir-modal__foot">
        <Button onClick={onClose}>取消</Button>
        <Button
          type="primary"
          disabled={!!error || (!picked && !current)}
          onClick={() => {
            onSelect(picked || current);
            onClose();
          }}
        >
          选择此目录
        </Button>
      </div>
    </Modal>
  );
}
