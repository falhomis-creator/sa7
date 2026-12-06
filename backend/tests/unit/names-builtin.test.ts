// T128 — The built-in dictionary of Arabic names (FR-1611, decision q-10): the file itself, the
// loose keys it is looked up by, and how the owner's dictionary sits on top of it.
// What the card and the admin page make of it is in matches-today.test.ts and matches-admin.test.ts.

import { describe, expect, it } from 'vitest';
import { COMPETITIONS, TEAMS } from '../../src/matches/dictionary.js';
import { BUILTIN_NAMES, builtinName, foldKey, looseKey, NameMap, teamKey, type NameKind } from '../../src/matches/names.js';

const ARABIC = /[؀-ۿ]/;
const LATIN = /[A-Za-z]/;
const KINDS: [NameKind, typeof TEAMS][] = [['team', TEAMS], ['competition', COMPETITIONS]];
const team = (s: string) => builtinName('team', s)?.nameAr ?? null;
const competition = (s: string) => builtinName('competition', s)?.nameAr ?? null;

describe('the file', () => {
  it('every row: an Arabic name with no Latin letter, then at least one spelling with no Arabic letter', () => {
    for (const [kind, rows] of KINDS) {
      for (const [nameAr, ...spellings] of rows) {
        expect(ARABIC.test(nameAr) && !LATIN.test(nameAr), `${kind}: ${nameAr}`).toBe(true);
        expect(nameAr, 'trimmed, single spaces').toBe(nameAr.trim().replace(/\s+/g, ' '));
        expect(spellings.length, nameAr).toBeGreaterThan(0);
        for (const s of spellings) {
          expect(!ARABIC.test(s) && s === s.trim() && looseKey(kind, s) !== '', `${nameAr}: "${s}"`).toBe(true);
          expect(s.length, s).toBeLessThanOrEqual(100); // NAME_MAX: the owner can save a name for it
        }
      }
    }
  });
  it('no spelling belongs to two rows of one kind, and no Arabic name is written twice', () => {
    for (const [kind, rows] of KINDS) {
      const owner = new Map<string, string>();
      for (const [nameAr, ...spellings] of rows) {
        for (const s of spellings) {
          const key = looseKey(kind, s);
          expect(owner.get(key) ?? nameAr, `${kind} "${s}" (${key})`).toBe(nameAr);
          owner.set(key, nameAr);
        }
      }
      const names = rows.map((r) => r[0]);
      expect(names.filter((n, i) => names.indexOf(n) !== i), kind).toEqual([]);
    }
  });
  it('is listed teams first, each row once, with its first spelling', () => {
    expect(BUILTIN_NAMES.length).toBe(TEAMS.length + COMPETITIONS.length);
    expect(BUILTIN_NAMES.map((b) => b.id)).toEqual(BUILTIN_NAMES.map((_, i) => i));
    expect(BUILTIN_NAMES[0]).toEqual({ id: 0, kind: 'team', nameAr: 'أرسنال', source: 'Arsenal' });
    expect(BUILTIN_NAMES[TEAMS.length]).toEqual({ id: TEAMS.length, kind: 'competition', nameAr: 'دوري أبطال أوروبا', source: 'UEFA Champions League' });
    expect(BUILTIN_NAMES.filter((b) => b.kind === 'team').length).toBe(TEAMS.length);
  });
  it('holds what the owner asked for: the big leagues, the Champions League, the Saudi league, the Arab cups, the national teams', () => {
    expect(TEAMS.length).toBeGreaterThan(400);
    expect(COMPETITIONS.length).toBeGreaterThan(50);
    expect(['Premier League', 'Primera Division', 'Serie A', 'Bundesliga', 'Ligue 1', 'UEFA Champions League', 'Saudi Pro League', 'FIFA Arab Cup', 'Arabian Gulf Cup', 'FIFA World Cup'].map(competition)).toEqual([
      'الدوري الإنجليزي الممتاز', 'الدوري الإسباني', 'الدوري الإيطالي', 'الدوري الألماني', 'الدوري الفرنسي', 'دوري أبطال أوروبا', 'دوري روشن السعودي', 'كأس العرب', 'كأس الخليج العربي', 'كأس العالم',
    ]);
    expect(['Yemen', 'Saudi Arabia', 'Egypt', 'Morocco', 'Brazil', 'Argentina', 'France', 'Korea Republic', "Côte d'Ivoire"].map(team)).toEqual([
      'اليمن', 'السعودية', 'مصر', 'المغرب', 'البرازيل', 'الأرجنتين', 'فرنسا', 'كوريا الجنوبية', 'ساحل العاج',
    ]);
  });
});

