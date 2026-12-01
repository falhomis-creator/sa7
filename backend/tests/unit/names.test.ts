// Names where Jellyfin's are not fit to show: broken encodings put back, audio titles from the
// file name. The samples are from the real library (deploy/verify/jf-names.mjs on the server, T058).

import { describe, expect, it } from 'vitest';
import { titleRow } from '../../src/jellyfin/mapping.js';
import { audioTitle, credit, genreName, genreNames, isLostText, repairText, saysSomething, titleFromFile } from '../../src/jellyfin/names.js';

const chars = (hex: string): string => String.fromCodePoint(...hex.trim().split(/\s+/).map((h) => parseInt(h, 16)));
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
/** The three ways Arabic gets broken, made here the way it happens. */
const kindA = (s: string): string => new TextDecoder('windows-1256').decode(bytes(s)); // UTF-8 read as Windows-1256
const kindU = (s: string): string => new TextDecoder('latin1').decode(bytes(s)); // UTF-8 read as Latin-1
const cp1256 = (s: string): Uint8Array => {
  const d = new TextDecoder('windows-1256');
  const back = new Map<string, number>();
  for (let b = 0; b < 256; b++) back.set(d.decode(Uint8Array.of(b)), b);
  return Uint8Array.from([...s].map((c) => back.get(c) as number));
};
const kindL = (s: string): string => new TextDecoder('latin1').decode(cp1256(s)); // Windows-1256 read as Latin-1

describe('repairText: Arabic read with the wrong code page', () => {
  it('the exact characters Jellyfin gave on the server', () => {
    expect(repairText(chars('0637 00AC 0637 00AF 0638 0679 0637 00AF'))).toBe('جديد'); // kind A, a file name
    expect(repairText(chars('00D8 00AF 00D9 0085 00D8 00A7 00D8 00A1 0020 00D8 00A7 00D9 0084 00D9 008A 00D9 0085 00D8 00A7 00D9 0086 00D9 008A'))).toBe('دماء اليماني'); // kind U, a tag
    expect(repairText(chars('00C7 00E1 00DF 00E6 00E3 00C7 00E4 00ED 0020 0037 0037 0037'))).toBe('الكوماني 777'); // kind L, a tag
  });

  it('kind A: UTF-8 read as Windows-1256, with Latin letters, digits and signs kept', () => {
    for (const s of ['جديد شيلة يماني ماسك زناده _أداء المتألق عبد الخالق النبهان HD2017', 'حضور الزعيم  ميدان السبعين اثناء الاحتفال 26-3-2017', 'في سبيل الله قادة وفرسان ( زامل مهرجان السبعين )', 'شيلة']) {
      expect(repairText(kindA(s)), s).toBe(s);
    }
  });
  it('kind A cut in the middle of a letter (a long file name): everything but that letter', () => {
    const cut = kindA('حب ارضك وانتبه تنسى صلاتك _ ابوحنظله _ كلمات ا').slice(0, -1);
    expect(repairText(`${cut}.mp4`)).toBe('حب ارضك وانتبه تنسى صلاتك _ ابوحنظله _ كلمات .mp4');
    expect(repairText(cut)).toBe('حب ارضك وانتبه تنسى صلاتك _ ابوحنظله _ كلمات ');
  });
  it('kind U: UTF-8 read as Latin-1', () => {
    for (const s of ['قال أمتهامي', ' عيسى الليث ', 'زامل الى الجبهات 2017']) expect(repairText(kindU(s)), s).toBe(s);
  });
  it('kind L: Windows-1256 read as Latin-1, tatweel and digits included', () => {
    for (const s of ['تسجيلات الكوماني مجلس الفن والشعراء', 'ســعـ ـ ـ ـ ـ ـ ـدان', 'طه سعدان737374281', 'ناصر السيحاني -الحلا والملح شيله  مسرع']) {
      expect(repairText(kindL(s)), s).toBe(s);
    }
  });

  it('leaves everything else exactly as it is', () => {
    const fine = [
      'شيلة طرب طرب ظريف', 'ظلال الطرب في ظفار', 'فقط. وفقط! (ضغط) طـ ظـ', 'طظطظ', 'زامــل - ثابت ومتحدي #أيمن_قاطه', '٣٦٥ يوم سعادة',
      'Café Müller', 'Señor Niño à la crème brûlée', "ÉTÉ À L'ÉCOLE", 'ÉTÉ ÉTÉ À CÔTÉ', 'Ölümsüz Aşk Öyküsü', 'Über den Dächern', 'Amr Diab - Ray\'a - عمرو دياب - رايقة', 'AUD-20170408-WA0004', '',
      '11.عندما يزأر الليث 🎧 شاهد أكثر من زامل 🎧', 'Dawene.Ep01.720p.WEB-DL.akwam.net', '31.12.DVBRip.Az3RenA.CoM',
    ];
    for (const s of fine) expect(repairText(s), s).toBe(s);
  });
  it('does not put back half of a text: a broken part beside good Arabic stays as it came', () => {
    const mixed = `036 - ياعاذل القلب ${kindA('شيلة رائعة')}`;
    expect(repairText(mixed)).toBe(mixed);
  });
  it('repairing twice changes nothing more', () => {
    const once = repairText(kindA('زامل السبعين ميعادنا اداء عيسى الليث'));
    expect(repairText(once)).toBe(once);
  });
});

