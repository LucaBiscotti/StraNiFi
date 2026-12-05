// Scheduling in linguaggio semplice: testo libero o modalità guidate, convertiti in timer o CRON di NiFi.

import { useEffect, useState } from 'preact/hooks';
import { DAY_LABEL, DAYS, describe, fromNiFi, normalizeTime, parseText, toNiFi, type Day, type Schedule, type Unit } from '../../model/schedule.ts';
import type { ProcessorNode, Scheduling } from '../../model/structure.ts';
import type { ProcDef } from '../../nifi/catalog.ts';
import type { EditNode } from './fields.tsx';

const val = (e: Event) => (e.target as HTMLInputElement).value;

export function currentScheduling(node: ProcessorNode, def: ProcDef | undefined): Scheduling {
  if (node.scheduling) return node.scheduling;
  const strategy = def?.defaultSchedulingStrategy ?? 'TIMER_DRIVEN';
  return { strategy, period: def?.defaultSchedulingPeriodBySchedulingStrategy?.[strategy] ?? '0 sec', concurrentTasks: 1 };
}

const MODES: { mode: Schedule['mode']; label: string }[] = [
  { mode: 'continuous', label: 'Continuo' },
  { mode: 'every', label: 'Ogni…' },
  { mode: 'at', label: 'A orari fissi' },
  { mode: 'cron', label: 'CRON' },
];

function fresh(mode: Schedule['mode'], prev: Schedule): Schedule {
  switch (mode) {
    case 'continuous':
      return { mode };
    case 'every':
      return { mode, amount: 5, unit: 'min' };
    case 'at':
      return { mode, times: ['08:00'], days: [] };
    case 'cron': {
      // Parto dall'equivalente CRON di quello che c'era, se esiste.
      const r = toNiFi(prev);
      return { mode, expr: 'error' in r || r.strategy !== 'CRON_DRIVEN' ? '0 0 * * * ?' : r.period };
    }
  }
}

