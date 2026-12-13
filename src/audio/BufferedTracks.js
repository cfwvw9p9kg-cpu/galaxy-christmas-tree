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

  async restoreStored(sources) {
    try {
      const disk = await globalThis.caches?.open('galaxy-complete-mp3-v1');
      if (!disk) return;
      for (const src of new Set(sources.filter(Boolean))) {
        if (this.disposed) return;
        if (this.get(src)) continue;
        const response = await disk.match(src);
        if (!response || response.status !== 200) continue;
        const blob = await response.blob();
        if (!blob.size || this.disposed || this.get(src)) continue;
        this.urls.set(src, URL.createObjectURL(blob));
        while (this.urls.size > this.maxEntries) {
          const oldest = this.urls.keys().next().value;
          URL.revokeObjectURL(this.urls.get(oldest));
          this.urls.delete(oldest);
        }
      }
    } catch { /* Storage restrictions must never delay streaming playback. */ }
  }

  pausePrefetch() {
    this.prefetchPaused = true;
    this.backgroundDownload?.controller.abort();
  }

  resumePrefetch() {
    this.prefetchPaused = false;
    this.resumeWaiting?.();
    this.resumeWaiting = null;
  }

  prioritize(src) {
    if (this.get(src)) return;
    this.prioritySrc = src;
    if (this.backgroundDownload?.src !== src) this.backgroundDownload?.controller.abort();
  }

  async prefetch(sources, signal) {
    const queue = [...new Set(sources.filter(Boolean))];
    // Current selection gets the full connection; cache the rest one at a time.
    while (queue.length && !signal.aborted) {
      if (this.prefetchPaused) {
        await new Promise(resolve => {
          const done = () => { signal.removeEventListener('abort', done); resolve(); };
          this.resumeWaiting = done;
          signal.addEventListener('abort', done, { once: true });
        });
        continue;
      }
      const selected = this.pending.get(this.prioritySrc);
      if (selected && !selected.controller.signal.aborted) {
        try { await selected.promise; } catch {}
        if (signal.aborted) break;
      }
      const src = queue.shift();
      if (this.get(src)) continue;
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener('abort', abort, { once: true });
      this.backgroundDownload = { src, controller };
      try { await this.load(src, controller.signal); }
      catch {
        if (controller.signal.aborted && !signal.aborted) queue.push(src);
      } finally {
        signal.removeEventListener('abort', abort);
        this.backgroundDownload = null;
      }
    }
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
    const restored = this.get(src);
    if (restored) { onProgress(1); return restored; }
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
    this.resumePrefetch();
    for (const entry of this.pending.values()) entry.controller.abort();
    this.pending.clear();
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}
