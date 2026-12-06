// T099 — The small parts of the matches card (FR-401, FR-403, FR-404): Yemen time, the channel
// rules and the Arabic dictionary. The fetching and the routes are T100 and T101.

import { describe, expect, it } from 'vitest';
import { NameMap, nameKey } from '../../src/matches/names.js';
import { NO_CHANNEL, ruleChannel, shownChannel, type MatchRule } from '../../src/matches/rules.js';
import { fromYemenLocal, kickoffLocal, LIVE_CARRY_S, onTodayCard, parseUtc, yemenDay, yemenDayRange } from '../../src/matches/time.js';

const s = (isoText: string): number => Date.parse(isoText) / 1000;

describe('parseUtc: the provider kickoff', () => {
  it('reads UTC and times with an offset', () => {
    expect(parseUtc('2026-12-03T18:45:00Z')).toBe(s('2026-12-03T18:45:00Z'));
    expect(parseUtc('2026-12-03T18:45Z')).toBe(s('2026-12-03T18:45:00Z'));
    expect(parseUtc('2026-12-03T18:45:00.000Z')).toBe(s('2026-12-03T18:45:00Z'));
    expect(parseUtc('2026-12-03T19:45:00+01:00')).toBe(s('2026-12-03T18:45:00Z'));
    expect(parseUtc('2026-12-03T21:45:00+03:00')).toBe(s('2026-12-03T18:45:00Z'));
  });
  it('refuses a time with no zone, a date that does not exist, and anything else', () => {
    for (const bad of ['2026-12-03T18:45:00', '2026-12-03 18:45:00Z', '2026-02-30T10:00:00Z', '2026-13-01T10:00:00Z', '2026-12-03T24:00:00Z', '2026-12-03T18:60:00Z', '2026-12-03T18:45:00+25:00', '', 'tomorrow', '1764787500']) {
      expect(parseUtc(bad), bad).toBeNull();
    }
  });
});

describe('Yemen time: UTC+3, all year', () => {
  it('kickoffLocal is the Yemen clock', () => {
    expect(kickoffLocal(s('2026-12-03T18:45:00Z'))).toBe('21:45');
    expect(kickoffLocal(s('2026-12-03T12:00:00Z'))).toBe('15:00');
    expect(kickoffLocal(s('2026-12-03T21:30:00Z'))).toBe('00:30'); // past midnight in Yemen
  });
  it('has no summer time: the same three hours in June as in December (unlike Europe)', () => {
    expect(kickoffLocal(s('2026-06-15T19:00:00Z'))).toBe('22:00');
    expect(kickoffLocal(s('2026-03-29T19:00:00Z'))).toBe('22:00'); // the day Europe moves its clocks
    expect(kickoffLocal(s('2026-10-25T19:00:00Z'))).toBe('22:00');
  });
  it('the Yemen day turns at 21:00 UTC', () => {
    expect(yemenDay(s('2026-12-03T20:59:59Z'))).toBe('2026-12-03');
    expect(yemenDay(s('2026-12-03T21:00:00Z'))).toBe('2026-12-04');
    expect(yemenDay(s('2026-12-31T21:00:00Z'))).toBe('2027-01-01');
  });
  it('yemenDayRange is today, [from, to)', () => {
    const today = { from: s('2026-12-02T21:00:00Z'), to: s('2026-12-03T21:00:00Z') };
    expect(yemenDayRange(s('2026-12-02T21:00:00Z'))).toEqual(today);
    expect(yemenDayRange(s('2026-12-03T12:00:00Z'))).toEqual(today);
    expect(yemenDayRange(s('2026-12-03T20:59:59Z'))).toEqual(today);
    expect(yemenDayRange(s('2026-12-03T21:00:00Z'))).toEqual({ from: s('2026-12-03T21:00:00Z'), to: s('2026-12-04T21:00:00Z') });
  });
  it('fromYemenLocal: what the admin types, kept in UTC', () => {
    expect(fromYemenLocal('2026-12-03', '21:45')).toBe(s('2026-12-03T18:45:00Z'));
    expect(fromYemenLocal('2026-12-03', '00:30')).toBe(s('2026-12-02T21:30:00Z'));
    expect(fromYemenLocal('2027-01-01', '02:00')).toBe(s('2026-12-31T23:00:00Z'));
    const bad: [string, string][] = [['2026-12-03', '24:00'], ['2026-12-03', '9:05'], ['2026-12-03', '21:60'], ['2026-02-30', '20:00'], ['2026-13-01', '20:00'], ['3/12/2026', '20:00'], ['', '']];
    for (const [d, t] of bad) {
      expect(fromYemenLocal(d, t), `${d} ${t}`).toBeNull();
    }
  });
});

