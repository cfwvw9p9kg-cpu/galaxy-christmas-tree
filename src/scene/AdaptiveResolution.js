const SCALES = [1, 0.86, 0.72, 0.60];

export class AdaptiveResolution {
  constructor() {
    this.reset();
  }

  get scale() {
    return SCALES[this.step];
  }

  reset() {
    this.step = 0;
    this.resetSamples();
  }

  resetSamples() {
    this.slowWindows = 0;
    this.fastWindows = 0;
  }

  // The renderer measures one FPS sample every 500 ms.
  sample(fps, minScale = SCALES.at(-1)) {
    this.slowWindows = fps < 48 ? this.slowWindows + 1 : 0;
    this.fastWindows = fps >= 55 ? this.fastWindows + 1 : 0;
    if (this.slowWindows >= 2 && SCALES[this.step + 1] >= minScale) {
      this.step++;
    } else if (this.fastWindows >= 20 && this.step > 0) {
      this.step--;
    } else {
      return false;
    }
    this.resetSamples();
    return true;
  }
}
