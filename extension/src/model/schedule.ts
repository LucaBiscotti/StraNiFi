// Scheduling in formato semplice <-> configurazione NiFi (timer driven o CRON di Quartz).

import type { Scheduling } from './structure.ts';

export type Unit = 'sec' | 'min' | 'hour' | 'day';
export const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export type Day = (typeof DAYS)[number];

export type Schedule =
  | { mode: 'continuous' }
  | { mode: 'every'; amount: number; unit: Unit }
  | { mode: 'at'; times: string[]; days: Day[] } // days vuoto = tutti i giorni
  | { mode: 'cron'; expr: string };

export const DAY_LABEL: Record<Day, string> = {
  MON: 'lun',
  TUE: 'mar',
  WED: 'mer',
  THU: 'gio',
  FRI: 'ven',
  SAT: 'sab',
  SUN: 'dom',
};
const UNIT_LABEL: Record<Unit, [string, string]> = {
  sec: ['secondo', 'secondi'],
  min: ['minuto', 'minuti'],
  hour: ['ora', 'ore'],
  day: ['giorno', 'giorni'],
};
const NIFI_UNIT: Record<Unit, string> = { sec: 'sec', min: 'min', hour: 'hour', day: 'day' };

const pad = (n: number) => String(n).padStart(2, '0');

export function normalizeTime(t: string): string | undefined {
  const m = t.trim().match(/^(\d{1,2})(?:[:.](\d{2}))?$/);
  if (!m) return undefined;
  const h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (h > 23 || min > 59) return undefined;
  return `${pad(h)}:${pad(min)}`;
}

function daysExpr(days: Day[]): string {
  if (!days.length || days.length === 7) return '*';
  const idx = days.map((d) => DAYS.indexOf(d)).sort((a, b) => a - b);
  const contiguous = idx.every((v, i) => i === 0 || v === idx[i - 1] + 1);
  return contiguous && idx.length > 2 ? `${DAYS[idx[0]]}-${DAYS[idx[idx.length - 1]]}` : idx.map((i) => DAYS[i]).join(',');
}

/** Da formato semplice a NiFi. Ritorna un errore se non si può esprimere. */
export function toNiFi(s: Schedule): { strategy: 'TIMER_DRIVEN' | 'CRON_DRIVEN'; period: string } | { error: string } {
  switch (s.mode) {
    case 'continuous':
      return { strategy: 'TIMER_DRIVEN', period: '0 sec' };
    case 'every':
      if (!(s.amount > 0)) return { error: 'Indica ogni quanto (un numero maggiore di zero).' };
      return { strategy: 'TIMER_DRIVEN', period: `${s.amount} ${NIFI_UNIT[s.unit]}` };
    case 'cron':
      return s.expr.trim().split(/\s+/).length >= 6
        ? { strategy: 'CRON_DRIVEN', period: s.expr.trim() }
        : { error: 'Un CRON di NiFi ha 6 o 7 campi: secondi minuti ore giorno mese giorno-settimana.' };
    case 'at': {
      const times = s.times.map(normalizeTime);
      if (!times.length || times.some((t) => !t)) return { error: 'Orari non validi: usa il formato 8:30.' };
      const hm = (times as string[]).map((t) => t.split(':').map(Number));
      const minutes = [...new Set(hm.map(([, m]) => m))];
      const hours = [...new Set(hm.map(([h]) => h))];
      let minField: string, hourField: string;
      if (minutes.length === 1) {
        minField = String(minutes[0]);
        hourField = hours.sort((a, b) => a - b).join(',');
      } else if (hours.length === 1) {
        minField = minutes.sort((a, b) => a - b).join(',');
        hourField = String(hours[0]);
      } else return { error: 'Con un solo CRON gli orari devono avere gli stessi minuti (es. 8:30 e 17:30) o la stessa ora.' };
      const dow = daysExpr(s.days);
      return { strategy: 'CRON_DRIVEN', period: `0 ${minField} ${hourField} ${dow === '*' ? '*' : '?'} * ${dow === '*' ? '?' : dow}` };
    }
  }
}

const DUR = /^(\d+(?:\.\d+)?)\s*(ns|nanos?|nanoseconds?|ms|millis?|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)$/i;

