// log-kb-lite analysis core: parse lines, group similar lines, classify, match the knowledge base,
// build a timeline and find unusual periods. Pure functions, no DOM.
// Classic script: sets globalThis.LogCore, and module.exports in Node (for tests).
(function (root) {
  'use strict';

  // Output language for findings and the sample: 'zh' (default) or 'en'.
  let LANG = 'zh';
  const T = (zh, en) => (LANG === 'en' ? en : zh);
  function setLang(l) { LANG = l === 'en' ? 'en' : 'zh'; }
  /** Internal value for lines no rule matched (the page shows it translated). */
  const UNCAT = '未分类';

  const LEVELS = ['FATAL', 'ERROR', 'WARN', 'INFO', 'DEBUG'];
  const LEVEL_ALIAS = { CRITICAL: 'FATAL', CRIT: 'FATAL', EMERG: 'FATAL', ALERT: 'FATAL', PANIC: 'FATAL', ERR: 'ERROR', SEVERE: 'ERROR', WARNING: 'WARN', NOTICE: 'INFO', TRACE: 'DEBUG', 错误: 'ERROR', 严重: 'FATAL', 警告: 'WARN', 信息: 'INFO' };
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

  /** Find a timestamp anywhere near the start of a line. Returns { date, end } or null. */
  function findTime(line, year) {
    const head = line.slice(0, 80);
    let m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:[.,](\d{1,6}))?(?:Z|[+-]\d{2}:?\d{2})?/.exec(head);
    if (m) return { date: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0), +String(m[7] || '0').slice(0, 3).padEnd(3, '0')), end: m.index + m[0].length };
    m = /\b(\d{1,2})\/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?:\s*[+-]\d{4})?\]?/i.exec(head); // nginx/apache
    if (m) return { date: new Date(+m[3], MONTHS[m[2].toLowerCase()], +m[1], +m[4], +m[5], +m[6]), end: m.index + m[0].length };
    m = /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})/i.exec(head); // syslog
    if (m) return { date: new Date(year, MONTHS[m[1].toLowerCase()], +m[2], +m[3], +m[4], +m[5]), end: m.index + m[0].length };
    m = /\b(1[5-9]\d{8})(\d{3})?\b/.exec(head.slice(0, 20)); // unix seconds / millis at the very start
    if (m) return { date: new Date(+m[1] * 1000 + +(m[2] || 0)), end: m.index + m[0].length };
    return null;
  }

  /** Log level, from a word like ERROR / [warn] / level=info / 错误. */
  function findLevel(line) {
    const m = /(?:^|[\s[(|:=,"'])(FATAL|CRITICAL|CRIT|EMERG|ALERT|PANIC|ERROR|ERR|SEVERE|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE)(?=$|[\s\]):|,"'])/i.exec(line.slice(0, 160));
    if (m) { const u = m[1].toUpperCase(); return LEVEL_ALIAS[u] || u; }
    const z = /(严重|错误|警告|信息)/.exec(line.slice(0, 60));
    if (z) return LEVEL_ALIAS[z[1]];
    // HTTP access logs: status code decides
    const h = /"\s(\d{3})\s/.exec(line);
    if (h) return h[1][0] === '5' ? 'ERROR' : h[1][0] === '4' ? 'WARN' : 'INFO';
    if (/\b(exception|traceback|panic|fatal|failed|failure|timeout|timed out|refused|denied|失败|异常|超时)\b/i.test(line)) return 'ERROR';
    return null;
  }

  /**
   * Turn a message into a template: the variable parts (numbers, IPs, ids, paths...) become <*>,
   * so "user 123 login failed from 10.0.0.1" and "user 456 login failed from 10.0.0.9" are one group.
   */
  function template(msg) {
    return msg
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<ID>')
      .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '<IP>')
      .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, '<EMAIL>')
      .replace(/https?:\/\/\S+/g, '<URL>')
      .replace(/(?:\/[\w.@-]+){2,}\/?/g, '<PATH>')
      .replace(/\b0x[0-9a-f]+\b/gi, '<HEX>')
      .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8,}\b/gi, '<HEX>')
      .replace(/(\w+=)[^\s,;]+/g, '$1<*>')
      .replace(/(?<![\w.])[-+]?\d+(?:\.\d+)?(?:ms|s|m|h|kb|mb|gb|%)?(?![\w])/gi, '<NUM>')
      .replace(/\b(?=[A-Za-z_]*\d)(?=\d*[A-Za-z_])[A-Za-z_\d-]*\d[A-Za-z_\d-]*\b/g, '<*>')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** Split one line into time, level, message and template. */
  function parseLine(line, year = new Date().getFullYear()) {
    const t = findTime(line, year);
    let msg = t ? line.slice(t.end) : line;
    const level = findLevel(line);
    msg = msg.replace(/^[\s\]\[|:,-]+/, '').replace(/^(?:\[?(?:FATAL|CRITICAL|ERROR|ERR|WARNING|WARN|INFO|DEBUG|TRACE|NOTICE)\]?[\s:|-]+)/i, '').trim();
    return { time: t ? t.date : null, level, msg: msg || line, tpl: template(msg || line) };
  }

  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** Compile rules once: [{cat, kws}] → [{cat, tests:[{kw, re}]}] */
  function compileRules(rules, mode) {
    return rules.map((r) => ({
      cat: r.cat,
      tests: (r.kws || []).filter(Boolean).map((kw) => {
        let re = null;
        try {
          if (mode === 'word') re = new RegExp('(?:^|[^\\w])' + escRe(kw) + '(?:$|[^\\w])', 'i');
          else if (mode === 'regex') re = new RegExp(kw, 'i');
        } catch { re = null; }
        const low = kw.toLowerCase();
        return { kw, test: re ? (s) => re.test(s) : (s, l) => l.includes(low) };
      }),
    }));
  }

  /** Words used to compare a log line with knowledge-base entries (latin words + Chinese 2-grams). */
  function tokens(s) {
    const out = new Set();
    const low = s.toLowerCase();
    for (const w of low.match(/[a-z][a-z0-9_-]{1,}|\d{3}/g) || []) out.add(w);
    for (const run of low.match(/[一-鿿]+/g) || []) for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
    return out;
  }
  const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'error', 'info', 'warn', 'debug', 'failed', 'to', 'of', 'is', 'in', 'on', 'at']);

  /** Best knowledge-base entry for a message: most shared words (stop words ignored). */
  function makeKbMatcher(kb) {
    const entries = kb.map((text) => ({ text, tok: tokens(text) }));
    return (msg) => {
      const tok = [...tokens(msg)].filter((w) => !STOP.has(w));
      let best = null;
      for (const e of entries) {
        const shared = tok.filter((w) => e.tok.has(w));
        if (shared.length && (!best || shared.length > best.shared.length)) best = { text: e.text, shared };
      }
      return best && best.shared.length >= 2 ? { text: best.text, words: best.shared.slice(0, 5) } : null;
    };
  }

  /**
   * Analyze all lines.
   * @param {string[]} lines
   * @param {{ rules: {cat: string, kws: string[]}[], mode?: string, kb?: string[], useKB?: boolean, year?: number }} opt
   */
  function analyze(lines, opt) {
    const compiled = compileRules(opt.rules || [], opt.mode || 'contains');
    const kbMatch = opt.useKB !== false && opt.kb && opt.kb.length ? makeKbMatcher(opt.kb) : null;
    const kbCache = new Map();
    const groups = new Map();
    const byId = [];
    const rows = [];
    // multi-line entries (stack traces): lines without time that follow a line with time are attached to it
    let prev = null;
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      if (!raw || !raw.trim()) continue;
      const p = parseLine(raw, opt.year);
      if (!p.time && prev && /^\s+(at\s|\.\.\.|File\s|Caused by|\w+(\.\w+)+Exception)/.test(raw)) { prev.extra = (prev.extra || 0) + 1; continue; }
      // rules look at the message, not the time / level prefix (so "error" does not match every [ERROR] line)
      const low = p.msg.toLowerCase();
      let cat = UNCAT, hit = '';
      for (const r of compiled) {
        const t = r.tests.find((x) => x.test(p.msg, low));
        if (t) { cat = r.cat; hit = t.kw; break; }
      }
      let g = groups.get(p.tpl);
      if (!g) {
        g = { id: groups.size + 1, tpl: p.tpl, n: 0, sample: raw, levels: {}, cats: {}, first: null, last: null };
        groups.set(p.tpl, g);
        byId.push(g);
      }
      g.n++;
      g.levels[p.level || '-'] = (g.levels[p.level || '-'] || 0) + 1;
      g.cats[cat] = (g.cats[cat] || 0) + 1;
      if (p.time) { if (!g.first || p.time < g.first) g.first = p.time; if (!g.last || p.time > g.last) g.last = p.time; }
      let kb = null;
      // only problem lines get a knowledge-base suggestion
      if (kbMatch && (cat !== UNCAT || p.level === 'ERROR' || p.level === 'FATAL' || p.level === 'WARN')) {
        if (!kbCache.has(p.tpl)) kbCache.set(p.tpl, kbMatch(p.msg));
        kb = kbCache.get(p.tpl);
      }
      const row = { idx: rows.length + 1, line: raw, time: p.time, level: p.level, cat, hit, group: g.id, kb: kb ? kb.text : '', kbWords: kb ? kb.words : [], accepted: false };
      rows.push(row);
      prev = row;
    }
    for (const r of rows) { const g = byId[r.group - 1]; if (r.kb && !g.kb) { g.kb = r.kb; g.kbWords = r.kbWords; } }
    for (const g of groups.values()) {
      g.level = LEVELS.find((l) => g.levels[l]) || '-';
      g.cat = Object.entries(g.cats).sort((a, b) => b[1] - a[1])[0][0];
    }
    return { rows, groups: [...groups.values()].sort((a, b) => b.n - a.n) };
  }

  /** Pick a bucket size so the timeline has about 20–60 bars. */
  function bucketSize(spanMs) {
    const steps = [60e3, 5 * 60e3, 15 * 60e3, 3600e3, 6 * 3600e3, 86400e3, 7 * 86400e3];
    return steps.find((s) => spanMs / s <= 60) || steps[steps.length - 1];
  }

  /**
   * Count lines per time bucket and level; flag buckets far above normal.
   * A bucket is unusual when its count is above mean + 2 × standard deviation and at least 3× the median.
   */
  function timeline(rows) {
    const timed = rows.filter((r) => r.time);
    if (timed.length < 2) return null;
    let min = Infinity, max = -Infinity;
    for (const r of timed) { const t = r.time.getTime(); if (t < min) min = t; if (t > max) max = t; }
    const size = bucketSize(Math.max(max - min, 60e3));
    const start = Math.floor(min / size) * size;
    const n = Math.floor((max - start) / size) + 1;
    const buckets = Array.from({ length: n }, (_, i) => ({ t: new Date(start + i * size), total: 0, ERROR: 0, WARN: 0, other: 0 }));
    for (const r of timed) {
      const b = buckets[Math.floor((r.time.getTime() - start) / size)];
      b.total++;
      if (r.level === 'ERROR' || r.level === 'FATAL') b.ERROR++; else if (r.level === 'WARN') b.WARN++; else b.other++;
    }
    const counts = buckets.map((b) => b.total);
    const mean = counts.reduce((a, b) => a + b, 0) / n;
    const sd = Math.sqrt(counts.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    const med = [...counts].sort((a, b) => a - b)[n >> 1];
    const spikes = buckets.filter((b) => n >= 5 && b.total > mean + 2 * sd && b.total >= 3 * Math.max(1, med));
    const errCounts = buckets.map((b) => b.ERROR);
    const eMean = errCounts.reduce((a, b) => a + b, 0) / n;
    const eSd = Math.sqrt(errCounts.reduce((a, b) => a + (b - eMean) ** 2, 0) / n);
    const errSpikes = buckets.filter((b) => n >= 5 && b.ERROR >= 3 && b.ERROR > eMean + 2 * eSd);
    return { size, buckets, spikes, errSpikes, first: new Date(min), last: new Date(max), timed: timed.length };
  }

  /** Totals for the result page. */
  function summary(res) {
    const rows = res.rows;
    const byCat = {}, byLevel = {};
    for (const r of rows) { byCat[r.cat] = (byCat[r.cat] || 0) + 1; byLevel[r.level || '-'] = (byLevel[r.level || '-'] || 0) + 1; }
    const errors = (byLevel.ERROR || 0) + (byLevel.FATAL || 0);
    const unclassifiedGroups = res.groups.filter((g) => g.cat === UNCAT);
    return {
      total: rows.length, classified: rows.filter((r) => r.cat !== UNCAT).length, errors, warns: byLevel.WARN || 0,
      groups: res.groups.length, byCat, byLevel, withKb: rows.filter((r) => r.kb).length,
      unclassifiedGroups: unclassifiedGroups.length, topUnclassified: unclassifiedGroups.slice(0, 5),
    };
  }

  /** Join neighbouring flagged buckets into time windows. */
  function windows(buckets, size) {
    const out = [];
    for (const b of buckets) {
      const last = out[out.length - 1];
      if (last && b.t.getTime() - last.to.getTime() <= 0) { last.to = new Date(b.t.getTime() + size); last.list.push(b); }
      else out.push({ from: b.t, to: new Date(b.t.getTime() + size), list: [b] });
    }
    return out;
  }

  const sizeText = (ms) => (ms >= 86400e3 ? ms / 86400e3 + T(' 天', ' day') : ms >= 3600e3 ? ms / 3600e3 + T(' 小时', ' hour') : ms / 60e3 + T(' 分钟', ' min'));

  /**
   * Plain-language findings for the result page, all computed from the data.
   * Each: { kind: 'bad'|'warn'|'info', text, group?, from?, to? }
   */
  function insights(res, tl) {
    const out = [];
    const rows = res.rows;
    if (!rows.length) return out;
    const isErr = (l) => l === 'ERROR' || l === 'FATAL';
    if (tl && (tl.errSpikes.length || tl.spikes.length)) {
      const useErr = tl.errSpikes.length > 0;
      const med = [...tl.buckets.map((b) => (useErr ? b.ERROR : b.total))].sort((a, b) => a - b)[tl.buckets.length >> 1];
      for (const w of windows(useErr ? tl.errSpikes : tl.spikes, tl.size).slice(0, 3)) {
        const inWin = rows.filter((r) => r.time && r.time >= w.from && r.time < w.to && (!useErr || isErr(r.level)));
        const peak = Math.max(...w.list.map((b) => (useErr ? b.ERROR : b.total)));
        const cnt = {};
        for (const r of inWin) cnt[r.group] = (cnt[r.group] || 0) + 1;
        const topId = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
        const g = topId && res.groups.find((x) => x.id === +topId[0]);
        const times = med > 0 ? T(`，是平时（每 ${sizeText(tl.size)}约 ${med} 条）的 ${Math.round(peak / med)} 倍`, `, ${Math.round(peak / med)}× the usual (about ${med} per ${sizeText(tl.size)})`) : T('，平时几乎没有', ', usually almost none');
        out.push({
          kind: 'bad', from: w.from, to: w.to, group: g ? g.id : undefined,
          text: T(`${fmtTime(w.from)}–${fmtTime(w.to, false)} ${useErr ? '错误' : '日志量'}突增：共 ${inWin.length} 条，最高每 ${sizeText(tl.size)} ${peak} 条${times}。${g ? `最多的是「${g.tpl}」（${topId[1]} 条）。` : ''}`,
            `${useErr ? 'Error' : 'Log volume'} spike ${fmtTime(w.from)}–${fmtTime(w.to, false)}: ${inWin.length} lines, up to ${peak} per ${sizeText(tl.size)}${times}.${g ? ` Most common: "${g.tpl}" (${topId[1]}).` : ''}`),
        });
      }
    }
    const errGroups = res.groups.filter((g) => isErr(g.level));
    const errN = rows.filter((r) => isErr(r.level)).length;
    if (errGroups.length) {
      const g = errGroups[0];
      out.push({ kind: 'warn', group: g.id, text: T(`出现最多的错误：「${g.tpl}」${g.n} 次，占全部错误的 ${Math.round((g.n / errN) * 100)}%。${g.kb ? `知识库建议：${g.kb}` : '知识库里没有相近的处理办法，处理后建议补一条。'}`,
        `Most frequent error: "${g.tpl}", ${g.n} times, ${Math.round((g.n / errN) * 100)}% of all errors. ${g.kb ? `Knowledge base: ${g.kb}` : 'Nothing similar in the knowledge base; add an entry once it is solved.'}`) });
    }
    const fatal = res.groups.filter((g) => g.levels.FATAL);
    if (fatal.length) out.push({ kind: 'bad', group: fatal[0].id, text: T(`有 ${fatal.reduce((a, g) => a + (g.levels.FATAL || 0), 0)} 条 FATAL（最严重级别），例如「${fatal[0].tpl}」。`, `${fatal.reduce((a, g) => a + (g.levels.FATAL || 0), 0)} FATAL lines (the most severe level), e.g. "${fatal[0].tpl}".`) });
    const unAll = res.groups.filter((g) => g.cat === UNCAT);
    const unBad = unAll.filter((g) => ['FATAL', 'ERROR', 'WARN'].includes(g.level));
    const un = unBad.length ? unBad : unAll.filter((g) => g.level !== 'DEBUG');
    if (un.length) {
      const lines = un.reduce((a, g) => a + g.n, 0);
      out.push({ kind: 'info', group: un[0].id, text: T(`${un.length} 组日志（${lines} 行）${unBad.length ? '是错误/警告，但' : ''}没被任何分类规则命中，最大的一组是「${un[0].tpl}」（${un[0].n} 行）。可以在「相似日志」里一键建分类。`,
        `${un.length} groups (${lines} lines) ${unBad.length ? 'are errors / warnings but ' : ''}match no category rule; the biggest is "${un[0].tpl}" (${un[0].n} lines). Use "New category" in Similar logs.`) });
    }
    if (!tl) out.push({ kind: 'info', text: T('没认出日志里的时间，所以没有时间线。支持 2026-09-17 10:02:03、Sep 17 10:02:03、[17/Sep/2026:10:02:03] 这类格式。', 'No timestamps recognised, so there is no timeline. Supported: 2026-09-17 10:02:03, Sep 17 10:02:03, [17/Sep/2026:10:02:03] and similar.') });
    return out;
  }

  /**
   * Suggest keywords for a template: its longest fixed words.
   * With otherTpls, words that also appear in other groups are dropped (they would pull in other logs).
   */
  function suggestKeywords(tpl, max = 3, otherTpls) {
    let words = [...new Set((tpl.match(/[A-Za-z][A-Za-z_-]{3,}|[一-鿿]{2,}/g) || []).filter((w) => !STOP.has(w.toLowerCase()) && !/^(ID|IP|EMAIL|URL|PATH|HEX|STR|NUM)$/.test(w)))];
    if (otherTpls && otherTpls.length) {
      const others = otherTpls.filter((t) => t !== tpl).join(' | ').toLowerCase();
      const unique = words.filter((w) => !others.includes(w.toLowerCase()));
      if (unique.length) words = unique;
    }
    return words.sort((a, b) => b.length - a.length).slice(0, max);
  }

  /** CSV with a BOM so Excel opens Chinese text correctly. */
  function toCsv(header, rows) {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return '﻿' + [header, ...rows].map((r) => r.map(q).join(',')).join('\r\n');
  }

  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (d, withDate = true) => (d ? `${withDate ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` : ''}${pad(d.getHours())}:${pad(d.getMinutes())}` : '');

  /** Made-up sample: ~6 hours of mixed service logs with an incident around the middle. */
  function sampleLogs(base = new Date(2026, 8, 17, 8, 0, 0)) {
    let seed = 20260917;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const ip = () => `10.0.${Math.floor(rnd() * 4)}.${10 + Math.floor(rnd() * 200)}`;
    const normal = [
      () => `INFO  [gateway] GET /api/v1/orders/${1000 + Math.floor(rnd() * 9000)} 200 ${20 + Math.floor(rnd() * 80)}ms from ${ip()}`,
      () => `INFO  [auth] user u${100 + Math.floor(rnd() * 900)} login ok from ${ip()}`,
      () => `INFO  [vdi-agent] heartbeat ok host=vdi-${Math.floor(rnd() * 40)} cpu=${20 + Math.floor(rnd() * 50)}%`,
      () => `DEBUG [kafka] consumer group billing poll ${Math.floor(rnd() * 500)} records`,
      () => `WARN  [pg] slow query ${(1 + rnd() * 1.5).toFixed(1)}s table=orders`,
      () => `WARN  [auth] login failed for user u${100 + Math.floor(rnd() * 900)}: wrong password`,
      () => { const n = 5000 + Math.floor(rnd() * 999); return T(`INFO  用户咨询 计费账单如何对账 ticket=${n}`, `INFO  user question: how to reconcile the bill ticket=${n}`); },
    ];
    const incident = [
      () => `ERROR [vdi-agent] error 503 timeout host=vdi-${Math.floor(rnd() * 40)} after ${3000 + Math.floor(rnd() * 2000)}ms`,
      () => `ERROR [gateway] upstream timed out (110) while connecting to ${ip()}:8443`,
      () => `WARN  [kafka] consumer lag ${10000 + Math.floor(rnd() * 20000)} partition ${Math.floor(rnd() * 6)}`,
      () => `ERROR [pg] deadlock detected pid=${3000 + Math.floor(rnd() * 900)} table=sessions`,
    ];
    const rare = [
      () => 'ERROR [es] cluster health red: 3 unassigned shards',
      () => 'ERROR [cert] SSL certificate expired for portal.example.com',
      () => `FATAL [billing] java.lang.NullPointerException at InvoiceService.close(InvoiceService.java:${100 + Math.floor(rnd() * 50)})`,
      () => T('云桌面卡顿 CPU 92% 用户反馈', 'cloud desktop lagging CPU 92% user report'),
    ];
    const out = [];
    for (let s = 0; s < 6 * 3600; s += 20 + Math.floor(rnd() * 70)) {
      const t = new Date(base.getTime() + s * 1000);
      const stamp = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
      const inIncident = s >= 2.5 * 3600 && s < 2.5 * 3600 + 1500;
      const gen = inIncident && rnd() < 0.8 ? pick(incident) : rnd() < 0.03 ? pick(rare) : pick(normal);
      out.push(`${stamp} ${gen()}`);
      if (inIncident) for (let k = 0; k < 2; k++) out.push(`${stamp} ${pick(incident)()}`);
    }
    return out;
  }

  /** Starting rules: order matters, the first rule that matches wins. */
  const DEFAULT_RULES_EN = [
    { cat: 'Bug / blocker', kws: ['bug', 'blocker', 'deadlock', 'NullPointerException', 'exception'] },
    { cat: 'Outage', kws: ['503', '504', 'timeout', 'timed out', 'unavailable', 'health red', 'expired', 'lagging', 'outage'] },
    { cat: 'Account security', kws: ['login failed', 'wrong password', 'locked', 'denied'] },
    { cat: 'Performance', kws: ['slow query', 'consumer lag', 'disk', 'memory'] },
    { cat: 'Questions', kws: ['user question', 'how to'] },
  ];
  const DEFAULT_RULES = [
    { cat: 'Bug阻塞', kws: ['bug', '阻塞', 'deadlock', 'NullPointerException', 'exception'] },
    { cat: '故障类', kws: ['503', '504', '超时', 'timeout', 'timed out', 'unavailable', 'health red', 'expired', '过期', '卡顿', '失败'] },
    { cat: '账号安全', kws: ['login failed', 'wrong password', '登录失败', '锁定', 'denied'] },
    { cat: '性能容量', kws: ['slow query', 'consumer lag', 'disk', 'memory', '磁盘', '内存'] },
    { cat: '咨询类', kws: ['咨询', '如何', '怎么', '计费'] },
  ];

  const api = { setLang, UNCAT, DEFAULT_RULES_EN, defaultRules: () => (LANG === 'en' ? DEFAULT_RULES_EN : DEFAULT_RULES), DEFAULT_RULES, insights, windows, LEVELS, findTime, findLevel, template, parseLine, compileRules, makeKbMatcher, analyze, timeline, summary, suggestKeywords, toCsv, fmtTime, sampleLogs, bucketSize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LogCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
