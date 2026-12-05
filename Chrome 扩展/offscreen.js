import {access, folderHandle} from './common.js';
import {Recording} from './session.js';

const sessions = new Map();

function petStateChanged() {
  chrome.runtime.sendMessage({
    destination: 'worker', type: 'pet-state-changed',
  }).catch(() => {});
}

async function start(message) {
  if (sessions.has(message.tabId)) throw new Error('该标签页已在录制或保存中。');
  const recording = new Recording(message);
  recording.onAlert = alert => {
    chrome.runtime.sendMessage({destination: 'worker', type: 'word-alert', tabId: recording.tabId,
      id: recording.id, title: recording.title, alert}).catch(() => {});
  };
  sessions.set(message.tabId, recording);
  petStateChanged();
  try {
    const source = {mandatory: {chromeMediaSource: 'tab', chromeMediaSourceId: message.streamId}};
    const stream = await navigator.mediaDevices.getUserMedia({audio: source, video: source});
    recording.stream = stream;
    const root = await folderHandle();
    if (!root || await root.queryPermission(access) !== 'granted') {
      throw new Error('请先到工作台设置或重新授权保存位置。');
    }
    await recording.begin(stream, root);
    petStateChanged();
    void recording.closed.then(async summary => {
      try {
        await chrome.runtime.sendMessage({
          destination: 'worker', type: 'saved', tabId: recording.tabId, summary,
        });
      } finally {
        sessions.delete(message.tabId);
        petStateChanged();
      }
    }).catch(console.error);
    return {session: recording.snapshot()};
  } catch (error) {
    await recording.discardFailedStart();
    sessions.delete(message.tabId);
    petStateChanged();
    throw error;
  }
}

async function dispatch(message) {
  if (message.type === 'start') return start(message);
  if (message.type === 'state') return {sessions: [...sessions.values()].map(session => session.snapshot())};
  if (message.type === 'configure' || message.type === 'voice-ready') {
    for (const session of sessions.values()) {
      session.configure(message.settings || session.settings, message.type === 'voice-ready');
    }
    return {ok: true};
  }
  const recording = sessions.get(message.tabId);
  if (!recording) return {ok: false};
  if (message.type === 'highlight') {
    if (message.id !== recording.id) throw new Error('这场录制已结束。');
    return {mark: recording.captureClip()};
  }
  if (message.type === 'notice') recording.notice = message.text;
  if (message.type === 'events' && message.id === recording.id) recording.ingest(message.events);
  if (message.type === 'stop' && (!message.id || message.id === recording.id)) {
    void recording.stop(message.reason);
    petStateChanged();
    return {ok: true};
  }
  return {ok: true};
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.destination !== 'recorder' || sender.tab) return;
  dispatch(message).then(sendResponse, error => sendResponse({error: error.message}));
  return true;
});
