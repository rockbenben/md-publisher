// Pure context-menu template builder for the Electron main process.
//
// Electron shows no context menu on its own — without a `context-menu` handler
// attached to the window, right-clicking a text input does nothing, which reads
// as a broken desktop app. Keeping the template pure (no `electron` import)
// lets the enable/disable and label logic be unit-tested under `node --test`.

/**
 * Build the native context-menu template for a right-click.
 *
 * @param {object} params - Electron's `context-menu` event params
 * @param {boolean} [params.isEditable] - true when the click hit an editable field
 * @param {string} [params.selectionText] - text selected under the cursor
 * @param {object} [params.editFlags] - canUndo/canRedo/canCut/canCopy/canPaste/canSelectAll
 * @returns {Array<object>} Menu.buildFromTemplate() template; empty means "show nothing"
 */
function buildContextMenuTemplate(params = {}) {
  const flags = params.editFlags || {};
  if (params.isEditable) {
    return [
      { label: '撤销', role: 'undo', enabled: flags.canUndo === true },
      { label: '重做', role: 'redo', enabled: flags.canRedo === true },
      { type: 'separator' },
      { label: '剪切', role: 'cut', enabled: flags.canCut === true },
      { label: '复制', role: 'copy', enabled: flags.canCopy === true },
      { label: '粘贴', role: 'paste', enabled: flags.canPaste === true },
      { label: '全选', role: 'selectAll', enabled: flags.canSelectAll === true },
    ];
  }
  // Read-only selections (article description, log lines, paths) get the one
  // useful action. Blank-area right-clicks show nothing rather than a menu of
  // disabled items.
  if (typeof params.selectionText === 'string' && params.selectionText.trim()) {
    return [{ label: '复制', role: 'copy' }];
  }
  return [];
}

module.exports = { buildContextMenuTemplate };
