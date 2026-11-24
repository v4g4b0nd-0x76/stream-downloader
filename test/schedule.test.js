import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseWhen, formatUntil, formatStamp } from '../cli/schedule.js';

describe('schedule time parsing', () => {
  const base = new Date(2026, 10, 23, 21, 0, 0); // 2026-11-23 21:00 local

  it('parses HH:MM today when still ahead', () => {
    const ms = parseWhen('22:30', base);
    const d = new Date(ms);
    assert.equal(d.getHours(), 22);
    assert.equal(d.getMinutes(), 30);
    assert.equal(d.getDate(), 23);
  });

  it('rolls HH:MM to tomorrow when already past', () => {
    const ms = parseWhen('09:00', base);
    const d = new Date(ms);
    assert.equal(d.getHours(), 9);
    assert.equal(d.getDate(), 24);
  });

  it('parses HH:MM:SS', () => {
    const d = new Date(parseWhen('07:15:09', base));
    assert.equal(d.getHours(), 7);
    assert.equal(d.getMinutes(), 15);
    assert.equal(d.getSeconds(), 9);
    assert.equal(d.getDate(), 24);
  });

  it('parses explicit date + time', () => {
    const d = new Date(parseWhen('2026-11-25 08:30', base));
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 10);
    assert.equal(d.getDate(), 25);
    assert.equal(d.getHours(), 8);
    assert.equal(d.getMinutes(), 30);
  });

  it('parses ISO-like date + time with seconds', () => {
    const d = new Date(parseWhen('2026-11-25T08:30:45', base));
    assert.equal(d.getSeconds(), 45);
  });

  it('parses relative offsets', () => {
    assert.equal(parseWhen('+90s', base), base.getTime() + 90_000);
    assert.equal(parseWhen('15m', base), base.getTime() + 15 * 60_000);
    assert.equal(parseWhen('+2h', base), base.getTime() + 2 * 3_600_000);
    assert.equal(parseWhen('+1d', base), base.getTime() + 86_400_000);
  });

  it('rejects invalid values', () => {
    assert.throws(() => parseWhen('not-a-time', base), /Could not parse time/);
    assert.throws(() => parseWhen('25:00', base), /Invalid time of day/);
    assert.throws(() => parseWhen('', base), /Empty time value/);
    assert.throws(() => parseWhen('2026-13-40 10:00', base), /Invalid date\/time/);
  });

  it('formats countdowns and stamps', () => {
    assert.equal(formatUntil(base.getTime() + 4_320_000, base.getTime()), '1h 12m');
    assert.equal(formatUntil(base.getTime() + 45_000, base.getTime()), '45s');
    assert.equal(formatUntil(base.getTime(), base.getTime()), 'now');
    assert.equal(formatStamp(base.getTime()), '2026-11-23 21:00');
  });
});
