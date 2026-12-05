import {access, clock, elapsed, folderHandle, platformFor, platforms} from './common.js';
import {preferences, speechEngine, speechOptions, words} from './rules.js';

const el = id => document.getElementById(id);
const send = (type, tabId, id) => chrome.runtime.sendMessage({destination: 'worker', type, tabId, id});
let ready = false;
let sessions = [];
let recent = [];
let rooms = [];
let working = false;
let refreshNumber = 0;
let previewURL;
const fingerprints = new Map();

function selected() { return Number(el('rooms').value) || null; }
function current() { return sessions.find(s => s.tabId === selected()); }
function notice(text) { el('feedback').textContent = text; }

async function folderStatus() {
  const folder = await folderHandle();
  ready = Boolean(folder && await folder.queryPermission(access) === 'granted');
  el('folder').textContent = ready ? '保存到 · ' + folder.name : folder ? '请重新授权 · ' + folder.name : '开始前请选择录像保存位置';
  el('choose').textContent = ready ? '更换文件夹' : '选择文件夹';
}

el('choose').onclick = async () => {
  try {
    const folder = await showDirectoryPicker({mode: 'readwrite', id: 'live-recordings'});
    await folderHandle(folder);
    await folderStatus();
    paint();
  } catch (error) { if (error.name !== 'AbortError') notice(error.message); }
};

function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

async function preview(session, mark) {
  try {
    const root = await folderHandle();
    if (!root) throw new Error('请选择保存这场录制的文件夹。');
    const directory = await root.getDirectoryHandle(session.folder);
    const handle = await directory.getFileHandle(mark.file);
    const file = await handle.getFile();
    const dialog = el('preview');
    if (previewURL) URL.revokeObjectURL(previewURL);
    previewURL = URL.createObjectURL(file);
    dialog.querySelector('video').src = previewURL;
    dialog.showModal();
  } catch (error) { notice('无法打开片段 · ' + error.message); }
}

el('close-preview').onclick = () => el('preview').close();
el('preview').onclose = () => {
  const video = el('preview').querySelector('video');
  video.pause(); video.removeAttribute('src'); video.load();
  URL.revokeObjectURL(previewURL); previewURL = null;
};

function clipButton(session, mark) {
  const button = node('button', '播放 ' + mark.file);
  button.onclick = () => preview(session, mark);
  return button;
}

function changed(key, value) {
  const version = JSON.stringify(value);
  if (fingerprints.get(key) === version) return false;
  fingerprints.set(key, version);
  return true;
}

function timeline(session) {
  const events = session?.recent || [];
  if (!changed('events', [session?.id, events, session?.clipNotice, session?.lastAlert])) return;
  const clips = events.filter(x => x.kind === 'clip');
  const alerts = events.filter(x => x.kind === 'alert');
  if (!alerts.length && session?.lastAlert) alerts.push(session.lastAlert);
  el('clips').replaceChildren(...clips.map(mark => {
    const item = node('li', elapsed(mark.offset_ms) + ' · ' + mark.source + ' ');
    if (mark.state === 'saved') item.append(clipButton(session, mark));
    else item.append(document.createTextNode(mark.error || '正在收录…'));
    return item;
  }));
  if (session?.clipNotice) el('clips').prepend(node('li', session.clipNotice));
  el('alerts').replaceChildren(...alerts.map(hit => {
    const li = node('li', elapsed(hit.offset_ms) + ' · ' + hit.source + ' · ' + hit.words.join('、') + ' ｜ ' + hit.text);
    li.className = 'word-alert'; return li;
  }));
}

