import { useEffect, useMemo, useState } from 'preact/hooks';
import type { UiAdapter } from '../adapters/adapter.ts';
import { compile } from '../model/compile.ts';
import { defaultDraft, type StructureDraft } from '../model/structure.ts';
import type { NiFiApi } from '../nifi/api.ts';
import { loadCatalog, type Catalog } from '../nifi/catalog.ts';
import { bindDetails, collectRefs, withDetailsFor } from '../nifi/catalog-details.ts';
import type { NiFiInfo } from '../nifi/detect.ts';
import { loadAiTexts, loadDraft, saveDraft } from '../storage.ts';
import { closeTopSubWindow, hasSubWindow, setDialogCloser } from './dialog.ts';
import { Header } from './Header.tsx';
import { HighwayDialog } from './highway/HighwayDialog.tsx';
import { hwRun, setHwRun, useHwRun } from './highway/run-store.ts';
import { LiveLogDialog } from './livelog/LiveLogDialog.tsx';
import { pauseLiveLog, resumeLiveLog, stopLiveLog, useLiveLog } from './livelog/log-store.ts';
import { matchesScope } from '../model/live-log.ts';
import { X_SVG } from './icons.tsx';
import { BoringTab } from './boring/BoringTab.tsx';
import { LifeTab } from './life/LifeTab.tsx';
import { NifaiTab } from './nifai/NifaiTab.tsx';
import { StructureTab } from './structure/StructureTab.tsx';

export type DialogKind = 'x' | 'highway' | 'livelog';

export interface AppProps {
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  /** Il content script ci passa qui la funzione per aprire le finestre dai bottoni della barra. */
  bindOpen: (open: (k: DialogKind) => void) => void;
}

export function App(props: AppProps) {
  const [open, setOpen] = useState<DialogKind | null>(null);
  useEffect(() => props.bindOpen(setOpen), []);
  // I testi per l'AI si caricano una volta, prima che una finestra li chieda (vedi storage.ts).
  useEffect(() => void loadAiTexts(), []);
  useEffect(() => {
    if (!open) return;
    // Esc chiude solo la finestra di StraNiFi: NiFi non deve vederlo (altrimenti esce dal process group).
    // Intercettato in cattura, prima dei gestori di NiFi. Se il focus è dentro la nostra UI ci pensano
    // i suoi gestori (un popup interno si chiude prima della finestra); l'host non lascia uscire l'evento.
    const inside = (e: Event) => e.composedPath().some((n) => (n as HTMLElement).id === 'stranifi-root');
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Una sottofinestra aperta (avvisi, Processor e code, impostazioni…): Esc chiude solo quella.
      if (hasSubWindow() || (e.type === 'keyup' && subClosed)) {
        e.stopImmediatePropagation();
        e.preventDefault();
        if (e.type === 'keydown') subClosed = closeTopSubWindow();
        else subClosed = false;
        return;
      }
      if (inside(e)) return;
      e.stopImmediatePropagation();
      e.preventDefault();
      if (e.type === 'keydown') setOpen(null);
    };
    let subClosed = false;
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
    };
  }, [open]);

  const hw = useHwRun();
  const log = useLiveLog();
  if (!open) {
    const showHw = !!(hw.running || hw.doneUnseen);
    const showLog = log.active;
    if (!showHw && !showLog) return null;
    const logScoped = showLog
      ? log.entries.filter((e) => matchesScope(e, log.scope, log.groupIds, log.selectedIds))
      : [];
    const logErrors = logScoped.filter((e) => e.kind === 'bulletin' && e.level === 'ERROR').length;
    return (
      <div class="bg-stack">
        {showHw && (
          <div class={'hw-bg' + (hw.running ? '' : hw.doneUnseen?.ok ? ' ok' : ' ko')}>
            <span class="grow">{hw.running ? (
              <>
                <b>Autostrade</b> · <span>{hw.running}</span>
              </>
            ) : (
              hw.doneUnseen!.text
            )}</span>
            <button class="btn small" onClick={() => setOpen('highway')}>
              {hw.running ? 'Apri' : 'Vedi i risultati'}
            </button>
            {hw.running ? (
              <button class="btn small" onClick={() => (hwRun().cancel.cancelled = true)}>
                Ferma
              </button>
            ) : (
              <button class="btn small" title="Chiudi" onClick={() => setHwRun({ doneUnseen: undefined })}>
                ✕
              </button>
            )}
          </div>
        )}
        {showLog && (
          <div class={'hw-bg ll-bg' + (logErrors > 0 ? ' ko' : '')}>
            <span class="grow">
              <b>Live Log</b> · <span data-no-tr>{logScoped.length}</span>{' '}
              {log.paused ? 'in pausa' : 'eventi'}
              {logErrors > 0 && (
                <>
                  {' · '}
                  <span class="ll-bg-err" data-no-tr>{logErrors} ERR</span>
                </>
              )}
            </span>
            <button class="btn small" onClick={() => setOpen('livelog')}>
              Apri
            </button>
            <button class="btn small" onClick={() => (log.paused ? resumeLiveLog() : pauseLiveLog())}>
              {log.paused ? 'Riprendi' : 'Pausa'}
            </button>
            <button class="btn small" title="Ferma e chiudi" onClick={() => stopLiveLog()}>
              ✕
            </button>
          </div>
        )}
      </div>
    );
  }
  const close = () => setOpen(null);
  setDialogCloser(close);
  return (
    <div
      class="overlay"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
      onKeyDown={(e) => e.key === 'Escape' && close()}
    >
      <div class="dialog" role="dialog">
        {open === 'x' ? (
          <XDialog {...props} onClose={close} />
        ) : open === 'highway' ? (
          <HighwayDialog {...props} onClose={close} />
        ) : (
          <LiveLogDialog {...props} onMinimize={close} onClose={close} />
        )}
      </div>
    </div>
  );
}

