// Capture the pre-upload sources, including hidden images. An unchanged
// preview, a lazy 1×1 placeholder or a closed cropper is not a new cover.
export async function watchCover(preview, ratio = null) {
  const read = (before) => preview.evaluateAll(async (nodes, { before, ratio }) => {
    const sources = [];
    for (const node of nodes) {
      const isImage = node.tagName === 'IMG';
      const src = isImage ? node.currentSrc || node.src
        : getComputedStyle(node).backgroundImage.match(/^url\("(.+)"\)$/)?.[1];
      if (!src) continue;
      if (!before) {
        sources.push(src);
        continue;
      }
      const rect = node.getBoundingClientRect();
      if (before.includes(src) || !rect.width || !rect.height || getComputedStyle(node).visibility === 'hidden') continue;
      const image = isImage ? node : new Image();
      if (!isImage) {
        image.src = src;
        const decoded = await Promise.race([
          image.decode().then(() => true, () => false),
          new Promise(resolve => setTimeout(resolve, 500, false)),
        ]);
        if (!decoded || !node.isConnected || !getComputedStyle(node).backgroundImage.includes(src)) continue;
      }
      if (!image.complete || image.naturalWidth <= 1 || image.naturalHeight <= 1) continue;
      if (ratio && Math.abs(image.naturalWidth / image.naturalHeight - ratio) > 0.05) continue;
      return true;
    }
    return before ? false : sources;
  }, { before, ratio });

  const before = await read(null);
  return async (timeout = 15000, signal) => {
    const deadline = Date.now() + timeout;
    do {
      signal?.throwIfAborted();
      if (await read(before)) return;
      await preview.page().waitForTimeout(200);
    } while (Date.now() < deadline);
    throw new Error('未检测到已加载的新封面预览');
  };
}