function history() {
  const all = [...sessions, ...recent];
  const key = all.map(s => [s.id, s.status, s.error, s.clipCount, s.alertCount, s.comments, s.folder,
    (s.recent || []).filter(e => e.kind === 'clip').map(e => e.state)]);
  if (!changed('history', key)) return;
  el('empty').hidden = all.length > 0;
  el('records').replaceChildren(...all.map(s => {
    const row = node('article', ''); row.className = 'record';
    const phase = {saved: '已保存', incomplete: '保存不完整', recording: '录制中', saving: '正在保存', starting: '正在启动'}[s.status];
    row.append(node('h3', s.title), node('p', [phase, s.duration_ms != null ? elapsed(s.duration_ms) : '', s.folder].filter(Boolean).join(' · ')));
    const counts = [(s.comments || 0) + ' 条弹幕'];
    if (s.clipCount != null) counts.push(s.clipCount + ' 次抓取');
    if (s.alertCount != null) counts.push(s.alertCount + ' 条提醒');
    row.append(node('p', counts.join(' · ')));
    if (s.error) row.append(node('p', s.error));
    for (const mark of s.recent || []) if (mark.kind === 'clip' && mark.state === 'saved') row.append(clipButton(s, mark));
    if (s.lastAlert) row.append(node('p', '最近命中 · ' + elapsed(s.lastAlert.offset_ms) + ' · ' + s.lastAlert.words.join('、')));
    return row;
  }));
}

function paint() {
  const session = current();
  el('room-help').hidden = rooms.length > 0;
  const state = session?.status || 'idle';
  const label = {idle:'待录制', starting:'正在启动', recording:'录制中', saving:'正在保存'};
  el('phase').textContent = label[state];
  el('record').textContent = state === 'idle' ? '开始录制' : state === 'recording' ? '停止并保存' : label[state];
  el('record').dataset.state = state;
  el('record').disabled = working || !selected() || (state === 'idle' && !ready) || ['starting','saving'].includes(state);
  el('rooms').disabled = working || !rooms.length;
  el('highlight').disabled = working || state !== 'recording';
  el('timer').textContent = elapsed(session?.startedAt ? clock() - session.startedAt : 0);
  el('counts').textContent = (session?.comments || 0) + ' 条弹幕';
  el('size').textContent = ((session?.bytes || 0) / 1048576).toFixed(1) + ' MB';
  el('voice-state').textContent = session?.voiceStatus || '';
  const selectedRoom = rooms.find(r => r.id === selected());
  timeline(session || recent.find(s => selectedRoom && (s.address === selectedRoom.url || s.title === selectedRoom.title)) || (!selectedRoom ? recent[0] : null));
  history();
}

async function refresh() {
  const token = ++refreshNumber;
  const [state, saved, tabs] = await Promise.all([
    send('state'), chrome.storage.local.get(['last-douyin','last-kuaishou']), chrome.tabs.query({}),
  ]);
  if (token !== refreshNumber) return;
  if (!state?.sessions) throw new Error(state?.error || '录制服务未连接');
  sessions = state.sessions;
  recent = Object.values(saved).sort((a,b) => b.endedAt.localeCompare(a.endedAt));
  rooms = tabs.filter(t => platformFor(t.url) || sessions.some(s => s.tabId === t.id));
  if (changed('rooms', rooms.map(t => [t.id,t.title,t.url]))) {
    const previous = selected();
    el('rooms').replaceChildren(...rooms.map(t => new Option(t.title || t.url, t.id)));
    if (!rooms.length) el('rooms').add(new Option('请在 Chrome 打开抖音或快手直播间', ''));
    else el('rooms').value = String(rooms.find(t => t.id === previous)?.id || sessions[0]?.tabId ||
      rooms.reduce((a,b) => (b.lastAccessed || 0) > (a.lastAccessed || 0) ? b : a).id);
  }
  el('wallclock').textContent = new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  paint();
}

el('rooms').onchange = () => { notice(''); el('focus-room').hidden = true; paint(); };
el('focus-room').onclick = async () => {
  try {
    const tab = await chrome.tabs.update(selected(), {active:true});
    await chrome.windows.update(tab.windowId,{focused:true});
    await chrome.action.openPopup?.().catch(() => {});
  } catch (error) { notice(error.message); }
};

