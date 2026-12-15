// Life per un process group: le impostazioni del pannello "Configure" di NiFi (parameter context, concurrency, …).

import { useEffect, useState } from 'preact/hooks';
import { GROUP_SETTING_LABEL, groupSettingText, type GroupSettingKey, type GroupSettings } from '../../model/structure.ts';

/** Quello che il form cambia: un process group della bozza o il gruppo del flusso (`draft.home`). */
export interface GroupConfig {
  settings?: GroupSettings;
  settingsTouched?: GroupSettingKey[];
}
import type { NiFiApi } from '../../nifi/api.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { fetchParameterContexts } from '../../nifi/snapshot.ts';

const val = (e: Event) => (e.target as HTMLInputElement).value;

/** Da quale versione di NiFi esiste ogni impostazione. */
const SINCE: Record<GroupSettingKey, [number, number]> = {
  comments: [1, 0],
  parameterContext: [1, 10],
  flowfileConcurrency: [1, 12],
  flowfileOutboundPolicy: [1, 12],
  logFileSuffix: [1, 15],
  defaultFlowFileExpiration: [1, 16],
  defaultBackPressureObjectThreshold: [1, 16],
  defaultBackPressureDataSizeThreshold: [1, 16],
  executionEngine: [2, 0],
  maxConcurrentTasks: [2, 0],
  statelessFlowTimeout: [2, 0],
};

const CONCURRENCY: [string, string][] = [
  ['UNBOUNDED', 'Senza limiti (predefinito)'],
  ['SINGLE_FLOWFILE_PER_NODE', 'Un flowfile alla volta per nodo'],
  ['SINGLE_BATCH_PER_NODE', 'Un lotto alla volta per nodo'],
];
const OUTBOUND: [string, string][] = [
  ['STREAM_WHEN_AVAILABLE', 'Appena pronti (predefinito)'],
  ['BATCH_OUTPUT', 'Tutti insieme, a lotto finito'],
];
const ENGINE: [string, string][] = [
  ['INHERITED', 'Come il gruppo padre (predefinito)'],
  ['STANDARD', 'Standard'],
  ['STATELESS', 'Stateless'],
];