describe('audio titles: the file name when it says something, otherwise the tag', () => {
  const NAS = '\\\\192.168.50.233\\sa7-05\\SA7\\قسم الشيلات\\شيلات\\';
  it("a shop's stamp in the tag loses to the file name (hundreds of files carried the same one)", () => {
    expect(audioTitle('ثري دي ماكس شارع مازدا ( 775594833)', `${NAS}أبو حنظله جديد 2017شيلة الشاعر أبو علي اسماعيل الجهمي.mp3`)).toBe('أبو حنظله جديد 2017شيلة الشاعر أبو علي اسماعيل الجهمي');
    expect(audioTitle(kindL('الكوماني 777500466للتسجيلات الصوتية'), `${NAS}النقيب تعزية الشيخ 4 ابومهران.mp3`)).toBe('النقيب تعزية الشيخ 4 ابومهران');
  });
  it('a tag lost for good loses to the file name', () => {
    expect(audioTitle('??? ????? ??? ??? ???? ???? ?', `${NAS}قال الفتى قال اخو هادي حكيم المباني _ من هو صلاحي يبان.mp3`)).toBe('قال الفتى قال اخو هادي حكيم المباني من هو صلاحي يبان');
  });
  it('a file name that says nothing gives way to the tag, its encoding put back', () => {
    expect(audioTitle('قمة التسليم', `${NAS}AUD-20210710-WA0049.mp3`)).toBe('قمة التسليم');
    expect(audioTitle(kindL('ناصر السيحاني -الحلا والملح'), `${NAS}22222.mp3`)).toBe('ناصر السيحاني -الحلا والملح');
    expect(audioTitle(kindU('قال أمتهامي'), `${NAS}Untitled - 1_5.mp3`)).toBe('قال أمتهامي');
    expect(audioTitle('الفاتحة', `${NAS}001.mp3`)).toBe('الفاتحة');
  });
  it('a file name broken on the NAS itself is put back', () => {
    expect(audioTitle(null, `${NAS}${kindA('زامل السبعين ميعادنا اداء عيسى الليث')}.mp3`)).toBe('زامل السبعين ميعادنا اداء عيسى الليث');
  });
  it('underscores read as spaces; the folder and the extension are not part of the title', () => {
    expect(titleFromFile(`${NAS}زامل_في_سبيل_الله_اداء_ماجد_التيباس(128k).mp3`)).toBe('زامل في سبيل الله اداء ماجد التيباس(128k)');
    expect(titleFromFile('/a/b/عيسى_الليث_2021.m4a')).toBe('عيسى الليث 2021');
    expect(titleFromFile('شيله حاشد وبكيل + برع حاشدي (2).mp3')).toBe('شيله حاشد وبكيل + برع حاشدي (2)');
    expect(titleFromFile(null)).toBe('');
  });
  it('neither says anything: the file name, so that the title is at least the file', () => {
    expect(audioTitle(null, `${NAS}356d13592869732.mp3`)).toBe('356d13592869732');
    expect(audioTitle('????', `${NAS}22222.mp3`)).toBe('22222');
    expect(audioTitle('ثري دي ماكس شارع مازدا ( 775594833)', `${NAS}356d13592869732.mp3`)).toBe('ثري دي ماكس شارع مازدا ( 775594833)');
  });
  it('what counts as saying something', () => {
    for (const s of ['تعبك راحه - اصيل بو بكر', '10youtube.com شيلة-الا-ياهاجسي-2015', 'shylt dndn alraad']) expect(saysSomething(s), s).toBe(true);
    for (const s of ['22222', 'AUD-20170408-WA0004', 'VID-20150227-WA0124', 'Untitled - 1 5', '356d13592869732', '00000000000000000000', '--', 'ت', 'Track 03', 'PTT-20200101-WA0001']) {
      expect(saysSomething(s), s).toBe(false);
    }
  });
  it('isLostText: question marks where letters were', () => {
    expect(isLostText('??? ????? - ?????')).toBe(true);
    expect(isLostText('من هو؟ ومن انت?')).toBe(false);
  });
});

