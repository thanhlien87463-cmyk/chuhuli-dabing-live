import {clock, csvCell, fields, platforms} from './common.js';
import {ReplayBuffer} from './replay.js';
import {listenLocally, matches, preferences} from './rules.js';

const formats = [
  ['video/mp4;codecs=avc1.42001f,mp4a.40.2', 'mp4'],
  ['video/webm;codecs=vp8,opus', 'webm'],
  ['video/webm', 'webm'],
];

export class Recording {
  constructor(message) {
    this.id = crypto.randomUUID();
    this.tabId = message.tabId;
    this.platform = message.platform;
    this.title = message.title || platforms[this.platform];
    this.address = message.address;
    this.status = 'starting';
    this.settings = preferences(message.settings);
    this.alertCount = 0;
    this.clipCount = 0;
    this.recent = [];
    this.burst = [];
    this.lastAuto = -Infinity;
    this.metrics = {};
    this.comments = 0;
    this.samples = 0;
    this.bytes = 0;
    this.backlog = 0;
    this.writes = Promise.resolve();
    this.closed = new Promise(resolve => { this.resolveClosed = resolve; });
    this.files = new Map();
  }

  snapshot() {
    return {
      id: this.id, tabId: this.tabId, platform: this.platform, title: this.title,
      address: this.address, status: this.status, startedAt: this.startedAt,
      folder: this.folder, metrics: this.metrics, comments: this.comments,
      samples: this.samples, bytes: this.bytes, notice: this.notice,
      video: this.video, error: this.error, recent: this.recent,
      clipCount: this.clipCount, alertCount: this.alertCount, lastAlert: this.lastAlert,
      voiceStatus: this.voiceStatus, clipNotice: this.clipNotice,
    };
  }

  async createWriter(name) {
    const handle = await this.directory.getFileHandle(name, {create: true});
    const writer = await handle.createWritable();
    this.files.set(name, writer);
    return writer;
  }

  async begin(stream, root, monitor = true) {
    this.stream = stream;
    if (!stream.getVideoTracks().length) throw new Error('Chrome 没有返回直播画面。');

    const format = formats.find(([mime]) => MediaRecorder.isTypeSupported(mime));
    if (!format) throw new Error('当前 Chrome 不支持直播录制编码。');
    this.recorder = new MediaRecorder(stream, {
      mimeType: format[0], videoBitsPerSecond: 4500000, audioBitsPerSecond: 128000,
    });
    this.video = 'video.' + format[1];
    if (!stream.getAudioTracks().length) this.notice = 'Chrome 没有返回该标签页的音轨。';

    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(part => String(part).padStart(2, '0')).join('');
    this.folder = date + '_' + time + '_' + platforms[this.platform] + '_' + this.id.slice(0, 6);
    this.root = root;
    this.directory = await root.getDirectoryHandle(this.folder, {create: true});
    await this.createWriter(this.video);
    await this.createWriter('danmaku.jsonl');
    await this.createWriter('timeline.jsonl');
    const metrics = await this.createWriter('metrics.csv');
    await metrics.write('\uFEFFtimestamp,offset_ms,online,likes,total_views,online_source,likes_source,total_views_source\r\n');
    if (this.reason) throw new Error('启动时已离开直播间或取消录制。');

    if (monitor && stream.getAudioTracks().length) {
      try {
        this.monitor = new AudioContext();
        const audio = this.monitor.createMediaStreamSource(stream);
        audio.connect(this.monitor.destination);
        void this.monitor.resume().catch(() => {});
      } catch {
        this.notice = '直播监听声音未恢复，录像仍会保存标签页音轨。';
      }
    }
    this.recorder.addEventListener('dataavailable', ({data}) => {
      if (data.size) this.queue(this.video, data, data.size);
    });
    this.recorder.addEventListener('stop', () => { void this.close(); }, {once: true});
    this.recorder.addEventListener('error', event => {
      this.error = '视频编码失败：' + (event.error?.message || '请重试');
      void this.stop('encoder-error');
    });

    await new Promise((resolve, reject) => {
      const onStart = () => {
        this.recorder.removeEventListener('error', onError);
        resolve();
      };
      const onError = event => {
        this.recorder.removeEventListener('start', onStart);
        reject(event.error || new Error('视频编码未启动。'));
      };
      this.recorder.addEventListener('start', onStart, {once: true});
      this.recorder.addEventListener('error', onError, {once: true});
      this.startedAt = clock();
      this.recorder.start(1000);
    });
    this.status = 'recording';
    this.replay = new ReplayBuffer(stream, {mimeType: format[0], videoBitsPerSecond: 3500000, audioBitsPerSecond: 128000},
      (mark, blob, start, end) => this.saveClip(mark, blob, start, end),
      (message, mark) => {
        this.clipNotice = '精彩片段未保存 · ' + message;
        if (mark) { mark.state = 'failed'; mark.error = message; this.log(mark); }
      });
    this.replay.rotate();
    this.configure(this.settings);
    stream.getVideoTracks().forEach(track => {
      track.addEventListener('ended', () => { void this.stop('capture-ended'); }, {once: true});
    });
    if (this.recorder.state === 'inactive') {
      await this.close();
    } else if (this.reason || stream.getVideoTracks().every(track => track.readyState === 'ended')) {
      void this.stop(this.reason || 'capture-ended');
    }
  }