type Step = 'structure' | 'life' | 'boring' | 'nifai';
const STEPS: { id: Step; label: string }[] = [
  { id: 'structure', label: 'Structure' },
  { id: 'life', label: 'Life' },
  { id: 'boring', label: 'Boring stuff' },
  { id: 'nifai', label: 'nifAI' },
];

function XDialog({ api, adapter, info, onClose }: AppProps & { onClose: () => void }) {
  const [step, setStep] = useState<Step>('structure');
  const [draft, setDraft] = useState<StructureDraft | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<string | undefined>();
  const plan = useMemo(() => (draft && catalog ? compile(draft, catalog) : null), [draft, catalog]);

  const [details, setDetails] = useState<{ loading?: number; error?: string; failed?: string[] }>({});

  useEffect(() => {
    loadDraft().then((d) => setDraft(d ?? defaultDraft()));
    loadCatalog(api)
      .then(setCatalog)
      .catch((e) => setError(`Impossibile leggere i tipi di processor da NiFi: ${e.message}`));
    bindDetails({
      api,
      groupId: () => adapter.currentGroupId(),
      setCatalog: (fn) => setCatalog((c) => (c ? fn(c) : c)),
      onState: setDetails,
    });
    return () => bindDetails(undefined);
  }, []);

  // Catalogo di riserva: i tipi usati dalla bozza (anche importata o arrivata da nifAI) devono avere i dettagli.
  useEffect(() => {
    if (draft && catalog?.manifestError) withDetailsFor(catalog, collectRefs(draft));
  }, [draft, catalog]);

  const update = (fn: (d: StructureDraft) => void) =>
    setDraft((prev) => {
      const next = structuredClone(prev!);
      fn(next);
      saveDraft(next);
      return next;
    });
  const replace = (d: StructureDraft) => {
    saveDraft(d);
    setDraft(d);
  };

  return (
    <>
      <Header title="Processor X" svg={X_SVG} info={info} adapter={adapter} onClose={onClose}>
        <div class="steps">
          {STEPS.map((s, i) => (
            <button key={s.id} class={'step' + (step === s.id ? ' on' : '')} onClick={() => setStep(s.id)}>
              <span class="n">{i + 1}</span> {s.label}
            </button>
          ))}
        </div>
      </Header>
      <div class="dlg-body">
        {!adapter.supported && (
          <div class="banner exp">
            Questa versione di NiFi è supportata in via sperimentale: la creazione funziona, l'integrazione con la pagina è
            ridotta (il canvas si aggiorna al prossimo refresh automatico).
          </div>
        )}
        {catalog?.manifestError && (
          <div class="banner exp">
            NiFi non fornisce il catalogo completo dei componenti (runtime-manifest in errore). StraNiFi legge i dettagli di
            un tipo quando lo usi, creandone per un attimo un'istanza in un gruppo temporaneo che poi cancella.
            {details.loading ? ` Lettura dei dettagli di ${details.loading} tipi…` : ''}
            {details.error ? ` Impossibile leggere i dettagli: ${details.error}` : ''}
            {details.failed?.length ? ` Dettagli non disponibili per: ${details.failed.map((t) => t.split('.').pop()).join(', ')}.` : ''}
          </div>
        )}
        {error ? (
          <div class="placeholder">
            <div class="error">{error}</div>
          </div>
        ) : !draft || !catalog || !plan ? (
          <div class="placeholder">Caricamento dei tipi di processor da NiFi…</div>
        ) : step === 'structure' ? (
          <StructureTab
            draft={draft}
            plan={plan}
            update={update}
            replace={replace}
            catalog={catalog}
            api={api}
            adapter={adapter}
            info={info}
            onNext={() => setStep('life')}
            onOpenLife={(uid) => {
              setFocus(uid);
              setStep('life');
            }}
          />
        ) : step === 'life' ? (
          <LifeTab
            draft={draft}
            plan={plan}
            update={update}
            catalog={catalog}
            api={api}
            adapter={adapter}
            info={info}
            focus={focus}
            setFocus={setFocus}
            onBack={() => setStep('structure')}
            onNext={() => setStep('boring')}
          />
        ) : step === 'boring' ? (
          <BoringTab
            draft={draft}
            plan={plan}
            update={update}
            catalog={catalog}
            api={api}
            adapter={adapter}
            info={info}
            onBack={() => setStep('life')}
            onNext={() => setStep('nifai')}
          />
        ) : (
          <NifaiTab
            draft={draft}
            plan={plan}
            update={update}
            replace={replace}
            catalog={catalog}
            api={api}
            adapter={adapter}
            info={info}
            onBack={() => setStep('boring')}
            onStructure={() => setStep('structure')}
          />
        )}
      </div>
    </>
  );
}
