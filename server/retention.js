'use strict';
// Personal data in the private logs is not kept for ever: lines older than LOG_RETENTION_DAYS (default 365, 0 = keep everything) are dropped.
const fs = require('fs');
const path = require('path');

const DEFAULT_DAYS = 365;
// File name pattern and the field that holds each line's timestamp.
const LOGS = [[/^leads(-demo)?\.jsonl$/, 'received'], [/^veco-sync\.jsonl$/, 'at']];

const retentionDays = (env = process.env) => {
  const v = env.LOG_RETENTION_DAYS;
  if (v === undefined || v === '') return DEFAULT_DAYS;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAYS;
};

// Lines that cannot be read or have no usable date are kept: better to hold on to a record than to lose one by mistake.
function purgeFile(file, field, cutoff) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  let dropped = 0;
  const kept = lines.filter(line => {
    if (!line.trim()) return true;
    let t;
    try { t = Date.parse(JSON.parse(line)[field]); } catch (e) { return true; }
    if (Number.isNaN(t) || t >= cutoff) return true;
    dropped++;
    return false;
  });
  if (!dropped) return 0;
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, kept.join('\n'));
  fs.renameSync(tmp, file);
  return dropped;
}

// Synchronous on purpose: nothing else in the process can append to a log while it is being rewritten.
function purgeOldLogs(dir, { now = Date.now(), env = process.env } = {}) {
  const days = retentionDays(env);
  if (!days) return 0;
  const cutoff = now - days * 86400000;
  let total = 0;
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return 0; }
  for (const name of names) {
    const log = LOGS.find(([re]) => re.test(name));
    if (!log) continue;
    try { total += purgeFile(path.join(dir, name), log[1], cutoff); } catch (e) { console.error('log retention failed for', name + ':', e.message); }
  }
  return total;
}

// Once now and then daily. The timer never keeps the process alive.
function startRetention(dir) {
  const run = () => {
    const n = purgeOldLogs(dir);
    if (n) console.log(`Removed ${n} log line${n === 1 ? '' : 's'} older than ${retentionDays()} days`);
  };
  run();
  return setInterval(run, 86400000).unref();
}

module.exports = { purgeOldLogs, startRetention, retentionDays };
