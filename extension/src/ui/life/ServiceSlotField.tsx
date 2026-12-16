// Life: una property di tipo controller service. Si sceglie a quale servizio punta (della bozza, già su NiFi o nuovo)
// e lo si modifica qui sotto, senza passare da Boring stuff.

import { useState } from 'preact/hooks';
import { serviceNodeFromSnap, slotTarget } from '../../model/boring.ts';
import type { ProcessorNode } from '../../model/structure.ts';
import type { PropDesc } from '../../nifi/catalog.ts';
import { ServiceEditor, ServiceSelect, type ServicesProps } from '../boring/ServicesPanel.tsx';

export type LifeServices = Omit<ServicesProps, 'selected' | 'setSelected'>;

export function ServiceSlotField({ node, desc, ctx }: { node: ProcessorNode; desc: PropDesc; ctx: LifeServices }) {
  const [open, setOpen] = useState(false);
  const props: ServicesProps = { ...ctx, selected: undefined, setSelected: (uid) => setOpen(!!uid) };
  const value = node.properties[desc.name];
  const t = slotTarget(value, ctx.draft, ctx.existing);
  const bringIn = () =>
    ctx.update((d) => {
      if (t.kind !== 'existing') return;
      const s = t.service;
      const inherited = s.groupId !== ctx.home ? (ctx.groupNames[s.groupId] ?? 'superiore') : undefined;
      d.services.push(serviceNodeFromSnap(d, s, ctx.catalog, inherited));
    });
  return (
    <div class="prop">
      <div class="prop-name" title={desc.description}>
        {desc.displayName}
        {desc.required && <span class="req">*</span>}
      </div>
      <div class="row">
        <ServiceSelect
          slot={{ owner: 'processor', ownerUid: node.uid, desc, api: desc.typeProvidedByValue!.type, value }}
          props={props}
        />
        {t.kind === 'draft' && (
          <button class={'btn small' + (open ? ' on' : '')} onClick={() => setOpen(!open)}>
            {open ? 'Chiudi' : 'Modifica'}
          </button>
        )}
        {t.kind === 'existing' && (
          <button
            class="btn small"
            title="Porta il servizio nella bozza per modificarlo: le modifiche vanno su NiFi con Applica"
            onClick={() => {
              bringIn();
              setOpen(true);
            }}
          >
            Modifica
          </button>
        )}
      </div>
      {open && t.kind === 'draft' && (
        <div class="svc-inline">
          <ServiceEditor key={t.service.uid} svc={t.service} props={props} />
        </div>
      )}
    </div>
  );
}