async function run(type) {
  if (working) return;
  working = true; paint();
  el('focus-room').hidden = true;
  const id = selected();
  try {
    const result = await send(type, id, current()?.id);
    if (!result || result.error || result.ok === false) throw new Error(result?.error || '场次已结束，请重新选择。');
    notice(type === 'highlight' ? '正在收录 · ' + result.mark.file : type === 'start' ? '正在录制所选直播间。' : '正在保存本场录像。');
  } catch (error) {
    if (type === 'start' && /invoked|activeTab|not been invoked|not granted|permission to capture/i.test(error.message)) {
      el('focus-room').hidden = false;
      notice('首次录制这个标签页，请前往直播间，点 Chrome 工具栏的录制图标，再点「开始录制」。');
    } else notice(error.message);
  } finally { working = false; await refresh().catch(error => notice(error.message)); }
}
el('record').onclick = () => run(current() ? 'stop' : 'start');
el('highlight').onclick = () => run('highlight');

const settings = preferences((await chrome.storage.local.get('recorderSettings')).recorderSettings);
el('auto').checked = settings.autoHighlights;
el('voice').checked = settings.voice;
el('warn-words').value = settings.warnings.join('，');
el('high-words').value = settings.highlights.join('，');

async function saveRules(group, changes) {
  const label = el(group + '-result');
  try {
    await navigator.locks.request('live-recorder-rules', async () => {
      const latest = preferences((await chrome.storage.local.get('recorderSettings')).recorderSettings);
      await chrome.storage.local.set({recorderSettings:{...latest,...changes}});
    });
    label.textContent = '已保存，当前录制同步生效。';
  } catch (error) { label.textContent = error.message; }
}
el('save-high').onclick = () => saveRules('high', {autoHighlights:el('auto').checked, highlights:words(el('high-words').value)});
el('save-warn').onclick = () => saveRules('warn', {voice:el('voice').checked, warnings:words(el('warn-words').value)});
let speechPoll;
async function speechAvailability() {
  clearTimeout(speechPoll);
  el('model').hidden = true;
  if (!el('voice').checked) { el('speech-pack').textContent = ''; return; }
  const status = await speechEngine()?.available?.(speechOptions).catch(() => 'unavailable');
  el('model').hidden = status !== 'downloadable';
  if (status === 'downloading') speechPoll = setTimeout(speechAvailability, 5000);
  el('speech-pack').textContent = ({
    available: '本机中文语音包已就绪。',
    downloadable: '请下载中文语音包以启用语音检测。',
    downloading: '正在下载中文语音包…',
  })[status] || '本机中文语音识别暂不可用，仍可检测弹幕和网页字幕。';
}
el('voice').onchange = speechAvailability;
el('model').onclick = async () => {
  try {
    el('model').disabled = true;
    el('speech-pack').textContent = '正在下载中文语音包…';
    const ok = await speechEngine().install(speechOptions);
    if (ok) await send('voice-ready');
    el('warn-result').textContent = ok ? '中文语音包已就绪。' : '中文语音包尚未就绪。';
    await speechAvailability();
  } catch (error) { el('warn-result').textContent = error.message; }
  finally { el('model').disabled = false; }
};
async function noticePermission() {
  const granted = await chrome.permissions.contains({permissions:['notifications']});
  el('notify').textContent = granted ? '桌面通知已开启' : '开启桌面通知';
  el('notify').disabled = granted;
}
el('notify').onclick = async () => {
  try {
    const ok = await chrome.permissions.request({permissions:['notifications']});
    if (!ok) el('warn-result').textContent = '仍会在工作台和工具栏显示提醒。';
    await noticePermission();
  } catch (error) { el('warn-result').textContent = error.message; }
};
await Promise.all([folderStatus(), noticePermission(), speechAvailability()]).catch(error => notice(error.message));
await refresh().catch(error => notice(error.message));
window.addEventListener('focus', () => {
  Promise.all([folderStatus(), noticePermission()]).then(paint).catch(error => notice(error.message));
});
void send('pet-sync').catch(console.error);
setInterval(() => refresh().catch(error => notice(error.message)), 1000);
