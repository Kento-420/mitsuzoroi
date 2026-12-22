// オンライン対戦の通し確認：にせの PeerJS（同じブラウザ内の BroadcastChannel）で、3台ぶん＋CPUの対戦を最後まで回す。
// 途中でゲストの読み込み直し・ゲストの離脱と復帰・ホストの読み込み直しをはさむ。
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const URL = 'http://127.0.0.1:8765/index.html?room=TESTRM';
const fake = (who) => {
  window.__mzFast = true; try { localStorage.setItem('mz-win-seen', '1'); } catch (e) {}
  try { sessionStorage.setItem('mz-pid', 'PID' + who); sessionStorage.setItem('mz-name', who); } catch (e) {}
  const bc = new BroadcastChannel('fakepeer'), peers = new Map(), conns = new Map(), rnd = () => Math.random().toString(36).slice(2);
  const ev = (o) => { const h = {}; o.on = (t, f) => { (h[t] = h[t] || []).push(f); return o; }; o.emit = (t, ...a) => (h[t] || []).slice().forEach((f) => { try { f(...a); } catch (e) { console.error('handler', e && e.stack || e); } }); };
  class Conn {
    constructor(owner, cid, remote) { ev(this); this.owner = owner; this.cid = cid; this.peer = remote; this.open = false; this.closed = false; conns.set(cid + '|' + owner.id, this); }
    send(d) { if (this.open) bc.postMessage({ q: 'data', cid: this.cid, to: this.peer, d: JSON.parse(JSON.stringify(d)) }); }
    close() { if (this.closed) return; this.closed = true; this.open = false; conns.delete(this.cid + '|' + this.owner.id); bc.postMessage({ q: 'close', cid: this.cid, to: this.peer }); setTimeout(() => this.emit('close'), 0); }
    remoteClose() { if (this.closed) return; this.closed = true; this.open = false; conns.delete(this.cid + '|' + this.owner.id); this.emit('close'); }
  }
  class Peer {
    constructor(id) {
      if (typeof id !== 'string') id = 'anon-' + rnd(); ev(this); this.id = id; this.destroyed = false; this.disconnected = false;
      const nonce = rnd(); let taken = peers.has(id); const f = (e) => { if (e.data.q === 'taken' && e.data.nonce === nonce) taken = true; };
      bc.addEventListener('message', f); bc.postMessage({ q: 'claim', id, nonce });
      setTimeout(() => { bc.removeEventListener('message', f); if (this.destroyed) return; if (taken) return this.emit('error', { type: 'unavailable-id' }); peers.set(id, this); this.emit('open', id); }, 120);
    }
    connect(to) { const c = new Conn(this, rnd(), to); bc.postMessage({ q: 'conn', to, from: this.id, cid: c.cid }); return c; }
    destroy() { if (this.destroyed) return; this.destroyed = true; if (peers.get(this.id) === this) peers.delete(this.id); [...conns.values()].filter((c) => c.owner === this).forEach((c) => c.close()); setTimeout(() => this.emit('close'), 0); }
    reconnect() {}
  }
  bc.addEventListener('message', (e) => {
    const m = e.data;
    if (m.q === 'claim') { if (peers.has(m.id)) bc.postMessage({ q: 'taken', nonce: m.nonce }); }
    else if (m.q === 'conn') { const p = peers.get(m.to); if (!p) return; const c = new Conn(p, m.cid, m.from); c.open = true; bc.postMessage({ q: 'conn-ok', cid: m.cid, to: m.from }); p.emit('connection', c); }
    else if (m.q === 'conn-ok') { const c = conns.get(m.cid + '|' + m.to); if (c && !c.closed) { c.open = true; c.emit('open'); } }
    else if (m.q === 'data') { const c = conns.get(m.cid + '|' + m.to); if (c && c.open) c.emit('data', m.d); }
    else if (m.q === 'close') { const c = conns.get(m.cid + '|' + m.to); if (c) c.remoteClose(); }
  });
  window.Peer = Peer;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [], ok = (c, msg) => { if (!c) { fails.push(msg); console.log('  NG:', msg); } };
(async () => {
  const b = await chromium.launch(), ctx = await b.newContext({ viewport: { width: 375, height: 760 } }), P = {}, errs = [];
  const open = async (who) => {
    const pg = await ctx.newPage(); await pg.addInitScript(fake, who);
    pg.on('pageerror', (e) => errs.push(who + ': ' + e)); pg.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|fonts/.test(m.text())) errs.push(who + ' console: ' + m.text()); });
    pg.on('dialog', (d) => d.accept().catch(() => {}));
    await pg.goto(URL); P[who] = pg; return pg;
  };
  const st = (pg) => pg.evaluate(() => { const t = window.__t, S = t.S; return { role: t.net && t.net.role, status: t.net && t.net.status, lobby: t.lobby && t.lobby.players ? t.lobby.players.length : 0, S: S && { phase: S.phase, turn: S.turn, rev: S.rev.length, sets: S.players.map((q) => q.sets.length).join('') }, me: t.me, settle: t.settle, oks: t.oks.length }; });
  const until = async (f, msg, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await f()) return true; await sleep(100); } ok(false, 'timeout: ' + msg); return false; };

  // 1. 待ち合わせ：先に来た人がホスト、あとの2人がゲスト
  await open('はる'); await until(async () => (await st(P['はる'])).role === 'host', 'ホストになる');
  await open('なつ'); await open('あき');
  await until(async () => (await st(P['はる'])).lobby === 3, '3人集まる');
  ok((await st(P['なつ'])).role === 'guest' && (await st(P['あき'])).role === 'guest', 'あとの2人はゲスト');
  ok(!(await P['はる'].$('[data-go="begin"]')), '準備OKがそろうまで始められない');
  await P['なつ'].click('[data-go="ready"]'); await P['あき'].click('[data-go="ready"]');
  await P['はる'].screenshot({ path: '/home/claude/shots/on-lobby-host.png' }); await P['なつ'].screenshot({ path: '/home/claude/shots/on-lobby-guest.png' });
  await until(async () => !!(await P['はる'].$('[data-cp="1"]')), 'CPUの人数を選べる');
  await P['はる'].click('[data-cp="1"]');
  await until(async () => !!(await P['はる'].$('[data-go="begin"]')), 'はじめるが出る');
  await P['はる'].click('[data-go="begin"]');
  await until(async () => (await Promise.all(Object.values(P).map(st))).every((x) => x.S), '全員の画面で対戦が始まる');
  await sleep(1200); ok((await st(P['はる'])).S.rev === 0 && (await P['なつ'].$$('.card.tap')).length === 0, '全員が「わかった」を押すまで対戦は進まない');
  await P['なつ'].screenshot({ path: '/home/claude/shots/on-gate.png' });
  const seats = {}; for (const w of Object.keys(P)) seats[w] = (await st(P[w])).me;
  ok(new Set(Object.values(seats)).size === 3, '3人が別々の席');

  // 2. ゲストには、ほかの人の手札と伏せ札の数字が届いていない
  const leak = await P['なつ'].evaluate(() => { const t = window.__t, S = t.S, rev = new Set(S.rev.map((x) => x.id)); let own = 0, other = 0; S.players.forEach((q, i) => q.hand.forEach((c) => { if (i === t.me) { if (!c.v) own++; } else if (c.v && !rev.has(c.id)) other++; })); S.center.forEach((c) => { if (c && c.v && !rev.has(c.id)) other++; }); return { own, other }; });
  ok(leak.own === 0 && leak.other === 0, '伏せ札の数字がゲストに漏れていない ' + JSON.stringify(leak));

  // 3. 進める係：自分の番ならめくる、OKが出ていれば押す
  let acts = 0, subs = 0;
  const drive = async (who) => {
    const pg = P[who]; if (!pg || pg.isClosed()) return;
    try {
      if (await pg.$('[data-go="sub"]')) { await pg.click('[data-go="sub"]', { timeout: 800 }); subs++; return; }
      if (await pg.$('.over [data-go="ok"]') && !(await pg.evaluate(() => window.__t.S.phase === 'over'))) { await pg.click('.over [data-go="ok"]', { timeout: 800 }); return; }
      if (await pg.$('.okbar [data-go="ok"]')) { await pg.click('.okbar [data-go="ok"]', { timeout: 800 }); return; }
      const taps = await pg.$$('.card.tap'); if (!taps.length) return;
      await taps[Math.floor(Math.random() * taps.length)].click({ timeout: 800 });
      if (await pg.$('[data-go="open"]')) { await pg.click('[data-go="open"]', { timeout: 800 }); acts++; }
    } catch (e) {}
  };
  const run = async (stop, ms = 90000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { for (const w of Object.keys(P)) await drive(w); if (await stop()) return true; await sleep(60); } return false; };
  const same = async () => { const a = (await Promise.all(Object.values(P).filter((p) => !p.isClosed()).map(st))).map((x) => JSON.stringify(x.S)); return a.every((x) => x === a[0]); };

  await run(async () => acts >= 6); await sleep(600);
  ok(await until(same, '3台の盤面がそろう'), '3台の盤面がそろう');
  await P['なつ'].screenshot({ path: '/home/claude/shots/on-game-guest.png' });

  // 4. ゲストが読み込み直しても、同じ席にもどる
  await P['なつ'].reload(); await until(async () => { const x = await st(P['なつ']); return x.S && x.me === seats['なつ']; }, 'なつ が読み込み直しで同じ席にもどる');
  await run(async () => acts >= 12);

  // 5. ゲストが離れる → ホストに「切断」と出て、代わりにCPUが進められる → 戻ると自分の席にもどる
  await P['あき'].close();
  await until(async () => (await P['はる'].evaluate((s) => { const el = document.querySelector('[data-p="' + s + '"]'); return !!el && /切断/.test(el.textContent); }, seats['あき'])), 'ホストの画面で あき が切断になる');
  await P['はる'].screenshot({ path: '/home/claude/shots/on-drop-host.png' });
  const a0 = acts; await run(async () => acts >= a0 + 8 || subs > 0, 40000);
  ok(await run(async () => subs > 0, 40000), 'あき の番でホストがCPUに代わらせて進められる');
  await open('あき'); await until(async () => { const x = await st(P['あき']); return x.S && x.me === seats['あき']; }, 'あき が戻って同じ席にもどる');
  await run(async () => acts >= a0 + 14, 40000);
  ok(await until(same, '復帰後も盤面がそろう'), '復帰後も盤面がそろう');

  // 6. ホストが読み込み直しても、同じ対戦が続く
  const before = await st(P['はる']);
  await P['はる'].reload();
  await until(async () => { const x = await st(P['はる']); return x.role === 'host' && x.S && x.me === seats['はる'] && x.S.sets === before.S.sets; }, 'ホストが読み込み直しで同じ盤面にもどる', 12000);
  await until(async () => (await st(P['なつ'])).status === 'up' && (await st(P['あき'])).status === 'up', 'ゲストがつなぎ直す', 15000);
  const a1 = acts, isOver = async () => (await st(P['はる'])).S.phase === 'over'; await run(async () => acts >= a1 + 6 || await isOver(), 40000);
  ok(acts >= a1 + 6 || await isOver(), 'ホスト復帰後も進む');

  // 7. 決着まで → 全員「もう一度」で次の対戦
  ok(await run(async () => (await Promise.all(Object.values(P).map(st))).every((x) => x.S && x.S.phase === 'over'), 240000), '全員の画面で決着する');
  await P['あき'].screenshot({ path: '/home/claude/shots/on-over-guest.png' });
  let first = true; for (const w of Object.keys(P)) { await P[w].click('.over [data-go="ok"]').catch(() => ok(false, w + ' もう一度が押せない')); if (first) { first = false; await sleep(300); await P[w].screenshot({ path: '/home/claude/shots/on-again.png' }); } }
  ok(await until(async () => (await Promise.all(Object.values(P).map(st))).every((x) => x.S && x.S.phase === 'play' && x.S.sets === '0000'), '次の対戦が始まる'), '全員の「もう一度」で次の対戦が始まる');

  // 8. 4人目は対戦中の部屋に入れない
  await open('ふゆ'); await until(async () => /対戦中/.test(await P['ふゆ'].evaluate(() => document.body.textContent)), '対戦中の部屋には入れないと出る');

  console.log('acts', acts, 'subs', subs, 'errors', errs.length, errs.slice(0, 5));
  console.log(fails.length ? 'FAILED ' + fails.length : 'ALL OK');
  await b.close();
})().catch((e) => { console.log('CRASH', e); process.exit(1); });
