// Life: un processor alla volta (PREV / NEXT), con property, scheduling ed editor dedicati;
// oppure un process group, con le sue impostazioni. Con Ctrl+clic (o Maiusc+clic) nell'elenco se ne scelgono più
// d'uno: lo scheduling e, se sono dello stesso tipo, le property cambiano su tutti insieme.

import { useEffect, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import type { Plan } from '../../model/compile.ts';
import { mergeFresh, specialEditor, type SpecialEditor } from '../../model/life.ts';
import {
  findNode,
  HOME,
  nodeScopes,
  processorsInOrder,
  walkDraft,
  type GroupNode,
  type GroupSettingKey,
  type GroupSettings,
  type ProcessorNode,
  type StructureDraft,
} from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { fetchBoring, groupSettingsOf, parseFlow, type BoringSnapshot } from '../../nifi/snapshot.ts';
import { GroupForm, type GroupConfig } from './GroupForm.tsx';
import { FindBar, useFindShortcut, type FindItem } from '../FindBar.tsx';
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
import { CopyFromNifi } from './CopyFromNifi.tsx';
import { ServiceSlotField, type LifeServices } from './ServiceSlotField.tsx';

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
  const groups: GroupNode[] = [];
  walkDraft(draft, (n) => n.kind === 'group' && groups.push(n));
  // Un process group scelto (dalla mappa, dall'elenco, da Structure o con Ctrl+F) si configura qui come un processor.
  // Anche il process group del flusso (quello in cui si sta), in cima all'elenco dei gruppi.
  const atHome = focus === HOME;
  const group = groups.find((g) => g.uid === focus);
  const idx = Math.max(0, procs.findIndex((p) => p.uid === focus));
  const node: ProcessorNode | undefined = group || atHome ? undefined : procs[idx];
  const [finding, setFinding] = useFindShortcut();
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
  // Selezione multipla: gli altri processor scelti oltre a quello aperto (che resta il primo).
  const [multi, setMulti] = useState<string[]>([]);
  useEffect(() => setMulti([]), [focus]);
  const pick = (e: MouseEvent, uid: string, i: number) => {
    if (node && (e.ctrlKey || e.metaKey)) {
      if (uid !== node.uid) setMulti((m) => (m.includes(uid) ? m.filter((x) => x !== uid) : [...m, uid]));
      return;
    }
    if (node && e.shiftKey) {
      const [a, b] = idx < i ? [idx, i] : [i, idx];
      setMulti(procs.slice(a, b + 1).map((p) => p.uid).filter((u) => u !== node.uid));
      return;
    }
    setFocus(uid);
  };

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

  // Controller service visibili dal flusso (del suo gruppo e di quelli superiori): per sceglierli e modificarli da qui.
  const [svcRemote, setSvcRemote] = useState<{ groupId: string; boring: BoringSnapshot } | undefined>();
  useEffect(() => {
    let alive = true;
    (async () => {
      const groupId = draft.target?.groupId ?? (await adapter.currentGroupId());
      const boring = await fetchBoring(api, groupId);
      if (alive) setSvcRemote({ groupId, boring });
    })().catch(() => {});
    return () => {
      alive = false;
    };
  }, [draft.target?.groupId]);
  const svcCtx: LifeServices = {
    api,
    draft,
    update,
    catalog,
    existing: svcRemote?.boring.services ?? [],
    // Il gruppo conta solo se il flusso vive lì (non se ne verrà creato uno nuovo).
    home: draft.target || !draft.wrapInGroup ? svcRemote?.groupId : undefined,
    groupNames: svcRemote?.boring.groupNames ?? {},
  };

  // Gruppo del flusso: quello legato; se si crea, il gruppo aperto (o nessuno: lo crea il flusso, col suo nome).
  const newHome = !draft.target && draft.wrapInGroup;
  const [currentGroup, setCurrentGroup] = useState<string | undefined>();
  useEffect(() => {
    if (atHome && !draft.target && !draft.wrapInGroup) adapter.currentGroupId().then(setCurrentGroup, () => setCurrentGroup(undefined));
  }, [atHome, !!draft.target, draft.wrapInGroup]);
  const homeId = draft.target?.groupId ?? (draft.wrapInGroup ? undefined : currentGroup);

  // Process group che esiste su NiFi: impostazioni attuali (quelle non cambiate in StraNiFi).
  const groupId = group ? draft.bindings[group.uid] : atHome ? homeId : undefined;
  const [groupFailed, setGroupFailed] = useState('');
  useEffect(() => {
    setGroupFailed('');
    if ((!group && !atHome) || !groupId) return;
    const uid = group?.uid;
    let alive = true;
    const merge = (cur: GroupConfig, fresh: GroupSettings) => {
      const next = { ...fresh };
      for (const k of cur.settingsTouched ?? []) (next as any)[k] = cur.settings?.[k as GroupSettingKey];
      if (JSON.stringify(next) !== JSON.stringify(cur.settings ?? {})) cur.settings = next;
    };
    api
      .get(`/process-groups/${groupId}`)
      .then((res: any) => {
        if (!alive) return;
        const fresh = groupSettingsOf(res.component);
        update((d) => {
          if (!uid) {
            d.home ??= {};
            if (!d.home.nameTouched && d.home.name !== res.component?.name) d.home.name = res.component?.name;
            merge(d.home, fresh);
            return;
          }
          const n = findNode(d, uid)?.node;
          if (n?.kind === 'group') merge(n, fresh);
        });
      })
      .catch((e: Error) => alive && setGroupFailed(e.message));
    return () => {
      alive = false;
    };
  }, [group?.uid, atHome, groupId]);

  const findItems: FindItem[] = [
    ...procs.map((p) => ({ uid: p.uid, name: p.name, sub: catalog.processor(p.ref)?.shortName ?? shortType(p.ref.type) })),
    ...groups.map((g) => ({ uid: g.uid, name: g.name, sub: 'Process group' })),
    { uid: HOME, name: (!draft.target && draft.wrapInGroup ? draft.name : (draft.home?.name ?? draft.target?.name)) || 'Gruppo del flusso', sub: 'Process group del flusso' },
  ];
  const finder = finding && (
    <FindBar
      items={findItems}
      onPick={(uid) => {
        setFocus(uid);
        setFinding(false);
      }}
      onClose={() => setFinding(false)}
    />
  );
  const groupChanged = (g: GroupConfig & { nameTouched?: boolean }) => (g.settingsTouched?.length ?? 0) > 0 || !!g.nameTouched;
  const homeName = (newHome ? draft.name : (draft.home?.name ?? draft.target?.name)) || 'Gruppo del flusso';
  const lists = (current: string) => (
    <>
      <h3 title="Ctrl+clic per sceglierne più di uno, Maiusc+clic per un intervallo">Processor</h3>
      {current !== HOME && !groups.some((g) => g.uid === current) && procs.length > 1 && (
        <div class="muted life-multi-hint">Ctrl+clic: più processor insieme</div>
      )}
      <ul class="proc-list">
        {procs.map((p, i) => (
          <li key={p.uid} class={p.uid === current ? 'on' : multi.includes(p.uid) ? 'multi' : ''} onClick={(e) => pick(e, p.uid, i)}>
            <span class="n">{i + 1}</span>
            <span class="grow">
              {p.name}
              {p.name !== (catalog.processor(p.ref)?.shortName ?? shortType(p.ref.type)) && (
                <span class="muted"> {catalog.processor(p.ref)?.shortName ?? shortType(p.ref.type)}</span>
              )}
            </span>
            {((p.touched?.length ?? 0) > 0 || !!p.schedulingTouched) && <span class="chg" title="Modificato, da applicare" />}
          </li>
        ))}
      </ul>
      <>
        <h3>Process group</h3>
        <ul class="proc-list">
          <li class={current === HOME ? 'on' : ''} onClick={() => setFocus(HOME)} title="Il process group che contiene il flusso">
            <span class="n">▣</span>
            <span class="grow">
              {homeName}
              <span class="muted"> questo flusso</span>
            </span>
            {draft.home && groupChanged(draft.home) && <span class="chg" title="Modificato, da applicare" />}
          </li>
            {groups.map((g) => (
              <li key={g.uid} class={g.uid === current ? 'on' : ''} onClick={() => setFocus(g.uid)}>
                <span class="n">▣</span>
                <span class="grow">{g.name}</span>
                {groupChanged(g) && <span class="chg" title="Modificato, da applicare" />}
              </li>
            ))}
        </ul>
      </>
    </>
  );

  if (group || atHome) {
    // Il gruppo del flusso è il primo; poi quelli della bozza.
    const cycle = [HOME, ...groups.map((g) => g.uid)];
    const gi = cycle.indexOf(atHome ? HOME : group!.uid);
    const editGroup = (fn: (n: GroupConfig) => void) =>
      update((d) => {
        if (atHome) fn((d.home ??= {}));
        else {
          const n = findNode(d, group!.uid)?.node;
          if (n?.kind === 'group') fn(n);
        }
      });
    const rename = (v: string) =>
      update((d) => {
        if (atHome && newHome) d.name = v;
        else if (atHome) {
          d.home ??= {};
          d.home.name = v;
          d.home.nameTouched = true;
        } else {
          const n = findNode(d, group!.uid)?.node;
          if (n?.kind === 'group') n.name = v;
        }
      });
    const config: GroupConfig = atHome ? (draft.home ?? {}) : group!;
    const title = atHome ? (newHome ? draft.name : (draft.home?.name ?? draft.target?.name ?? '')) : group!.name;
    const gScope = atHome ? '' : (nodeScopes(draft).get(group!.uid) ?? '');
    const gScopeName = gScope ? (findNode(draft, gScope)?.node.name ?? '') : homeName;
    const goG = (delta: number) => setFocus(cycle[(gi + delta + cycle.length) % cycle.length]);
    const key = atHome ? HOME : group!.uid;
    const sub = atHome
      ? newHome
        ? ' · nuovo, creato col nome del flusso'
        : draft.target
          ? ' · quello legato alla bozza'
          : ' · quello aperto ora su NiFi'
      : groupId
        ? ' · esiste su NiFi'
        : ' · nuovo';
    return (
      <>
        {finder}
        <div class="life">
          <div class="life-main">
            <div class="life-head">
              <button class="btn" onClick={() => goG(-1)} title="Process group precedente">
                ← PREV
              </button>
              <div class="grow life-title">
                <input type="text" class="name-input" value={title} onInput={(e) => rename((e.target as HTMLInputElement).value)} />
                <div class="muted">
                  {atHome ? 'Gruppo del flusso' : 'Process group'} · {gi + 1} di {cycle.length}
                  {sub}
                  {atHome && draft.home?.nameTouched ? ' · nome da applicare' : ''}
                </div>
              </div>
              <button class="btn" onClick={() => goG(1)} title="Process group successivo">
                NEXT →
              </button>
            </div>
            <div class="life-content" key={key}>
              {groupFailed && <div class="error">Non riesco a leggere il process group da NiFi: {groupFailed}</div>}
              <GroupForm node={config} bound={!!groupId} info={info} api={api} edit={editGroup} />
            </div>
          </div>
          <div class="life-side">
            <h3>{gScope ? `Nel gruppo "${gScopeName}"` : `Flusso "${gScopeName}"`}</h3>
            <MiniMap plan={plan} scope={gScope} current={key} onPick={setFocus} />
            {lists(key)}
          </div>
        </div>
        <div class="footer">
          <button class="btn" onClick={onBack}>
            ← Structure
          </button>
          <LogButton warnings={plan.warnings} />
          <SyncBar draft={draft} plan={plan} update={update} api={api} adapter={adapter} info={info} disabled={!procs.length && !groups.length} />
          <button class="btn" onClick={onNext}>
            Boring stuff →
          </button>
        </div>
      </>
    );
  }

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
  // Selezione multipla: le modifiche di scheduling valgono per tutti, quelle delle property solo se il tipo è lo stesso.
  const selected = [node, ...procs.filter((p) => p.uid !== node.uid && multi.includes(p.uid))];
  const sameType = selected.every((p) => p.ref.type === node.ref.type);
  const editAll: EditNode = (fn) =>
    update((d) => {
      for (const p of selected) {
        const n = findNode(d, p.uid)?.node;
        if (n?.kind === 'processor') fn(n);
      }
    });
  const editProps = sameType ? editAll : edit;
  const scope = nodeScopes(draft).get(node.uid) ?? '';
  const scopeName = scope ? (findNode(draft, scope)?.node.name ?? '') : draft.target?.name || draft.name;
  const bound = !!draft.bindings[node.uid];
  const changed = (n: ProcessorNode) => (n.touched?.length ?? 0) > 0 || !!n.schedulingTouched;
  const r = remote?.uid === node.uid ? remote : null;
  const nChanged = procs.filter(changed).length;

  return (
    <>
      {finder}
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
          {selected.length > 1 && (
            <div class="banner life-multi">
              <span class="grow">
                {sameType
                  ? `Selezione multipla: ${selected.length} processor. "Tutte le property" e "Scheduling" cambiano su tutti; i valori mostrati sono di "${node.name}".`
                  : `Selezione multipla: ${selected.length} processor di tipi diversi. "Scheduling" cambia su tutti, le property solo su "${node.name}".`}
                <span class="muted" data-no-tr>
                  {' '}
                  {selected.map((p) => p.name).join(', ')}
                </span>
              </span>
              <button class="btn small" onClick={() => setMulti([])}>
                Solo questo
              </button>
            </div>
          )}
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
              <SchedulingForm node={node} def={def} edit={selected.length > 1 ? editAll : edit} />
            ) : (
              <PropertyForm
                node={node}
                def={def}
                edit={editProps}
                dynamicElsewhere={special && def && special !== 'jolt' ? SPECIAL_LABEL[special] : undefined}
                renderService={(d) => <ServiceSlotField node={node} desc={d} ctx={svcCtx} />}
              />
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
          {lists(node.uid)}
          <CopyProps draft={draft} catalog={catalog} node={node} update={update} />
          <CopyFromNifi key={node.uid} api={api} catalog={catalog} node={node} update={update} />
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