describe('foldKey and teamKey: the loose keys (q-10.2)', () => {
  it('marks, case and punctuation are ignored', () => {
    expect(foldKey('  Atlético  de MADRID ')).toBe('atletico de madrid');
    expect(foldKey('Bodø/Glimt')).toBe('bodo glimt');
    expect(foldKey("M'gladbach")).toBe('mgladbach');
    expect(foldKey('Nott’m Forest')).toBe('nottm forest');
    expect(foldKey('Beşiktaş')).toBe('besiktas');
    expect(foldKey('İstanbul Başakşehir')).toBe('istanbul basaksehir');
    expect(foldKey('Fußball')).toBe('fussball');
    expect(foldKey('København')).toBe('kobenhavn');
    expect(foldKey('Lech Poznań')).toBe('lech poznan');
    expect(foldKey('Saint-Étienne')).toBe('saint etienne');
    expect(foldKey('Brighton & Hove')).toBe('brighton hove');
    expect(foldKey('الهلال')).toBe('الهلال');
    expect(foldKey(' -- ')).toBe('');
  });
  it('a team: the club affixes and the bare numbers are left out', () => {
    expect(teamKey('Real Madrid CF')).toBe('real madrid');
    expect(teamKey('REAL MADRID C.F.')).toBe('real madrid c f'); // letters apart are not an affix
    expect(teamKey('1. FSV Mainz 05')).toBe('mainz');
    expect(teamKey('Bayer 04 Leverkusen')).toBe('bayer leverkusen');
    expect(teamKey('Brighton & Hove Albion FC')).toBe('brighton hove albion');
    expect(teamKey('Brighton and Hove Albion')).toBe('brighton hove albion');
    expect(teamKey("FC Twente '65")).toBe('twente');
    expect(teamKey('AC Milan')).toBe('milan');
    expect(teamKey('Club Brugge KV')).toBe('brugge');
    expect(teamKey('Al-Hilal SFC')).toBe('al hilal');
  });
  it('a name made of nothing else keeps all of it', () => {
    expect(teamKey('AS')).toBe('as');
    expect(teamKey('FC 05')).toBe('fc 05');
    expect(teamKey('1860')).toBe('1860');
    expect(teamKey('')).toBe('');
  });
  it('a competition keeps its numbers and every word', () => {
    expect(looseKey('competition', 'Ligue 1')).toBe('ligue 1');
    expect(looseKey('competition', 'Ligue 2')).toBe('ligue 2');
    expect(looseKey('competition', 'FA Cup')).toBe('fa cup');
    expect(looseKey('team', 'Ligue 1 FC')).toBe('ligue');
    expect(competition('Ligue 1')).toBe('الدوري الفرنسي');
    expect(competition('Ligue 2')).toBeNull();
    expect(competition('AFC Champions League')).toBe('دوري أبطال آسيا');
    expect(competition('AFC Champions League 2')).toBe('دوري أبطال آسيا 2');
  });
});

