import { useEffect, useRef, useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import type { Plan } from '../../model/compile.ts';
import { importSnapshot } from '../../model/importer.ts';
import { prepareRelayout } from '../../model/relayout.ts';
import {
  countNodes,
  defaultDraft,
  findChain,
  findNode,
  toggleBranchRel,
  newGroupNode,
  newId,
  newProcessorNode,
  pickMainRels,
  relsOf,
  resolveRel,
  setRelTarget,
  uniqueName,
  walkDraft,
  nodeScopes,
  type FlowNode,
  type StructureDraft,
} from '../../model/structure.ts';
import { shortType } from '../../nifi/types.ts';
import { FindBar, useFindShortcut, type FindItem } from '../FindBar.tsx';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import type { NiFiInfo } from '../../nifi/detect.ts';
import { instancesOf, refsOf, withDetailsFor } from '../../nifi/catalog-details.ts';
import { fetchBoring, fetchSnapshot } from '../../nifi/snapshot.ts';
import { SyncBar } from '../SyncBar.tsx';
import { LogButton } from '../LogButton.tsx';
import { StatePanel } from './StatePanel.tsx';
import { RenamePanel } from './RenamePanel.tsx';
import { alignCanvas, ALIGN_LABEL, ALIGN_SHORT, type AlignMode } from '../../model/align.ts';
import { fetchRunStates, type ShownState } from '../../nifi/run-state.ts';
import { saveSettings, useSettings } from '../../settings.ts';
import { TypePicker, type PickResult } from '../TypePicker.tsx';
import { ImportIcon } from '../icons.tsx';
import { copyAllFromNifi, nifiProcOf, type NifiProc } from '../../model/copy-props.ts';
import { BranchWires, ScopeView } from './ChainView.tsx';
import { FlowPanel, SelectionPanel, type PickerRequest, type Update } from './Panels.tsx';

interface Props {
  draft: StructureDraft;
  plan: Plan;
  update: Update;
  replace: (d: StructureDraft) => void;
  catalog: Catalog;
  api: NiFiApi;
  adapter: UiAdapter;
  info: NiFiInfo;
  onNext: () => void;
  onOpenLife: (uid: string) => void;
}

export function StructureTab({ draft, plan, update, replace, catalog, api, adapter, info, onNext, onOpenLife }: Props) {
  const [selectedRaw, setSelected] = useState<string[]>([]);
  const [picker, setPicker] = useState<PickerRequest | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const canvasRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoomRaw] = useState(() => Number(localStorage.getItem('stranifi:structure-zoom')) || 1);
  useEffect(() => localStorage.setItem('stranifi:structure-zoom', String(zoom)), [zoom]);
  // Process group aperti nel disegno: di default sono compattati.
  const [openGroups, setOpenGroups] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('stranifi:structure-open-groups') ?? '[]'));
    } catch {
      return new Set();
    }
  });
  const showGroup = (uid: string, open: boolean) =>
    setOpenGroups((cur) => {
      if (cur.has(uid) === open) return cur;
      const next = new Set(cur);
      if (open) next.add(uid);
      else next.delete(uid);
      return next;
    });
  const groupUids = () => {
    const out: string[] = [];
    walkDraft(draft, (n) => n.kind === 'group' && out.push(n.uid));
    return out;
  };
  useEffect(() => {
    // solo i gruppi che esistono ancora nella bozza
    const alive = new Set(groupUids());
    localStorage.setItem('stranifi:structure-open-groups', JSON.stringify([...openGroups].filter((u) => alive.has(u))));
  }, [openGroups, draft]);
  // Un gruppo creato qui (raggruppando, o con +) si apre; quelli importati dal canvas restano compattati.
  const knownGroups = useRef<Set<string> | null>(null);
  const importing = useRef(false);
  useEffect(() => {
    const now = groupUids();
    const before = knownGroups.current;
    knownGroups.current = new Set(now);
    if (!before || importing.current) {
      importing.current = false;
      return;
    }
    for (const u of now) if (!before.has(u)) showGroup(u, true);
  }, [draft]);
  const [statePanel, setStatePanel] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);

  // Stato su NiFi dei processor, per il simbolo sui box (opzione nelle impostazioni). Si rilegge ogni 15 s.
  const settings = useSettings();
  const [runStates, setRunStates] = useState<Map<string, ShownState> | undefined>();
  const targetGroup = draft.target?.groupId;
  const refreshStates = () => {
    if (!settings.showRunState || !targetGroup) return setRunStates(undefined);
    fetchRunStates(api, targetGroup).then(setRunStates, () => setRunStates(undefined));
  };
  useEffect(() => {
    refreshStates();
    if (!settings.showRunState || !targetGroup) return;
    const t = setInterval(refreshStates, 15000);
    return () => clearInterval(t);
  }, [settings.showRunState, targetGroup]);
  /** Cambia lo zoom tenendo fermo il punto (mx, my) del riquadro visibile (default: il centro). */
  const setZoom = (next: number, mx?: number, my?: number) => {
    const z = Math.min(2, Math.max(0.25, Math.round(next * 100) / 100));
    const el = scrollRef.current;
    if (el) {
      const x = mx ?? el.clientWidth / 2;
      const y = my ?? el.clientHeight / 2;
      const px = (el.scrollLeft + x) / zoom;
      const py = (el.scrollTop + y) / zoom;
      requestAnimationFrame(() => {
        el.scrollLeft = px * z - x;
        el.scrollTop = py * z - y;
      });
    }
    setZoomRaw(z);
  };
  const fit = () => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const r = content.getBoundingClientRect();
    const w = r.width / zoom;
    const h = r.height / zoom;
    if (!w || !h) return;
    setZoomRaw(Math.max(0.25, Math.min(1, (el.clientWidth - 64) / w, (el.clientHeight - 60) / h)));
    el.scrollTo(0, 0);
  };
  /** Trascinando col tasto sinistro la mappa scorre (pan); un trascinamento non deve contare come click. */
  const dragMoved = useRef(false);
  const onPanDown = (e: MouseEvent) => {
    const el = scrollRef.current;
    if (!el || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('input,textarea,select,button,a,[contenteditable]')) return;
    const sx = e.clientX;
    const sy = e.clientY;
    const sl = el.scrollLeft;
    const st = el.scrollTop;
    dragMoved.current = false;
    const move = (ev: globalThis.MouseEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!dragMoved.current) {
        if (Math.abs(dx) + Math.abs(dy) < 5) return;
        dragMoved.current = true;
        el.classList.add('panning');
      }
      el.scrollLeft = sl - dx;
      el.scrollTop = st - dy;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      el.classList.remove('panning');
      // il click generato dal rilascio arriva subito dopo: lo si ignora una volta
      setTimeout(() => (dragMoved.current = false), 0);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const box = scrollRef.current!.getBoundingClientRect();
    setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - box.left, e.clientY - box.top);
  };

  // La selezione può puntare a nodi appena eliminati.
  const selected = selectedRaw.filter((u) => findNode(draft, u));

  // Ctrl+F: trova un processor o un process group, apre i gruppi che lo contengono, lo seleziona e lo porta in vista.
  const [finding, setFinding] = useFindShortcut();
  const scrollTo = useRef<string | null>(null);
  useEffect(() => {
    const uid = scrollTo.current;
    if (!uid) return;
    scrollTo.current = null;
    canvasRef.current?.querySelector(`[data-uid="${uid}"]`)?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
  });
  const findItems = (): FindItem[] => {
    const scopes = nodeScopes(draft);
    const out: FindItem[] = [];
    walkDraft(draft, (n) => {
      if (n.kind === 'funnel') return;
      const g = scopes.get(n.uid);
      out.push({
        uid: n.uid,
        name: n.name,
        sub: n.kind === 'group' ? 'Process group' : (catalog.processor(n.ref)?.shortName ?? shortType(n.ref.type)),
        where: g ? findNode(draft, g)?.node.name : undefined,
      });
    });
    return out;
  };
  const onFound = (uid: string) => {
    const scopes = nodeScopes(draft);
    const up: string[] = [];
    for (let g = scopes.get(uid); g; g = scopes.get(g)) up.push(g);
    if (up.length) setOpenGroups((cur) => new Set([...cur, ...up]));
    setSelected([uid]);
    scrollTo.current = uid;
    setFinding(false);
  };

  const onSelect = (uid: string, multi: boolean) =>
    setSelected((cur) => (multi ? (cur.includes(uid) ? cur.filter((u) => u !== uid) : [...cur, uid]) : [uid]));

  const onPick = async (r: PickResult) => {
    const req = picker!;
    setPicker(null);
    // Catalogo di riserva: le relationship del tipo servono già per inserirlo.
    let cat = catalog;
    // Copia di un processor che esiste su NiFi: se ne legge la configurazione, poi si inserisce come un tipo scelto.
    let copied: NifiProc | undefined;
    if (r.kind === 'copy') {
      try {
        copied = nifiProcOf(await api.get(`/processors/${r.ref.id}`));
      } catch (e) {
        alert(`Impossibile leggere il processor «${r.ref.name}»: ${(e as Error).message}`);
        return;
      }
      const def = copied && cat.processor({ type: copied.type, bundle: copied.bundle });
      if (!copied || !def) {
        alert(copied ? `Il tipo ${shortType(copied.type)} non è nel catalogo di NiFi.` : 'Non hai il permesso di leggere questo processor.');
        return;
      }
      r = { kind: 'processor', def };
    }
    if (r.kind === 'processor' && r.def.pending) {
      cat = await withDetailsFor(catalog, [r.def]);
      r = { kind: 'processor', def: cat.processor(r.def) ?? r.def };
    }
    let selectUid: string | undefined;
    update((d) => {
      if (req.for === 'insert') {
        const chain = findChain(d, req.chainId);
        if (!chain) return;
        let node: FlowNode;
        if (r.kind === 'processor') {
          const ref = { type: r.def.type, bundle: r.def.bundle };
          const p = newProcessorNode(ref, r.def.relationships.map((x) => x.name), uniqueName(d, copied?.name || r.def.shortName));
          if (copied) copyAllFromNifi(p, copied, cat);
          node = p;
        } else if (r.kind === 'funnel') node = { uid: newId(), kind: 'funnel', name: uniqueName(d, 'Funnel') };
        else node = newGroupNode(uniqueName(d, 'Gruppo'));
        // Il nodo prima (es. l'ultimo di un flusso importato) potrebbe non avere relationship principali:
        // ne scelgo una che oggi finisce in "termina" o "aperta", così il nuovo nodo risulta collegato.
        const prev = chain[req.index - 1];
        if (prev?.kind === 'processor' && !prev.mainRels.length) {
          const free = relsOf(prev, cat).filter((rel) => {
            const res = resolveRel(d, prev, rel);
            return res.kind === 'action' && ['terminate', 'open'].includes(res.action.kind);
          });
          for (const rel of pickMainRels(free)) setRelTarget(prev, rel, { kind: 'main' });
        }
        // Il "vai a" vale solo per l'ultimo nodo: se aggiungo in coda, passa al nuovo ultimo.
        if (prev && prev.kind !== 'processor' && prev.goto && req.index === chain.length && node.kind !== 'processor') {
          node.goto = prev.goto;
          delete prev.goto;
        }
        chain.splice(req.index, 0, node);
        selectUid = node.uid;
      } else if (req.for === 'retype' && r.kind === 'processor') {
        const n = findNode(d, req.uid)?.node;
        if (n?.kind !== 'processor') return;
        const oldShort = cat.processor(n.ref)?.shortName;
        n.ref = { type: r.def.type, bundle: r.def.bundle };
        if (n.name === oldShort || /^\w+ \d+$/.test(n.name)) n.name = uniqueName(d, r.def.shortName);
        const rels = relsOf(n, cat);
        n.mainRels = n.mainRels.filter((x) => rels.includes(x));
        if (!n.mainRels.length) n.mainRels = newProcessorNode(n.ref, rels, '').mainRels;
        for (const b of n.branches) b.rels = b.rels.filter((x) => rels.includes(x));
        for (const k of Object.keys(n.overrides)) if (!rels.includes(k)) delete n.overrides[k];
        n.properties = {};
        n.touched = [];
      } else if (req.for === 'sink') {
        const st = d.sinks.find((x) => x.id === req.sinkId)?.stages.find((x) => x.id === req.stageId);
        if (!st) return;
        if (r.kind === 'funnel') st.handler = { kind: 'funnel' };
        else if (r.kind === 'processor')
          st.handler = { kind: 'processor', ref: { type: r.def.type, bundle: r.def.bundle }, properties: {} };
      }
    });
    if (selectUid) setSelected([selectUid]);
  };

  /** Legge un process group (o i componenti scelti) da NiFi e ne fa la bozza. */
  const load = async (groupId: string, only: string[] | undefined) => {
    const [snap, boring] = await Promise.all([fetchSnapshot(api, groupId), fetchBoring(api, groupId)]);
    const cat = await withDetailsFor(catalog, refsOf(snap), instancesOf(snap));
    const res = importSnapshot(snap, cat, { nifiVersion: info.version, only: only && new Set(only), boring });
    if (only) res.draft.target!.only = only;
    if (!res.draft.chain.length) throw new Error('Non ho trovato componenti da importare.');
    importing.current = true;
    replace(res.draft);
    setSelected([]);
    setImportWarnings(res.warnings);
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setError('');
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  const importFromCanvas = () =>
    run('Lettura da NiFi…', async () => {
      const sel = (await adapter.selection()).filter((s) => s.kind !== 'connection' && s.kind !== 'label');
      const current = await adapter.currentGroupId();
      let groupId = current;
      let only: string[] | undefined;
      if (sel.length === 1 && sel[0].kind === 'process-group') groupId = sel[0].id;
      else if (sel.length) only = sel.map((s) => s.id);
      const what = only ? `i ${only.length} componenti selezionati` : groupId === current ? 'il process group aperto' : 'il process group selezionato';
      const dirty = countNodes(draft) > 0 && !draft.target;
      if (!confirm(`Importare ${what}?${dirty ? '\nLa bozza attuale (non ancora creata) verrà sostituita.' : ''}`)) return;
      await load(groupId, only);
    });

  const reload = () =>
    run('Lettura da NiFi…', async () => {
      const t = draft.target!;
      let pending = false;
      walkDraft(draft, (n) => {
        if (n.kind === 'processor' && (n.touched?.length || n.schedulingTouched)) pending = true;
        if (n.kind === 'group' && n.settingsTouched?.length) pending = true;
      });
      if (draft.home?.settingsTouched?.length || draft.home?.nameTouched) pending = true;
      if (pending && !confirm('Le modifiche non ancora applicate andranno perse. Ricaricare?')) return;
      const only = t.only ? [...new Set([...t.only, ...Object.values(draft.bindings)])] : undefined;
      await load(t.groupId, only);
    });

  const relayout = () =>
    run('Riallineo…', async () => {
      const r = await prepareRelayout(api, draft, plan);
      if (!r.count) {
        alert('Il flusso su NiFi è già in ordine.');
        return;
      }
      if (!confirm(`Riallineare il flusso sul canvas di NiFi (${r.count} tra componenti e connessioni)?
Cambiano solo le posizioni.`)) return;
      await r.run((done, total) => setBusy(`Riallineo… ${done}/${total}`));
      await adapter.refreshCanvas();
    });

  // Allinea o distribuisce la selezione del canvas di NiFi: cambiano solo le posizioni.
  const align = (mode: AlignMode) =>
    run('Allineo…', async () => {
      const sel = await adapter.selection();
      const need = mode.startsWith('distribute') ? 3 : 2;
      const movable = sel.filter((s) => s.kind === 'processor' || s.kind === 'funnel' || s.kind === 'process-group' || s.kind === 'input-port' || s.kind === 'output-port');
      if (movable.length < need) {
        alert(`${ALIGN_LABEL[mode]}: seleziona sul canvas di NiFi almeno ${need} componenti (processor, funnel, gruppi o porte). Ora ne sono selezionati ${movable.length}.`);
        return;
      }
      const n = await alignCanvas(api, movable, mode);
      if (n) await adapter.refreshCanvas();
    });

  const unlink = () =>
    update((d) => {
      d.name = d.target?.name || d.name;
      delete d.target;
      d.bindings = {};
      delete d.home;
      d.wrapInGroup = true;
      d.relayout = true;
    });

  const pickerTitle =
    picker?.for === 'retype' ? 'Cambia il tipo del processor' : picker?.for === 'sink' ? 'Tipo del gestore' : 'Aggiungi alla catena';
  const nProc = countNodes(draft);
  const ctx = {
    draft,
    catalog,
    selected,
    onSelect,
    onInsert: (chainId: string, index: number) => setPicker({ for: 'insert', chainId, index }),
    onBranchRel: (ownerUid: string, branchUid: string, rel: string, on: boolean) =>
      update((d) => {
        const n = findNode(d, ownerUid)?.node;
        if (n?.kind === 'processor') toggleBranchRel(n, branchUid, rel, on);
      }),
    openGroups,
    onToggleGroup: showGroup,
    runStates,
    hideDisabled: settings.hideDisabled,
    onAddLane: (scopeUid: string) => {
      const uid = newId();
      update((d) => {
        const lanes = scopeUid === 'root' ? d.lanes : (() => {
          const g = findNode(d, scopeUid)?.node;
          return g?.kind === 'group' ? g.lanes : undefined;
        })();
        lanes?.push({ uid, chain: [] });
      });
      setPicker({ for: 'insert', chainId: uid, index: 0 });
    },
  };
  const warnings = [...importWarnings, ...plan.warnings];

  return (
    <>
      {finding && <FindBar items={findItems()} onPick={onFound} onClose={() => setFinding(false)} />}
      <div class="structure">
        <div class="canvas-wrap">
        <div
          class="canvas"
          ref={scrollRef}
          onMouseDown={onPanDown}
          onClickCapture={(e) => {
            if (dragMoved.current) {
              e.stopPropagation();
              e.preventDefault();
            }
          }}
          onClick={() => setSelected([])}
          onWheel={onWheel}
        >
          <div class="canvas-inner" ref={canvasRef} style={{ zoom: String(zoom), minWidth: `${100 / zoom}%` }}>
            <BranchWires root={canvasRef} zoom={zoom} />
            {!draft.chain.length && (
              <div class="empty">
                Premi <b>+</b> per aggiungere il primo processor: StraNiFi li collega e li allinea da solo; failure, retry e
                simili seguono le regole a destra.
                <br />
                Per modificare un flusso che c'è già, selezionalo sul canvas di NiFi (o apri il suo process group) e importalo:
                <div class="empty-import">
                  <button
                    class="btn import big"
                    disabled={!!busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      importFromCanvas();
                    }}
                  >
                    <ImportIcon />
                    {busy || 'Importa dal canvas'}
                  </button>
                </div>
              </div>
            )}
            <div style={{ alignSelf: 'center' }} ref={contentRef}>
              <ScopeView scopeUid="root" chainId="root" chain={draft.chain} lanes={draft.lanes} ctx={ctx} ports={draft.ports} />
            </div>
          </div>
        </div>
        <div class="zoom-ctl" title="Zoom (anche Ctrl + rotellina)">
          <button onClick={() => setZoom(zoom / 1.2)} title="Riduci">−</button>
          <button class="pct" onClick={() => setZoom(1)} title="Dimensione reale">
            {Math.round(zoom * 100)}%
          </button>
          <button onClick={() => setZoom(zoom * 1.2)} title="Ingrandisci">+</button>
          <button onClick={fit} title="Adatta alla finestra">⤢</button>
          <button onClick={() => setOpenGroups(new Set(groupUids()))} title="Apri tutti i process group">
            ▾▣
          </button>
          <button onClick={() => setOpenGroups(new Set())} title="Compatta tutti i process group">
            ▸▣
          </button>
          {runStates && (
            <button
              class={settings.hideDisabled ? 'on' : ''}
              onClick={() => saveSettings({ hideDisabled: !settings.hideDisabled })}
              title={settings.hideDisabled ? 'Mostra per intero i processor disabilitati' : 'Riduci a una riga i processor disabilitati'}
            >
              ⊘
            </button>
          )}
        </div>
        </div>
        <div class="side">
          {selected.length ? (
            <SelectionPanel
              draft={draft}
              catalog={catalog}
              update={update}
              openPicker={setPicker}
              selected={selected}
              clearSelection={() => setSelected([])}
              onOpenLife={onOpenLife}
            />
          ) : (
            <FlowPanel
              draft={draft}
              catalog={catalog}
              update={update}
              openPicker={setPicker}
              onReload={reload}
              onUnlink={unlink}
              onOpenLife={onOpenLife}
              busy={!!busy}
            />
          )}
        </div>
      </div>
      <div class="footer">
        <div class="muted" style={{ whiteSpace: 'nowrap' }}>
          {nProc} processor · {plan.components.length} componenti · {plan.connections.length} connessioni
        </div>
        <LogButton warnings={warnings} errors={error ? [error] : []} />
        <button
          class="btn"
          disabled={!!busy || !draft.target}
          onClick={relayout}
          title={draft.target ? 'Mette in ordine sul canvas di NiFi i componenti di questo flusso, come se fossero appena stati creati' : 'Il flusso non è ancora su NiFi: verrà creato già in ordine'}
        >
          ⟲ Riallinea
        </button>
        {draft.target && (
          <span class="align-tools">
            {(['left', 'centerX', 'top', 'distributeX', 'distributeY'] as AlignMode[]).map((m) => (
              <button key={m} class="btn small" disabled={!!busy} onClick={() => align(m)} title={`${ALIGN_LABEL[m]} · selezione del canvas di NiFi (solo posizioni)`}>
                {ALIGN_SHORT[m]}
              </button>
            ))}
          </span>
        )}
        <button class="btn" disabled={!!busy || !nProc} onClick={() => setRenameOpen(true)} title="Aggiungi prefisso o suffisso, o sostituisci con una regex, ai nomi dei processor">
          Rinomina…
        </button>
        <button
          class="btn"
          disabled={!!busy || !draft.target}
          onClick={() => setStatePanel(true)}
          title={draft.target ? 'Avvia, ferma, abilita o disabilita i processor e svuota le code del flusso su NiFi' : 'Il flusso non è ancora su NiFi'}
        >
          ☑ Processor e code
        </button>
        <button class="btn import" disabled={!!busy} onClick={importFromCanvas} title="Selezione sul canvas: un process group, alcuni componenti, o niente (= il gruppo aperto)">
          <ImportIcon />
          {busy || 'Importa dal canvas'}
        </button>
        <button
          class="btn danger"
          disabled={!!busy || (!draft.chain.length && !draft.target)}
          onClick={() => confirm(draft.target ? 'Iniziare una bozza nuova? Il flusso su NiFi resta com\'è.' : 'Svuotare la bozza?') && replace(defaultDraft())}
        >
          {draft.target ? 'Nuova bozza' : 'Svuota'}
        </button>
        <SyncBar draft={draft} plan={plan} update={update} api={api} adapter={adapter} info={info} disabled={!!busy || !nProc} />
        <button class="btn" onClick={onNext}>
          Life →
        </button>
      </div>
      {statePanel && draft.target && (
        <StatePanel
          api={api}
          adapter={adapter}
          draft={draft}
          preselect={selected.map((u) => draft.bindings[u]).filter(Boolean)}
          onClose={() => {
            setStatePanel(false);
            refreshStates();
          }}
        />
      )}
      {renameOpen && (
        <RenamePanel draft={draft} update={update} preselect={selected} onClose={() => setRenameOpen(false)} />
      )}
      {picker && (
        <TypePicker
          catalog={catalog}
          title={pickerTitle}
          allowFunnel={picker.for !== 'retype'}
          allowGroup={picker.for === 'insert'}
          copyFrom={picker.for === 'insert' ? api : undefined}
          onPick={onPick}
          onClose={() => {
            setPicker(null);
            // Una lane appena aggiunta e lasciata vuota sparisce.
            update((d) => {
              d.lanes = d.lanes.filter((l) => l.chain.length);
              walkDraft(d, (n) => n.kind === 'group' && (n.lanes = n.lanes.filter((l) => l.chain.length || l.port !== undefined)));
            });
          }}
        />
      )}
    </>
  );
}
