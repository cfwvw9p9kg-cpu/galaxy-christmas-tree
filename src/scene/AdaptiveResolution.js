const SCALES = [1, 0.86, 0.72, 0.60, 0.50, 0.41, 0.34, 0.29];
const AUTO_MIN_SCALE = 0.60;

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
  sample(fps, minScale = AUTO_MIN_SCALE, targetFps = 48) {
    this.slowWindows = fps < targetFps ? this.slowWindows + 1 : 0;
    this.fastWindows = fps >= targetFps + 7 ? this.fastWindows + 1 : 0;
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
