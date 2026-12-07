// Run: npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../web/core.js');

const root = path.join(__dirname, '..');
const kb = fs.readFileSync(path.join(root, 'server/kb/sample_corpus.md'), 'utf8').split(/\r?\n/).filter(Boolean);

test('time formats: ISO, ISO with zone, syslog, nginx, slashes, none', () => {
  const t = (s) => C.fmtTime(C.parseLine(s, 2026).time);
  assert.equal(t('2026-09-17 10:02:03 ERROR x'), '2026-09-17 10:02');
  assert.equal(t('2026-09-17T10:02:03.123Z [ERROR] x'), '2026-09-17 10:02');
  assert.equal(t('Sep 17 10:02:03 host sshd[1]: hi'), '2026-09-17 10:02');
  assert.equal(t('10.0.0.1 - - [17/Sep/2026:10:02:03 +0800] "GET / HTTP/1.1" 200 5'), '2026-09-17 10:02');
  assert.equal(t('2026/09/17 10:02 警告 磁盘'), '2026-09-17 10:02');
  assert.equal(C.parseLine('no time here', 2026).time, null);
  // the zone / bracket does not leak into the message
  assert.equal(C.parseLine('2026-09-17T10:02:03Z INFO y').msg, 'y');
  assert.match(C.parseLine('10.0.0.1 - - [17/Sep/2026:10:02:03 +0800] "GET / HTTP/1.1" 200 5').msg, /^"GET/);
});

test('levels: words, Chinese, HTTP status, failure words', () => {
  assert.equal(C.findLevel('2026-09-17 [warn] x'), 'WARN');
  assert.equal(C.findLevel('level=error msg=x'), 'ERROR');
  assert.equal(C.findLevel('CRITICAL disk'), 'FATAL');
  assert.equal(C.findLevel('2026/09/17 10:02 警告 磁盘'), 'WARN');
  assert.equal(C.findLevel('"GET / HTTP/1.1" 502 12'), 'ERROR');
  assert.equal(C.findLevel('"GET / HTTP/1.1" 404 12'), 'WARN');
  assert.equal(C.findLevel('connection refused'), 'ERROR');
  assert.equal(C.findLevel('all good'), null);
  // "error" inside a word is not a level
  assert.equal(C.findLevel('terrorism report'), null);
});

test('similar lines become one group: numbers, IPs, user ids, paths', () => {
  const a = C.template('user u123 login failed from 10.0.0.1 after 300ms path /api/v1/x');
  const b = C.template('user u98 login failed from 10.2.0.9 after 12ms path /api/v2/y');
  assert.equal(a, b);
  assert.equal(C.template('vm-12 ok'), C.template('vm-7 ok'));
  // different wording stays different
  assert.notEqual(C.template('login failed'), C.template('login ok'));
});

test('sample logs: groups, spike window and knowledge-base hints', () => {
  const res = C.analyze(C.sampleLogs(), { rules: C.DEFAULT_RULES, kb });
  assert.equal(res.rows.length, 448);
  assert.ok(res.groups.length <= 20, 'groups: ' + res.groups.length);
  const tl = C.timeline(res.rows);
  assert.equal(tl.size, 15 * 60e3);
  assert.deepEqual(tl.errSpikes.map((b) => C.fmtTime(b.t, false)), ['10:30', '10:45']);
  const ins = C.insights(res, tl);
  assert.match(ins[0].text, /10:30–11:00 错误突增/);
  assert.match(ins[0].text, /vdi-agent/);
  const vdi = res.groups.find((g) => g.tpl.startsWith('[vdi-agent] error'));
  assert.equal(vdi.level, 'ERROR');
  assert.equal(vdi.cat, '故障类');
  assert.match(vdi.kb, /重启 vdi-agent/);
  // INFO noise gets no knowledge-base hint
  const hb = res.groups.find((g) => g.tpl.includes('heartbeat'));
  assert.equal(hb.kb, undefined);
});

test('rules look at the message, not the level prefix', () => {
  const res = C.analyze(['2026-09-17 10:00:00 ERROR disk full'], { rules: [{ cat: 'E', kws: ['error'] }, { cat: 'D', kws: ['disk'] }] });
  assert.equal(res.rows[0].cat, 'D');
});

test('match modes: contains vs whole word vs regex (bad regex does not crash)', () => {
  const line = ['2026-09-17 10:00:00 ERROR cert expired'];
  const rules = [{ cat: 'R', kws: ['red'] }];
  assert.equal(C.analyze(line, { rules, mode: 'contains' }).rows[0].cat, 'R');
  assert.equal(C.analyze(line, { rules, mode: 'word' }).rows[0].cat, '未分类');
  assert.equal(C.analyze(line, { rules: [{ cat: 'X', kws: ['exp.red'] }], mode: 'regex' }).rows[0].cat, 'X');
  assert.doesNotThrow(() => C.analyze(line, { rules: [{ cat: 'X', kws: ['(['] }], mode: 'regex' }));
});

test('knowledge base needs at least two shared words', () => {
  const m = C.makeKbMatcher(['VDI agent 503 超时 重启 vdi-agent 服务']);
  assert.equal(m('[vdi-agent] heartbeat ok'), null);
  assert.ok(m('[vdi-agent] error 503 timeout'));
});

test('stack trace lines attach to the line above', () => {
  const res = C.analyze(['2026-09-17 10:00:00 ERROR boom', '    at a.B.c(B.java:1)', '    at a.B.d(B.java:2)', '2026-09-17 10:00:01 INFO ok'], { rules: [] });
  assert.equal(res.rows.length, 2);
  assert.equal(res.rows[0].extra, 2);
});

test('no times: no timeline, and the result says so', () => {
  const res = C.analyze(['a', 'b ERROR'], { rules: [] });
  const tl = C.timeline(res.rows);
  assert.equal(tl, null);
  assert.match(C.insights(res, tl).map((x) => x.text).join(), /没认出日志里的时间/);
});

test('keyword suggestions skip words shared with other groups', () => {
  const tpls = ['[vdi-agent] heartbeat ok host=<*>', '[vdi-agent] error <NUM> timeout host=<*>'];
  assert.deepEqual(C.suggestKeywords(tpls[0], 3, tpls), ['heartbeat']);
});

test('CSV: BOM, quotes, commas, new lines', () => {
  const csv = C.toCsv(['a', 'b'], [['x,y', 'say "hi"\nnext']]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv.slice(1), 'a,b\r\n"x,y","say ""hi""\nnext"');
});

test('50k lines analyse in well under 3 seconds', () => {
  const lines = [];
  for (let d = 0; d < 112; d++) lines.push(...C.sampleLogs(new Date(2026, 6, 1 + d, 8)));
  const t0 = Date.now();
  const res = C.analyze(lines, { rules: C.DEFAULT_RULES, kb });
  C.timeline(res.rows);
  assert.ok(lines.length > 50000);
  assert.ok(Date.now() - t0 < 3000, 'took ' + (Date.now() - t0) + 'ms');
});

test('page escapes log text and docs/ matches web/', () => {
  const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
  assert.doesNotMatch(html, /alert\(|cdn\./);
  assert.match(html, /const esc = /);
  assert.match(html, /id="toTop"/);
  for (const f of ['index.html', 'core.js']) {
    assert.equal(fs.readFileSync(path.join(root, 'docs', f), 'utf8'), fs.readFileSync(path.join(root, 'web', f), 'utf8'), `docs/${f} is out of date: run npm run sync`);
  }
});

test('English: findings, sample and default rules are in English; Chinese sample unchanged', () => {
  const zhLines = C.sampleLogs();
  C.setLang('en');
  try {
    const lines = C.sampleLogs();
    assert.equal(lines.length, zhLines.length, 'same number of sample lines');
    assert.doesNotMatch(lines.join('\n'), /[一-鿿]/);
    const res = C.analyze(lines, { rules: C.defaultRules(), kb: ['VDI agent 503 timeout restart the vdi-agent service'] });
    assert.ok(!res.groups.some((g) => /[一-鿿]/.test(g.cat) && g.cat !== C.UNCAT));
    const ins = C.insights(res, C.timeline(res.rows));
    assert.match(ins[0].text, /^Error spike 2026-09-17 10:30–11:00/);
    assert.doesNotMatch(ins.map((x) => x.text).join(' '), /[一-鿿]/);
    assert.equal(C.analyze(['2026-09-17 10:00:00 INFO kafka consumer group billing poll 3 records'], { rules: C.defaultRules() }).rows[0].cat, C.UNCAT);
  } finally { C.setLang('zh'); }
  assert.deepEqual(C.sampleLogs(), zhLines);
});

test('page: every data-en / data-en-ph text is English, and the language button exists', () => {
  const html = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
  assert.match(html, /id="langBtn"/);
  for (const m of html.matchAll(/data-en(?:-ph)?="([^"]*)"/g)) assert.ok(m[1].trim() && !/[一-鿿]/.test(m[1]), 'bad: ' + m[1]);
});
