// Boring stuff: controller service, parametri, schema Avro, code.

import { useEffect, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { serviceSlots, slotTarget } from '../../model/boring.ts';
import type { Plan } from '../../model/compile.ts';
import type { StructureDraft } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { allSnapshots, fetchBoring, fetchSnapshot, type BoringSnapshot, type SnapConnection } from '../../nifi/snapshot.ts';
import { SyncBar } from '../SyncBar.tsx';
import { LogButton } from '../LogButton.tsx';
import { BottleneckPanel } from './BottleneckPanel.tsx';
import { AvroPanel } from './AvroPanel.tsx';
import { ComparePanel } from './ComparePanel.tsx';
import { ControllerPanel } from './ControllerPanel.tsx';
import { FlowFilePanel } from './FlowFilePanel.tsx';
import { LintPanel } from './LintPanel.tsx';
import { ReplacePanel } from './ReplacePanel.tsx';
import { ParamsPanel } from './ParamsPanel.tsx';
import { QueuesPanel } from './QueuesPanel.tsx';
import { ServicesPanel } from './ServicesPanel.tsx';

interface Props {
  draft: StructureDraft;
  plan: Plan;
  update: (fn: (d: StructureDraft) => void) => void;
  catalog: Catalog;
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  onBack: () => void;
  onNext?: () => void;
}

type Tab = 'services' | 'params' | 'avro' | 'queues' | 'controller' | 'bottleneck' | 'flowfile' | 'lint' | 'replace' | 'compare';

interface Remote {
  /** Gruppo letto: quello del flusso, o quello aperto se la bozza non è ancora su NiFi. */
  groupId?: string;
  loading: boolean;
  error?: string;
  boring: BoringSnapshot;
  conns: Map<string, SnapConnection>;
}

export function BoringTab({ draft, plan, update, catalog, api, adapter, info, onBack, onNext }: Props) {
  const [tab, setTab] = useState<Tab>('services');
  const [selected, setSelected] = useState<string | undefined>();
  const [remote, setRemote] = useState<Remote>({ loading: true, boring: { services: [] }, conns: new Map() });

  const load = async () => {
    setRemote((r) => ({ ...r, loading: true, error: undefined }));
    try {
      const groupId = draft.target?.groupId ?? (await adapter.currentGroupId());
      const boring = await fetchBoring(api, groupId);
      const conns = new Map<string, SnapConnection>();
      if (draft.target) for (const s of allSnapshots(await fetchSnapshot(api, groupId))) for (const c of s.connections) conns.set(c.id, c);
      setRemote({ loading: false, boring, conns, groupId });
    } catch (e) {
      setRemote((r) => ({ ...r, loading: false, error: (e as Error).message }));
    }
  };
  useEffect(() => {
    load();
  }, [draft.target?.groupId]);

  // Il contesto del gruppo conta solo se il flusso vive in quel gruppo (non se ne verrà creato uno nuovo).
  const lives = !!draft.target || !draft.wrapInGroup;
  const groupContext = lives ? remote.boring.parameterContext : undefined;
  const home = lives ? remote.groupId : undefined;
  const groupNames = remote.boring.groupNames ?? {};
  const missing = serviceSlots(draft, catalog).filter((s) => s.desc.required && slotTarget(s.value, draft, remote.boring.services).kind === 'none').length;
  const changedSvc = draft.services.filter((s) => (s.touched?.length ?? 0) > 0 || !draft.bindings[`svc:${s.uid}`]).length;
  const changedParams = draft.parameters.params.filter((p) => p.touched).length + draft.parameters.removed.length;
  const changedVars = (draft.variables?.vars.filter((v) => v.touched).length ?? 0) + (draft.variables?.removed.length ?? 0);
  const customQueues = Object.keys(draft.queues.defaults).length + Object.keys(draft.queues.overrides).length;

  return (
    <>
      <div class="boring">
        <div class="tabs">
          <button class={tab === 'services' ? 'on' : ''} onClick={() => setTab('services')}>
            Controller service {missing ? <span class="count bad">{missing}</span> : draft.services.length ? <span class="count">{draft.services.length}</span> : null}
          </button>
          <button class={tab === 'params' ? 'on' : ''} onClick={() => setTab('params')}>
            Parametri {draft.parameters.params.length ? <span class="count">{draft.parameters.params.length}</span> : null}
          </button>
          <button class={tab === 'avro' ? 'on' : ''} onClick={() => setTab('avro')}>
            Schema Avro
          </button>
          <button class={tab === 'queues' ? 'on' : ''} onClick={() => setTab('queues')}>
            Code {customQueues ? <span class="count">{customQueues}</span> : null}
          </button>
          <button class={tab === 'bottleneck' ? 'on' : ''} onClick={() => setTab('bottleneck')} title="Quali processor o code rallentano il flusso">
            Colli di bottiglia
          </button>
          <button class={tab === 'controller' ? 'on' : ''} onClick={() => setTab('controller')} title="Servizi a livello di controller (reporting task, registry)">
            Livello controller
          </button>
          <span class="tab-sep" />
          <button class={tab === 'flowfile' ? 'on' : ''} onClick={() => setTab('flowfile')} title="Cerca un flowfile nella provenance e segui il suo percorso">
            Cerca flowfile
          </button>
          <button class={tab === 'lint' ? 'on' : ''} onClick={() => setTab('lint')} title="Segreti in chiaro, nomi di default, componenti inutili o scollegati">
            Controllo
          </button>
          <button class={tab === 'replace' ? 'on' : ''} onClick={() => setTab('replace')} title="Cerca e sostituisci nelle property di tutto il process group">
            Cerca e sostituisci
          </button>
          <button class={tab === 'compare' ? 'on' : ''} onClick={() => setTab('compare')} title="Differenze tra due process group o due parameter context">
            Confronta
          </button>
          <div class="grow" />
          <button class="btn small reload" disabled={remote.loading} onClick={load} title="Rilegge servizi, parametri e code da NiFi">
            {remote.loading ? 'Lettura da NiFi…' : '↻ NiFi'}
          </button>
        </div>
        <div class="boring-content">
          {remote.error && <div class="error">Non riesco a leggere da NiFi: {remote.error}</div>}
          {tab === 'services' ? (
            <ServicesPanel
              api={api}
              draft={draft}
              update={update}
              catalog={catalog}
              existing={remote.boring.services}
              home={home}
              groupNames={groupNames}
              selected={selected}
              setSelected={setSelected}
            />
          ) : tab === 'params' ? (
            <ParamsPanel
              draft={draft}
              update={update}
              catalog={catalog}
              groupContext={groupContext}
              variables={info.major < 2 ? (remote.boring.variables ?? []) : undefined}
              home={home}
              groupNames={groupNames}
            />
          ) : tab === 'controller' ? (
            <ControllerPanel api={api} catalog={catalog} />
          ) : tab === 'bottleneck' ? (
            <BottleneckPanel api={api} adapter={adapter} groupId={remote.groupId} />
          ) : tab === 'flowfile' ? (
            <FlowFilePanel api={api} adapter={adapter} info={info} />
          ) : tab === 'lint' ? (
            <LintPanel api={api} adapter={adapter} groupId={remote.groupId} />
          ) : tab === 'replace' ? (
            <ReplacePanel api={api} adapter={adapter} groupId={remote.groupId} />
          ) : tab === 'compare' ? (
            <ComparePanel api={api} adapter={adapter} />
          ) : tab === 'avro' ? (
            <AvroPanel draft={draft} update={update} catalog={catalog} />
          ) : (
            <QueuesPanel draft={draft} update={update} plan={plan} current={remote.conns} />
          )}
        </div>
      </div>
      <div class="footer">
        <button class="btn" onClick={onBack}>
          ← Life
        </button>
        <LogButton warnings={[...(missing > 0 ? [`${missing} property obbligatorie senza controller service.`] : []), ...plan.warnings]} />
        <span class="muted">
          {[changedSvc && `${changedSvc} servizi`, changedParams && `${changedParams} parametri`, changedVars && `${changedVars} variabili`].filter(Boolean).join(' · ')}
          {changedSvc || changedParams || changedVars ? ' da applicare' : ''}
        </span>
        <SyncBar
          draft={draft}
          plan={plan}
          update={update}
          api={api}
          adapter={adapter}
          info={info}
          disabled={!plan.components.length}
          onDone={load}
        />
        {onNext && (
          <button class="btn" onClick={onNext}>
            nifAI →
          </button>
        )}
      </div>
    </>
  );
}
