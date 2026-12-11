#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.setDefaultTimeout(5000);
  await page.evaluateOnNewDocument(() => {
    const devices = navigator.mediaDevices;
    const nativeOpen = devices.getUserMedia.bind(devices);
    const nativeEnumerate = devices.enumerateDevices.bind(devices);
    const test = { requests: [], holdNext: false, rejectPlayback: false, maskLabels: false };
    window.audioTest = test;
    devices.enumerateDevices = async () => [
      ...(await nativeEnumerate()).filter((device) => device.kind !== 'audioinput'),
      ...['a', 'b'].map((id) => ({
        deviceId: id,
        kind: 'audioinput',
        groupId: id,
        label: test.maskLabels ? '' : `Capture input ${id.toUpperCase()}`,
      })),
    ];
    devices.getUserMedia = async (constraints) => {
      if (!constraints.audio) return nativeOpen(constraints);
      const hold = test.holdNext;
      test.holdNext = false;
      const stream = await nativeOpen({ audio: true, video: false });
      const entry = { id: constraints.audio.deviceId?.exact, stream };
      test.requests.push(entry);
      if (hold) {
        try {
          await new Promise((resolve, reject) => Object.assign(entry, { resolve, reject }));
        } catch (error) {
          stream.getTracks().forEach((track) => track.stop());
          throw error;
        }
      }
      return stream;
    };
    const nativePlay = HTMLAudioElement.prototype.play;
    HTMLAudioElement.prototype.play = function () {
      if (test.rejectPlayback) return Promise.reject(new DOMException('Test audio playback failed', 'NotAllowedError'));
      return nativePlay.call(this);
    };
  });
  assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());
  const select = '#capture-audio-select';
  const listen = '.capture-listen input';
  await page.waitForSelector(`${select} option[value="b"]`);
  const change = (id) => page.select(select, id);
  const toggle = () => page.$eval(listen, (checkbox) => checkbox.click());
  const hold = () => page.evaluate(() => { window.audioTest.holdNext = true; });
  const count = () => page.evaluate(() => window.audioTest.requests.length);
  const pending = (index) => page.waitForFunction(
    (index) => Boolean(window.audioTest.requests[index]?.resolve), {}, index,
  );
  const playing = (index) => page.waitForFunction((index) => {
    const stream = window.audioTest.requests[index]?.stream;
    const audio = document.querySelector('audio');
    return stream && audio.srcObject === stream && !audio.paused;
  }, {}, index);
  const ended = (index) => page.waitForFunction(
    (index) => window.audioTest.requests[index]?.stream.getAudioTracks()[0].readyState === 'ended', {}, index,
  );
  const detached = () => page.evaluate(() =>
    document.querySelector('audio').srcObject === null && !document.querySelector('.capture-listen input').checked,
  );
  const release = (index) => page.evaluate((index) => window.audioTest.requests[index].resolve(), index);

  await change('a');
  let request = await count();
  await hold();
  await toggle();
  await pending(request);
  await toggle();
  await release(request);
  await ended(request);
  assert.equal(await detached(), true);
  console.log('A late permission result is released when monitoring was turned off');

  for (const rejected of [false, true]) {
    await change('a');
    request = await count();
    await hold();
    await toggle();
    await pending(request);
    await change('b');
    await playing(request + 1);
    if (rejected) {
      await page.evaluate((index) => {
        window.audioTest.requests[index].reject(new DOMException('Old request denied', 'NotAllowedError'));
      }, request);
    } else {
      await release(request);
    }
    await ended(request);
    assert(await page.evaluate((index) => {
      const newest = window.audioTest.requests[index + 1];
      return newest.id === 'b' && document.querySelector('audio').srcObject === newest.stream &&
        document.querySelector('.capture-listen input').checked && !document.querySelector('.panel--capture .error-text');
    }, request));
    await toggle();
    await ended(request + 1);
    console.log(`Switching input ignores an outdated ${rejected ? 'rejection' : 'success'}`);
  }

  request = await count();
  await toggle();
  await playing(request);
  await page.evaluate((index) => {
    const track = window.audioTest.requests[index].stream.getAudioTracks()[0];
    track.stop();
    track.dispatchEvent(new Event('ended'));
  }, request);
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.panel--capture [role="status"] .error-text'))
    .some((message) => message.textContent.includes('音訊來源已中斷')));
  assert.equal(await detached(), true);
  await toggle();
  await playing(request + 1);
  await toggle();
  await ended(request + 1);
  console.log('An ended input detaches, announces the interruption, and can be restarted');

  request = await count();
  await page.evaluate(() => { window.audioTest.rejectPlayback = true; });
  await toggle();
  await ended(request);
  assert.equal(await detached(), true);
  await page.evaluate(() => { window.audioTest.rejectPlayback = false; });
  console.log('A playback error releases the acquired track and detaches the element');

  await page.evaluate(() => {
    window.audioTest.maskLabels = true;
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  });
  await page.waitForFunction(() => document.querySelector('#capture-audio-select option')?.textContent.includes('音訊輸入'));
  request = await count();
  await hold();
  await toggle();
  await pending(request);
  await toggle();
  await release(request);
  await ended(request);
  assert.equal(await detached(), true);
  assert.equal(await count(), request + 1);
  console.log('Cancelling during input discovery does not start a monitor stream');
} finally {
  await browser.close();
}
