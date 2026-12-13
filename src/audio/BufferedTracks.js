// Cache complete encoded songs; never decode the whole playlist into PCM memory.
export class BufferedTracks {
  constructor({ maxEntries = 2 } = {}) {
    this.urls = new Map();
    this.pending = new Map();
    this.maxEntries = maxEntries;
    this.disposed = false;
  }

  get(src) {
    const url = this.urls.get(src);
    if (url) {
      this.urls.delete(src);
      this.urls.set(src, url);
    }
    return url;
  }

  load(src, signal, onProgress = () => {}) {
    if (signal.aborted) return Promise.reject(signal.reason);
    if (this.disposed) return Promise.reject(new DOMException('Disposed', 'AbortError'));
    const cached = this.get(src);
    if (cached) return Promise.resolve(cached);
    let entry = this.pending.get(src);
    if (!entry || entry.controller.signal.aborted) {
      entry = { controller: new AbortController(), listeners: new Set(), progress: 0 };
      this.pending.set(src, entry);
      entry.promise = this._download(src, entry.controller.signal, progress => {
        entry.progress = progress;
        for (const listener of entry.listeners) listener.progress(progress);
      }).finally(() => {
        if (this.pending.get(src) === entry) this.pending.delete(src);
      });
    }
    return new Promise((resolve, reject) => {
      const listener = { progress: onProgress };
      const cleanup = () => {
        entry.listeners.delete(listener);
        signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        cleanup();
        if (!entry.listeners.size) entry.controller.abort();
        reject(signal.reason);
      };
      entry.listeners.add(listener);
      signal.addEventListener('abort', abort, { once: true });
      entry.promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
      onProgress(entry.progress);
    });
  }

  async prefetch(sources, signal) {
    const queue = [...new Set(sources.filter(Boolean))];
    // Two downloads avoid flooding the network while the scene and photos start.
    const worker = async () => {
      while (queue.length && !signal.aborted) {
        try { await this.load(queue.shift(), signal); }
        catch { /* Selecting a failed song retries it without stopping the queue. */ }
      }
    };
    await Promise.all([worker(), worker()]);
  }

  async _download(src, signal, onProgress) {
    let disk;
    try { disk = await globalThis.caches?.open('galaxy-complete-mp3-v1'); } catch {}
    let response;
    try { response = await disk?.match(src); } catch {}
    response ||= await fetch(src, { signal, cache: 'force-cache' });
    if (response.status !== 200 || response.headers.get('content-type')?.includes('text/html')) {
      await response.body?.cancel();
      throw new Error('无法下载歌曲，请检查网络后重试');
    }
    const total = response.headers.get('content-encoding')
      ? 0 : Number(response.headers.get('content-length')) || 0;
    const chunks = [];
    let loaded = 0;
    let lastReport = 0;
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (Date.now() - lastReport > 200) {
        onProgress(total ? Math.min(0.99, loaded / total) : null);
        lastReport = Date.now();
      }
    }
    signal.throwIfAborted();
    if (!loaded || (total && loaded !== total)) throw new Error('歌曲下载不完整，请重试');
    const blob = new Blob(chunks, { type: 'audio/mpeg' });
    try { await disk?.put(src, new Response(blob, { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(loaded) } })); } catch {}
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    this.urls.set(src, url);
    while (this.urls.size > this.maxEntries) {
      const oldest = this.urls.keys().next().value;
      URL.revokeObjectURL(this.urls.get(oldest));
      this.urls.delete(oldest);
    }
    onProgress(1);
    return url;
  }

  dispose() {
    this.disposed = true;
    for (const entry of this.pending.values()) entry.controller.abort();
    this.pending.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}
