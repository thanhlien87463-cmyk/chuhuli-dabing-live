import {access, clock, elapsed, fields, folderHandle, platformFor, platforms} from './common.js';

const currentTab = (await chrome.tabs.query({active: true, currentWindow: true}))[0];
const platform = platformFor(currentTab?.url);
const item = id => document.getElementById(id);
const action = item('action');
const message = item('message');
let visibleSession;
let waiting = false;
let displayedError = '';
let captured;

function send(type) {
  return chrome.runtime.sendMessage({destination: 'worker', type, tabId: currentTab?.id, id: visibleSession?.id});
}

function updateClock() {
  item('timer').textContent = visibleSession?.startedAt
    ? elapsed(clock() - visibleSession.startedAt) : '00:00:00';
}

async function render() {
  try {
    const result = await send('state');
    if (result.error) throw new Error(result.error);
    visibleSession = result.sessions.find(session => session.tabId === currentTab?.id);
    const state = visibleSession?.status || 'idle';
    const stateLabel = {idle: '待录制', starting: '正在启动', recording: '录制中', saving: '正在保存'};
    const saved = platform && (await chrome.storage.local.get('last-' + platform))['last-' + platform];
    item('platform').textContent = platforms[platform] || '抖音 · 快手';
    item('status').textContent = stateLabel[state];
    item('status').dataset.state = state;
    item('room').textContent = platform ? currentTab.title || platforms[platform] : '请先打开具体直播间';
    item('room').title = item('room').textContent;
    updateClock();
    for (const field of fields) {
      const entry = visibleSession?.metrics[field];
      const loaded = entry?.source === 'room_load_snapshot';
      item(field).textContent = entry ? entry.value + (loaded ? '*' : '') : '—';
      item(field).title = loaded ? '页面加载时的数值' :
        entry?.source === 'page_like_display' ? '快手页显示的点赞数，等直播数据时可能是账号获赞总数' : '';
    }
    item('collection').textContent = visibleSession
      ? '已采集 ' + visibleSession.comments + ' 条弹幕' +
        (visibleSession.metrics.totalViews?.source === 'room_load_snapshot' ? ' · * 页面加载值' : '')
      : '';
    const hit = visibleSession?.lastAlert;
    item('alert').textContent = hit ? elapsed(hit.offset_ms) + ' · ' + hit.source + '命中「' + hit.words.join('、') + '」' : '';
    item('highlight').disabled = waiting || state !== 'recording';
    if (visibleSession) item('collection').textContent += ' · ' + (visibleSession.clipCount || 0) + ' 次抓取 · ' + (visibleSession.alertCount || 0) + ' 条提醒';
    const folder = platform && !visibleSession && await folderHandle();
    const ready = folder && await folder.queryPermission(access) === 'granted';
    const clip = captured?.session === visibleSession?.id && visibleSession?.recent?.find(e => e.kind === 'clip' && e.number === captured?.number);
    let note = visibleSession?.clipNotice || (clip && (clip.error || (clip.state === 'saved' ? '已保存 · ' : '正在收录 · ') + clip.file)) || visibleSession?.notice;
    if (!platform) note = '在抖音或快手直播间里再次点击本扩展。';
    else if (!visibleSession && !ready) note = '首次使用请通过工作台设置保存位置。';
    else if (saved && !visibleSession) note = saved.error || '最近保存 · ' + saved.folder;
    message.textContent = displayedError || note || '';
    message.classList.toggle('error', Boolean(displayedError || visibleSession?.error || (!visibleSession && saved?.error)));
    action.dataset.state = state;
    action.textContent = {
      idle: ready ? '开始录制' : '设置保存位置',
      starting: '正在启动…',
      recording: '停止并保存',
      saving: '正在保存…',
    }[state];
    action.disabled = waiting || !platform || state === 'starting' || state === 'saving';
    action.dataset.operation = state === 'recording' ? 'stop' : ready ? 'start' : 'setup';
  } catch (error) {
    message.textContent = error.message;
    message.classList.add('error');
  }
}

function openStudio() {
  return chrome.runtime.openOptionsPage();
}

item('settings').addEventListener('click', openStudio);
action.addEventListener('click', async () => {
  if (action.dataset.operation === 'setup') {
    await openStudio();
    return;
  }
  waiting = true;
  action.disabled = true;
  displayedError = '';
  try {
    const result = await send(action.dataset.operation);
    if (result?.error) throw new Error(result.error);
  } catch (error) {
    displayedError = error.message;
  } finally {
    waiting = false;
    await render();
  }
});

item('highlight').addEventListener('click', async () => {
  waiting = true;
  item('highlight').disabled = true;
  try {
    const result = await send('highlight');
    if (!result?.mark) throw new Error(result?.error || '这场录制已结束。');
    displayedError = '';
    captured = {session: visibleSession.id, number: result.mark.number};
    await render();
  } catch (error) { displayedError = error.message; }
  finally { waiting = false; }
});
await render();
setInterval(render, 1000);
