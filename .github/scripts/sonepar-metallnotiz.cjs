#!/usr/bin/env node
/* Sonepar "Tagesaktuelle Notierung" -> metallnotiz.json

   Opens the public Sonepar Metallnotiz page in a normal browser, the way a visitor does, and writes the
   copper and aluminium quote of the day (EUR/100 kg) together with its date into a small JSON file.
   The cable app (kabeleinkauf-moi.html) reads that file in the background.

   Usage:  node sonepar-metallnotiz.cjs <path/metallnotiz.json> [--decide] [--force]
     --decide  only report whether a visit to the page is due (no browser is started)
     --force   visit the page now and accept an unusually large change

   The file is only rewritten when there is something worth publishing: a new or corrected quote, a
   confirmation after RECHECK_HOURS, or - while there is no quote for today - a sign of life every
   HEARTBEAT_HOURS, and one morning look from 06:00 German time each day. Any doubt about what the page shows ends with exit code 1 and leaves the file as it is. */
'use strict';
const fs = require('fs'), path = require('path');

const PAGE_URL = 'https://www.sonepar.de/c/services-loesungen/beschaffung-lager/metallnotiz';
const OUT = process.argv.slice(2).find(a => !a.startsWith('--')) || 'metallnotiz.json';
const FLAG = f => process.argv.includes('--' + f);
const RECHECK_HOURS = +process.env.RECHECK_HOURS || 6;       // today's quote is in: confirm it again this often
const HEARTBEAT_HOURS = +process.env.HEARTBEAT_HOURS || 3;   // no quote for today (yet): publish "checked" this often
const MAX_JUMP = +process.env.MAX_JUMP || 0.25;              // a larger move against the last quote counts as a reading error
const LOOKBACK_DAYS = 10;

