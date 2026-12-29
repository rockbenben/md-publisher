import { firstContentImageSrc } from './parser.js';

// A missing cover is a follow-up action, not a failed body paste. These
// flags report only what the platform adapter actually observed.
export function editorResult(platform, article, {
  filledTitle, bodyStatus, setCover, manualCrop = false,
  extraParts = [], extraNotes = [],
  insertedImages = 0, movedCode = 0, failedImages = 0, markerFailed = false,
}) {
  const parts = [];
  const notes = [];
  if (filledTitle) parts.push('标题');
  else notes.push('请检查标题');
  if (bodyStatus === 'verified') parts.push('正文');
  else if (bodyStatus === 'review') notes.push('正文未确认，请检查编辑器内容');
  else if (bodyStatus === 'markers') notes.push('正文仍有图片或代码占位符');
  else notes.push('正文未填入');
  if (insertedImages) parts.push(`${insertedImages} 张图片`);
  if (movedCode) parts.push(`${movedCode} 个代码块`);
  if (failedImages) notes.push(`${failedImages} 张正文图片未上传`);
  if (markerFailed) notes.push('占位符定位失败，请检查正文中的 ___IMG_/___CODE_ 残留');
  if (setCover) {
    if (manualCrop) notes.push('请手动确认封面裁剪');
    else parts.push('封面');
  } else if (article.meta.cover || firstContentImageSrc(article.content)) {
    notes.push('封面未确认，请检查或手动上传');
  }
  parts.push(...extraParts);
  notes.push(...extraNotes);
  const message = [parts.length && '已填入' + parts.join('、'), ...notes].filter(Boolean).join('，');
  return { platform, success: (bodyStatus === 'verified' || bodyStatus === 'review') && !markerFailed, needsReview: notes.length > 0, message };
}
