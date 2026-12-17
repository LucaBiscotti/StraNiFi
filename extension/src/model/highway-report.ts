// Resoconto di un test di Autostrade in Markdown: da scaricare, copiare o salvare nel browser.
// Contiene esito, controlli, cronometro, processor eseguiti, uscite e messaggi; mai il contenuto dei flowfile.

import { durationText, evaluate, sizeText, type HwTest, type RunResult } from './highway.ts';
import { slowest } from './highway-stats.ts';

export interface ReportInfo {
  /** Processor o tratto provato. */
  title: string;
  /** Ora di fine del test (ms). */
  at: number;
  /** Tratto di più processor (FLOW) o processor singolo. */
  flow?: boolean;
  /** Indirizzo del NiFi. */
  origin?: string;
}

const STOP: Record<RunResult['stop'], string> = {
  done: 'tutti i flowfile sono usciti dal tratto',
  idle: 'il tratto si è fermato con flowfile ancora dentro',
  max: 'raggiunto il massimo di flowfile in uscita',
  timeout: 'tempo scaduto',
  cancelled: 'interrotto',
};

/** Testo sicuro in una cella di tabella Markdown: niente a capo, | protetto. */
export function mdCell(s: string | number): string {
  return String(s).replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim() || ' ';
}

const table = (head: string[], rows: (string | number)[][]) =>
  [`| ${head.map(mdCell).join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`)].join('\n');

const pad = (n: number) => String(n).padStart(2, '0');

/** Data e ora locali: 2026-12-16 14:05:09. */
export function stampText(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Nome del file: stranifi-test-<titolo>-<data>.md, solo caratteri sicuri. */
export function reportFileName(title: string, at: number): string {
  const slug =
    title
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'test';
  return `stranifi-test-${slug}-${stampText(at).replace(/[: ]/g, (c) => (c === ' ' ? '_' : '-'))}.md`;
}

/** Il resoconto completo del test. */
export function reportMarkdown(result: RunResult, test: HwTest, info: ReportInfo): string {
  const out: string[] = [];
  const outcomes = result.error ? [] : evaluate(test.expect, result, test);
  const bad = outcomes.filter((o) => o.ok === false).length;
  const good = outcomes.filter((o) => o.ok === true).length;
  const total = result.exits.reduce((n, e) => n + e.count, 0);
  const mode = result.timing ? `TEMPO${result.timing.original ? ' sui processor originali' : ''}` : info.flow ? 'tratto (FLOW)' : 'processor singolo';

  out.push(`# Test di Autostrade: ${info.title}`, '');
  out.push(`- **Data:** ${stampText(info.at)}`);
  if (info.origin) out.push(`- **NiFi:** ${info.origin}`);
  out.push(`- **Tipo:** ${mode}`);
  out.push(
    `- **Esito:** ${result.error ? 'il test non è andato a buon fine' : bad ? `${bad} controlli non rispettati` : good ? 'tutti i controlli rispettati' : 'test eseguito'}`,
  );
  out.push(`- **Durata:** ${durationText(result.durationMs)} · ${STOP[result.stop]}`);
  out.push(`- **Flowfile in uscita:** ${total}`);
  if (result.error) out.push('', '## Errore', '', '```', result.error, '```');

  if (outcomes.length) {
    out.push('', '## Controlli', '');
    for (const o of outcomes) out.push(`- ${o.ok === true ? '✅' : o.ok === false ? '❌' : '➖'} ${o.label}${o.detail ? ` — ${o.detail}` : ''}`);
  }

  const t = result.timing;
  if (t) {
    out.push('', '## Cronometro', '');
    out.push(`- **Tempo totale:** ${t.totalMs !== undefined ? durationText(t.totalMs) : 'nessun flowfile arrivato al traguardo'}`);
    if (t.firstMs !== undefined) out.push(`- **Primo arrivo:** ${durationText(t.firstMs)}`);
    out.push(`- **Misura:** ${t.how === 'nifi' ? 'dai tempi di coda di NiFi' : `controllo periodico (± ${durationText(t.precisionMs ?? 0)})`}`);
    out.push(`- **Completo:** ${t.complete ? 'sì, tutti arrivati' : 'no'}`);
    for (const a of t.arrived) out.push(`- Arrivati a ${a.label}: ${a.count}`);
    for (const e of t.elsewhere) out.push(`- Usciti altrove (${e.label}${e.terminated ? ', terminata' : ''}): ${e.count}`);
    if (t.stuck) out.push(`- Rimasti dentro il percorso: ${t.stuck}`);
  }

  const stats = result.procStats ?? [];
  if (stats.length) {
    const slow = slowest(stats);
    out.push('', '## Processor eseguiti', '');
    out.push(
      table(
        ['Processor', 'Lavoro', 'A task', 'Attivo', 'Task', 'Entrati', 'Usciti', 'Dati ↓', 'Dati ↑', 'Dove li ha mandati', 'Errori'],
        stats.map((s) => {
          const name = s.name + (slow?.id === s.id ? ' (più lento)' : '');
          const routes = (s.routes ?? []).map((r) => `${r.name}: ${r.count}${r.bad ? ' ⚠' : ''}`).join(', ') || '—';
          const errs = s.errors || s.warnings ? `${s.errors} errori, ${s.warnings} avvisi` : '0';
          if (s.tasks === 0 && s.in === 0 && s.out === 0) return [name, 'non eseguito', '', '', '', '', '', '', '', routes, errs];
          return [
            name,
            durationText(s.workMs),
            s.tasks ? durationText(s.workMs / s.tasks) : '—',
            s.firstMs !== undefined ? `${durationText(s.firstMs)} → ${durationText(s.lastMs ?? s.firstMs)}` : '—',
            s.tasks + (s.maxThreads > 1 ? ` (${s.maxThreads} thread)` : ''),
            s.in,
            s.out,
            sizeText(s.bytesIn),
            sizeText(s.bytesOut),
            routes,
            errs,
          ];
        }),
      ),
    );
    const msgs = stats.filter((s) => s.messages?.length);
    if (msgs.length) {
      out.push('');
      for (const s of msgs) for (const m of s.messages) out.push(`- **${s.name}:** ${String(m ?? '').replace(/\r?\n/g, ' ')}`);
    }
  }

  if (result.exits.length) {
    out.push('', '## Uscite', '');
    out.push(
      table(
        ['Uscita', 'Verso', 'Flowfile', 'Dati catturati'],
        result.exits.map((e) => [
          e.label,
          e.terminated ? '(terminata)' : (e.to ?? []).join(', ') || '—',
          e.count,
          e.flowfiles?.length ? sizeText(e.flowfiles.reduce((n, f) => n + (f.size || 0), 0)) : '—',
        ]),
      ),
    );
  }

  const msgs = result.bulletins.filter((b) => b.level === 'ERROR' || b.level === 'WARNING');
  if (msgs.length) {
    out.push('', '## Messaggi dei processor', '');
    for (const b of msgs) out.push(`- **${b.level}** ${b.source}: ${String(b.message ?? '').replace(/\r?\n/g, ' ')}`);
  }

  if (result.stuck.length) {
    out.push('', '## Flowfile rimasti dentro il tratto', '');
    for (const s of result.stuck) out.push(`- ${s.label}: ${s.count}`);
  }

  if (result.notes.length) {
    out.push('', '## Note', '');
    for (const n of result.notes) out.push(`- ${n}`);
  }

  out.push('', '---', '', '_Generato da StraNiFi._', '');
  return out.join('\n');
}
