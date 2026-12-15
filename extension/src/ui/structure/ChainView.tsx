// Disegno della bozza: catena verticale, note sulle relationship a destra di ogni box,
// "+" in fondo a ogni catena, rami affiancati a destra, ingressi aggiuntivi (lane) accanto alla catena,
// process group come riquadro tratteggiato.

import { Fragment } from 'preact';
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { Catalog } from '../../nifi/catalog.ts';
import type { ShownState } from '../../nifi/run-state.ts';
import { shortType } from '../../nifi/types.ts';
import {
  branchesOf,
  linkName,
  relsOf,
  resolveRel,
  walk,
  walkDraft,
  type Branch,
  type FlowNode,
  type Lane,
  type ProcessorNode,
  type RelAction,
  type RootPorts,
  type StructureDraft,
} from '../../model/structure.ts';

export interface ChainCtx {
  draft: StructureDraft;
  catalog: Catalog;
  selected: string[];
  onSelect: (uid: string, multi: boolean) => void;
  onInsert: (chainId: string, index: number) => void;
  onAddLane: (scopeUid: string) => void;
  /** Aggiunge (on) o toglie una relationship da un ramo di un processor. */
  onBranchRel: (ownerUid: string, branchUid: string, rel: string, on: boolean) => void;
  /** Process group mostrati aperti (gli altri sono compattati in un box). */
  openGroups: Set<string>;
  onToggleGroup: (uid: string, open: boolean) => void;
  /** Stato su NiFi dei processor, per id NiFi (assente se l'opzione è spenta o il flusso non è su NiFi). */
  runStates?: Map<string, ShownState>;
  /** Processor disabilitati su NiFi ridotti a una riga, senza note (restano al loro posto nella catena). */
  hideDisabled?: boolean;
}

const RUN_SYMBOL: Record<ShownState, { sym: string; title: string }> = {
  running: { sym: '▶', title: 'In esecuzione su NiFi' },
  stopped: { sym: '■', title: 'Fermo su NiFi' },
  disabled: { sym: '⊘', title: 'Disabilitato su NiFi' },
  invalid: { sym: '⚠', title: 'Fermo su NiFi, configurazione non valida' },
  validating: { sym: '…', title: 'NiFi sta validando la configurazione' },
};

function RunState({ node, ctx }: { node: FlowNode; ctx: ChainCtx }) {
  const id = ctx.draft.bindings[node.uid];
  const st = id ? ctx.runStates?.get(id) : undefined;
  if (!st) return null;
  const r = RUN_SYMBOL[st];
  return (
    <span class={'run-st ' + st} title={r.title}>
      {r.sym}
    </span>
  );
}

/** Quanti processor e process group ci sono dentro un gruppo (anche annidati). */
function groupSummary(node: Extract<FlowNode, { kind: 'group' }>): string {
  let procs = 0;
  let groups = 0;
  walk(node.chain, (n) => (n.kind === 'processor' ? procs++ : n.kind === 'group' && groups++));
  for (const l of node.lanes) walk(l.chain, (n) => (n.kind === 'processor' ? procs++ : n.kind === 'group' && groups++));
  return `${procs} processor${groups ? ` · ${groups} process group` : ''}`;
}

export function actionShort(a: RelAction, draft: StructureDraft): string {
  switch (a.kind) {
    case 'terminate':
      return '✕';
    case 'self':
      return '↺ loop';
    case 'next':
      return '↓ principale';
    case 'open':
      return '○ aperta';
    case 'keep':
      return '⋯ gestita fuori';
    case 'link':
      return '→ ' + (linkName(draft, a.uid) ?? '?');
    case 'sink':
      return '⇢ ' + (draft.sinks.find((s) => s.id === a.sinkId)?.name ?? '?');
  }
}

/** Dove va adesso una relationship (per il menu sull'etichetta di un ramo). */
function relWhere(node: ProcessorNode, rel: string, ctx: ChainCtx): string {
  const r = resolveRel(ctx.draft, node, rel);
  if (r.kind === 'main') return '↓ principale';
  if (r.kind === 'branch') return '↳ altro ramo';
  return actionShort(r.action, ctx.draft);
}