/** Da NiFi al formato semplice (quello che non si riconosce resta CRON o "every" grezzo). */
export function fromNiFi(sched: Pick<Scheduling, 'strategy' | 'period'>): Schedule {
  if (sched.strategy === 'CRON_DRIVEN') {
    const m = sched.period.trim().match(/^0 (\d{1,2}(?:,\d{1,2})*) (\d{1,2}(?:,\d{1,2})*) [*?] \* ([*?]|[A-Z]{3}(?:-[A-Z]{3})?(?:,[A-Z]{3})*)$/);
    if (m) {
      const mins = m[1].split(',').map(Number);
      const hours = m[2].split(',').map(Number);
      const times = mins.length === 1 ? hours.map((h) => `${pad(h)}:${pad(mins[0])}`) : mins.map((mm) => `${pad(hours[0])}:${pad(mm)}`);
      let days: Day[] = [];
      if (m[3] !== '*' && m[3] !== '?') {
        for (const part of m[3].split(',')) {
          const [a, b] = part.split('-') as Day[];
          if (!b) days.push(a);
          else for (let i = DAYS.indexOf(a); i <= DAYS.indexOf(b); i++) days.push(DAYS[i]);
        }
      }
      if (days.length === 7) days = [];
      return { mode: 'at', times, days };
    }
    return { mode: 'cron', expr: sched.period };
  }
  const d = sched.period.trim().match(DUR);
  if (!d) return { mode: 'continuous' };
  const n = parseFloat(d[1]);
  if (n === 0) return { mode: 'continuous' };
  const u = d[2].toLowerCase();
  const unit: Unit | undefined = /^(s|sec|secs|second|seconds)$/.test(u)
    ? 'sec'
    : /^(m|min|mins|minute|minutes)$/.test(u)
      ? 'min'
      : /^(h|hr|hrs|hour|hours)$/.test(u)
        ? 'hour'
        : /^(d|day|days)$/.test(u)
          ? 'day'
          : undefined;
  if (unit && Number.isInteger(n)) return { mode: 'every', amount: n, unit };
  return { mode: 'cron', expr: sched.period }; // millisecondi & co.: lo mostriamo così com'è
}

// ---------------------------------------------------------------- testo libero

// Parole intere: \b non funziona con le lettere accentate, quindi i confini li scrivo a mano.
const word = (alts: string) => new RegExp(`(?:^|[^a-zà-ù])(?:${alts})(?![a-zà-ù])`);
const DAY_WORDS: [RegExp, Day][] = [
  [word('lunedì|lunedi|lun|monday|mon'), 'MON'],
  [word('martedì|martedi|mar|tuesday|tue'), 'TUE'],
  [word('mercoledì|mercoledi|mer|wednesday|wed'), 'WED'],
  [word('giovedì|giovedi|gio|thursday|thu'), 'THU'],
  [word('venerdì|venerdi|ven|friday|fri'), 'FRI'],
  [word('sabato|sab|saturday|sat'), 'SAT'],
  [word('domenica|dom|sunday|sun'), 'SUN'],
];

const UNIT_WORDS: [RegExp, Unit][] = [
  [/^(s|sec|secs|secondo|secondi|second|seconds)$/, 'sec'],
  [/^(m|min|mins|minuto|minuti|minute|minutes)$/, 'min'],
  [/^(h|ora|ore|hour|hours|hr|hrs)$/, 'hour'],
  [/^(g|d|giorno|giorni|day|days)$/, 'day'],
];

/** Interpreta frasi tipo "ogni 5 minuti", "alle 8:30 nei giorni feriali", "lun e mer alle 9". */
export function parseText(text: string): Schedule | undefined {
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return undefined;
  if (/^(continuo|sempre|di continuo|appena possibile|subito|continuous|always|0|0 sec)$/.test(t)) return { mode: 'continuous' };
  if (t.split(' ').length >= 6 && /^[\d*?/,\-a-z#lw ]+$/i.test(t) && /[*?]/.test(t)) return { mode: 'cron', expr: text.trim().toUpperCase() };

  const every = t.match(/^(?:ogni|every)\s*(\d+)?\s*([a-zà-ù]+)$/);
  if (every) {
    const unit = UNIT_WORDS.find(([re]) => re.test(every[2]))?.[1];
    if (unit) return { mode: 'every', amount: every[1] ? +every[1] : 1, unit };
  }
  const bare = t.match(/^(\d+)\s*([a-zà-ù]+)$/);
  if (bare) {
    const unit = UNIT_WORDS.find(([re]) => re.test(bare[2]))?.[1];
    if (unit) return { mode: 'every', amount: +bare[1], unit };
  }

  const times = [...t.matchAll(/(?:alle|all'|a|at|e|and|,)\s*(\d{1,2}(?:[:.]\d{2})?)\b/g)].map((m) => normalizeTime(m[1]));
  if (times.length && times.every(Boolean)) {
    let days: Day[] = [];
    if (/feriali|lavorativi|weekdays?|lun\s*-\s*ven|dal lunedì al venerdì|dal lunedi al venerdi/.test(t)) days = ['MON', 'TUE', 'WED', 'THU', 'FRI'];
    else if (/weekend|fine settimana/.test(t)) days = ['SAT', 'SUN'];
    else for (const [re, d] of DAY_WORDS) if (re.test(t.replace(/\balle\b.*$/, ''))) days.push(d);
    return { mode: 'at', times: times as string[], days };
  }
  return undefined;
}

export function describe(s: Schedule): string {
  switch (s.mode) {
    case 'continuous':
      return 'di continuo, appena arrivano dati';
    case 'every': {
      const [one, many] = UNIT_LABEL[s.unit];
      return s.amount === 1 ? `ogni ${one}` : `ogni ${s.amount} ${many}`;
    }
    case 'at': {
      const days =
        !s.days.length
          ? 'tutti i giorni'
          : s.days.join(',') === 'MON,TUE,WED,THU,FRI'
            ? 'nei giorni feriali'
            : s.days.map((d) => DAY_LABEL[d]).join(', ');
      return `${days} alle ${s.times.join(' e ')}`;
    }
    case 'cron':
      return `CRON ${s.expr}`;
  }
}
