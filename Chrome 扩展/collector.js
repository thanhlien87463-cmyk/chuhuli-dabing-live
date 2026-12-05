(() => {
  if (globalThis.liveRecorderCollector) return;
  globalThis.liveRecorderCollector = true;

  const count = String.raw`\d[\d,，]*(?:\.\d+)?\s*(?:万|亿|[wWkK])?\s*\+?`;
  const exactCount = new RegExp('^' + count + '$');
  const labels = {
    online: '当前在线人数|实时在线人数|在线人数|在线观众|当前在线|同时在线|实时在线|人在线',
    likes: '本场获赞|本场点赞|累计点赞|点赞总数|点赞次数|点赞数|点赞',
    totalViews: '本场累计看播人数|累计看播人数|本场累计观看人数|累计观看人数|累计观看人次|累计看播人次|累计观看|累计看播|总观看人数|总观看人次|观看总人数|观看总人次|本场观看人数|本场观看人次',
  };
  let active;

  function clean(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function cleanCount(value) {
    const raw = clean(value).replace(/＋/g, '+');
    return exactCount.test(raw) ? raw.replace(/[\s,，]/g, '') : null;
  }

  function visible(element) {
    return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  }

  function countWithLabel(text, label) {
    const raw = clean(text).replace(/＋/g, '+');
    const separator = '[\\s：:·丨|，,]*';
    const numberAfter = new RegExp('^(?:' + label + ')' + separator + '(' + count + ')[人次]*$');
    const numberBefore = new RegExp('^(' + count + ')[人次]*' + separator + '(?:' + label + ')$');
    const matched = raw.match(numberAfter) || raw.match(numberBefore);
    return matched ? cleanCount(matched[1]) : null;
  }

  function getValue(element, label, allowNakedCount) {
    if (!element || !visible(element)) return null;
    return countWithLabel(element.textContent, label) ||
      countWithLabel(element.getAttribute('aria-label'), label) ||
      countWithLabel(element.getAttribute('title'), label) ||
      (allowNakedCount ? cleanCount(element.textContent) : null);
  }

  const selectors = {
    douyin: {
      online: ['[data-e2e="live-room-audience"]'],
      likes: ['[data-e2e="rooom-info-bar-anchor"] [class]:not(a):not(:has(*))'],
      totalViews: ['[data-e2e="live-room-total-viewers"]', '[data-e2e="live-room-total-views"]'],
    },
    kuaishou: {
      online: ['.billboard-top .top-count', '.panel-count', '.watching-count', '.audience-count', '.online-count'],
      likes: ['.like-fan-group .like-group .number', '.like-count', '.likes-count', '.live-like-count'],
      totalViews: ['.total-watch-count', '.total-view-count', '.cumulative-view-count'],
    },
  };

  function readPageValues(platform, scope) {
    const values = {};
    for (const [field, label] of Object.entries(labels)) {
      for (const selector of selectors[platform][field]) {
        const elements = scope.querySelectorAll(selector);
        const allowNaked = platform !== 'douyin' || field !== 'likes';
        const value = [...elements].map(element => getValue(element, label, allowNaked)).find(Boolean);
        if (value) {
          const source = selector.startsWith('.like-fan-group') ? 'page_like_display' : 'page_live';
          values[field] = {value, source};
          break;
        }
      }
    }
    if (Object.keys(values).length === Object.keys(labels).length) return values;

    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const missing = Object.keys(labels).filter(field => !values[field]);
    const patterns = Object.fromEntries(missing.map(field => [field, new RegExp(labels[field])]));
    let node;
    let inspected = 0;
    while ((node = walker.nextNode()) && inspected++ < 3500 && missing.length) {
      const raw = clean(node.data);
      if (!raw || raw.length > 45) continue;
      const element = node.parentElement;
      if (element.closest('script,style,.webcast-chatroom,.chat-history,[role="log"],[class*="gift"]')) continue;
      const matches = missing.filter(field => patterns[field].test(raw));
      if (!matches.length || !visible(element)) continue;
      const readingArea = [element, element.parentElement, element.parentElement?.parentElement];
      for (const field of matches) {
        const value = readingArea.map(item => getValue(item, labels[field], false)).find(Boolean);
        if (!value) continue;
        values[field] = {value, source: 'page_live'};
        missing.splice(missing.indexOf(field), 1);
      }
    }
    return values;
  }

  // Douyin includes a room-stat snapshot in its server-rendered page data.
  function douyinTotal() {
    for (const script of document.querySelectorAll('script:not([src])')) {
      const raw = script.textContent;
      if (!raw.includes('total_user_str')) continue;
      const json = raw.replaceAll('\\"', '"');
      const match = json.match(/"stats"\s*:\s*\{[^{}]{0,1000}?"total_user_str"\s*:\s*"([^"]+)"/);
      const value = cleanCount(match?.[1]);
      if (value) return {value, source: 'room_load_snapshot'};
    }
    return null;
  }

  function richText(element) {
    if (!element) return '';
    const copy = element.cloneNode(true);
    for (const emoji of copy.querySelectorAll('img')) emoji.replaceWith(emoji.alt || '');
    return clean(copy.textContent);
  }

  const adapter = {
    douyin: {
      scope: '[data-e2e="living-container"]',
      room: '.webcast-chatroom___list',
      row: '.webcast-chatroom___item:not(.webcast-chatroom___bottom_message)',
      parse(row) {
        const body = row.querySelector('[class*="webcast-chatroom___content-with-emoji-"]');
        if (!body) return null;
        const author = body.parentElement.previousElementSibling;
        const nickname = clean(author?.textContent).replace(/[：:]$/, '');
        const text = richText(body.parentElement);
        return nickname && text ? {nickname, text} : null;
      },
    },
    kuaishou: {
      scope: '.live-room',
      room: '.chat-history, [role="log"], .chat-message-list, .danmaku-list',
      row: '.chat-history :is(.comment-cell, li, .chat-item, .chat-message, .message-item, .comment-item, .danmaku-item), [data-message-id], .danmaku-list > *, [role="log"] > *',
      parse(row) {
        if (row.matches('.comment-cell')) {
          if (row.matches('.gift-comment, .system')) return null;
          const author = clean(row.querySelector(':scope > .username')?.textContent);
          const text = richText(row.querySelector(':scope > .comment:not(.light)'));
          return /[：:]$/.test(author) && text ? {nickname: author.slice(0, -1), text} : null;
        }
        if (row.querySelector('li, .comment-cell, .message-item, .chat-item, .chat-message')) return null;
        const user = row.querySelector('[class*="nickname"], [class*="nick-name"], [class*="user-name"], [class*="username"], [class*="sender"], [class*="author"], [class*="chat-user"]');
        const body = row.querySelector('[class*="message-content"], [class*="chat-content"], [class*="comment-content"], [class*="message-text"], [class*="chat-text"], [class*="msg-content"]');
        const nickname = clean(user?.textContent).replace(/[：:]$/, '');
        const text = richText(body);
        if (nickname && text) return {nickname, text};
        const match = richText(row).match(/^([^：:]{1,35})[：:]\s*(.{1,500})$/u);
        return match ? {nickname: clean(match[1]), text: clean(match[2])} : null;
      },
    },
  };

  function time() {
    return performance.timeOrigin + performance.now();
  }

  function flush(state) {
    if (active !== state || !state.events.length) return;
    const events = state.events.splice(0);
    chrome.runtime.sendMessage({
      destination: 'worker', type: 'events', id: state.id, events,
    }).catch(() => {});
  }

  function scanRows(state, roots, baseline = false) {
    const rows = new Set();
    for (const root of roots) {
      if (!root) continue;
      if (root.matches?.(state.rules.row)) rows.add(root);
      const parentRow = root.closest?.(state.rules.row);
      if (parentRow) rows.add(parentRow);
      for (const row of root.querySelectorAll?.(state.rules.row) || []) rows.add(row);
    }
    const at = time();
    for (const row of rows) {
      if (!row.isConnected || !row.closest(state.rules.room)) continue;
      const data = state.rules.parse(row);
      if (!data) continue;
      const key = data.nickname + '\0' + data.text;
      if (state.seen.get(row) === key) continue;
      state.seen.set(row, key);
      const id = row.dataset.messageId || row.dataset.id;
      if (id && state.ids.has(id)) continue;
      if (id) state.ids.add(id);
      if (state.ids.size > 3000) state.ids.delete(state.ids.values().next().value);
      if (baseline) continue;
      state.events.push({kind: 'comment', at, ...data});
    }
    flush(state);
  }

  function readCaptions(state) {
    if (active !== state || location.pathname !== state.address) return;
    const visibleText = new Set();
    for (const video of document.querySelectorAll('video')) {
      for (const track of video.textTracks) {
        if (!['subtitles', 'captions'].includes(track.kind)) continue;
        for (const cue of track.activeCues || []) {
          const text = clean(cue.text);
          if (text) visibleText.add(text);
        }
      }
    }
    for (const node of document.querySelectorAll('xg-subtitle,[data-e2e="live-subtitle"],.xgplayer-subtitles,.live-subtitle')) {
      const text = clean(node.textContent);
      if (text && visible(node)) visibleText.add(text);
    }
    for (const text of visibleText) {
      if (text.length <= 600 && !state.captions.has(text)) state.events.push({kind: 'caption', at: time(), text});
    }
    state.captions = visibleText;
    flush(state);
  }

  function sample(state) {
    if (active !== state || location.pathname !== state.address) return;
    const scope = document.querySelector(state.rules.scope) || document.querySelector('main') || document.body;
    const values = readPageValues(state.platform, scope);
    if (state.platform === 'douyin' && !values.totalViews) {
      if (state.initialTotal) values.totalViews = state.initialTotal;
    }
    state.events.push({kind: 'metrics', at: time(), values});
    flush(state);
  }

  function stop() {
    if (!active) return;
    active.observer.disconnect();
    clearInterval(active.timer);
    clearInterval(active.captionTimer);
    active = null;
  }

  function start(message) {
    if (active?.id === message.id) return true;
    stop();
    const rules = adapter[message.platform];
    if (!rules || location.pathname !== message.address) return false;
    const state = {...message, rules, seen: new WeakMap(), ids: new Set(), captions: new Set(), events: []};
    if (state.platform === 'douyin') state.initialTotal = douyinTotal();
    active = state;
    scanRows(state, [document], true);
    state.observer = new MutationObserver(records => {
      if (location.pathname !== state.address) return;
      const roots = records.flatMap(record => {
        const target = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
        const affectedRow = target?.closest(rules.room) ? target : null;
        return [affectedRow, ...[...record.addedNodes].filter(node => node.nodeType === Node.ELEMENT_NODE)];
      });
      scanRows(state, roots);
    });
    state.observer.observe(document.body, {subtree: true, childList: true, characterData: true});
    sample(state);
    state.captionTimer = setInterval(() => readCaptions(state), 500);
    state.timer = setInterval(() => sample(state), 5000);
    return true;
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.type === 'collect-start') respond({ok: start(message)});
    if (message.type === 'collect-stop' && active?.id === message.id) stop();
  });
})();