const berlin = (d, opt) => new Intl.DateTimeFormat('sv-SE', Object.assign({timeZone: 'Europe/Berlin'}, opt)).format(d);
const berlinDay = d => berlin(d);                                                    // YYYY-MM-DD
const berlinHour = d => +berlin(d, {hour: '2-digit', hour12: false}).slice(0, 2);
const deDate = iso => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const isoDate = de => { const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(de || ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekend = iso => [0, 6].includes(new Date(iso + 'T12:00:00Z').getUTCDay());
const NUM = '(\\d{1,3}(?:\\.\\d{3})+(?:,\\d{1,2})?|\\d+(?:,\\d{1,2})?|-)';
const toNum = txt => Math.round(parseFloat(txt.replace(/\./g, '').replace(',', '.')) * 100) / 100;
const shown = n => new Intl.NumberFormat('de-DE').format(n);                         // the page's own number format
const hoursSince = iso => (Date.now() - Date.parse(iso)) / 36e5;
const out = (k, v) => { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
const note = msg => console.log(process.env.GITHUB_ACTIONS ? `::notice title=Sonepar-Metallnotiz::${msg}` : msg);
class Doubt extends Error {}

function readPrev(){
  try {
    const j = JSON.parse(fs.readFileSync(OUT, 'utf8'));
    return /^\d{4}-\d{2}-\d{2}$/.test(j.date) && isFinite(j.cu) && isFinite(j.al) && !isNaN(Date.parse(j.checkedAt)) ? j : null;
  } catch (e) { return null; }
}
function write(data){ fs.mkdirSync(path.dirname(path.resolve(OUT)), {recursive: true}); fs.writeFileSync(OUT, JSON.stringify(data, null, 2) + '\n'); }

/* Runs inside the page. The day block is the smallest element that holds the day title and both metals but not
   the monthly average. Found by its visible text, so it does not depend on the page's style class names. */
function dayBlock(mark){
  const els = [...document.querySelectorAll('div,section,article,main')].filter(e => { const t = e.innerText || '';
    return /tagesaktuelle\s+Notierung/i.test(t) && /Kupfer/i.test(t) && /Aluminium/i.test(t) && !/Monats-?\s*Durchschnitt/i.test(t); });
  const sec = els.find(e => !els.some(o => o !== e && e.contains(o)));
  if (!sec) return null;
  const input = sec.querySelector('input');
  if (mark && input) input.setAttribute('data-kag-day', '1');
  return {text: sec.innerText.replace(/ /g, ' '), input: input ? input.value : ''};
}
function parseBlock(b){
  if (!b) throw new Doubt('Block "Tagesaktuelle Notierung" nicht gefunden - Seitenaufbau geaendert?');
  const seg = b.text.replace(/\([^)]*\)/g, ' ');                                     // "(zzgl. 1 % BK)"
  const val = label => (new RegExp(label + '[\\s:*]{0,20}' + NUM + '(?![\\d.,])', 'i').exec(seg) || [])[1];   // only the value right after its own label
  const cuText = val('Kupfer'), alText = val('Aluminium');
  if (cuText === undefined || alText === undefined) throw new Doubt('Kupfer/Aluminium im Tagesblock nicht lesbar: ' + JSON.stringify(b.text));
  return {cuText, alText, input: isoDate(b.input)};
}

async function visit(prev, today){
  let chromium; try { ({chromium} = require('playwright-core')); } catch (e) { ({chromium} = require('playwright')); }
  let browser;
  try { browser = await chromium.launch(process.env.PW_CHANNEL ? {channel: process.env.PW_CHANNEL} : {}); }
  catch (e) {
    if (!process.env.PW_CHANNEL) throw e;
    console.log(`Browser "${process.env.PW_CHANNEL}" nicht startbar, nehme den mitgelieferten: ${e.message.split('\n')[0]}`);
    browser = await chromium.launch();
  }
  try {
    const ctx = await browser.newContext({locale: 'de-DE', timezoneId: 'Europe/Berlin', viewport: {width: 1300, height: 1000}});
    const page = await ctx.newPage();
    const got = {};                                                                  // the data the page itself received, by requested day (YYYYMMDD)
    page.on('response', async r => { const m = /\/metalnote\/day\?date=(\d{8})/.exec(r.url()); if (!m) return;
      try { got[m[1]] = await r.json(); } catch (e) { got[m[1]] = {}; } });

    const read = async day => {
      const key = day.replace(/-/g, '');
      for (let t0 = Date.now(); !got[key] && Date.now() - t0 < 30000;) await page.waitForTimeout(250);
      const recs = got[key] && Array.isArray(got[key].data) ? got[key].data : null;
      const rec = k => recs ? recs.find(x => x && x.nes === k) : null, cuR = rec('CU'), alR = rec('AL');
      let b = null, stable = 0, last = null;                                         // the display follows the data a moment later
      for (let t0 = Date.now(); Date.now() - t0 < 15000;){
        await page.waitForTimeout(300);
        b = parseBlock(await page.evaluate(dayBlock));
        const sig = b.cuText + '|' + b.alText; stable = sig === last ? stable + 1 : 0; last = sig;
        if (cuR && alR ? b.cuText === shown(cuR.nku) && b.alText === shown(alR.nku) : stable >= (recs ? 3 : 8)) break;
      }
      if (b.cuText === '-' && b.alText === '-'){
        if (cuR || alR) throw new Doubt(`Seite zeigt fuer ${day} keine Werte, hat aber Daten erhalten`);
        return null;                                                                 // no quote for that day
      }
      if (b.cuText === '-' || b.alText === '-') throw new Doubt(`nur ein Metall hat einen Wert (${b.cuText} / ${b.alText})`);
      const q = {date: '', cu: toNum(b.cuText), al: toNum(b.alText), cuText: b.cuText, alText: b.alText, basis: ''};
      if (cuR && alR){                                                               // displayed figures must be the ones the page received, and carry one date
        if (shown(cuR.nku) !== q.cuText || shown(alR.nku) !== q.alText) throw new Doubt(`Anzeige (${q.cuText} / ${q.alText}) passt nicht zu den geladenen Daten (${cuR.nku} / ${alR.nku})`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(cuR.ndt || '') || cuR.ndt !== alR.ndt) throw new Doubt(`Notierungsdatum unklar (${cuR.ndt} / ${alR.ndt})`);
        q.date = cuR.ndt; q.basis = 'Anzeige und geladene Daten';
      } else {
        if (b.input !== day) throw new Doubt(`Datumsfeld zeigt "${b.input}", erwartet ${day}`);
        q.date = day; q.basis = 'Anzeige';
      }
      if (q.date > today) throw new Doubt('Notierungsdatum liegt in der Zukunft: ' + q.date);
      return q;
    };

    const resp = await page.goto(PAGE_URL, {waitUntil: 'domcontentloaded', timeout: 60000});
    if (!resp || !resp.ok()) throw new Doubt(`Seite antwortet mit HTTP ${resp ? resp.status() : '?'}`);
    try { await page.waitForFunction(dayBlock, null, {timeout: 60000}); }
    catch (e) { throw new Doubt(`Metallnotiz wird nicht angezeigt (Seitentitel: "${await page.title().catch(() => '?')}")`); }

    let q = process.env.TEST_IGNORE_TODAY ? null : await read(today);               // TEST_IGNORE_TODAY: exercise the look-back in tests
    for (let n = 1, day = addDays(today, -1); !q && n <= LOOKBACK_DAYS; n++, day = addDays(day, -1)){
      if (prev && prev.date >= day) break;                                           // nothing newer than what is already published
      if (weekend(day)) continue;
      await page.evaluate(dayBlock, true);                                           // no quote for today (yet): ask the page for the previous working day
      const field = page.locator('input[data-kag-day]');
      if (!await field.count()) throw new Doubt('Datumsfeld nicht gefunden');
      await field.fill(deDate(day)); await field.press('Enter');
      q = await read(day);
    }
    return q;
  } finally { await browser.close(); }
}

(async () => {
  const prev = readPrev(), now = new Date(), today = berlinDay(now);
  // today's quote is in: confirm every RECHECK_HOURS. Not in: look at every run during the night (it appears shortly after midnight), later every HEARTBEAT_HOURS.
  const wait = !prev ? 0 : prev.date === today ? RECHECK_HOURS : berlinHour(now) < 7 ? 0.2 : HEARTBEAT_HOURS;
  // morning look: one fresh visit from 06:00 German time each day, even when the night already brought today's quote
  const chk = prev && new Date(prev.checkedAt), hour = berlinHour(now);
  const morning = !!prev && hour >= 6 && hour < 10 && !(berlinDay(chk) === today && berlinHour(chk) >= 6);
  const due = FLAG('force') || !prev || morning || hoursSince(prev.checkedAt) >= wait;
  console.log(due ? 'Besuch der Sonepar-Seite ist faellig.' : `Notierung ${prev.date} wurde vor ${hoursSince(prev.checkedAt).toFixed(1)} h geprueft - kein Besuch noetig.`);
  out('due', due ? '1' : '0');
  if (FLAG('decide') || !due) return;

  const q = await visit(prev, today), stamp = now.toISOString().replace(/\.\d+Z$/, 'Z');
  if (!q){
    if (!prev) throw new Doubt(`keine Notierung in den letzten ${LOOKBACK_DAYS} Tagen gefunden`);
    note(`Keine neue Notierung fuer ${today}; es gilt weiter ${prev.date}: Cu ${prev.cuText} / Al ${prev.alText}`);
    if (morning || hoursSince(prev.checkedAt) >= HEARTBEAT_HOURS){ write(Object.assign({}, prev, {checkedAt: stamp})); out('commit', `Geprueft ${stamp}: weiter ${prev.date}`); }
    return;
  }
  for (const [k, lo, hi] of [['cu', 300, 6000], ['al', 80, 1500]]){
    if (!(q[k] >= lo && q[k] <= hi)) throw new Doubt(`${k} = ${q[k]} liegt ausserhalb ${lo}-${hi}`);
    if (prev && !FLAG('force') && Math.abs(q[k] / prev[k] - 1) > MAX_JUMP) throw new Doubt(`${k} springt von ${prev[k]} auf ${q[k]} - bitte pruefen (--force uebernimmt)`);
  }
  if (prev && q.date < prev.date) throw new Doubt(`gelesene Notierung (${q.date}) ist aelter als die veroeffentlichte (${prev.date})`);
  const same = !!prev && prev.date === q.date && prev.cu === q.cu && prev.al === q.al;
  note(`${same ? 'Bestaetigt' : prev && prev.date === q.date ? 'Korrigiert' : 'Neu'}: Sonepar ${q.date} Cu ${q.cuText} / Al ${q.alText} (${q.basis})`);
  if (same && q.date !== today && !morning && hoursSince(prev.checkedAt) < HEARTBEAT_HOURS) return;      // still the old quote: no need to publish every look
  write({source: PAGE_URL, quote: 'Tagesaktuelle Notierung (SME/SAN), EUR/100 kg', date: q.date, cu: q.cu, al: q.al, cuText: q.cuText, alText: q.alText,
    basis: q.basis, firstSeenAt: same && prev.firstSeenAt || stamp, checkedAt: stamp});
  if (!same){
    const csv = path.join(path.dirname(path.resolve(OUT)), 'verlauf.csv');
    if (!fs.existsSync(csv)) fs.writeFileSync(csv, 'datum;kupfer;aluminium;erfasst_utc\n');
    fs.appendFileSync(csv, `${q.date};${q.cuText};${q.alText};${stamp}\n`);
  }
  out('commit', same ? `Geprueft ${stamp}: weiter ${q.date}` : `Sonepar ${q.date}: Cu ${q.cuText} / Al ${q.alText}`);
})().catch(e => {
  const msg = String(e && e.message || e).split('\n')[0];
  console.log(process.env.GITHUB_ACTIONS ? `::error title=Sonepar-Metallnotiz::${msg}` : (e instanceof Doubt ? 'ABBRUCH: ' : 'FEHLER: ') + msg);
  process.exit(1);
});