  queue(name, data, size = 0) {
    const writer = this.files.get(name);
    this.backlog += size;
    this.writes = this.writes.then(async () => {
      if (this.failedWriter !== name) {
        await writer.write(data);
        this.bytes += size;
      }
    }).catch(error => {
      this.failedWriter = name;
      this.error ||= '写入失败：' + error.message;
      void this.stop('write-error');
    }).finally(() => { this.backlog -= size; });
    if (this.backlog > 96 * 1024 * 1024) {
      this.error ||= '保存位置写入过慢，已停止继续录制。';
      void this.stop('slow-disk');
    }
  }

  log(event) {
    this.queue('timeline.jsonl', JSON.stringify(event) + '\n');
  }

  remember(event) {
    this.recent.unshift(event);
    // A burst of warnings must not hide the clip playback buttons.
    const sameKind = this.recent.filter(item => item.kind === event.kind);
    if (sameKind.length > 20) this.recent.splice(this.recent.indexOf(sameKind.at(-1)), 1);
    this.log(event);
  }

  captureClip(source = '手动抓取', at = clock()) {
    if (this.status !== 'recording') throw new Error('请先开始录制。');
    return this.replay.capture(() => {
      const number = ++this.clipCount;
      const mark = {
        kind: 'clip', number, source, offset_ms: Math.max(0, Math.round(at - this.startedAt)),
        file: '精彩-' + String(number).padStart(3, '0') + '.' + this.video.split('.').pop(), state: 'capturing',
      };
      this.remember(mark);
      return mark;
    });
  }

