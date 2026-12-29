import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { bodyImages, coverInfo } from './gui-covers.js';
import { markdownImagePath, stripFirstImage } from './parser.js';

// Read metadata only. In particular, scanning a manuscript must never make a
// request to an author-supplied URL or open a network share.
export async function checkManuscript(article, removeCoverImg = false) {
  const notes = [];
  const { cover, usesBodyCover } = coverInfo(article);
  if (!article.meta.title.trim()) notes.push('标题为空');
  if (!article.content.trim()) notes.push('正文为空');
  else if (removeCoverImg && usesBodyCover && !stripFirstImage(article.content).trim()) {
    notes.push('移除首图后正文将为空，请关闭「正文去除首图」');
  }
  if (!cover) notes.push('没有封面，可设置 cover 或到平台手动添加');

  const sources = new Map();
  // Resolve identities once: the same body image can be both the cover and a
  // body image, while a literal frontmatter path may contain an actual '%20'.
  const addSource = (src, role, markdown) => {
    const path = /^https?:\/\//i.test(src) || !markdown ? src : markdownImagePath(src);
    const prior = sources.get(path);
    sources.set(path, { src: prior?.src || src, role: prior && prior.role !== role ? '封面和正文图片' : role });
  };
  if (cover) addSource(cover, '封面', usesBodyCover);
  for (const { src } of bodyImages(article.content)) addSource(src, '正文图片', true);
  let local = 0;
  let remote = 0;
  for (const [path, { src, role }] of sources) {
    if (/^https?:\/\//i.test(src)) {
      if (URL.canParse(src)) remote++;
      else notes.push(role + '链接格式无效');
      continue;
    }
    if (/^[\\/]{2}/.test(path)) {
      notes.push(role + '位于网络共享目录，未检查');
      continue;
    }
    local++;
    const full = resolve(dirname(article.filePath), path);
    try {
      const info = await stat(full);
      if (!info.isFile() || !info.size) throw new Error('empty or not a file');
      await access(full, constants.R_OK);
    } catch {
      notes.push(`${role}不存在、为空或不可读：${src}`);
    }
  }
  return { title: article.meta.title, local, remote, notes };
}
