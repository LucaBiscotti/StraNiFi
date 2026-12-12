// Life, "Copia configurazione": le property di un processor si incollano su altri processor dello stesso tipo.
// Il sorgente resta scelto mentre si passa da un processor all'altro, così si può copiare da A e incollare su B, C…

import { useState } from 'preact/hooks';
import type { Catalog } from '../../nifi/catalog.ts';
import { shortType } from '../../nifi/types.ts';
import { copyKeys, copyProps, sameTypeTargets } from '../../model/copy-props.ts';
import { findNode, type ProcessorNode, type StructureDraft } from '../../model/structure.ts';

interface Props {
  draft: StructureDraft;
  catalog: Catalog;
  node: ProcessorNode;
  update: (fn: (d: StructureDraft) => void) => void;
}

export function CopyProps({ draft, catalog, node, update }: Props) {
  const [srcUid, setSrcUid] = useState<string | undefined>(undefined);
  const [offTargets, setOffTargets] = useState<string[]>([]);
  const [offKeys, setOffKeys] = useState<string[]>([]);
  const [done, setDone] = useState<number | null>(null);

  const src = srcUid ? findNode(draft, srcUid)?.node : undefined;
  const from = src?.kind === 'processor' ? src : undefined;
  const start = () => {
    setSrcUid(node.uid);
    setOffTargets([]);
    setOffKeys([]);
    setDone(null);
  };

  if (!from) {
    return (
      <div class="copy-props">
        <h3>Copia configurazione</h3>
        <p class="muted">Copia le property di un processor e incollale su altri processor dello stesso tipo.</p>
        <button class="btn small" onClick={start}>
          {`Copia da «${node.name}»`}
        </button>
      </div>
    );
  }

  const targets = sameTypeTargets(draft, from);
  const chosen = targets.filter((t) => !offTargets.includes(t.uid));
  const info = copyKeys(from, undefined, catalog).map((k) => ({
    ...k,
    // Quanti dei processor scelti hanno già un valore diverso: se nessuno, la property non serve.
    diff: chosen.filter((t) => t.properties[k.key] !== k.value).length,
  }));
  const keysToCopy = info.filter((k) => !k.sensitive && k.diff > 0 && !offKeys.includes(k.key)).map((k) => k.key);
  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div class="copy-props">
      <h3>Copia configurazione</h3>
      <div class="row">
        <span class="grow">{`Sorgente: ${from.name}`}</span>
        <button class="btn small" onClick={() => setSrcUid(undefined)}>
          Annulla
        </button>
      </div>
      {targets.length === 0 ? (
        <div class="hint">{`Nessun altro processor di tipo ${catalog.processor(from.ref)?.shortName ?? shortType(from.ref.type)} nella bozza.`}</div>
      ) : (
        <>
          <div class="muted">Processor di destinazione</div>
          {targets.map((t) => (
            <label class="check" key={t.uid}>
              <input type="checkbox" checked={!offTargets.includes(t.uid)} onChange={() => toggle(offTargets, setOffTargets, t.uid)} />
              {t.name}
            </label>
          ))}
          <div class="muted">Property da copiare</div>
          {info.map((k) => {
            const off = k.sensitive || k.diff === 0;
            return (
              <label class="check" key={k.key}>
                <input
                  type="checkbox"
                  disabled={off}
                  checked={!off && !offKeys.includes(k.key)}
                  onChange={() => toggle(offKeys, setOffKeys, k.key)}
                />
                {k.key}
                {k.sensitive ? <span class="muted"> · sensibile: non si copia</span> : k.diff === 0 ? <span class="muted"> · già uguale</span> : null}
              </label>
            );
          })}
          <div class="row">
            <button
              class="btn primary small"
              disabled={!chosen.length || !keysToCopy.length}
              onClick={() => {
                const ids = chosen.map((t) => t.uid);
                update((d) => copyProps(d, catalog, from.uid, ids, keysToCopy));
                setDone(ids.length);
              }}
            >
              {`Incolla su ${chosen.length} processor`}
            </button>
          </div>
          {done !== null && <div class="muted">{`Property incollate su ${done} processor.`}</div>}
        </>
      )}
    </div>
  );
}
