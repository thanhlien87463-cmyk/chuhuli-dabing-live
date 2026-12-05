export const defaults = {
  autoHighlights: true, highlights: ['好听', '再来一首', '太精彩了', '高能'],
  warnings: ['加微信', '私下交易', '包治百病'], voice: false,
};

export function words(input) {
  const items = Array.isArray(input) ? input : String(input ?? '').split(/[\n,，;；、]+/u);
  return [...new Set(items.map(word => String(word).normalize('NFKC').trim()).filter(Boolean))];
}

export function preferences(value = {}) {
  return {
    autoHighlights: value.autoHighlights ?? defaults.autoHighlights,
    highlights: words(value.highlights ?? defaults.highlights),
    warnings: words(value.warnings ?? defaults.warnings),
    voice: value.voice === true,
  };
}

// The on-device Chinese model can insert a space between every Han character.
function compactChinese(text) {
  return text.normalize('NFKC').replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, '');
}

export function matches(text, list) {
  const normalized = compactChinese(text).toLowerCase();
  return list.filter(word => normalized.includes(compactChinese(word).toLowerCase()));
}

export const speechOptions = {langs: ['zh-CN'], processLocally: true};
export const speechEngine = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition;

// Use only the tab's audio track and an installed on-device recognizer.
export async function listenLocally(track, onText, onState, stillWanted) {
  const Engine = speechEngine();
  if (!track || !Engine?.available || !('processLocally' in Engine.prototype)) {
    onState('本机缺少可用的中文语音识别或标签页音轨'); return;
  }
  const available = await Engine.available(speechOptions);
  if (!stillWanted()) return;
  if (available !== 'available') { onState('本机中文语音包未就绪'); return; }
  const recognition = new Engine();
  recognition.lang = 'zh-CN';
  recognition.processLocally = true;
  recognition.continuous = true;
  recognition.onresult = event => {
    for (let i = event.resultIndex; i < event.results.length; i++) {
      if (event.results[i].isFinal && stillWanted()) onText(compactChinese(event.results[i][0].transcript));
    }
  };
  let blocked = false;
  let next;
  const start = () => {
    if (!stillWanted() || blocked) return;
    try { recognition.start(track); } catch (error) { onState(error.message); }
  };
  recognition.onstart = () => onState('正在检测直播语音');
  recognition.onerror = event => {
    if (event.error !== 'no-speech' && event.error !== 'aborted') {
      blocked = true; onState('语音识别暂停 · ' + event.error);
    }
  };
  recognition.onend = () => { if (!blocked && stillWanted()) next = setTimeout(start, 500); };
  start();
  return () => { blocked = true; clearTimeout(next); recognition.abort(); };
}
