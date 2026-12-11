import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { preview } from 'vite';

const [battleImage] = process.argv.slice(2);
const chromePath = process.env.CHROME_PATH;
const npmCli = process.env.npm_execpath;
if (!chromePath) throw new Error('Set CHROME_PATH to the Chrome or Chromium executable.');
if (!npmCli) throw new Error('Start this suite with npm run test:browser.');
await access(chromePath);
if (battleImage) await access(battleImage);

const suites = [
  'test-generated-data',
  'test-ally-team',
  'test-speed-axis',
  'test-split-layout',
  'test-battle-session',
  'test-capture-permission',
  'test-capture-audio',
  'test-capture-recovery',
  'test-recognition-cancellation',
  'test-recognize-overrides',
  'test-preview-guard',
];

async function runNode(label, args) {
  const child = spawn(process.execPath, args, {
    env: { ...process.env, CHAMPIONS_BROWSER_URL: '' },
    stdio: 'inherit',
  });
  const [code, signal] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${label} failed (${signal ?? code})`);
}

await runNode('Production build', [npmCli, 'run', 'build']);
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
try {
  const base = server.resolvedUrls.local[0];
  for (const suite of suites) {
    console.log(`\nRunning ${suite}`);
    const script = fileURLToPath(new URL(`./${suite}.mjs`, import.meta.url));
    const args = [script, base];
    if (suite === 'test-preview-guard' && battleImage) args.push(battleImage);
    await runNode(suite, args);
  }
} finally {
  await server.httpServer[Symbol.asyncDispose]();
}
console.log(`Passed all ${suites.length} browser suites.`);