describe('credit: the artist or album shown beside a title', () => {
  it('keeps a real one, its encoding put back', () => {
    expect(credit('مرتضى اللاحجي')).toBe('مرتضى اللاحجي');
    expect(credit(kindU(' عيسى الليث '))).toBe('عيسى الليث');
    expect(credit(kindL('مطهر الكوماني'))).toBe('مطهر الكوماني');
  });
  it('drops stamps: phone numbers, accounts, sites, placeholders, a bare year, lost text', () => {
    for (const s of ['ثري دي ماكس شارع مازدا ( 775594833)', kindL('ابوهشام ت 777500466'), 'twiter@v11v_', 'inst: sli.11', 'New Artist', 'New Title', '2020', 'Zwaml100.com', '??? ???? ???????', '', null]) {
      expect(credit(s), String(s)).toBeNull();
    }
  });
  it('drops a value that only repeats the tag title (one stamp written in every field)', () => {
    expect(credit('تسجيلات الكوماني ذمار', 'تسجيلات الكوماني ذمار')).toBeNull();
    expect(credit(kindL('تسجيلات الكوماني ذمار'), kindL('تسجيلات الكوماني ذمار'))).toBeNull();
    expect(credit('عيسى الليث', 'زامل')).toBe('عيسى الليث');
  });
});

describe('titleRow with these rules', () => {
  const song = (more: object) => titleRow({ Id: 'a'.repeat(32), Type: 'Audio', DateCreated: '2026-12-01T00:00:00Z', ...more }, 0);
  it('an audio title, its artist and album, and what search finds', () => {
    const r = song({
      Name: 'ثري دي ماكس شارع مازدا ( 775594833)', SortName: 'ثري دي ماكس', Album: 'ثري دي ماكس شارع مازدا ( 775594833)', AlbumArtist: 'ثري دي ماكس شارع مازدا ( 775594833)',
      Path: '\\\\192.168.50.233\\sa7-05\\SA7\\قسم الشيلات\\غريب ال مخلص - تجرحني وأحبك (حصرياً) _ 2020(240P).mp3',
    });
    expect(r).toMatchObject({ kind: 'audio', name: 'غريب ال مخلص - تجرحني وأحبك (حصرياً) 2020(240P)', artist: null, album: null });
    expect(r?.sort_name).not.toContain('ماكس');
    expect(r?.search_text).toContain('غريب');
    expect(r?.search_text).not.toContain('775594833');
  });
  it('a good tag on a file named by a phone stays, with its artist', () => {
    const r = song({ Name: 'قمة التسليم', SortName: 'قمه التسليم', Album: 'قمة التسليم', Artists: ['مرتضى اللاحجي'], AlbumArtist: 'Zwaml100', Path: 'x\\AUD-20210710-WA0049.mp3' });
    expect(r).toMatchObject({ name: 'قمة التسليم', sort_name: 'قمه التسليم', album: null });
    expect(r?.artist).toBe('Zwaml100'); // an account-like name with no sign of a stamp is kept: not everything can be guessed
  });
  it('a film or clip named from a broken file name is put back; other names are untouched', () => {
    const clip = titleRow({ Id: 'b'.repeat(32), Type: 'Video', Name: kindA('حضور الزعيم ميدان السبعين'), SortName: 'x', DateCreated: '2026-12-01T00:00:00Z' }, 0);
    expect(clip?.name).toBe('حضور الزعيم ميدان السبعين');
    const film = titleRow({ Id: 'c'.repeat(32), Type: 'Movie', Name: 'سهرة كوميدية', SortName: 'سهره', DateCreated: '2026-12-01T00:00:00Z' }, 0);
    expect(film).toMatchObject({ name: 'سهرة كوميدية', sort_name: 'سهره' });
  });
});