  async saveClip(mark, blob, start, end) {
    const handle = await this.directory.getFileHandle(mark.file, {create: true});
    const writer = await handle.createWritable();
    try {
      await writer.write(blob);
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    Object.assign(mark, {state: 'saved', start_ms: Math.max(0, Math.round(start - this.startedAt)),
      end_ms: Math.max(0, Math.round(end - this.startedAt)), bytes: blob.size});
    this.log(mark);
  }

  configure(value, retryVoice = false) {
    this.settings = preferences(value);
    const wanted = this.settings.voice && this.settings.warnings.length > 0;
    if (this.status !== 'recording' || (wanted === this.voiceWanted && !(wanted && retryVoice))) return;
    this.voiceWanted = wanted;
    const generation = this.voiceGeneration = (this.voiceGeneration || 0) + 1;
    this.endVoice?.();
    this.endVoice = null;
    this.voiceStatus = wanted ? '正在检查中文语音包' : '语音检测已关闭';
    if (!wanted) return;
    const current = () => this.status === 'recording' && this.voiceGeneration === generation;
    const status = value => { if (current()) this.voiceStatus = value; };
    void listenLocally(this.stream.getAudioTracks()[0],
      text => this.analyze('直播语音', text, clock()), status, current
    ).then(end => { if (current()) this.endVoice = end; else end?.(); }).catch(error => status(error.message));
  }

  analyze(source, text, at) {
    const hits = matches(text, this.settings.warnings);
    if (hits.length) {
      this.lastAlert = {kind: 'alert', number: ++this.alertCount, source, words: hits,
        text: text.slice(0, 320), offset_ms: Math.max(0, Math.round(at - this.startedAt))};
      this.remember(this.lastAlert);
      this.onAlert?.(this.lastAlert);
    }
    if (source !== '弹幕' || !this.settings.autoHighlights) return;
    this.burst = this.burst.filter(time => at - time <= 5000).slice(-7);
    this.burst.push(at);
    if (at - this.lastAuto < 20000) return;
    const word = matches(text, this.settings.highlights)[0];
    if (word || this.burst.length >= 8) {
      this.lastAuto = at;
      try { this.captureClip(word ? '弹幕 · ' + word : '弹幕集中出现', at); }
      catch (error) { this.clipNotice = error.message; }
    }
  }

  ingest(events) {
    if (this.status !== 'recording' || !Array.isArray(events)) return;
    for (const event of events) {
      if (!Number.isFinite(event.at) || event.at < this.startedAt) continue;
      const timestamp = new Date(event.at).toISOString();
      const offset = Math.round(event.at - this.startedAt);
      if (event.kind === 'comment' && event.text) {
        this.comments += 1;
        this.analyze('弹幕', event.text, event.at);
        const entry = {timestamp, offset_ms: offset, nickname: event.nickname || '', text: event.text};
        this.queue('danmaku.jsonl', JSON.stringify(entry) + '\n');
      } else if (event.kind === 'caption' && event.text) {
        this.analyze('直播字幕', event.text, event.at);
      } else if (event.kind === 'metrics') {
        this.samples += 1;
        this.metrics = event.values;
        const values = fields.map(field => event.values[field]?.value);
        const sources = fields.map(field => event.values[field]?.source);
        const row = [timestamp, offset, ...values, ...sources].map(csvCell).join(',');
        this.queue('metrics.csv', row + '\r\n');
      }
    }
  }

  stop(reason) {
    this.reason ||= reason;
    if (this.status === 'recording') {
      this.status = 'saving';
      this.stoppedAt = clock();
      if (this.recorder.state !== 'inactive') this.recorder.stop();
      // If the stream ended first, the recorder already queued its stop event.
    }
    return this.closed;
  }

  releaseMedia() {
    this.stream?.getTracks().forEach(track => track.stop());
    if (this.monitor && this.monitor.state !== 'closed') void this.monitor.close().catch(() => {});
  }

  async close() {
    if (this.closing || this.status === 'starting') return;
    this.closing = true;
    this.status = 'saving';
    this.stoppedAt ||= clock();
    this.endVoice?.();
    await this.replay?.close();
    this.releaseMedia();
    await this.writes;
    for (const [name, writer] of this.files) {
      try {
        await writer.close();
      } catch (error) {
        this.error ||= '无法保存 ' + name + '：' + error.message;
      }
    }
    if (this.bytes === 0) this.error ||= '录制没有收到画面，请确认直播已播放后重试。';
    const summary = {
      ...this.snapshot(),
      status: this.error ? 'incomplete' : 'saved',
      startedAt: new Date(this.startedAt).toISOString(),
      endedAt: new Date(this.stoppedAt).toISOString(),
      duration_ms: Math.max(0, Math.round(this.stoppedAt - this.startedAt)),
      endReason: this.reason || 'capture-ended',
      timebase: 'offset_ms is relative to the start of the video. Timestamps reflect receipt in the viewer browser.',
      sourceNotes: {
        page_live: 'Visible live-room value at sampling time.',
        page_like_display: 'Like count displayed by Kuaishou. The page may show the account total before live data arrives.',
        room_load_snapshot: 'Public room data loaded with the page. May be rounded and is not refreshed.',
      },
    };
    try {
      const handle = await this.directory.getFileHandle('session.json', {create: true});
      const writer = await handle.createWritable();
      await writer.write(JSON.stringify(summary, null, 2) + '\n');
      await writer.close();
    } catch (error) {
      summary.error ||= '无法保存场次说明：' + error.message;
      summary.status = 'incomplete';
    }
    this.resolveClosed(summary);
  }

  async discardFailedStart() {
    this.releaseMedia();
    await Promise.allSettled([...this.files.values()].map(writer => writer.abort()));
    if (this.directory) await this.root.removeEntry(this.folder, {recursive: true}).catch(() => {});
    this.resolveClosed(null);
  }
}
