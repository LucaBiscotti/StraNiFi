// SINGLE: property del processor da provare. Le modifiche valgono solo per il test (sulla copia);
// "Salva nel processor" le scrive sul processor vero.

import { useState } from 'preact/hooks';
import type { UiAdapter } from '../../adapters/adapter.ts';
import { propOverrides, type HwNode, type HwTest } from '../../model/highway.ts';
import { newProcessorNode, type ProcessorNode } from '../../model/structure.ts';
import type { NiFiApi } from '../../nifi/api.ts';
import type { Catalog } from '../../nifi/catalog.ts';
import { PropertyForm } from '../life/fields.tsx';

type UpdateTest = (fn: (t: HwTest) => void) => void;

/** Processor "finto" per riusare i campi di Life: property attuali con sopra quelle cambiate per il test. */
function holderOf(node: HwNode, test: HwTest): ProcessorNode {
  const h = newProcessorNode({ type: node.type!, bundle: node.bundle }, node.rels, node.name);
  const props: Record<string, string> = {};
  for (const [k, v] of Object.entries(node.properties ?? {})) if (v !== null && v !== undefined) props[k] = v;
  for (const [k, v] of Object.entries(test.props ?? {})) {
    if (v === null) delete props[k];
    else props[k] = v;
  }
  h.properties = props;
  h.touched = Object.keys(test.props ?? {});
  return h;
}

export function PropsEditor({ node, test, update, catalog, api, adapter, onSaved }: {
  node: HwNode;
  test: HwTest;
  update: UpdateTest;
  catalog: Catalog;
  api: NiFiApi;
  adapter: UiAdapter;
  /** Dopo il salvataggio sul processor vero: rilegge il flusso. */
  onSaved: () => Promise<void>;
}) {
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const def = catalog.processor({ type: node.type!, bundle: node.bundle });
  const holder = holderOf(node, test);
  const changed = Object.keys(test.props ?? {});
  const edit = (fn: (n: ProcessorNode) => void) => {
    const next = structuredClone(holder);
    fn(next);
    update((t) => {
      const o = propOverrides(node.properties ?? {}, next.properties);
      t.props = Object.keys(o).length ? o : undefined;
    });
  };

  const save = async () => {
    setBusy('Salvo nel processor…');
    setMsg(null);
    try {
      const cur = await api.get(`/processors/${node.id}`);
      if (cur.component.state === 'RUNNING') throw new Error('Il processor è in esecuzione su NiFi: fermalo prima di salvare.');
      await api.put(`/processors/${node.id}`, {
        revision: { ...cur.revision, clientId: api.clientId },
        component: { id: node.id, config: { properties: test.props } },
      });
      update((t) => (t.props = undefined));
      await onSaved();
      await adapter.refreshCanvas();
      setMsg({ ok: true, text: `Salvate ${changed.length} property in "${node.name}".` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy('');
    }
  };

  return (
    <div class="hw-props">
      <div class="box">
        Le modifiche qui valgono <b>solo per il test</b>: il processor vero resta com'è finché non premi "Salva nel processor".
        <div class="row" style={{ marginTop: '8px' }}>
          <span class="grow muted">{changed.length ? `${changed.length} property cambiate per il test: ${changed.join(', ')}` : 'Nessuna property cambiata.'}</span>
          <button class="btn small" disabled={!changed.length || !!busy} onClick={() => update((t) => (t.props = undefined))}>
            Annulla modifiche
          </button>
          <button class="btn small primary" disabled={!changed.length || !!busy} onClick={save}>
            {busy || 'Salva nel processor'}
          </button>
          <button class="btn small" title="Mostra il processor sul canvas di NiFi" onClick={() => adapter.showComponent(node.groupId, node.id)}>
            Mostra in NiFi
          </button>
        </div>
        {msg && <div class={msg.ok ? 'ok small-msg' : 'error small-msg'}>{msg.text}</div>}
      </div>
      <PropertyForm node={holder} def={def} edit={edit} />
    </div>
  );
}
