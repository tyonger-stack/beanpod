const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];
const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31,
  34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371,
  408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166,
  1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024,
  3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845,
  8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500,
  20350, 22385, 24623, 27086, 29794, 32767,
];

export class XiaomiRemoteAudio {
  #predictor = 0;
  #index = 0;

  reset(predictor = 0, index = 0) {
    if (!Number.isInteger(predictor) || predictor < -32768 || predictor > 32767 || !Number.isInteger(index)) {
      throw new RangeError('Invalid ADPCM state');
    }
    this.#predictor = predictor;
    this.#index = Math.max(0, Math.min(88, index));
  }

  ingest(bytes) {
    const output = new Float32Array(bytes.length * 2);
    let offset = 0;
    for (const byte of bytes) {
      output[offset++] = this.#decode(byte >> 4);
      output[offset++] = this.#decode(byte & 15);
    }
    return output;
  }

  #decode(nibble) {
    const step = STEPS[this.#index];
    let diff = step >> 3;
    if (nibble & 1) diff += step >> 2;
    if (nibble & 2) diff += step >> 1;
    if (nibble & 4) diff += step;
    this.#predictor = Math.max(-32768, Math.min(32767, this.#predictor + (nibble & 8 ? -diff : diff)));
    this.#index = Math.max(0, Math.min(88, this.#index + INDEX[nibble & 7]));
    return this.#predictor / 32768;
  }
}
