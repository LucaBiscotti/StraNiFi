// Life: un processor alla volta (PREV / NEXT), con property, scheduling ed editor dedicati.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import type { Plan } from '../../model/compile.ts';
import { mergeFresh, specialEditor, type SpecialEditor } from '../../model/life.ts';
import { findNode, nodeScopes, processorsInOrder, type ProcessorNode, type StructureDraft } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { parseFlow } from '../../nifi/snapshot.ts';
import { shortType } from '../../nifi/types.ts';
import { SyncBar } from '../SyncBar.tsx';
import { LogButton } from '../LogButton.tsx';
import { JoltEditor, JsonPathEditor, RegexEditor, RouteEditor, UpdateEditor, XPathEditor } from './editors.tsx';
import { PropertyForm, type EditNode } from './fields.tsx';
import { AiAssist } from './AiAssist.tsx';
import { ElHelp, textFieldOf, type TextField } from './ElHelp.tsx';
import { MiniMap } from './MiniMap.tsx';
import { SchedulingForm } from './SchedulingForm.tsx';
import { CopyProps } from './CopyProps.tsx';

interface Props {
  draft: StructureDraft;
  plan: Plan;
  update: (fn: (d: StructureDraft) => void) => void;
  catalog: Catalog;
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  focus?: string;
  setFocus: (uid: string) => void;
  onBack: () => void;
  onNext: () => void;
}

type Tab = 'special' | 'props' | 'sched';

const SPECIAL_LABEL: Record<SpecialEditor, string> = {
  route: 'Regole di smistamento',
  update: 'Attributi',
  jsonpath: 'Campi JSON',
  regex: 'Estrazioni',
  jolt: 'Trasformazione Jolt',
  xpath: 'Espressioni XML',
};

interface Remote {
  uid: string;
  loading: boolean;
  state?: string;
  errors: string[];
  failed?: string;
}