describe("onTodayCard: today's matches on the Yemen calendar", () => {
  const now = s('2026-12-03T12:00:00Z'); // 15:00 in Yemen, 3 December
  const m = (kickoff: string, status = 'scheduled') => ({ kickoffAt: s(kickoff), status });

  it('takes every match that kicks off today in Yemen, whatever its state', () => {
    expect(onTodayCard(m('2026-12-02T21:00:00Z'), now)).toBe(true); // 00:00 today
    expect(onTodayCard(m('2026-12-03T09:00:00Z', 'finished'), now)).toBe(true);
    expect(onTodayCard(m('2026-12-03T11:30:00Z', 'live'), now)).toBe(true);
    expect(onTodayCard(m('2026-12-03T20:00:00Z', 'postponed'), now)).toBe(true); // 23:00
    expect(onTodayCard(m('2026-12-03T20:59:00Z'), now)).toBe(true); // 23:59
  });
  it('leaves out yesterday and tomorrow in Yemen, even where the UTC date says otherwise', () => {
    expect(onTodayCard(m('2026-12-02T20:59:00Z', 'finished'), now)).toBe(false); // 23:59 yesterday
    expect(onTodayCard(m('2026-12-03T21:00:00Z'), now)).toBe(false); // 00:00 tomorrow, still 3 December in UTC
  });
  it('keeps a match still live from last night, for a while', () => {
    const lateNight = m('2026-12-02T20:00:00Z', 'live'); // 23:00 yesterday
    expect(onTodayCard(lateNight, s('2026-12-02T22:30:00Z'))).toBe(true); // 01:30 today
    expect(onTodayCard(lateNight, lateNight.kickoffAt + LIVE_CARRY_S - 1)).toBe(true);
    expect(onTodayCard(lateNight, lateNight.kickoffAt + LIVE_CARRY_S)).toBe(false); // the source stopped updating it
    expect(onTodayCard({ ...lateNight, status: 'finished' }, s('2026-12-02T22:30:00Z'))).toBe(false);
  });
});

describe('ruleChannel: competition -> channel', () => {
  const rule = (id: number, competitionId: number, channelId: number, priority = 0, active = true): MatchRule => ({ id, competitionId, channelId, priority, active });
  const all = (): boolean => true;

  it('the highest priority wins, then the oldest rule', () => {
    const rules = [rule(1, 10, 101, 0), rule(2, 10, 102, 5), rule(3, 10, 103, 5), rule(4, 10, 104, 1)];
    expect(ruleChannel(rules, 10, all)).toBe(102);
    expect(ruleChannel([rule(9, 10, 109, 5), rule(3, 10, 103, 5)], 10, all)).toBe(103); // order in the list does not matter
    expect(ruleChannel([rule(1, 10, 101, -2), rule(2, 10, 102, -1)], 10, all)).toBe(102);
  });
  it('only active rules of that competition', () => {
    const rules = [rule(1, 10, 101, 9, false), rule(2, 20, 102, 9), rule(3, 10, 103, 0)];
    expect(ruleChannel(rules, 10, all)).toBe(103);
    expect(ruleChannel([rule(1, 10, 101, 9, false)], 10, all)).toBeNull();
    expect(ruleChannel(rules, 30, all)).toBeNull();
    expect(ruleChannel([], 10, all)).toBeNull();
  });
  it('passes over a rule whose channel is gone or hidden', () => {
    const rules = [rule(1, 10, 101, 9), rule(2, 10, 102, 5)];
    expect(ruleChannel(rules, 10, (c) => c !== 101)).toBe(102);
    expect(ruleChannel(rules, 10, () => false)).toBeNull();
  });
});

