export interface SampleRing {
  push(value: number): void;
  pushStrided(watchView: Float64Array, col: number, stride: number, frames: number): number;
  read(): Float32Array;
}

export function createSampleRing(size: number): SampleRing {
  const data = new Float32Array(size);
  let position = 0;
  let count = 0;
  return {
    push(value: number) {
      data[position] = value;
      if (++position === size) position = 0;
      if (count < size) count++;
    },
    pushStrided(watchView: Float64Array, col: number, stride: number, frames: number): number {
      let pos = position;
      let maxAbs = 0;
      for (let f = 0, idx = col; f < frames; f++, idx += stride) {
        const v = watchView[idx];
        const av = v < 0 ? -v : v;
        if (av > maxAbs) maxAbs = av;
        data[pos] = v;
        if (++pos === size) pos = 0;
      }
      position = pos;
      count = count + frames >= size ? size : count + frames;
      return maxAbs;
    },
    read() {
      const result = new Float32Array(count);
      if (!count) return result;
      const start = (position + size - count) % size;
      const firstLen = Math.min(count, size - start);
      result.set(data.subarray(start, start + firstLen), 0);
      if (firstLen < count) result.set(data.subarray(0, count - firstLen), firstLen);
      return result;
    },
  };
}

export interface DecimatedState {
  peak: number;
  peakR: number;
  start: number;
  count: number;
  prev: boolean;
  latched: number;
  frame: number;
  last: number;
  pitch: unknown;
  velocity: unknown;
}

export function createInitialDecimatedState(): DecimatedState {
  return {
    peak: 0,
    peakR: 0,
    start: 0,
    count: 0,
    prev: false,
    latched: 0,
    frame: 0,
    last: -Infinity,
    pitch: undefined,
    velocity: undefined,
  };
}

export function advancePureCvBlock(
  st: DecimatedState,
  step: number,
  left: SampleRing,
  watchView: Float64Array,
  wStride: number,
  colL: number,
  frames: number
): void {
  st.frame += frames;
  let curF = 0;
  let rem = frames;
  while (st.start + rem >= step) {
    const delta = step - st.start;
    const hitF = curF + delta - 1;
    left.push(watchView[hitF * wStride + colL]);
    curF = hitF + 1;
    rem -= delta;
    st.start = 0;
    st.latched = 0;
  }
  st.start += rem;
}

export function advancePureBinaryBlock(
  st: DecimatedState,
  step: number,
  left: SampleRing,
  watchView: Float64Array,
  wStride: number,
  colL: number,
  frames: number
): void {
  for (let f = 0, idx = colL; f < frames; f++, idx += wStride) {
    ++st.frame;
    const high = watchView[idx] > 0;
    if (high && !st.prev) {
      st.count++;
      st.last = st.frame;
      st.latched = 1;
    }
    st.prev = high;
    if (++st.start >= step) {
      left.push(st.prev || st.latched ? 1 : 0);
      st.start = 0;
      st.latched = 0;
    }
  }
}
