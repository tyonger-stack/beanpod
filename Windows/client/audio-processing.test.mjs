import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automationDefaults, validatePreferences } from '../cloud/settings.mjs';
import { AudioCapture } from './audio-capture.mjs';
const keys = ['echoCancellation', 'noiseSuppression', 'autoGainControl'];
test('audio preference defaults, valid persisted values and invalid boundary inputs', () => {
  for (const key of keys) {
    assert.equal(automationDefaults[key], true);
    assert.doesNotThrow(() => validatePreferences({ [key]: false }));
    assert.doesNotThrow(() => validatePreferences({ [key]: true }));
    assert.throws(() => validatePreferences({ [key]: 'true' }));
  }
});
test('failed processing verification stops acquired mic instead of silently recording', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let stopped = false;
  const track = { stop() { stopped = true; }, addEventListener() {}, getSettings: () => ({ echoCancellation: false }) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
    getSupportedConstraints: () => Object.fromEntries(keys.map(key => [key, true])),
    getUserMedia: async options => { assert.equal(options.audio.echoCancellation.exact, true); return { getTracks: () => [track], getAudioTracks: () => [track] }; }
  } } });
  try {
    const capture = new AudioCapture('microphone', () => {});
    await assert.rejects(capture.open(), /echoCancellation/);
    assert.equal(stopped, true);
    assert.equal(capture.closed, true);
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original); else delete globalThis.navigator;
  }
});

test('cancelling while loading preferences never requests microphone access', async () => {
  let resolve;
  const prefs = new Promise(done => { resolve = done; });
  const capture = new AudioCapture('microphone', () => {});
  const opening = capture.open(undefined, () => prefs);
  await capture.close();
  resolve({});
  await assert.rejects(opening, /录音已取消/);
});
test('unsupported disabled processing stays usable with unknown actual settings; enabled missing settings fail', async () => {
  const originals = Object.fromEntries(['navigator', 'AudioContext', 'MediaStream'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let options, stopped = false;
  const track = { readyState: 'live', stop() { stopped = true; }, addEventListener() {}, getSettings: () => ({}) };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const supported = {};
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
    getSupportedConstraints: () => supported,
    getUserMedia: async value => { options = value; return stream; }
  } } });
  globalThis.MediaStream = class { constructor() { return stream; } };
  globalThis.AudioContext = class {
    createMediaStreamDestination() { return { stream }; }
    createAnalyser() { return {}; }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    async resume() {}
    async close() { this.state = 'closed'; }
  };
  try {
    const off = Object.fromEntries(keys.map(key => [key, false]));
    const capture = new AudioCapture('microphone', () => {});
    await capture.open(undefined, off);
    assert.equal(options.audio, true);
    for (const key of keys) assert.deepEqual(capture.microphoneProcessing[key], { requested: false, actual: null });
    await capture.close();
    assert.equal(stopped, true);
    await assert.rejects(new AudioCapture('microphone', () => {}).open(), /Unsupported/);
    Object.assign(supported, Object.fromEntries(keys.map(key => [key, true])));
    await assert.rejects(new AudioCapture('microphone', () => {}).open(), /echoCancellation/);
    const supportedOff = new AudioCapture('microphone', () => {});
    await supportedOff.open(undefined, off);
    for (const key of keys) assert.equal(options.audio[key].exact, false);
    await supportedOff.close();
  } finally {
    for (const [key, descriptor] of Object.entries(originals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  }
});