export function LifeTab({ draft, plan, update, catalog, api, adapter, info, focus, setFocus, onBack, onNext }: Props) {
  const procs = processorsInOrder(draft);
  const idx = Math.max(0, procs.findIndex((p) => p.uid === focus));
  const node: ProcessorNode | undefined = procs[idx];
  const def = node ? catalog.processor(node.ref) : undefined;
  const special = node ? specialEditor(node.ref.type) : undefined;
  // Il riquadro delle funzioni EL serve dove almeno una property accetta l'Expression Language.
  const usesEL =
    special === 'route' ||
    special === 'update' ||
    !!def?.propertyDescriptors.some((d) => d.expressionLanguageScope && d.expressionLanguageScope !== 'NONE');
  const [tab, setTab] = useState<Tab>(special ? 'special' : 'props');
  // Strumenti sotto il form: uno solo aperto alla volta, così la pagina resta corta.
  const [tool, setTool] = useState<'el' | 'ai' | null>(null);
  const [remote, setRemote] = useState<Remote | null>(null);
  // Ultimo campo di testo usato: lì il riquadro dell'Expression Language inserisce le funzioni.
  const lastField = useRef<TextField | undefined>(undefined);

  // Al cambio di processor: scheda di partenza e, se esiste su NiFi, stato attuale (property, errori di validazione).
  useEffect(() => {
    setTab(node && specialEditor(node.ref.type) ? 'special' : 'props');
    if (!node) return;
    const id = draft.bindings[node.uid];
    if (!id) {
      setRemote(null);
      return;
    }
    const uid = node.uid;
    let alive = true;
    setRemote({ uid, loading: true, errors: [] });
    api
      .get(`/processors/${id}`)
      .then((res: any) => {
        if (!alive) return;
        const p = parseFlow('', '', { processors: [res] }).components[0];
        if (!p || p.kind !== 'processor') throw new Error('risposta inattesa');
        setRemote({ uid, loading: false, state: p.state, errors: p.validationErrors });
        const descs = catalog.processor(node.ref)?.propertyDescriptors ?? [];
        const probe = structuredClone(node);
        if (mergeFresh(probe, p, descs))
          update((d) => {
            const n = findNode(d, uid)?.node;
            if (n?.kind === 'processor') mergeFresh(n, p, descs);
          });
      })
      .catch((e: Error) => alive && setRemote({ uid, loading: false, errors: [], failed: e.message }));
    return () => {
      alive = false;
    };
  }, [node?.uid, node && draft.bindings[node.uid]]);

  if (!node) {
    return (
      <>
        <div class="placeholder">
          <h2>Life</h2>
          <div>Non ci sono processor nella bozza: aggiungili in Structure (o importa un flusso dal canvas).</div>
          <button class="btn primary" onClick={onBack}>
            ← Structure
          </button>
        </div>
      </>
    );
  }

  const edit: EditNode = (fn) =>
    update((d) => {
      const n = findNode(d, node.uid)?.node;
      if (n?.kind === 'processor') fn(n);
    });
  const go = (delta: number) => setFocus(procs[(idx + delta + procs.length) % procs.length].uid);
  const scope = nodeScopes(draft).get(node.uid) ?? '';
  const scopeName = scope ? (findNode(draft, scope)?.node.name ?? '') : draft.target?.name || draft.name;
  const bound = !!draft.bindings[node.uid];
  const changed = (n: ProcessorNode) => (n.touched?.length ?? 0) > 0 || !!n.schedulingTouched;
  const r = remote?.uid === node.uid ? remote : null;
  const nChanged = procs.filter(changed).length;

  return (
    <>
      <div class="life">
        <div class="life-main">
          <div class="life-head">
            <button class="btn" onClick={() => go(-1)} disabled={procs.length < 2} title="Processor precedente">
              ← PREV
            </button>
            <div class="grow life-title">
              <input
                type="text"
                class="name-input"
                value={node.name}
                onInput={(e) => edit((n) => (n.name = (e.target as HTMLInputElement).value))}
              />
              <div class="muted">
                {def?.shortName ?? shortType(node.ref.type)} · {idx + 1} di {procs.length}
                {bound ? ' · esiste su NiFi' : ' · nuovo'}
                {r?.state === 'RUNNING' ? ' · IN ESECUZIONE: fermalo prima di applicare modifiche' : ''}
              </div>
            </div>
            <button class="btn" onClick={() => go(1)} disabled={procs.length < 2} title="Processor successivo">
              NEXT →
            </button>
          </div>
          {def?.description && <div class="desc life-desc">{def.description}</div>}
          <div class="tabs">
            {special && def && (
              <button class={tab === 'special' ? 'on' : ''} onClick={() => setTab('special')}>
                {SPECIAL_LABEL[special]}
              </button>
            )}
            <button class={tab === 'props' ? 'on' : ''} onClick={() => setTab('props')}>
              Tutte le property
            </button>
            <button class={tab === 'sched' ? 'on' : ''} onClick={() => setTab('sched')}>
              Scheduling
            </button>
          </div>
          <div
            class="life-content"
            key={node.uid}
            onFocusCapture={(e) => {
              const f = textFieldOf(e);
              if (f) lastField.current = f;
            }}
          >
            {r && r.errors.length > 0 && (
              <div class="validation">
                <b>NiFi segnala (stato attuale, prima delle tue modifiche):</b>
                <ul>
                  {r.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            {r?.failed && <div class="error">Non riesco a leggere il processor da NiFi: {r.failed}</div>}
            {tab === 'special' && special && def ? (
              special === 'route' ? (
                <RouteEditor node={node} def={def} edit={edit} />
              ) : special === 'update' ? (
                <UpdateEditor node={node} def={def} edit={edit} />
              ) : special === 'jsonpath' ? (
                <JsonPathEditor node={node} def={def} edit={edit} />
              ) : special === 'regex' ? (
                <RegexEditor node={node} def={def} edit={edit} />
              ) : special === 'jolt' ? (
                <JoltEditor node={node} def={def} edit={edit} api={api} version={info.version} />
              ) : (
                <XPathEditor node={node} def={def} edit={edit} />
              )
            ) : tab === 'sched' ? (
              <SchedulingForm node={node} def={def} edit={edit} />
            ) : (
              <PropertyForm node={node} def={def} edit={edit} dynamicElsewhere={special && def && special !== 'jolt' ? SPECIAL_LABEL[special] : undefined} />
            )}
            {tab !== 'sched' && (
              <div class="life-tools">
                <div class="life-tools-bar">
                  <span class="muted">Strumenti</span>
                  {usesEL && (
                    <button class={tool === 'el' ? 'btn small on' : 'btn small'} onClick={() => setTool(tool === 'el' ? null : 'el')}>
                      Expression Language
                    </button>
                  )}
                  <button class={tool === 'ai' ? 'btn small on' : 'btn small'} onClick={() => setTool(tool === 'ai' ? null : 'ai')}>
                    Aiuto dell'AI
                  </button>
                </div>
                {tool === 'el' && usesEL && <ElHelp embedded field={() => lastField.current} api={api} version={info.version} />}
                {tool === 'ai' && (
                  <AiAssist embedded draft={draft} node={node} catalog={catalog} update={update} special={def ? special : undefined} onApplied={() => special && def && setTab('special')} />
                )}
              </div>
            )}
          </div>
        </div>
        <div class="life-side">
          <h3>{scope ? `Nel gruppo "${scopeName}"` : `Flusso "${scopeName}"`}</h3>
          <MiniMap plan={plan} scope={scope} current={node.uid} onPick={setFocus} />
          <h3>Processor</h3>
          <ul class="proc-list">
            {procs.map((p, i) => (
              <li key={p.uid} class={p.uid === node.uid ? 'on' : ''} onClick={() => setFocus(p.uid)}>
                <span class="n">{i + 1}</span>
                <span class="grow">
                  {p.name}
                  {p.name !== (catalog.processor(p.ref)?.shortName ?? shortType(p.ref.type)) && (
                    <span class="muted"> {catalog.processor(p.ref)?.shortName ?? shortType(p.ref.type)}</span>
                  )}
                </span>
                {changed(p) && <span class="chg" title="Modificato, da applicare" />}
              </li>
            ))}
          </ul>
          <CopyProps draft={draft} catalog={catalog} node={node} update={update} />
        </div>
      </div>
      <div class="footer">
        <button class="btn" onClick={onBack}>
          ← Structure
        </button>
        <LogButton warnings={plan.warnings} />
        <span class="muted">{nChanged ? `${nChanged} processor modificati` : ''}</span>
        <SyncBar draft={draft} plan={plan} update={update} api={api} adapter={adapter} info={info} disabled={!procs.length} />
        <button class="btn" onClick={onNext}>
          Boring stuff →
        </button>
      </div>
    </>
  );
}
