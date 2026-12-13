// Cache encoded audio, keeping at most two complete songs in memory.
export class BufferedTracks {
  constructor() {
    this.urls = new Map();
  }

  get(src) {
    const url = this.urls.get(src);
    if (url) {
      this.urls.delete(src);
      this.urls.set(src, url);
    }
    return url;
  }

  async load(src, signal, onProgress) {
    const cached = this.get(src);
    if (cached) return cached;
    const response = await fetch(src, { signal, cache: 'force-cache' });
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
    const url = URL.createObjectURL(new Blob(chunks, { type: 'audio/mpeg' }));
    this.urls.set(src, url);
    while (this.urls.size > 2) {
      const oldest = this.urls.keys().next().value;
      URL.revokeObjectURL(this.urls.get(oldest));
      this.urls.delete(oldest);
    }
    onProgress(1);
    return url;
  }

  dispose() {
    for (const url of this.urls.values()) URL.revokeObjectURL(url);
    this.urls.clear();
  }
}