export function SchedulingForm({ node, def, edit }: { node: ProcessorNode; def: ProcDef | undefined; edit: EditNode }) {
  const cur = currentScheduling(node, def);
  const known = cur.strategy === 'TIMER_DRIVEN' || cur.strategy === 'CRON_DRIVEN';
  const [sched, setSched] = useState<Schedule>(() => fromNiFi(cur));
  const [text, setText] = useState('');
  const [textError, setTextError] = useState('');
  const [timesText, setTimesText] = useState('');

  // Cambiando processor riparto dal suo scheduling.
  useEffect(() => {
    const s = fromNiFi(currentScheduling(node, def));
    setSched(s);
    setText('');
    setTextError('');
    setTimesText(s.mode === 'at' ? s.times.join(', ') : '');
  }, [node.uid]);

  const result = toNiFi(sched);
  const apply = (s: Schedule) => {
    setSched(s);
    if (s.mode === 'at') setTimesText(s.times.join(', '));
    const r = toNiFi(s);
    if ('error' in r) return;
    edit((n) => {
      const c = currentScheduling(n, def);
      n.scheduling = { strategy: r.strategy, period: r.period, concurrentTasks: c.concurrentTasks };
      n.schedulingTouched = true;
    });
  };
  const fromText = () => {
    if (!text.trim()) return;
    const s = parseText(text);
    if (!s) {
      setTextError('Non ho capito. Prova con "ogni 10 minuti", "alle 8:30 nei giorni feriali", "lun e ven alle 18".');
      return;
    }
    setTextError('');
    apply(s);
  };

  const source = def?.inputRequirement === 'INPUT_FORBIDDEN';
  return (
    <>
      <h3>Quando gira</h3>
      {!known && (
        <div class="muted" style={{ marginBottom: '8px' }}>
          Strategia attuale: <code>{cur.strategy}</code> ({cur.period}). Scegline una qui sotto per cambiarla.
        </div>
      )}
      <div class="row" style={{ marginBottom: '6px' }}>
        <input
          class="grow"
          type="text"
          value={text}
          placeholder='Scrivi: "ogni 5 minuti", "alle 8:30 nei giorni feriali", "lunedì e mercoledì alle 9"…'
          onInput={(e) => setText(val(e))}
          onKeyDown={(e) => e.key === 'Enter' && fromText()}
        />
        <button class="btn small" onClick={fromText}>
          Usa
        </button>
      </div>
      {textError && <div class="error">{textError}</div>}

      <div class="seg" style={{ margin: '10px 0' }}>
        {MODES.map((m) => (
          <button key={m.mode} class={sched.mode === m.mode ? 'on' : ''} onClick={() => sched.mode !== m.mode && apply(fresh(m.mode, sched))}>
            {m.label}
          </button>
        ))}
      </div>

      {sched.mode === 'continuous' && (
        <div class="muted">
          Gira appena può.{' '}
          {source ? 'Attenzione: è un processor sorgente, in continuo genera dati senza sosta.' : 'Va bene per i processor che lavorano su quello che arriva.'}
        </div>
      )}
      {sched.mode === 'every' && (
        <div class="row">
          <span>Ogni</span>
          <input
            type="number"
            min={1}
            style={{ width: '80px' }}
            value={sched.amount}
            onInput={(e) => apply({ ...sched, amount: Math.max(1, Math.floor(+val(e) || 1)) })}
          />
          <select style={{ width: '140px' }} value={sched.unit} onChange={(e) => apply({ ...sched, unit: val(e) as Unit })}>
            <option value="sec">secondi</option>
            <option value="min">minuti</option>
            <option value="hour">ore</option>
            <option value="day">giorni</option>
          </select>
        </div>
      )}
      {sched.mode === 'at' && (
        <>
          <label class="field">
            <span>Orari (separati da virgola)</span>
            <input
              type="text"
              value={timesText}
              placeholder="08:30, 17:30"
              onInput={(e) => {
                setTimesText(val(e));
                const times = val(e)
                  .split(/[,;\s]+/)
                  .filter(Boolean)
                  .map(normalizeTime);
                if (times.length && times.every(Boolean)) apply({ ...sched, times: times as string[] });
              }}
            />
          </label>
          <div class="days">
            {DAYS.map((d) => (
              <label key={d} class={sched.days.includes(d) ? 'on' : ''}>
                <input
                  type="checkbox"
                  checked={sched.days.includes(d)}
                  onChange={() => {
                    const days = sched.days.includes(d) ? sched.days.filter((x) => x !== d) : [...sched.days, d];
                    apply({ ...sched, days: DAYS.filter((x) => days.includes(x)) as Day[] });
                  }}
                />
                {DAY_LABEL[d]}
              </label>
            ))}
            <button class="btn small" onClick={() => apply({ ...sched, days: ['MON', 'TUE', 'WED', 'THU', 'FRI'] })}>
              feriali
            </button>
            <button class="btn small" onClick={() => apply({ ...sched, days: [] })}>
              tutti
            </button>
          </div>
        </>
      )}
      {sched.mode === 'cron' && (
        <label class="field">
          <span>Espressione CRON di Quartz (secondi minuti ore giorno mese giorno-settimana [anno])</span>
          <input type="text" class="mono" value={sched.expr} onInput={(e) => apply({ mode: 'cron', expr: val(e) })} />
        </label>
      )}

      <div class={'sched-result' + ('error' in result ? ' bad' : '')}>
        {'error' in result ? (
          result.error
        ) : (
          <>
            <b>{describe(sched)}</b>
            <div class="muted">
              In NiFi: {result.strategy === 'CRON_DRIVEN' ? 'CRON driven' : 'Timer driven'}, <code>{result.period}</code>
              {node.schedulingTouched ? ' · da applicare' : ''}
            </div>
          </>
        )}
      </div>

      <h3>Quanti in parallelo</h3>
      <div class="row">
        <input
          type="number"
          min={1}
          style={{ width: '80px' }}
          value={cur.concurrentTasks}
          onInput={(e) =>
            edit((n) => {
              const c = currentScheduling(n, def);
              n.scheduling = { ...c, concurrentTasks: Math.max(1, Math.floor(+val(e) || 1)) };
              n.schedulingTouched = true;
            })
          }
        />
        <span class="muted">task contemporanei (Concurrent Tasks). 1 va bene quasi sempre.</span>
      </div>
    </>
  );
}
