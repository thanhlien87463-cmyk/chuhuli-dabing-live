export const access = {mode: 'readwrite'};
export const platforms = {douyin: '抖音', kuaishou: '快手'};
export const fields = ['online', 'likes', 'totalViews'];

export function platformFor(address) {
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:') return null;
    if (['www.douyin.com', 'douyin.com'].includes(url.hostname) &&
        /^\d+$/.test(url.searchParams.get('live_web_rid') || '') && url.searchParams.get('type') === 'live') return 'douyin';
    if (url.hostname === 'live.douyin.com' && /^\/\d+\/?$/.test(url.pathname)) return 'douyin';
    if (url.hostname === 'live.kuaishou.com' && /^\/u\/[^/]+\/?$/.test(url.pathname)) return 'kuaishou';
  } catch {
    return null;
  }
  return null;
}

export function clock() {
  return performance.timeOrigin + performance.now();
}

export function elapsed(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(number => String(number).padStart(2, '0')).join(':');
}

export function csvCell(value) {
  if (value == null) return '';
  const text = String(value);
  return /[",\n\r]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

export async function folderHandle(replacement) {
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('recorder-files', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('preferences');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction('preferences', replacement ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('preferences');
      const request = replacement ? store.put(replacement, 'folder') : store.get('folder');
      transaction.oncomplete = () => resolve(replacement || request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database.close();
  }
}
