import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

const ARTIFACT_DIR = 'C:/Users/mansh/.gemini/antigravity/brain/aa68f122-1062-4f29-aa7a-e2ae5ebf8b98';
const TEMP_USER_DATA = 'C:/Users/mansh/AppData/Local/Temp/chrome_cdp_profile';

console.log('Starting headless Chrome with remote debugging on port 9222...');

// Spawn Chrome with remote debugging enabled
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--remote-debugging-port=9222',
  `--user-data-dir=${TEMP_USER_DATA}`,
  '--headless=new',
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1440,900',
  'about:blank'
]);

// Helper to wait
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function getWsEndpoint() {
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetch('http://127.0.0.1:9222/json/version');
      const data = await res.json();
      if (data.webSocketDebuggerUrl) {
        return data.webSocketDebuggerUrl;
      }
    } catch {
      await sleep(500);
    }
  }
  throw new Error('Failed to connect to Chrome DevTools port 9222');
}

async function main() {
  try {
    const wsUrl = await getWsEndpoint();
    console.log('Connected to Chrome DevTools at:', wsUrl);

    // Create a new target page
    const newPageRes = await fetch('http://127.0.0.1:9222/json/new?http://localhost:3001/radar', { method: 'PUT' });
    const pageData = await newPageRes.json();
    const pageWsUrl = pageData.webSocketDebuggerUrl;

    const ws = new WebSocket(pageWsUrl);
    let msgId = 1;
    const callbacks = new Map();

    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && callbacks.has(msg.id)) {
        const { resolve, reject } = callbacks.get(msg.id);
        callbacks.delete(msg.id);
        if (msg.error) reject(msg.error);
        else resolve(msg.result);
      }
    };

    await new Promise((resolve) => {
      ws.onopen = resolve;
    });

    const sendCmd = (method, params = {}) => {
      return new Promise((resolve, reject) => {
        const id = msgId++;
        callbacks.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    // Enable Page and Runtime
    await sendCmd('Page.enable');
    await sendCmd('Runtime.enable');

    console.log('Waiting for orbital radar environment and satellite fleet to load...');
    await sleep(7000); // Allow SGP4 and 3D globe to mount

    const evalJs = async (expr) => {
      const res = await sendCmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      return res.result?.value;
    };

    // 1. Initial State Screenshot
    console.log('Capturing initial radar dashboard screenshot...');
    const ss1 = await sendCmd('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ARTIFACT_DIR, '01_initial_radar_view.png'), Buffer.from(ss1.data, 'base64'));
    console.log('Saved 01_initial_radar_view.png');

    // 2. Trigger Parallel Detection
    console.log('Triggering PARALLEL collision detection...');
    await evalJs(`
      (() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const runBtn = btns.find(b => b.textContent && b.textContent.includes('RUN PARALLEL DETECTION') || b.textContent.includes('RUN SEQUENTIAL'));
        if (runBtn) { runBtn.click(); return true; }
        return false;
      })()
    `);

    // Wait for detection and verification
    await sleep(2500);

    // Click first collision in list to focus camera
    console.log('Selecting first collision encounter to trigger 3D camera focus...');
    await evalJs(`
      (() => {
        const rows = document.querySelectorAll('div[class*="cursor-pointer"]');
        for (const r of rows) {
          if (r.textContent && r.textContent.includes('↔')) {
            r.click();
            break;
          }
        }
      })()
    `);

    await sleep(1500);

    console.log('Capturing highlighted collision screenshot...');
    const ss2 = await sendCmd('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ARTIFACT_DIR, '02_collision_highlighted.png'), Buffer.from(ss2.data, 'base64'));
    console.log('Saved 02_collision_highlighted.png');

    // 3. Switch to HPC BENCHMARK tab
    console.log('Switching to HPC BENCHMARK tab...');
    await evalJs(`
      (() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const benchTab = btns.find(b => b.textContent && b.textContent.includes('HPC BENCHMARK'));
        if (benchTab) { benchTab.click(); return true; }
        return false;
      })()
    `);

    await sleep(1000);

    // Click RUN HPC BENCHMARK
    console.log('Starting HPC scaling benchmark...');
    await evalJs(`
      (() => {
        const btns = Array.from(document.querySelectorAll('button'));
        const runBenchBtn = btns.find(b => b.textContent && b.textContent.includes('RUN HPC BENCHMARK'));
        if (runBenchBtn) { runBenchBtn.click(); return true; }
        return false;
      })()
    `);

    // Wait for benchmark to run across 1T, 2T, 4T, 8T
    console.log('Waiting for benchmark iterations to complete...');
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const isDone = await evalJs(`
        (() => {
          return document.querySelector('table') !== null;
        })()
      `);
      if (isDone) {
        console.log(`Benchmark completed at iteration ${i + 1}s!`);
        break;
      }
    }

    await sleep(2000);

    console.log('Capturing benchmark results and charts screenshot...');
    const ss3 = await sendCmd('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(ARTIFACT_DIR, '03_benchmark_results_and_charts.png'), Buffer.from(ss3.data, 'base64'));
    console.log('Saved 03_benchmark_results_and_charts.png');

    console.log('All screenshots captured successfully!');
    ws.close();
  } catch (err) {
    console.error('Error during screenshot capture:', err);
  } finally {
    try {
      chrome.kill();
    } catch {}
    process.exit(0);
  }
}

main();