describe('shownChannel: the admin override wins', () => {
  const all = (): boolean => true;
  it('the override over the rule, and the rule when there is no override', () => {
    expect(shownChannel({ channelId: 101, channelOverrideId: 202 }, all)).toBe(202);
    expect(shownChannel({ channelId: null, channelOverrideId: 202 }, all)).toBe(202);
    expect(shownChannel({ channelId: 101, channelOverrideId: null }, all)).toBe(101);
    expect(shownChannel({ channelId: null, channelOverrideId: null }, all)).toBeNull();
  });
  it('NO_CHANNEL: on no channel, whatever the rule says', () => {
    expect(shownChannel({ channelId: 101, channelOverrideId: NO_CHANNEL }, all)).toBeNull();
  });
  it('a channel since gone or hidden is not sent to', () => {
    expect(shownChannel({ channelId: 101, channelOverrideId: 202 }, (c) => c !== 202)).toBe(101);
    expect(shownChannel({ channelId: 101, channelOverrideId: null }, (c) => c !== 101)).toBeNull();
    expect(shownChannel({ channelId: 101, channelOverrideId: 202 }, () => false)).toBeNull();
  });
});

describe('NameMap: the Arabic dictionary', () => {
  const map = new NameMap([
    { kind: 'team', source: 'Real Madrid CF', nameAr: 'ريال مدريد' },
    { kind: 'team', source: 'Club Atlético de Madrid', nameAr: 'أتلتيكو مدريد' },
    { kind: 'competition', source: 'Premier League', nameAr: 'الدوري الإنجليزي' },
    { kind: 'team', source: 'Liverpool FC', nameAr: '  ' }, // left empty in the admin: not a translation
  ]);

  it('gives the Arabic name', () => {
    expect(map.ar('team', 'Real Madrid CF')).toBe('ريال مدريد');
    expect(map.ar('competition', 'Premier League')).toBe('الدوري الإنجليزي');
  });
  it('gives the source name when no dictionary has a translation', () => {
    expect(map.ar('team', 'Sa7 Rovers FC')).toBe('Sa7 Rovers FC');
    expect(map.ar('team', '  Zed United ')).toBe('Zed United');
    expect(new NameMap([]).ar('competition', 'Sa7 Cup')).toBe('Sa7 Cup');
    expect(new NameMap([{ kind: 'team', source: 'Zed United', nameAr: '  ' }]).ar('team', 'Zed United')).toBe('Zed United');
  });
  it('an entry the owner left empty is not a translation: the built-in dictionary answers (T128)', () => {
    expect(map.ar('team', 'Liverpool FC')).toBe('ليفربول');
  });
  it('ignores case, in every alphabet, and extra spaces', () => {
    expect(map.ar('team', 'REAL MADRID CF')).toBe('ريال مدريد');
    expect(map.ar('team', 'real madrid cf')).toBe('ريال مدريد');
    expect(map.ar('team', ' Real   Madrid CF ')).toBe('ريال مدريد');
    expect(map.ar('team', 'CLUB ATLÉTICO DE MADRID')).toBe('أتلتيكو مدريد'); // SQLite NOCASE would miss this one
    expect(map.ar('team', 'Club Atle\u0301tico de Madrid')).toBe('أتلتيكو مدريد'); // é written as e + accent
  });
  it('teams and competitions are separate', () => {
    expect(map.ar('competition', 'Real Madrid CF')).toBe('Real Madrid CF');
    expect(map.ar('team', 'Premier League')).toBe('Premier League');
    expect(map.has('competition', 'Real Madrid CF')).toBe(false);
    expect(map.has('team', 'Real Madrid CF')).toBe(true);
  });
  it('nameKey is what the admin routes check duplicates by', () => {
    expect(nameKey(' Club  ATLÉTICO de Madrid ')).toBe(nameKey('club atlético de madrid'));
    expect(nameKey('Real Madrid CF')).not.toBe(nameKey('Real Madrid'));
  });
});