describe('genres (T058b): stamps out, encodings put back, none for audio', () => {
  it('the two stamps found on the server are dropped, with or without a phone number', () => {
    for (const s of ['ثري دي ماكس 775594833 شارع مازدا', 'انترنت امل الشعوب', kindA('انترنت امل الشعوب'), kindU('ثري دي ماكس 775594833 شارع مازدا')]) {
      expect(genreName(s), s).toBeNull();
    }
  });
  it("a shop's name is known by its words, whatever the spelling of the letters", () => {
    for (const s of ['تسجيلات الكوماني', 'أستوديو النجم', 'ستديو الامل', 'مؤسسة الفن', 'محلات السعيد', 'شبكة صح نت', 'إنترنت الريان', 'Al Amal Studio', 'Records']) {
      expect(genreName(s), s).toBeNull();
    }
  });
  it('accounts, sites, a bare year and lost text are dropped as for credits', () => {
    for (const s of ['@shilat', 'www.zwamel.net', 'zwamel.com', '2017', '????? ????', '', '   ', null, undefined]) expect(genreName(s), String(s)).toBeNull();
  });
  it('real genres stay: English from metadata, Arabic, and Arabic in a broken encoding put back', () => {
    expect(genreName(' Science  Fiction ')).toBe('Science Fiction');
    expect(genreName('دراما')).toBe('دراما');
    expect(genreName(kindA('كوميديا'))).toBe('كوميديا');
    expect(genreName(kindL('تاريخي'))).toBe('تاريخي');
    expect(genreName('Internetional')).toBe('Internetional'); // a shop word only counts as a whole word
    expect(genreName('نتفليكس')).toBe('نتفليكس');
    expect(genreName('حكاية بنت')).toBe('حكاية بنت'); // nor at the end of a longer word
    expect(genreName('Superstudio')).toBe('Superstudio');
  });
  it('each kept genre once, case aside (the database compares them without case), in Jellyfin order', () => {
    expect(genreNames(['Comedy', 'comedy ', 'Drama', 'ثري دي ماكس 775594833 شارع مازدا', kindA('دراما'), 'دراما'], false)).toEqual(['Comedy', 'Drama', 'دراما']);
    expect(genreNames(undefined, false)).toEqual([]);
  });
  it('audio keeps no genre at all (owner, 2026-12-01): its tags are the shops\'', () => {
    expect(genreNames(['Comedy', 'شيلات', 'زوامل'], true)).toEqual([]);
  });
  it('titleRow: audio has no genres, a film keeps its clean ones', () => {
    const base = { Id: 'd'.repeat(32), DateCreated: '2026-12-01T00:00:00Z', Genres: ['انترنت امل الشعوب', 'Drama', 'شيلات'] };
    expect(titleRow({ ...base, Type: 'Audio', Name: 'زامل', Path: 'x\\زامل الجبهات.mp3' }, 0)?.genres).toEqual([]);
    expect(titleRow({ ...base, Type: 'Movie', Name: 'فيلم' }, 0)?.genres).toEqual(['Drama', 'شيلات']);
    expect(titleRow({ ...base, Type: 'Series', Name: 'مسلسل' }, 0)?.genres).toEqual(['Drama', 'شيلات']);
  });
});
