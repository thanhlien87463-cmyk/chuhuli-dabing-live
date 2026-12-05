import {platformFor} from './common.js';
import {publishToPet} from './desktop-pet.js';

const documentPath = 'offscreen.html';
let openingDocument;
const pending = new Set();

function capture(message) {
  return chrome.runtime.sendMessage({...message, destination: 'recorder'});
}

async function hasOffscreen() {
  return (await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(documentPath)],
  })).length > 0;
}

async function openOffscreen() {
  if (!openingDocument) {
    openingDocument = (async () => {
      if (await hasOffscreen()) return;
      await chrome.offscreen.createDocument({
        url: documentPath,
        reasons: ['USER_MEDIA'],
        justification: 'Record the user-selected live tab and save the session locally.',
      });
    })().finally(() => { openingDocument = null; });
  }
  await openingDocument;
}

let petSync = Promise.resolve();

function syncPet(reconnect = false) {
  petSync = petSync.then(async () => {
    const state = await hasOffscreen() ? await capture({type: 'state'}) : {sessions: []};
    if (!state?.sessions) return;
    const active = state.sessions;
    const recording = active.find(session => session.status === 'recording');
    const next = recording || active.find(session => session.status === 'saving') || active[0];
    if (next && active.length) {
      publishToPet({
        phase: next.status, active: active.length, platform: next.platform,
        startedAt: next.startedAt || null,
      }, reconnect);
      return;
    }
    const recent = await chrome.storage.local.get(['last-douyin', 'last-kuaishou']);
    const last = Object.values(recent).sort((a, b) => b.endedAt.localeCompare(a.endedAt))[0];
    const finished = last && Date.now() - Date.parse(last.endedAt) < 10000;
    publishToPet({phase: finished ? last.status : 'idle', active: 0}, reconnect);
  }).catch(console.error);
  return petSync;
}

async function setBadge(tabId, value) {
  await chrome.action.setBadgeBackgroundColor({tabId, color: '#bb354d'});
  await chrome.action.setBadgeText({tabId, text: value});
}

async function start(tabId) {
  if (pending.has(tabId)) throw new Error('录制正在启动。');
  pending.add(tabId);
  try {
    const tab = await chrome.tabs.get(tabId);
    const platform = platformFor(tab.url);
    if (!platform) throw new Error('请打开抖音或快手的具体直播间，再点扩展按钮。');

    const {recorderSettings} = await chrome.storage.local.get('recorderSettings');
    await openOffscreen();
    const streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tab.id});
    const cleanURL = new URL(tab.url);
    const result = await capture({
      type: 'start', streamId, tabId, platform, title: tab.title,
      address: cleanURL.origin + cleanURL.pathname + (cleanURL.searchParams.has('live_web_rid') ? '?live_web_rid=' + cleanURL.searchParams.get('live_web_rid') : ''), settings: recorderSettings,
    });
    if (result?.error) throw new Error(result.error);
    if (!result?.session) throw new Error('录制没有返回启动状态，请重试。');
    if (result.session.status !== 'recording') return result;

    await setBadge(tabId, 'REC').catch(() => {});
    try {
      await chrome.scripting.executeScript({target: {tabId}, files: ['collector.js']});
      const connection = await chrome.tabs.sendMessage(tabId, {
        type: 'collect-start', id: result.session.id, platform, address: cleanURL.pathname,
      });
      if (!connection?.ok) throw new Error('采集没有连接到直播间。');
    } catch {
      await capture({type: 'notice', tabId, text: '网页采集未连接，录像仍在进行。'});
    }
    return result;
  } finally {
    pending.delete(tabId);
  }
}

async function finishBadge(tabId, id) {
  await chrome.tabs.sendMessage(tabId, {type: 'collect-stop', id}).catch(() => {});
  await setBadge(tabId, '').catch(() => {});
}

const lastDesktopAlert = new Map();

async function handle(message, sender) {
  if (message.type === 'word-alert' && sender.url === chrome.runtime.getURL(documentPath)) {
    await setBadge(message.tabId, '!').catch(() => {});
    const now = Date.now();
    if (now - (lastDesktopAlert.get(message.id) || 0) >= 5000 &&
        await chrome.permissions.contains({permissions: ['notifications']})) {
      lastDesktopAlert.set(message.id, now);
      await chrome.notifications.create('live-' + message.id, {
        type: 'basic', iconUrl: 'icons/128.png', title: message.title,
        message: message.alert.source + '命中「' + message.alert.words.join('、') + '」',
      });
    }
    return {ok: true};
  }
  if (message.type === 'events' && sender.tab && sender.frameId === 0) {
    return capture({type: 'events', tabId: sender.tab.id, id: message.id, events: message.events});
  }
  if (message.type === 'saved' && sender.url === chrome.runtime.getURL(documentPath)) {
    lastDesktopAlert.delete(message.summary.id);
    try {
      await chrome.storage.local.set({['last-' + message.summary.platform]: message.summary});
    } finally {
      await finishBadge(message.tabId, message.summary.id);
    }
    return {ok: true};
  }
  if (message.type === 'pet-state-changed' && sender.url === chrome.runtime.getURL(documentPath)) {
    await syncPet();
    return {ok: true};
  }
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (message.type === 'pet-sync') {
    await syncPet(true);
    return {ok: true};
  }
  if (message.type === 'voice-ready' && await hasOffscreen()) return capture({type: 'voice-ready'});
  if (message.type === 'start') return start(message.tabId);
  if (message.type === 'state') return await hasOffscreen() ? capture({type: 'state'}) : {sessions: []};
  if (message.type === 'highlight' && await hasOffscreen()) {
    return capture({type: 'highlight', tabId: message.tabId, id: message.id});
  }
  if (message.type === 'stop' && await hasOffscreen()) {
    return capture({type: 'stop', tabId: message.tabId, id: message.id, reason: 'user'});
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.destination !== 'worker') return;
  handle(message, sender).then(sendResponse, error => sendResponse({error: error.message}));
  return true;
});

async function stopForTab(tabId, reason) {
  if (await hasOffscreen()) await capture({type: 'stop', tabId, reason});
}

// Do not accidentally roll a different room or a private page into the same recording.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url || change.status === 'loading') {
    stopForTab(tabId, 'navigation').catch(() => {});
  }
});
chrome.tabs.onRemoved.addListener(tabId => stopForTab(tabId, 'tab-closed').catch(() => {}));
chrome.runtime.onInstalled.addListener(details => {
  void syncPet(true);
  if (details.reason === 'install') chrome.runtime.openOptionsPage().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => { void syncPet(true); });

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.recorderSettings) {
    void hasOffscreen().then(open => open && capture({type: 'configure', settings: changes.recorderSettings.newValue})).catch(console.error);
  }
});