describe('builtinName: a team whatever its spelling', () => {
  it("football-data.org's short and long names of the same club", () => {
    const pairs: [string, string, string][] = [
      ['Man City', 'Manchester City FC', 'مانشستر سيتي'],
      ['Man United', 'Manchester United FC', 'مانشستر يونايتد'],
      ['Tottenham', 'Tottenham Hotspur FC', 'توتنهام'],
      ['Wolverhampton', 'Wolverhampton Wanderers FC', 'وولفرهامبتون'],
      ['Brighton Hove', 'Brighton & Hove Albion FC', 'برايتون'],
      ['Nottingham', 'Nottingham Forest FC', 'نوتنغهام فورست'],
      ['Barça', 'FC Barcelona', 'برشلونة'],
      ['Atleti', 'Club Atlético de Madrid', 'أتلتيكو مدريد'],
      ['Athletic', 'Athletic Club', 'أتلتيك بلباو'],
      ['Real Betis', 'Real Betis Balompié', 'ريال بيتيس'],
      ['Celta', 'RC Celta de Vigo', 'سيلتا فيغو'],
      ['Espanyol', 'RCD Espanyol de Barcelona', 'إسبانيول'],
      ['Inter', 'FC Internazionale Milano', 'إنتر ميلان'],
      ['Milan', 'AC Milan', 'ميلان'],
      ['Verona', 'Hellas Verona FC', 'هيلاس فيرونا'],
      ['Bayern', 'FC Bayern München', 'بايرن ميونخ'],
      ['Dortmund', 'Borussia Dortmund', 'بوروسيا دورتموند'],
      ['Leverkusen', 'Bayer 04 Leverkusen', 'باير ليفركوزن'],
      ["M'gladbach", 'Borussia Mönchengladbach', 'بوروسيا مونشنغلادباخ'],
      ['Mainz', '1. FSV Mainz 05', 'ماينز'],
      ['HSV', 'Hamburger SV', 'هامبورغ'],
      ['PSG', 'Paris Saint-Germain FC', 'باريس سان جيرمان'],
      ['Olympique Lyon', 'Olympique Lyonnais', 'ليون'],
      ['Marseille', 'Olympique de Marseille', 'مارسيليا'],
      ['Stade Rennais', 'Stade Rennais FC 1901', 'رين'],
      ['RC Lens', 'Racing Club de Lens', 'لانس'],
      ['Sporting CP', 'Sporting Clube de Portugal', 'سبورتينغ لشبونة'],
      ['Benfica', 'Sport Lisboa e Benfica', 'بنفيكا'],
      ['PSV', 'PSV', 'آيندهوفن'],
      ['Ajax', 'AFC Ajax', 'أياكس'],
      ['Bodø/Glimt', 'FK Bodø/Glimt', 'بودو/غليمت'],
      ['Qarabağ', 'Qarabağ Ağdam FK', 'قره باغ'],
      ['Galatasaray', 'Galatasaray SK', 'غلطة سراي'],
      ['Club Brugge', 'Club Brugge KV', 'كلوب بروج'],
      ['Mineiro', 'CA Mineiro', 'أتلتيكو مينيرو'],
    ];
    for (const [short, long, ar] of pairs) expect([short, long].map(team), short).toEqual([ar, ar]);
  });
  it('the Saudi and Arab clubs, with or without the hyphen, the article apart', () => {
    expect(['Al Hilal', 'Al-Hilal', 'AL HILAL SFC', 'Al-Hilal Saudi FC'].map(team)).toEqual(Array(4).fill('الهلال'));
    expect(['Al Nassr', 'Al-Nassr FC', 'Al Nasr'].map(team)).toEqual(Array(3).fill('النصر'));
    expect(['Al Ahli', 'Al-Ahli Saudi FC', 'Al Ahly', 'Al Ahly SC'].map(team)).toEqual(Array(4).fill('الأهلي'));
    expect(['Al Ittihad', 'Al-Ittihad Club', 'Zamalek SC', 'Wydad AC', 'Espérance Sportive de Tunis'].map(team)).toEqual(['الاتحاد', 'الاتحاد', 'الزمالك', 'الوداد', 'الترجي التونسي']);
    expect(team('Al Hilal Omdurman')).toBe('الهلال السوداني');
    expect(team('Shabab Al Ahli')).toBe('شباب الأهلي');
  });
  it('teams that share a word stay apart', () => {
    expect(['Inter', 'Inter Miami CF', 'Internacional'].map(team)).toEqual(['إنتر ميلان', 'إنتر ميامي', 'إنترناسيونال']);
    expect(['Milan', 'Inter Milan'].map(team)).toEqual(['ميلان', 'إنتر ميلان']);
    expect(['Rangers FC', 'Queens Park Rangers'].map(team)).toEqual(['رينجرز', 'كوينز بارك رينجرز']);
    expect(['Sporting CP', 'Sporting Braga', 'Sporting Gijón'].map(team)).toEqual(['سبورتينغ لشبونة', 'براغا', 'سبورتينغ خيخون']);
    expect(['Athletic Club', 'Atlético Madrid', 'Atlético Mineiro', 'Athletico Paranaense'].map(team)).toEqual(['أتلتيك بلباو', 'أتلتيكو مدريد', 'أتلتيكو مينيرو', 'أتلتيكو باراناينسي']);
    expect(['PSG', 'Paris FC'].map(team)).toEqual(['باريس سان جيرمان', 'باريس إف سي']);
    expect(['Congo', 'DR Congo', 'Congo DR'].map(team)).toEqual(['الكونغو', 'الكونغو الديمقراطية', 'الكونغو الديمقراطية']);
    expect(['Guinea', 'Equatorial Guinea', 'Ireland', 'Northern Ireland'].map(team)).toEqual(['غينيا', 'غينيا الاستوائية', 'أيرلندا', 'أيرلندا الشمالية']);
  });
  it('a name it does not hold, an Arabic one, an empty one: null', () => {
    expect(['Sa7 Rovers', 'Real', 'United', 'الهلال', '', '   ', 'FC'].map(team)).toEqual(Array(7).fill(null));
    expect(competition('Sa7 Cup')).toBeNull();
  });
  it('a team is not a competition, nor a competition a team', () => {
    expect(team('Premier League')).toBeNull();
    expect(competition('Arsenal')).toBeNull();
  });
  it('competitions under the names the sources use', () => {
    expect(['Primera Division', 'La Liga', 'LaLiga', 'LALIGA EA SPORTS'].map(competition)).toEqual(Array(4).fill('الدوري الإسباني'));
    expect(['Campeonato Brasileiro Série A', 'Serie A'].map(competition)).toEqual(['الدوري البرازيلي', 'الدوري الإيطالي']);
    expect(['Championship', 'European Championship', 'UEFA Champions League', 'CAF Champions League'].map(competition)).toEqual(['دوري الدرجة الأولى الإنجليزي', 'كأس أمم أوروبا', 'دوري أبطال أوروبا', 'دوري أبطال أفريقيا']);
    expect(['DFB-Pokal', 'DFB Pokal', "King's Cup", 'Süper Lig', 'Super Lig'].map(competition)).toEqual(['كأس ألمانيا', 'كأس ألمانيا', 'كأس الملك', 'الدوري التركي', 'الدوري التركي']);
  });
});

