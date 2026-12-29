import { test } from 'node:test';
import assert from 'node:assert';
import contextMenu from '../electron/context-menu.cjs';

const { buildContextMenuTemplate } = contextMenu;

test('editable field: full edit menu with each item gated by its edit flag', () => {
  const template = buildContextMenuTemplate({
    isEditable: true,
    editFlags: { canUndo: true, canRedo: false, canCut: true, canCopy: false, canPaste: true, canSelectAll: true },
  });
  const items = template.filter((item) => item.role);
  assert.deepEqual(items.map((i) => i.role), ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']);
  assert.deepEqual(items.map((i) => i.enabled), [true, false, true, false, true, true]);
  assert.ok(template.some((item) => item.type === 'separator'));
});

test('editable field without editFlags disables every command instead of crashing', () => {
  const template = buildContextMenuTemplate({ isEditable: true });
  assert.ok(template.length > 0);
  assert.ok(template.filter((item) => item.role).every((item) => item.enabled === false));
});

test('non-editable selection offers only copy', () => {
  assert.deepEqual(buildContextMenuTemplate({ isEditable: false, selectionText: '一点选中的文字' }), [
    { label: '复制', role: 'copy' },
  ]);
});

test('blank-area and whitespace-only selections show no menu', () => {
  assert.deepEqual(buildContextMenuTemplate({}), []);
  assert.deepEqual(buildContextMenuTemplate({ selectionText: '   \n' }), []);
});
