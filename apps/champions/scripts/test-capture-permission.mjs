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

async function openTestPage(defaultCamera = 'webcam', permitted = false) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 720 });
  await page.setCacheEnabled(false);
  page.setDefaultTimeout(10000);
  await page.evaluateOnNewDocument((defaultCamera, permitted) => {
    const media = navigator.mediaDevices;
    const openNative = media.getUserMedia.bind(media);
    const cameras = [
      { kind: 'videoinput', deviceId: 'webcam', label: 'Integrated Webcam' },
      { kind: 'videoinput', deviceId: 'gc551', label: 'AVerMedia GC551' },
    ];
    const trace = { requests: [], tracks: [], permitted };
    window.capturePermissionTest = trace;
    media.enumerateDevices = async () => {
      const list = trace.permitted ? cameras : [{ kind: 'videoinput', deviceId: '', label: '' }];
      if (trace.permitted && trace.holdList) {
        trace.holdList = false;
        await new Promise((resolve) => { trace.releaseList = resolve; });
      }
      return list;
    };
    media.getUserMedia = async ({ video, audio }) => {
      const { deviceId, ...constraints } = typeof video === 'object' ? video : {};
      const requested = deviceId?.exact || null;
      trace.requests.push({ requested, video: !!video, audio: !!audio });
      if (trace.deny) throw new DOMException('Test denied access', 'NotAllowedError');
      const stream = await openNative({ audio, video: video && constraints });
      const track = stream.getVideoTracks()[0];
      const getSettings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...getSettings(), deviceId: requested || defaultCamera });
      trace.permitted = true;
      trace.tracks.push(track);
      return stream;
    };
  }, defaultCamera, permitted);
  const response = await page.goto(base, { waitUntil: 'networkidle0' });
  assert(response?.ok(), `Champions returned HTTP ${response?.status()}`);
  return page;
}

const recognize = 'button[aria-label="辨認敵方隊伍"]';
async function clickSource(page, label) {
  if (!await page.$eval('.capture-sources', (menu) => menu.open)) {
    await page.click('.capture-sources summary');
  }
  await page.click(`.capture-sources button::-p-text(${label})`);
}

const requestedCameras = (page) => page.evaluate(() => {
  const requests = window.capturePermissionTest.requests;
  if (requests.some(({ audio, video }) => audio || !video)) throw new Error('Capture would request audio');
  return requests.map(({ requested }) => requested);
});

try {
  const first = await openTestPage();
  assert.deepEqual(await requestedCameras(first), [], 'Startup must not request media');
  await (await first.waitForSelector('input[type=file]')).uploadFile(fixture);
  await first.waitForSelector(`${recognize}:enabled`);
  await first.click(recognize);
  await first.waitForFunction(() => document.querySelector('.capture-result')?.textContent.includes('辨認 6/6'));
  assert.deepEqual(await requestedCameras(first), [], 'Still recognition must not request media');
  await clickSource(first, '開啟鏡頭');
  await first.waitForFunction(() => document.querySelector('video').srcObject?.getVideoTracks()[0]?.getSettings().deviceId === 'gc551');
  await first.waitForFunction(() => document.querySelector('.capture-bar .status-pill').textContent === '擷取中'
    && !document.querySelector('.capture-sources').open);
  assert.deepEqual(await requestedCameras(first), [null, 'gc551']);
  const tracks = (page) => page.evaluate(() => window.capturePermissionTest.tracks.map(({ readyState }) => readyState));
  assert.deepEqual(await tracks(first), ['ended', 'live']);
  await clickSource(first, '關閉鏡頭');
  await first.close();
  console.log('Startup and 6/6 still recognition request no media; first capture releases the default camera and opens GC551');

  for (const [defaultCamera, permitted, expected] of [['gc551', false, [null]], ['webcam', true, ['gc551']]]) {
    const direct = await openTestPage(defaultCamera, permitted);
    await clickSource(direct, '開啟鏡頭');
    await direct.waitForSelector(`${recognize}:enabled`);
    assert.deepEqual(await requestedCameras(direct), expected);
    await direct.close();
  }
  console.log('One request when the granted camera is GC551 or the capture card is already listed');

  const denied = await openTestPage();
  await denied.evaluate(() => { window.capturePermissionTest.deny = true; });
  await (await denied.waitForSelector('input[type=file]')).uploadFile(fixture);
  await denied.waitForSelector(`${recognize}:enabled`);
  await clickSource(denied, '開啟鏡頭');
  await denied.waitForFunction(() => document.querySelector('.panel--capture .error-text')?.textContent.includes('無權限'));
  assert.deepEqual(await requestedCameras(denied), [null]);
  assert.equal(await denied.$eval('.capture-bar .status-pill', (node) => node.textContent), '靜態圖');
  await denied.close();
  console.log('Permission denial produces a single request and preserves the still image');

  const cancelled = await openTestPage();
  await cancelled.evaluate(() => { window.capturePermissionTest.holdList = true; });
  await clickSource(cancelled, '開啟鏡頭');
  await cancelled.waitForFunction(() => Boolean(window.capturePermissionTest.releaseList));
  assert.equal(await cancelled.$eval('video', (video) => video.srcObject), null);
  await clickSource(cancelled, '取消連接');
  assert.deepEqual(await tracks(cancelled), ['ended']);
  await cancelled.evaluate(async () => {
    window.capturePermissionTest.releaseList();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.deepEqual(await requestedCameras(cancelled), [null]);
  assert.equal(await cancelled.$eval('video', (video) => video.srcObject), null);
  await cancelled.close();
  console.log('Cancelling while permission unlocks the device list stops the temporary track and skips the second request');

  const hashing = await openTestPage('gc551', true);
  await hashing.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = (algorithm, data) => {
      crypto.subtle.digest = digest;
      return new Promise((resolve, reject) => {
        window.capturePermissionTest.releaseDigest = () => digest(algorithm, data).then(resolve, reject);
      });
    };
  });
  await clickSource(hashing, '開啟鏡頭');
  await hashing.waitForFunction(() => Boolean(window.capturePermissionTest.releaseDigest));
  await clickSource(hashing, '取消連接');
  assert.deepEqual(await tracks(hashing), ['ended']);
  await clickSource(hashing, '開啟鏡頭');
  await hashing.waitForSelector(`${recognize}:enabled`);
  await hashing.evaluate(async () => {
    await window.capturePermissionTest.releaseDigest();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.deepEqual(await requestedCameras(hashing), ['gc551', 'gc551']);
  assert.deepEqual(await tracks(hashing), ['ended', 'live']);
  assert(await hashing.$eval('video', (video) => video.srcObject?.getVideoTracks()[0] === window.capturePermissionTest.tracks[1]));
  console.log('Cancelling while the device key is prepared releases the first track and leaves a newer capture intact');
} finally {
  await browser.close();
}