describe("NameMap: the owner's dictionary over the built-in one", () => {
  const row = (source: string, nameAr: string, kind: NameKind = 'team') => ({ kind, source, nameAr });

  it('who gave the name: the built-in dictionary, the owner, nobody', () => {
    const map = new NameMap([row('Sa7 Rovers', 'روفرز صح')]);
    expect(map.resolve('team', 'Arsenal FC')).toEqual({ nameAr: 'أرسنال', origin: 'builtin' });
    expect(map.resolve('team', 'sa7  ROVERS')).toEqual({ nameAr: 'روفرز صح', origin: 'admin' });
    expect(map.resolve('team', 'Zed United')).toBeNull();
    expect([map.has('team', 'Arsenal FC'), map.has('team', 'Sa7 Rovers'), map.has('team', 'Zed United')]).toEqual([true, true, false]);
    expect(map.ar('team', ' Zed United ')).toBe('Zed United');
  });
  it("the owner's entry is for the name as the source writes it: not for a looser spelling of a team that is not built in (t7)", () => {
    const map = new NameMap([row('Sa7 Rovers', 'روفرز صح')]);
    expect(map.resolve('team', 'Sa7 Rovers FC')).toBeNull();
    expect(map.resolve('team', 'Sá7 Rovers')).toBeNull();
  });
  it('the long name: a second chance in the built-in dictionary, after the short one', () => {
    const map = new NameMap([]);
    expect(map.resolve('team', 'Gunners', 'Arsenal FC')).toEqual({ nameAr: 'أرسنال', origin: 'builtin' });
    expect(map.resolve('team', 'Gunners', 'Sa7 Gunners')).toBeNull();
    expect(map.resolve('team', 'Gunners', null)).toBeNull();
    expect(map.resolve('team', 'Gunners', '')).toBeNull();
    // the short name is known: the long one is not asked (a source that pairs them wrongly)
    expect(map.ar('team', 'Chelsea', 'Arsenal FC')).toBe('تشيلسي');
    expect(map.has('team', 'Gunners', 'Arsenal FC')).toBe(true);
    expect(map.ar('team', 'Gunners', 'Arsenal FC')).toBe('أرسنال');
  });
  it("the owner's entry is not looked up by the long name: he names what his page shows him", () => {
    const map = new NameMap([row('Sa7 Gunners FC', 'المدفعجية')]);
    expect(map.resolve('team', 'Gunners', 'Sa7 Gunners FC')).toBeNull();
  });
  it("the owner's name for any spelling of a built-in team holds for all of them, reached by the short name or the long", () => {
    const map = new NameMap([row('Man City', 'السيتي')]);
    expect(['Man City', 'Manchester City', 'MANCHESTER CITY FC'].map((s) => map.resolve('team', s))).toEqual(Array(3).fill({ nameAr: 'السيتي', origin: 'admin' }));
    expect(map.resolve('team', 'Citizens', 'Manchester City FC')).toEqual({ nameAr: 'السيتي', origin: 'admin' });
    expect(map.resolve('team', 'Man United')).toEqual({ nameAr: 'مانشستر يونايتد', origin: 'builtin' });
    // a competition of the same name is another thing
    expect(new NameMap([row('Arsenal', 'x', 'competition')]).resolve('team', 'Arsenal')).toEqual({ nameAr: 'أرسنال', origin: 'builtin' });
  });
  it('two names of the owner for one built-in team: each for its own spelling, the newer for the rest', () => {
    const map = new NameMap([row('Man City', 'السيتي'), row('Manchester City', 'مان سيتي')]);
    expect(['Man City', 'Manchester City', 'Manchester City FC'].map((s) => map.ar('team', s))).toEqual(['السيتي', 'مان سيتي', 'مان سيتي']);
    const other = new NameMap([row('Manchester City', 'مان سيتي'), row('Man City', 'السيتي')]);
    expect(other.ar('team', 'Manchester City FC')).toBe('السيتي');
  });
  it('an entry left empty names nothing, for its own spelling or the others', () => {
    const map = new NameMap([row('Man City', '   ')]);
    expect(['Man City', 'Manchester City FC'].map((s) => map.resolve('team', s))).toEqual(Array(2).fill({ nameAr: 'مانشستر سيتي', origin: 'builtin' }));
  });
  it("the owner's name is trimmed", () => {
    expect(new NameMap([row('Arsenal', '  الغانرز ')]).ar('team', 'Arsenal FC')).toBe('الغانرز');
  });
});