/** Etichetta di un ramo: un clic apre la scelta delle relationship che ci vanno. */
function BranchHead({ node, b, ctx }: { node: FlowNode; b: Branch; ctx: ChainCtx }) {
  const [open, setOpen] = useState(false);
  const rels = node.kind === 'processor' ? relsOf(node, ctx.catalog) : [];
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [open]);
  const label = node.kind === 'funnel' ? 'copia' : `${b.rels.join(', ') || '(nessuna relationship)'}${b.copy ? ' (copia)' : ''}`;
  return (
    <div class="branch-head-wrap">
      <div
        class={'branch-head' + (b.copy ? ' copy' : '') + (rels.length ? ' pick' : '') + (!b.rels.length && node.kind === 'processor' ? ' none' : '')}
        data-branch-of={node.uid}
        title={rels.length ? 'Clicca per scegliere le relationship di questo ramo' : b.copy ? 'Uscita in più: riceve una copia dei flowfile' : ''}
        onClick={(e) => {
          if (!rels.length) return;
          e.stopPropagation();
          setOpen(!open);
        }}
      >
        {b.copy ? '⇉ ' : '↳ '}
        {label}
      </div>
      {open && node.kind === 'processor' && (
        <div class="rel-menu" onClick={(e) => e.stopPropagation()}>
          <div class="muted">{b.copy ? 'Relationship copiate in questo ramo:' : 'Relationship che vanno in questo ramo:'}</div>
          {rels.map((rel) => {
            const here = b.rels.includes(rel);
            return (
              <label class="check" key={rel}>
                <input type="checkbox" checked={here} onChange={() => ctx.onBranchRel(node.uid, b.uid, rel, !here)} />
                <span data-no-tr>{rel}</span>
                {!here && !b.copy && <span class="muted">(ora: {relWhere(node, rel, ctx)})</span>}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Note sulle relationship non principali, raggruppate per destinazione: "failure, no retry ⇢ Errori". */
function Notes({ node, ctx, below }: { node: ProcessorNode; ctx: ChainCtx; below?: boolean }) {
  const groups = new Map<string, { rels: string[]; text: string; own: boolean }>();
  for (const rel of relsOf(node, ctx.catalog)) {
    const r = resolveRel(ctx.draft, node, rel);
    if (r.kind !== 'action') continue;
    const text = actionShort(r.action, ctx.draft);
    const own = r.source === 'override';
    const k = text + (own ? '*' : '');
    const g = groups.get(k) ?? { rels: [], text, own };
    g.rels.push(rel);
    groups.set(k, g);
  }
  if (!groups.size) return null;
  return (
    <div class={'notes' + (below ? ' below' : '')}>
      {[...groups.values()].map((g) => (
        <div class={'note' + (g.own ? ' own' : '')} key={g.text + g.own} title={g.own ? 'Eccezione rispetto alla regola globale' : 'Segue la regola globale'}>
          <b>{g.rels.join(', ')}</b> {g.text}
          {g.own ? ' *' : ''}
        </div>
      ))}
    </div>
  );
}

function mainLabel(node: FlowNode | undefined): string {
  if (!node || node.kind !== 'processor') return '';
  return node.mainRels.join(', ');
}

function Link({ label, onInsert }: { label: string; onInsert?: () => void }) {
  return (
    <div class="link">
      <div class="line" />
      {label && <div class="lbl">{label}</div>}
      {onInsert && (
        <button class="ins" title="Inserisci qui" onClick={onInsert}>
          +
        </button>
      )}
    </div>
  );
}

function Card({ node, ctx, notesBelow }: { node: FlowNode; ctx: ChainCtx; notesBelow?: boolean }) {
  const sel = ctx.selected.includes(node.uid);
  const onNiFi = !!ctx.draft.bindings[node.uid];
  const click = (e: MouseEvent) => {
    e.stopPropagation();
    ctx.onSelect(node.uid, e.shiftKey || e.ctrlKey || e.metaKey);
  };
  const badge = onNiFi ? (
    <span class="nifi-dot" title="Esiste già su NiFi" />
  ) : (
    <span class="new-dot" title="Verrà creato" />
  );
  const goto = node.kind !== 'processor' && node.goto ? linkName(ctx.draft, node.goto) : undefined;
  if (node.kind === 'funnel') {
    return (
      <div class={'card funnel' + (sel ? ' sel' : '')} onClick={click} title="Funnel" data-uid={node.uid}>
        {badge}
        <span class="name">⏷ {node.name}</span>
        {goto && <span class="type"> → {goto}</span>}
      </div>
    );
  }
  if (node.kind === 'group') {
    const open = ctx.openGroups.has(node.uid);
    return (
      <div
        class={'card group' + (sel ? ' sel' : '') + (open ? '' : ' collapsed')}
        onClick={(e) => {
          // un clic su un gruppo compattato lo apre (e lo seleziona)
          if (!open) ctx.onToggleGroup(node.uid, true);
          click(e);
        }}
        title={open ? undefined : "Clicca per vedere i componenti all'interno"}
        data-uid={node.uid}
      >
        {badge}
        <button
          class="grp-toggle"
          title={open ? 'Compatta il process group' : "Mostra i componenti all'interno"}
          onClick={(e) => {
            e.stopPropagation();
            ctx.onToggleGroup(node.uid, !open);
          }}
        >
          {open ? '▾ compatta' : '▸ apri'}
        </button>
        <div class="name">▣ {node.name}</div>
        {!open && <div class="grp-sum">{groupSummary(node)}</div>}
        <div class="type">
          Process Group · porte in/out automatiche{goto ? ` · poi → ${goto}` : ''}
        </div>
        {(node.outs ?? []).map((x) => (
          <div class="type" key={x.uid}>
            ⇤ {x.name}
            {x.goto ? ` → ${linkName(ctx.draft, x.goto) ?? '?'}` : ' (fuori: non collegata)'}
          </div>
        ))}
      </div>
    );
  }
  const id = ctx.draft.bindings[node.uid];
  if (ctx.hideDisabled && id && ctx.runStates?.get(id) === 'disabled') {
    return (
      <div class={'card disabled-min' + (sel ? ' sel' : '')} onClick={click} data-uid={node.uid} title="Disabilitato su NiFi (nascosto: si mostra dalle impostazioni o con ⊘ accanto allo zoom)">
        <span class="name">⊘ {node.name}</span>
      </div>
    );
  }
  const def = ctx.catalog.processor(node.ref);
  const changed = (node.touched?.length ?? 0) > 0 || !!node.schedulingTouched;
  const missingMain = !node.mainRels.length;
  return (
    <div class={'card' + (sel ? ' sel' : '')} onClick={click} data-uid={node.uid}>
      {badge}
      <div class="name">
        <RunState node={node} ctx={ctx} />
        {node.name}
      </div>
      <div class="type">
        {def ? def.shortName : shortType(node.ref.type) + ' (non disponibile)'}
        {changed ? ' · modificato' : ''}
      </div>
      {(!def || missingMain) && (
        <span class="warn-dot" title={!def ? 'Tipo non presente in questo NiFi' : 'Nessuna relationship principale'}>
          !
        </span>
      )}
      <Notes node={node} ctx={ctx} below={notesBelow} />
    </div>
  );
}

export function ChainView({ chainId, chain, ctx }: { chainId: string; chain: FlowNode[]; ctx: ChainCtx }) {
  const ins = (i: number) => () => ctx.onInsert(chainId, i);
  const last = chain[chain.length - 1];
  const endLabel =
    last && last.kind !== 'processor' && last.goto
      ? 'continua altrove'
      : ctx.draft.endOfChain === 'funnel'
        ? 'fine: funnel'
        : ctx.draft.endOfChain === 'terminate'
          ? 'fine: termina'
          : 'fine: aperta';
  // Griglia a due colonne: a sinistra la catena (sempre allineata), a destra i rami del nodo sulla stessa riga.
  return (
    <div class="chain">
      {chain.map((node, i) => {
        const branches = branchesOf(node);
        return (
          <Fragment key={node.uid}>
            {i > 0 && (
              <div class="c1">
                <Link label={mainLabel(chain[i - 1])} onInsert={ins(i)} />
              </div>
            )}
            <div class={'c1' + (branches.length ? ' fill' : '')}>
              <Card node={node} ctx={ctx} notesBelow={branches.length > 0} />
              {/* Accanto ai rami la riga è più alta del box: la linea principale continua fino al prossimo nodo. */}
              {branches.length > 0 && <div class="stem" />}
              {node.kind === 'group' && ctx.openGroups.has(node.uid) && (
                <div class="group-box">
                  <div class="group-label">in ↓</div>
                  <ScopeView scopeUid={node.uid} chainId={node.uid} chain={node.chain} lanes={node.lanes} ctx={ctx} />
                </div>
              )}
            </div>
            {branches.length > 0 && (
              <div class="c2 branches">
                {branches.map((b) => (
                  <div class="branch" key={b.uid}>
                    <BranchHead node={node} b={b} ctx={ctx} />
                    <ChainView chainId={b.uid} chain={b.chain} ctx={ctx} />
                  </div>
                ))}
              </div>
            )}
          </Fragment>
        );
      })}
      <div class="c1">
        {chain.length > 0 && <Link label={mainLabel(last)} />}
        <button class="plus" title={`Aggiungi un processor, un funnel o un process group (${endLabel})`} onClick={ins(chain.length)}>
          +
        </button>
        <div class="dots" title={endLabel}>
          ⋯
        </div>
      </div>
    </div>
  );
}

/** Uno scope (la bozza o l'interno di un gruppo): catena principale più eventuali altri ingressi. */
export function ScopeView({
  scopeUid,
  chainId,
  chain,
  lanes,
  ctx,
  ports,
}: {
  scopeUid: string;
  chainId: string;
  chain: FlowNode[];
  lanes: Lane[];
  ctx: ChainCtx;
  /** Porte del process group legato (solo per il livello più alto). */
  ports?: RootPorts;
}) {
  return (
    <div class="scope">
      {ports?.in !== undefined && <div class="lane-head port-head">{`⇥ porta "${ports.in}"`}</div>}
      <ChainView chainId={chainId} chain={chain} ctx={ctx} />
      {lanes.map((l, i) => (
        <div class="lane" key={l.uid}>
          <div class="lane-head">{l.port !== undefined ? `⇥ porta "${l.port}"` : `ingresso ${i + 2}`}</div>
          <ChainView chainId={l.uid} chain={l.chain} ctx={ctx} />
        </div>
      ))}
      {chain.length > 0 && (
        <button
          class="add-lane"
          title="Un'altra catena che parte per conto suo (es. un'altra sorgente)"
          onClick={() => ctx.onAddLane(scopeUid)}
        >
          + ingresso
        </button>
      )}
      {(ports?.outs ?? []).map((x) => (
        <div class="lane-head port-head" key={x.uid} title="Porta di uscita del process group: ci si arriva con un &quot;vai a&quot; o da un gestore">
          {`⇤ porta "${x.name}"`}
          {portUsers(ctx.draft, x.uid)}
        </div>
      ))}
    </div>
  );
}

/** Chi arriva a una porta di uscita: gestori e "vai a". */
function portUsers(draft: StructureDraft, uid: string): string {
  const from = draft.sinks.filter((s) => s.goto === uid).map((s) => s.name);
  walkDraft(draft, (n) => {
    if (n.kind === 'processor' ? Object.values(n.overrides).some((a) => a.kind === 'link' && a.uid === uid) : n.goto === uid) from.push(n.name);
  });
  return from.length ? ` ← ${from.join(', ')}` : ' (nessuno ci arriva)';
}

/** Collegamenti a gomito tra un processor e i suoi rami, misurati sul DOM dopo il render. */
export function BranchWires({ root, zoom = 1 }: { root: { current: HTMLElement | null }; zoom?: number }) {
  const [paths, setPaths] = useState('');
  const measure = () => {
    const el = root.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const out: string[] = [];
    el.querySelectorAll<HTMLElement>('[data-branch-of]').forEach((pill) => {
      const src = el.querySelector<HTMLElement>(`.card[data-uid="${pill.dataset.branchOf}"]`);
      if (!src) return;
      const a = src.getBoundingClientRect();
      const b = pill.getBoundingClientRect();
      // Le misure sono a schermo: con lo zoom vanno riportate alle coordinate del disegno.
      const x0 = (a.right - box.left) / zoom;
      const y0 = (a.top + a.height / 2 - box.top) / zoom;
      const x1 = (b.left + b.width / 2 - box.left) / zoom;
      const y1 = (b.top - box.top) / zoom;
      out.push(`M${x0},${y0} H${x1 - 8} Q${x1},${y0} ${x1},${y0 + 8} V${y1}`);
    });
    const next = out.join(' ');
    setPaths((cur) => (cur === next ? cur : next));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    if (!root.current) return;
    const ro = new ResizeObserver(measure);
    ro.observe(root.current);
    return () => ro.disconnect();
  }, []);
  return (
    <svg class="wires">
      <path d={paths} fill="none" stroke="#8a989f" stroke-width="2" />
    </svg>
  );
}