export function GroupForm({
  node,
  bound,
  info,
  api,
  edit,
}: {
  node: GroupConfig;
  /** Il gruppo esiste già su NiFi. */
  bound: boolean;
  info: NiFiInfo;
  api: NiFiApi;
  edit: (fn: (n: GroupConfig) => void) => void;
}) {
  const s: GroupSettings = node.settings ?? {};
  const touched = new Set(node.settingsTouched ?? []);
  const [contexts, setContexts] = useState<{ id: string; name: string }[] | undefined>();
  const [ctxError, setCtxError] = useState('');
  useEffect(() => {
    fetchParameterContexts(api)
      .then(setContexts)
      .catch((e: Error) => setCtxError(e.message));
  }, []);

  // Un gruppo che esiste mostra quello che NiFi ha mandato; uno nuovo tutto quello che questa versione conosce.
  const has = (k: GroupSettingKey) => {
    if (k in s) return true;
    const [ma, mi] = SINCE[k];
    return !bound && (info.major > ma || (info.major === ma && info.minor >= mi));
  };
  const set = <K extends GroupSettingKey>(k: K, v: GroupSettings[K]) =>
    edit((n) => {
      n.settings ??= {};
      if (v === undefined) delete n.settings[k];
      else n.settings[k] = v;
      n.settingsTouched = [...new Set([...(n.settingsTouched ?? []), k])];
    });
  const mark = (k: GroupSettingKey) => (touched.has(k) ? <span class="chg-tag">da applicare</span> : null);
  const select = (k: GroupSettingKey, label: string, opts: [string, string][], help: string) =>
    has(k) && (
      <label class="field">
        <span>
          {label} {mark(k)}
        </span>
        <select value={(s[k] as string | undefined) ?? opts[0][0]} onChange={(e) => set(k, val(e) as never)}>
          {opts.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <span class="muted small-note">{help}</span>
      </label>
    );
  const text = (k: GroupSettingKey, label: string, placeholder: string, help: string, number = false) =>
    has(k) && (
      <label class="field">
        <span>
          {label} {mark(k)}
        </span>
        <input
          type="text"
          value={s[k] === undefined ? '' : String(s[k])}
          placeholder={placeholder}
          onInput={(e) => {
            const v = val(e).trim();
            set(k, (number ? (v === '' || isNaN(Number(v)) ? undefined : Number(v)) : v || undefined) as never);
          }}
        />
        {help && <span class="muted small-note">{help}</span>}
      </label>
    );

  const ctx = s.parameterContext;
  const ctxMissing = ctx && contexts && !contexts.some((c) => c.id === ctx.id);
  const stateless = s.executionEngine === 'STATELESS';

  return (
    <div class="group-form">
      {has('parameterContext') && (
        <label class="field">
          <span>
            Parameter context {mark('parameterContext')}
          </span>
          <select
            value={ctx ? ctx.id : ''}
            onChange={(e) => {
              const id = val(e);
              const c = contexts?.find((x) => x.id === id) ?? (ctx?.id === id ? ctx : undefined);
              set('parameterContext', c ? { id: c.id, name: c.name } : null);
            }}
          >
            <option value="">Nessuno</option>
            {ctxMissing && <option value={ctx!.id}>{ctx!.name}</option>}
            {(contexts ?? []).map((c) => (
              <option key={c.id} value={c.id} data-no-tr>
                {c.name}
              </option>
            ))}
          </select>
          <span class="muted small-note">
            {ctxError
              ? `Non riesco a leggere i parameter context da NiFi: ${ctxError}`
              : 'I parametri #{…} dei processor del gruppo vengono da qui. Nell\'elenco ci sono solo quelli che puoi vedere.'}
          </span>
        </label>
      )}
      {select(
        'flowfileConcurrency',
        'FlowFile concurrency',
        CONCURRENCY,
        'Quanti flowfile possono entrare nel gruppo insieme: con "uno alla volta" il successivo entra solo quando il precedente è uscito.',
      )}
      {select(
        'flowfileOutboundPolicy',
        'Outbound policy',
        OUTBOUND,
        'Quando i flowfile escono dalle porte di uscita: "a lotto finito" li trattiene finché tutto il lotto è stato lavorato.',
      )}
      {select('executionEngine', 'Motore di esecuzione', ENGINE, 'Stateless esegue il gruppo come un\'unica transazione (NiFi 2).')}
      {(stateless || 'maxConcurrentTasks' in s) && text('maxConcurrentTasks', 'Task concorrenti (stateless)', '1', '', true)}
      {(stateless || 'statelessFlowTimeout' in s) && text('statelessFlowTimeout', 'Timeout (stateless)', '1 min', '')}
      {(has('defaultFlowFileExpiration') || has('defaultBackPressureObjectThreshold')) && <h4>Code nuove del gruppo</h4>}
      {text('defaultFlowFileExpiration', 'Scadenza dei flowfile', '0 sec', 'Valore di partenza delle code create nel gruppo; "0 sec" = non scadono.')}
      {text('defaultBackPressureObjectThreshold', 'Soglia di back pressure (flowfile)', '10000', '', true)}
      {text('defaultBackPressureDataSizeThreshold', 'Soglia di back pressure (dimensione)', '1 GB', '')}
      {text('logFileSuffix', 'Suffisso del file di log', '', 'Se indicato, i log dei componenti del gruppo vanno anche in un file dedicato.')}
      {has('comments') && (
        <label class="field">
          <span>
            Commenti {mark('comments')}
          </span>
          <textarea rows={3} value={s.comments ?? ''} onInput={(e) => set('comments', val(e) || undefined)} />
        </label>
      )}
      {touched.size > 0 && (
        <div class="muted small-note">
          {`Da applicare: ${[...touched].map((k) => `${GROUP_SETTING_LABEL[k]} = ${groupSettingText(k, s[k])}`).join(' · ')}. Le applica "Applica modifiche…".`}
        </div>
      )}
    </div>
  );
}
