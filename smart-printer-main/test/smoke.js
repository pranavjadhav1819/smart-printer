// End-to-end check: boots the server + agent (dry run), registers an owner, uploads, pays (mock), waits for print.
const { spawn } = require('child_process');
const { PDFDocument } = require('pdf-lib');
const fs = require('fs');
const assert = require('assert');
const B = 'http://localhost:3111';
const env = { ...process.env, PORT: '3111', BASE_URL: B, SERVER_URL: B, PAYMENT_MODE: 'mock', DRY_RUN: '1', PGLITE_DIR: 'memory://', DATABASE_URL: '' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (u, json, h = {}) => fetch(B + u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(json) });
(async () => {
  fs.rmSync('printed', { recursive: true, force: true });
  const server = spawn('node', ['server.js'], { env, stdio: 'inherit' });
  let agent;
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(B + '/api/health')).ok) break; } catch (e) {} await sleep(500); }
    const reg = await (await post('/api/auth/register', { email: 'owner@test.dev', password: 'password123', shopName: 'Test Shop' })).json();
    assert(reg.token && reg.shop.id, 'register returns token and shop');
    const auth = { Authorization: 'Bearer ' + reg.token };
    const sum = await (await fetch(B + '/api/admin/summary', { headers: auth })).json();
    assert.equal(sum.name, 'Test Shop');
    assert.equal((await fetch(B + '/api/admin/summary')).status, 401, 'dashboard needs login');
    assert.equal((await post('/api/auth/login', { email: 'owner@test.dev', password: 'wrong-pass' })).status, 401);
    assert.equal((await post('/api/auth/login', { email: 'owner@test.dev', password: 'password123' })).status, 200);
    agent = spawn('node', ['agent/agent.js'], { env: { ...env, AGENT_TOKEN: sum.agentToken }, stdio: 'inherit' });
    const shop = reg.shop.id;
    for (let i = 0; i < 30; i++) { if ((await (await fetch(`${B}/api/shops/${shop}`)).json()).online) break; await sleep(500); }
    const pdf = await PDFDocument.create(); for (let i = 0; i < 3; i++) pdf.addPage();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const fd = new FormData(); fd.append('shopId', shop);
    fd.append('files', new Blob([await pdf.save()]), 'a.pdf'); fd.append('files', new Blob([png]), 'b.png');
    const up = await (await fetch(B + '/api/upload', { method: 'POST', body: fd })).json();
    assert.equal(up.pages, 4, 'page count (3 pdf pages + 1 image)');
    const o = await (await post('/api/orders', { uploadId: up.uploadId, shopId: shop, mode: 'color', sides: 'single', copies: 2 })).json();
    assert.equal(o.amount, 4 * 2 * 10 * 100, 'server price: 8 pages x Rs10');
    await post(`/api/orders/${o.orderId}/mock-pay`, { success: true });
    let st; for (let i = 0; i < 20; i++) { st = (await (await fetch(`${B}/api/orders/${o.orderId}`)).json()).status; if (st === 'done') break; await sleep(500); }
    assert.equal(st, 'done', 'job should be printed');
    assert.equal(fs.readdirSync('printed').length, 1, 'printed exactly once');
    console.log('ALL CHECKS PASSED');
  } catch (e) { console.error('FAILED:', e.message); process.exitCode = 1; }
  finally { server.kill(); if (agent) agent.kill(); }
})();
