#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require('puppeteer-core');
const base = process.argv[2] || 'http://127.0.0.1:4182/acg-tools/champions/';
const fixture = fileURLToPath(new URL('../public/fixtures/team-preview-live-latest.jpg', import.meta.url));
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH,
  headless: true,
  args: ['--disable-gpu', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  page.setDefaultTimeout(12000);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('pkmn-champions-auto-recognize', '0');
    const devices = navigator.mediaDevices;
    const nativeOpen = devices.getUserMedia.bind(devices);
    const nativeEnumerate = devices.enumerateDevices.bind(devices);
    window.captureTest = { holdNext: false, rejectPlay: false, captureAttempts: 0 };
    devices.enumerateDevices = async () => {
      const test = window.captureTest;
      if (!test.inputs) return nativeEnumerate();
      const snapshot = test.inputs.map(([deviceId, label]) => ({ kind: 'videoinput', deviceId, label }));
      if (test.holdEnumeration) {
        test.holdEnumeration = false;
        await new Promise((resolve) => { test.releaseEnumeration = resolve; });
      }
      return snapshot;
    };
    devices.getUserMedia = async (constraints) => {
      const test = window.captureTest;
      if (constraints.video && typeof constraints.video === 'object') test.captureAttempts++;
      if (constraints.video && test.holdFailure) {
        test.holdFailure = false;
        await new Promise((resolve) => { test.releaseFailure = resolve; });
        throw new DOMException('Test capture profile rejection', 'OverconstrainedError');
      }
      if (test.inputs && constraints.video && typeof constraints.video === 'object') {
        const { deviceId, ...video } = constraints.video;
        test.requestedCamera = deviceId?.exact;
        if (test.requestedCamera && !test.inputs.some(([id]) => id === test.requestedCamera)) {
          throw new DOMException('Test capture device is absent', 'NotFoundError');
        }
        constraints = { ...constraints, video };
      }
      const stream = constraints.video && test.captureCanvas
        ? test.captureCanvas.captureStream(24)
        : await nativeOpen(constraints);
      const inputId = constraints.video && test.captureInputId;
      if (inputId) {
        const track = stream.getVideoTracks()[0];
        const getSettings = track.getSettings.bind(track);
        track.getSettings = () => ({ ...getSettings(), deviceId: inputId });
      }
      if (constraints.video && test.holdNext) {
        test.holdNext = false;
        test.lateTrack = stream.getVideoTracks()[0];
        await new Promise((resolve) => { test.release = resolve; });
      }
      return stream;
    };
    const nativePlay = HTMLVideoElement.prototype.play;
    HTMLVideoElement.prototype.play = function () {
      if (window.captureTest.rejectPlay) {
        window.captureTest.rejectedTrack = this.srcObject.getVideoTracks()[0];
        return Promise.reject(new DOMException('Test playback rejection', 'NotAllowedError'));
      }
      return nativePlay.call(this);
    };
    const nativeYield = window.scheduler?.yield?.bind(window.scheduler);
    Object.defineProperty(window, 'scheduler', {
      value: { yield() {
        const test = window.captureTest;
        test.yields = (test.yields ?? 0) + 1;
        if (test.holdRecognition) {
          test.holdRecognition = false;
          return new Promise((resolve) => { test.resumeRecognition = resolve; });
        }
        return nativeYield ? nativeYield() : new Promise((resolve) => setTimeout(resolve, 0));
      } },
    });
  });
  assert((await page.goto(base, { waitUntil: 'networkidle0' })).ok());
  await page.waitForSelector('.capture-sources option:nth-child(2)');

  async function clickSource(label) {
    const menu = '.capture-sources';
    if (!await page.$eval(menu, (element) => element.open)) await page.click(`${menu} summary`);
    const button = await page.$(`${menu} button::-p-text(${label})`);
    assert(button, `Missing capture action: ${label}`);
    await button.click();
  }

  const recognize = 'button[aria-label="辨認敵方隊伍"]';
  const captureVideo = '.capture-preview__video';
  const waitForStatus = (label) => page.waitForFunction((value) => {
    return document.querySelector('.capture-bar .status-pill').textContent.trim() === value;
  }, { timeout: 5500 }, label);

  await clickSource('開啟鏡頭');
  await page.waitForSelector(`${recognize}:enabled`);
  await page.$eval(captureVideo, (video) => {
    const track = video.srcObject.getVideoTracks()[0];
    Object.defineProperty(track, 'muted', { configurable: true, value: true });
    track.dispatchEvent(new Event('mute'));
  });
  await waitForStatus('畫面中斷');
  assert(await page.$eval(recognize, (button) => button.disabled));
  await page.$eval(captureVideo, (video) => {
    const quality = video.getVideoPlaybackQuality();
    // The counter can advance during mute. Keep it fixed after unmute.
    Object.defineProperty(video, 'getVideoPlaybackQuality', {
      configurable: true,
      value: () => ({ totalVideoFrames: quality.totalVideoFrames + 10, droppedVideoFrames: quality.droppedVideoFrames }),
    });
    const track = video.srcObject.getVideoTracks()[0];
    delete track.muted;
    track.dispatchEvent(new Event('unmute'));
  });
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 520)));
  assert(await page.$eval(recognize, (button) => button.disabled), 'Frames counted during mute cannot enable recognition after unmute');
  await page.$eval(captureVideo, (video) => { delete video.getVideoPlaybackQuality; });
  await page.waitForSelector(`${recognize}:enabled`);
  console.log('Muted capture blocks recognition; fresh frames resume it');

  await page.$eval(captureVideo, (video) => {
    const lastQuality = video.getVideoPlaybackQuality();
    Object.defineProperty(video, 'getVideoPlaybackQuality', { configurable: true, value: () => lastQuality });
  });
  await waitForStatus('畫面中斷');
  assert(await page.$eval(recognize, (button) => button.disabled));
  await page.$eval(captureVideo, (video) => { delete video.getVideoPlaybackQuality; });
  await page.waitForSelector(`${recognize}:enabled`);
  console.log('A stalled rendered frame counter disables recognition and recovers');

  await page.$eval(captureVideo, (video) => {
    const track = video.srcObject.getVideoTracks()[0];
    window.captureTest.endedTrack = track;
    track.stop();
    // The browser dispatches ended for a hardware disconnect. stop() does not.
    track.dispatchEvent(new Event('ended'));
  });
  await page.waitForFunction(() => document.querySelector('.panel--capture .error-text')?.textContent.includes('鏡頭已中斷'));
  assert(await page.$eval(recognize, (button) => button.disabled));
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject), null);
  await clickSource('開啟鏡頭');
  await page.waitForSelector(`${recognize}:enabled`);
  assert(await page.$eval(captureVideo, (video) => video.srcObject.getVideoTracks()[0] !== window.captureTest.endedTrack));
  await clickSource('關閉鏡頭');
  console.log('Ended track detaches; opening the camera creates a replacement stream');

  await page.evaluate(() => { window.captureTest.rejectPlay = true; });
  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => window.captureTest.rejectedTrack?.readyState === 'ended');
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject), null);
  await page.evaluate(() => { window.captureTest.rejectPlay = false; });
  console.log('A rejected playback releases the acquired camera track');

  await page.evaluate(() => {
    window.captureTest.captureAttempts = 0;
    window.captureTest.holdFailure = true;
  });
  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => Boolean(window.captureTest.releaseFailure));
  await clickSource('取消連接');
  await waitForStatus('未連接');
  await page.evaluate(async () => {
    window.captureTest.releaseFailure();
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  assert.equal(await page.evaluate(() => window.captureTest.captureAttempts), 1, 'Cancelled requests should not retry');
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject), null);
  console.log('A cancelled capture request ignores a late profile rejection and does not retry');

  await page.evaluate(() => {
    window.captureTest.captureAttempts = 0;
    window.captureTest.holdNext = true;
    const button = [...document.querySelectorAll('.capture-sources button')]
      .find((element) => element.textContent.trim() === '開啟鏡頭');
    button.click();
    button.click();
  });
  await page.waitForFunction(() => Boolean(window.captureTest.release));
  assert.equal(await page.evaluate(() => window.captureTest.captureAttempts), 1);
  const input = await page.waitForSelector('input[type=file]');
  await input.uploadFile(fixture);
  await waitForStatus('靜態圖');
  await page.evaluate(() => window.captureTest.release());
  await page.waitForFunction(() => window.captureTest.lateTrack.readyState === 'ended');
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject), null);
  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  console.log('Duplicate open is ignored; a late stream releases without replacing the still image (6/6)');

  const toggleAutomatic = () => page.$$eval('.settings__check', (labels) => {
    const label = labels.find((entry) => entry.textContent.includes('自動辨認'));
    label.querySelector('input').click();
  });
  async function holdRecognition(automatic = false) {
    await page.evaluate(() => {
      Object.assign(window.captureTest, { holdRecognition: true, resumeRecognition: null, yields: 0 });
    });
    if (automatic) await toggleAutomatic();
    else await page.click(recognize);
    await page.waitForFunction(() => typeof window.captureTest.resumeRecognition === 'function');
  }

  await holdRecognition();
  await page.evaluate(() => {
    window.captureTest.rejectPlay = true;
    window.captureTest.rejectedTrack = null;
  });
  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => window.captureTest.rejectedTrack?.readyState === 'ended');
  await waitForStatus('靜態圖');
  assert.match(await page.$eval('.capture-result', (element) => element.textContent), /辨認中/);
  await page.evaluate(() => {
    window.captureTest.rejectPlay = false;
    window.captureTest.resumeRecognition();
  });
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  console.log('Camera startup failure leaves an in-flight still-image scan intact (6/6)');

  await page.evaluate(() => {
    const canvas = window.captureTest.captureCanvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
  });
  await toggleAutomatic();
  await page.waitForFunction(() => document.querySelector('.capture-result')?.title === '已鎖定');
  const stillRecognitionYields = await page.evaluate(() => window.captureTest.yields);
  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => document.querySelector('.capture-preview__video').srcObject !== null);
  await page.waitForFunction(() => [...document.querySelectorAll('.capture-sources button')]
    .some((button) => button.textContent === '關閉鏡頭'), { timeout: 1000 });
  await page.waitForFunction(() => document.querySelector('.panel--capture .error-text')
    ?.textContent.includes('仍可使用目前的靜態圖'), { timeout: 2800 });
  await waitForStatus('靜態圖');
  assert.equal(await page.$eval('.capture-result', (node) => node.title), '已鎖定');
  assert.equal(await page.evaluate(() => window.captureTest.yields), stillRecognitionYields);
  await toggleAutomatic();
  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  await page.$eval(captureVideo, (video) => {
    window.captureTest.waitingTrack = video.srcObject.getVideoTracks()[0];
  });
  await clickSource('關閉鏡頭');
  assert.equal(await page.evaluate(() => window.captureTest.waitingTrack.readyState), 'ended');
  await waitForStatus('靜態圖');
  assert.match(await page.$eval('.capture-result', (node) => node.textContent), /辨認 6\/6/);
  console.log('While the camera waits for its first frame, the still remains recognizable and closing releases the track');

  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => document.querySelector('.panel--capture .error-text')
    ?.textContent.includes('仍可使用目前的靜態圖'), { timeout: 3200 });
  await page.evaluate(async () => {
    const test = window.captureTest;
    const image = document.querySelector('.capture-preview__still');
    await image.decode();
    const canvas = test.captureCanvas;
    const context = canvas.getContext('2d');
    const draw = () => context.drawImage(image, 0, 0, canvas.width, canvas.height);
    draw();
    test.startupTimer = setInterval(draw, 42);
  });
  await waitForStatus('擷取中');
  assert.equal(await page.$('.capture-preview__still'), null);
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject.getVideoTracks()[0] !== window.captureTest.waitingTrack), true);
  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  await clickSource('關閉鏡頭');
  await page.evaluate(() => clearInterval(window.captureTest.startupTimer));
  console.log('The first fresh frame replaces the still automatically and the replacement stream recognizes 6/6');

  const team = () => page.$$eval('.panel--enemy .pkmn-card__species-select', (fields) => fields.map(({ value }) => value));
  const originalTeam = await team();
  const replacementTeam = ['chesnaught', 'mimikyu', 'ninetalesalola', 'swampert', 'typhlosionhisui', 'greninja'];
  await page.evaluate(async () => {
    const test = window.captureTest;
    test.captureInputId = 'first-capture-card';
    const image = new Image();
    image.src = new URL('fixtures/team-preview-test-2.jpg', document.baseURI).href;
    await image.decode();
    const canvas = test.captureCanvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    // Redraw the known selection screen to model a camera sending unchanged content.
    test.captureImage = image;
    test.drawCapture = () => {
      if (test.captureImage) context.drawImage(test.captureImage, 0, 0);
      else {
        context.fillStyle = test.captureFill;
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
    };
    test.drawCapture();
    test.frameTimer = setInterval(test.drawCapture, 42);
  });
  for (const cause of ['mute', 'stall', 'ended', 'close']) {
    await clickSource('開啟鏡頭');
    await waitForStatus('擷取中');
    await holdRecognition(cause === 'mute');
    if (cause === 'close') {
      await clickSource('關閉鏡頭');
    } else {
      await page.$eval(captureVideo, (video, cause) => {
        const track = video.srcObject.getVideoTracks()[0];
        if (cause === 'mute') {
          Object.defineProperty(track, 'muted', { configurable: true, value: true });
          track.dispatchEvent(new Event('mute'));
        } else if (cause === 'stall') {
          const frames = video.getVideoPlaybackQuality();
          Object.defineProperty(video, 'getVideoPlaybackQuality', { configurable: true, value: () => frames });
        } else {
          track.stop();
          track.dispatchEvent(new Event('ended'));
        }
      }, cause);
    }
    await waitForStatus(cause === 'close' || cause === 'ended' ? '未連接' : '畫面中斷');
    const status = await page.$eval('.capture-result', (element) => element.textContent);
    await page.evaluate(() => window.captureTest.resumeRecognition());
    assert(!status.includes('辨認中'), `${cause} must cancel recognition before the interrupted work resumes`);
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
    assert.deepEqual(await team(), originalTeam, `${cause} must preserve the existing team`);
    assert.equal(await page.evaluate(() => window.captureTest.yields), 1, `${cause} must stop the old scan at its next yield`);
    if (cause === 'mute' || cause === 'stall') {
      if (cause === 'mute') await toggleAutomatic();
      await page.$eval(captureVideo, (video) => { delete video.getVideoPlaybackQuality; });
      await clickSource('關閉鏡頭');
    }
  }
  console.log('Mute cancels an automatic scan; stall, end, and close cancel manual scans without changing the team');
  await clickSource('開啟鏡頭');
  await waitForStatus('擷取中');
  await page.$eval(captureVideo, (video) => {
    const track = video.srcObject.getVideoTracks()[0];
    Object.defineProperty(track, 'muted', { configurable: true, value: true });
    track.dispatchEvent(new Event('mute'));
    window.captureTest.yields = 0;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space' }));
  });
  await waitForStatus('畫面中斷');
  assert.equal(await page.evaluate(() => window.captureTest.yields), 0, 'A shortcut cannot scan a muted track before React renders');
  await page.$eval(captureVideo, (video) => {
    const track = video.srcObject.getVideoTracks()[0];
    delete track.muted;
    track.dispatchEvent(new Event('unmute'));
  });
  await waitForStatus('擷取中');
  await page.click(recognize);
  await page.waitForFunction(() => document.querySelector('.capture-result').textContent.includes('辨認 6/6'));
  assert.deepEqual(await team(), replacementTeam);
  console.log('A shortcut cannot start on a muted track; recovery recognizes the replacement team 6/6');

  const waitForAutoPhase = (phase) => page.waitForFunction((phase) =>
    document.querySelector('.capture-result')?.title === phase, {}, phase);
  const recoveryResult = () => page.$eval('.capture-result', (node) => node.textContent.trim());
  async function setMuted(muted) {
    await page.$eval(captureVideo, (video, muted) => {
      const track = video.srcObject.getVideoTracks()[0];
      if (muted) Object.defineProperty(track, 'muted', { configurable: true, value: true });
      else delete track.muted;
      track.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
    }, muted);
    await waitForStatus(muted ? '畫面中斷' : '擷取中');
  }
  async function setVideoImage(filename, fill = '#000', { neutralTitle = false, markFrame = false, maskSprites = false } = {}) {
    await page.evaluate(async (filename, fill, neutralTitle, markFrame, maskSprites) => {
      const test = window.captureTest;
      if (filename) {
        const image = new Image();
        image.src = new URL(`fixtures/${filename}`, document.baseURI).href;
        await image.decode();
        if (neutralTitle || markFrame || maskSprites) {
          const copy = document.createElement('canvas');
          copy.width = image.naturalWidth;
          copy.height = image.naturalHeight;
          const context = copy.getContext('2d');
          context.drawImage(image, 0, 0);
          if (maskSprites) {
            const pitch = 0.699 / 6;
            context.fillStyle = '#613149';
            for (const slot of [1, 5]) {
              context.fillRect(copy.width * 0.832, copy.height * (0.137 + pitch * (slot + 0.03)),
                copy.width * 0.074, copy.height * pitch * 0.94);
            }
          }
          if (neutralTitle) {
            context.fillStyle = '#202020';
            context.fillRect(copy.width * 0.44, 0, copy.width * 0.12, copy.height * 0.07);
          }
          if (markFrame) {
            // Identify this test frame outside the recognition regions.
            context.fillStyle = '#ff00ff';
            context.fillRect(0, 0, 16, 16);
          }
          test.captureImage = copy;
        } else {
          test.captureImage = image;
        }
      } else {
        test.captureImage = null;
        test.captureFill = fill;
      }
      test.drawCapture();
    }, filename, fill, neutralTitle, markFrame, maskSprites);
  }
  const winds = '.speed-axis__tw input';
  const scarf = '.panel--enemy .pkmn-card:nth-child(5) button.scarf-toggle';
  const readWinds = () => page.$$eval(winds, (fields) => fields.map((field) => field.checked));
  const setWinds = () => page.$$eval(winds, (fields) => fields.forEach((field) => { if (!field.checked) field.click(); }));
  // The updated canvas can take a frame to reach the video element.
  const waitForVideoColor = (expected) => page.waitForFunction((selector, expected) => {
    const video = document.querySelector(selector);
    if (!video?.videoWidth) return false;
    const sample = document.createElement('canvas');
    sample.width = sample.height = 1;
    const context = sample.getContext('2d', { willReadFrequently: true });
    context.drawImage(video, 8, 8, 1, 1, 0, 0, 1, 1);
    const actual = context.getImageData(0, 0, 1, 1).data;
    return expected.every((channel, index) => Math.abs(channel - actual[index]) < 20);
  }, {}, captureVideo, expected);
  const waitForRecognizedTeam = (expected) => page.waitForFunction((expected) => {
    const slots = document.querySelectorAll('.panel--enemy .pkmn-card__species-select');
    return document.querySelector('.capture-result').textContent.includes('辨認 6/6') &&
      slots.length === expected.length && Array.from(slots).every(({ value }, index) => value === expected[index]);
  }, {}, expected);
  await toggleAutomatic();
  await waitForAutoPhase('已鎖定');
  await page.select('.panel--enemy .pkmn-card:first-child .pkmn-card__species-select', 'heatran');
  await page.$eval(scarf, (button) => button.click());
  await setWinds();
  await page.$eval('.panel--speed .ally-icon-strip__btn:first-child', (button) => button.click());
  const comparison = await page.$eval('.speed-context', (node) => node.textContent);
  const editedTeam = await team();

  await setMuted(true);
  await waitForAutoPhase('待命');
  await setMuted(false);
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), editedTeam, 'Resuming an unchanged preview must preserve the manual team edit');
  assert.deepEqual(await readWinds(), [true, true]);
  assert.equal(await page.$eval(scarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.equal(await page.$eval('.speed-context', (node) => node.textContent), comparison);
  console.log('Unchanged live preview after mute preserves manual edit, Scarf, both Tailwinds, and ally comparison');

  await setVideoImage(null);
  await waitForAutoPhase('待命');
  await waitForStatus('擷取中');
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 2000)));
  await setVideoImage('team-preview-test-2.jpg');
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), editedTeam, 'Black frames without a mute event must not count as a new round');
  assert.deepEqual(await readWinds(), [true, true]);
  console.log('Black frames delivered by a live stream preserve the battle when the same preview returns');

  await setMuted(true);
  await waitForAutoPhase('待命');
  await setVideoImage('team-preview-live-latest.jpg');
  await setMuted(false);
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), originalTeam, 'A different preview immediately after mute must open the new battle');
  assert.deepEqual(await readWinds(), [false, false]);
  const newScarf = '.panel--enemy .pkmn-card:nth-child(3) button.scarf-toggle';
  assert.equal(await page.$eval(newScarf, (button) => button.getAttribute('aria-pressed')), 'false');
  assert.equal(await page.$('.speed-context'), null);
  console.log('A different preview immediately after mute is recognized as a new battle');

  await setWinds();
  await setMuted(true);
  await waitForAutoPhase('待命');
  await setVideoImage(null, '#90bfd9');
  await setMuted(false);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 2000)));
  await setVideoImage('team-preview-live-latest.jpg', undefined, { neutralTitle: true });
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), originalTeam);
  assert.deepEqual(await readWinds(), [false, false], 'An observed departure allows the same team to start a new battle');
  console.log('After leaving preview, the same lineup starts a new battle without a colored title');

  await setVideoImage(null, '#90bfd9');
  await waitForAutoPhase('待命');
  await setVideoImage('team-preview-live-latest.jpg', undefined, { maskSprites: true });
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), originalTeam.with(1, '').with(5, ''));

  async function reopenAfterTrackEnds(nextDeviceId) {
    await page.$eval(captureVideo, (video, nextDeviceId) => {
      const track = video.srcObject.getVideoTracks()[0];
      track.stop();
      track.dispatchEvent(new Event('ended'));
      if (nextDeviceId) window.captureTest.captureInputId = nextDeviceId;
    }, nextDeviceId);
    await waitForStatus('未連接');
    await clickSource('開啟鏡頭');
    await waitForStatus('擷取中');
    await waitForAutoPhase('已鎖定');
  }

  await page.select('.panel--enemy .pkmn-card:first-child .pkmn-card__species-select', 'heatran');
  await page.$eval(newScarf, (button) => button.click());
  await setWinds();
  await page.$eval('.panel--speed .ally-icon-strip__btn:first-child', (button) => button.click());
  const previousComparison = await page.$eval('.speed-context', (node) => node.textContent);
  const partialTeam = await team();
  await setMuted(true);
  await waitForAutoPhase('待命');
  await setVideoImage('team-preview-live-latest.jpg');
  await setMuted(false);
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), partialTeam.with(1, originalTeam[1]).with(5, originalTeam[5]), 'Resume fills only missing slots');
  assert.equal(await recoveryResult(), '復訊辨認 6/6 · 補回 2 格 · 保留對戰');
  assert.deepEqual(await readWinds(), [true, true]);
  assert.equal(await page.$eval(newScarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.equal(await page.$eval('.speed-context', (node) => node.textContent), previousComparison);
  console.log('A clear resumed preview completes a partial scan without replacing edits or speed settings');
  const previousTeam = await team();

  await setVideoImage(null);
  await waitForAutoPhase('待命');
  await setVideoImage('team-preview-live-latest.jpg', undefined, { maskSprites: true });
  await waitForAutoPhase('已鎖定');
  assert.equal(await recoveryResult(), '復訊辨認 4/6 · 保留對戰');
  assert.deepEqual(await team(), previousTeam, 'Retained cards must not inflate the new scan count');
  assert.deepEqual(await readWinds(), [true, true]);
  await setVideoImage('team-preview-live-latest.jpg');
  await reopenAfterTrackEnds();
  assert.equal(await recoveryResult(), '復訊辨認 6/6 · 保留對戰');
  assert.deepEqual(await team(), previousTeam, 'The same capture device and preview must preserve the manual edit after USB reconnect');
  assert.deepEqual(await readWinds(), [true, true]);
  assert.equal(await page.$eval(newScarf, (button) => button.getAttribute('aria-pressed')), 'true');
  assert.equal(await page.$eval('.speed-context', (node) => node.textContent), previousComparison);
  console.log('Reopening the same capture device and preview preserves the team and all speed settings');

  await reopenAfterTrackEnds('different-capture-card');
  assert.deepEqual(await team(), originalTeam);
  assert.deepEqual(await readWinds(), [false, false]);
  assert.equal(await page.$eval(newScarf, (button) => button.getAttribute('aria-pressed')), 'false');
  assert.equal(await page.$('.speed-context'), null);
  console.log('A different capture device opens a new battle even if its first preview shows the same lineup');

  await toggleAutomatic();
  await setVideoImage('team-preview-test-2.jpg', undefined, { markFrame: true });
  await waitForVideoColor([255, 0, 255]);
  await page.waitForSelector(`${recognize}:enabled`);
  await page.click(recognize);
  await waitForRecognizedTeam(replacementTeam);
  await page.select('.panel--enemy .pkmn-card:first-child .pkmn-card__species-select', 'heatran');
  await setWinds();
  await setMuted(true);
  await setMuted(false);
  await toggleAutomatic();
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), editedTeam, 'An earlier manual scan of this preview protects the team after a brief interruption');
  assert.deepEqual(await readWinds(), [true, true]);
  console.log('A manual scan establishes the current preview before automatic recognition is enabled');

  await page.click('.panel--enemy button::-p-text(下一局)');
  await setMuted(true);
  await waitForAutoPhase('待命');
  await setMuted(false);
  await waitForAutoPhase('已鎖定');
  assert.deepEqual(await team(), replacementTeam);
  assert.deepEqual(await readWinds(), [false, false]);
  console.log('Next round clears the previous preview so an interrupted capture can fill the new team');

  await setWinds();
  await setVideoImage('team-preview-live-latest.jpg');
  await reopenAfterTrackEnds();
  assert.deepEqual(await team(), originalTeam);
  assert.deepEqual(await readWinds(), [false, false]);
  console.log('Reopening the same capture device opens a new battle when the lineup has changed');

  await toggleAutomatic();
  for (const automatic of [false, true]) {
    const filename = automatic ? 'team-preview-live-latest.jpg' : 'team-preview-test-2.jpg';
    await setVideoImage(filename, undefined, { markFrame: true });
    await waitForVideoColor([255, 0, 255]);
    const previousTeam = await team();
    await setWinds();
    await holdRecognition(automatic);
    await setVideoImage(null, '#90bfd9');
    await waitForVideoColor([144, 191, 217]);
    await page.waitForFunction(() => document.querySelector('.capture-result')
      ?.textContent.includes('已離開選隊畫面'), { timeout: 2500 });
    await waitForStatus('擷取中');
    await page.evaluate(() => window.captureTest.resumeRecognition());
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
    assert.deepEqual(await team(), previousTeam, 'The previous preview must not overwrite the team after leaving');
    assert.deepEqual(await readWinds(), [true, true]);
    assert.equal(await page.evaluate(() => window.captureTest.yields), 1, 'The stale scan must stop at its next yield');

    await setVideoImage(filename, undefined, { markFrame: true });
    await waitForVideoColor([255, 0, 255]);
    if (!automatic) await page.click(recognize);
    await waitForRecognizedTeam(automatic ? originalTeam : replacementTeam);
    assert.deepEqual(await readWinds(), [false, false]);
  }
  console.log('Leaving a live preview cancels a pending manual or automatic scan and the next preview recognizes 6/6');

  await toggleAutomatic();
  await clickSource('關閉鏡頭');
  const cameraSelect = '.capture-sources select[aria-label^="選擇攝影機"]';
  const setInputs = (inputs, notify = true) => page.evaluate(({ inputs, notify }) => {
    window.captureTest.inputs = inputs;
    if (notify) navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  }, { inputs, notify });
  const available = [['obs', 'OBS Virtual Camera'], ['card', 'AVerMedia GC551']];
  const attempts = () => page.evaluate(() => window.captureTest.captureAttempts);
  async function unplugCard() {
    await setInputs([available[0]]);
    await page.$eval(captureVideo, (video) => {
      const track = video.srcObject.getVideoTracks()[0];
      track.stop();
      track.dispatchEvent(new Event('ended'));
    });
    await waitForStatus('未連接');
    await page.waitForSelector('.panel--capture button::-p-text(取消重連)');
    await page.waitForFunction((selector) => !document.querySelector(selector), {}, `${cameraSelect} option[value=card]`);
  }
  await setInputs(available);
  await page.evaluate(() => { window.captureTest.captureInputId = 'card'; });
  await page.select(cameraSelect, '');
  await clickSource('開啟鏡頭');
  await waitForStatus('擷取中');
  await toggleAutomatic();
  await waitForAutoPhase('已鎖定');
  await waitForRecognizedTeam(originalTeam);
  await setWinds();
  const beforeReturn = await attempts();
  await unplugCard();
  await setInputs([available[0], ['other', 'AVerMedia GC551']]);
  await page.waitForSelector(`${cameraSelect} option[value=other]`);
  assert.equal(await attempts(), beforeReturn);
  await setInputs(available, false);
  await page.waitForFunction(() => document.querySelector('.capture-bar .status-pill')
    .textContent.trim() === '擷取中', { timeout: 3000 });
  await waitForAutoPhase('已鎖定');
  assert.equal(await attempts(), beforeReturn + 1);
  assert.equal(await page.evaluate(() => window.captureTest.requestedCamera), 'card');
  assert.equal(await recoveryResult(), '復訊辨認 6/6 · 保留對戰');
  assert.deepEqual(await team(), originalTeam);
  assert.deepEqual(await readWinds(), [true, true]);
  await toggleAutomatic();
  await unplugCard();
  await page.click('.panel--capture button::-p-text(取消重連)');
  await setInputs(available);
  await page.waitForSelector(`${cameraSelect} option[value=card]`);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 1200)));
  assert.equal(await attempts(), beforeReturn + 1);
  await clickSource('開啟鏡頭');
  await waitForStatus('擷取中');
  await unplugCard();
  await input.uploadFile(fixture);
  await waitForStatus('靜態圖');
  await setInputs(available);
  await page.waitForSelector(`${cameraSelect} option[value=card]`);
  await page.click(recognize);
  await waitForRecognizedTeam(originalTeam);
  await waitForStatus('靜態圖');
  assert.equal(await attempts(), beforeReturn + 2);
  console.log('Only the returning capture card reconnects once, preserving the battle. Cancel and still selection stop recovery');
  await page.evaluate(() => {
    clearInterval(window.captureTest.frameTimer);
    delete window.captureTest.captureCanvas;
    delete window.captureTest.captureInputId;
  });
  await setInputs([['obs', 'OBS Virtual Camera']]);
  await page.waitForSelector(`${cameraSelect} option[value=obs]`);
  await page.select(cameraSelect, '');
  await setInputs([['obs', 'OBS Virtual Camera'], ['gc-replugged', 'AVerMedia GC551']], false);
  await clickSource('開啟鏡頭');
  await waitForStatus('擷取中');
  assert.equal(await page.evaluate(() => window.captureTest.requestedCamera), 'gc-replugged');
  assert.equal(await page.$eval(cameraSelect, (field) => field.value), '');
  assert.equal(await page.evaluate(() => localStorage.getItem('pkmn-champions-video-device')), null);
  await clickSource('關閉鏡頭');
  console.log('Automatic capture discovers and prioritizes a replugged GC551 even before devicechange');

  await page.select(cameraSelect, 'gc-replugged');
  await input.uploadFile(fixture);
  await waitForStatus('靜態圖');
  await setInputs([['obs', 'OBS Virtual Camera']]);
  await page.waitForFunction((selector) => document.querySelector(`${selector} option:checked`)
    ?.textContent.includes('目前未列出'), {}, cameraSelect);
  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => document.querySelector('.panel--capture .error-text')?.textContent.includes('找不到擷取裝置'));
  await waitForStatus('靜態圖');
  assert.equal(await page.evaluate(() => window.captureTest.requestedCamera), 'gc-replugged');
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject), null);
  assert(await page.$eval(recognize, (button) => !button.disabled));
  console.log('An absent explicit camera never opens OBS and the loaded still remains usable');

  await page.evaluate(() => { window.captureTest.holdEnumeration = true; });
  await setInputs([['stale', 'Stale camera']]);
  await page.waitForFunction(() => Boolean(window.captureTest.releaseEnumeration));
  await setInputs([['obs', 'OBS Virtual Camera'], ['gc-replugged', 'AVerMedia GC551']]);
  await page.waitForSelector(`${cameraSelect} option[value=gc-replugged]`);
  await page.evaluate(async () => {
    window.captureTest.releaseEnumeration();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await page.$eval(`${cameraSelect} option:checked`, (option) => option.textContent), '★ AVerMedia GC551');
  assert.equal(await page.$(`${cameraSelect} option[value=stale]`), null);
  await clickSource('開啟鏡頭');
  await waitForStatus('擷取中');
  assert.equal(await page.evaluate(() => window.captureTest.requestedCamera), 'gc-replugged');
  await clickSource('關閉鏡頭');
  console.log('Out-of-order device lists cannot replace the restored explicit camera');

  await page.select(cameraSelect, '');
  await input.uploadFile(fixture);
  await waitForStatus('靜態圖');
  await page.evaluate(() => {
    window.captureTest.captureAttempts = 0;
    window.captureTest.releaseEnumeration = null;
    window.captureTest.holdEnumeration = true;
  });
  await clickSource('開啟鏡頭');
  await page.waitForFunction(() => Boolean(window.captureTest.releaseEnumeration));
  await clickSource('取消連接');
  await page.evaluate(async () => {
    window.captureTest.releaseEnumeration();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await waitForStatus('靜態圖');
  assert.equal(await page.evaluate(() => window.captureTest.captureAttempts), 0);
  assert.equal(await page.$eval(captureVideo, (video) => video.srcObject), null);
  console.log('Cancelling automatic discovery preserves the still without requesting a camera');
} finally {
  await browser.close();
}
