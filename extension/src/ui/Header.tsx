import type { UiAdapter } from '../adapters/adapter.ts';
import type { NiFiInfo } from '../nifi/detect.ts';
import { useState } from 'preact/hooks';
import { Icon } from './icons.tsx';
import { SettingsPanel } from './Settings.tsx';

export function Header({ title, svg, info, adapter, onClose, children }: {
  title: string;
  svg: string;
  info: NiFiInfo;
  adapter: UiAdapter;
  onClose: () => void;
  children?: preact.ComponentChildren;
}) {
  const [settings, setSettings] = useState(false);
  return (
    <div class="dlg-head">
      <div class="dlg-title">
        <Icon svg={svg} /> {title}
      </div>
      {children}
      <div class="spacer" />
      <span class={'badge' + (adapter.supported ? '' : ' exp')} title={adapter.supported ? '' : 'Versione supportata in via sperimentale'}>
        NiFi {info.version}
        {adapter.supported ? '' : ' · sperimentale'}
      </span>
      <button class="close gear" title="Impostazioni" onClick={() => setSettings(true)}>
        ⚙
      </button>
      <button class="close" title="Chiudi (Esc)" onClick={onClose}>
        ×
      </button>
      {settings && <SettingsPanel onClose={() => setSettings(false)} />}
    </div>
  );
}
