// Each buffer starts with its own media header, so saved clips play independently.
export class ReplayBuffer {
  constructor(stream, options, save, warn) {
    this.stream = stream;
    this.options = options;
    this.save = save;
    this.warn = warn;
    this.windows = new Set();
  }

  rotate() {
    if (this.closed) return;
    clearTimeout(this.rotation);
    try {
      const media = new MediaRecorder(this.stream, this.options);
      const part = {media, chunks: [], start: Date.now()};
      media.ondataavailable = ({data}) => { if (data.size) part.chunks.push(data); };
      part.done = new Promise(resolve => {
        media.onstop = async () => {
          try {
            if (part.mark) {
              if (!part.chunks.length || part.error) throw new Error(part.error || '没有收到片段数据');
              await this.save(part.mark, new Blob(part.chunks, {type: media.mimeType}), part.start, part.end || Date.now());
            }
          } catch (error) {
            this.warn(error.message, part.mark);
          } finally {
            part.chunks = [];
            this.windows.delete(part);
            if (this.selected === part) this.selected = null;
            resolve();
          }
        };
      });
      media.onerror = event => { part.error = event.error?.message || '片段编码失败'; this.stopPart(part); };
      media.start(1000);
      this.windows.add(part);
      const previous = this.head;
      this.head = part;
      if (previous && !previous.mark) {
        previous.retire = setTimeout(() => this.stopPart(previous), 4000);
      }
      this.rotation = setTimeout(() => this.rotate(), 8000);
    } catch (error) {
      this.warn(error.message);
      this.rotation = setTimeout(() => this.rotate(), 8000);
    }
  }

  stopPart(part) {
    clearTimeout(part.retire);
    if (part.media.state !== 'inactive') {
      part.end = Date.now();
      part.media.stop();
    }
  }

  capture(makeMark) {
    if (this.closed) throw new Error('录像正在保存。');
    if (this.selected?.media.state === 'recording') return this.selected.mark;
    const now = Date.now();
    const candidates = [...this.windows].filter(part => part.media.state === 'recording' && !part.mark);
    const part = candidates.filter(p => p.start <= now - 4000).at(-1) || candidates[0];
    if (!part) throw new Error('精彩片段缓存未就绪。');
    clearTimeout(part.retire);
    part.mark = makeMark();
    this.selected = part;
    if (part === this.head) this.rotate();
    part.retire = setTimeout(() => this.stopPart(part), 6000);
    return part.mark;
  }

  async close() {
    this.closed = true;
    clearTimeout(this.rotation);
    const parts = [...this.windows];
    parts.forEach(part => this.stopPart(part));
    await Promise.all(parts.map(part => part.done));
  }
}
