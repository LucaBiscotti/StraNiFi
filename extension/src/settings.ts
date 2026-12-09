// Impostazioni di StraNiFi: valgono per tutte le istanze di NiFi, salvate in chrome.storage.local.

import { useEffect, useState } from 'preact/hooks';

export type Lang = 'it' | 'en';
export type AiOpen = 'tab' | 'window' | 'link';

export interface Settings {
  /** Lingua dell'interfaccia. */
  lang: Lang;
  /** Chiude Processor X dopo una creazione o un aggiornamento riusciti. */
  autoClose: boolean;
  /** Structure: simbolo dello stato su NiFi (avviato, fermo, disabilitato) sui box dei processor. */
  showRunState: boolean;
  /** Nasconde i processor disabilitati su NiFi (disegno di Structure, elenchi di Autostrade e di Processor e code). */
  hideDisabled: boolean;
  /** Highway: quanti processor provati di recente mettere in cima all'elenco (0 = nessuno). */
  recentCount: number;
  /** Highway: tempo massimo predefinito di un test nuovo, in secondi. */
  defaultTimeoutSec: number;
  /**
   * nifAI, chat di Claude/ChatGPT/Gemini: scheda nuova, finestra normale (fuori dall'incognito) o nessuna apertura
   * (solo il collegamento da copiare).
   */
  aiOpen: AiOpen;
  /** nifAI: indirizzo del modello collegato (Ollama, LM Studio, servizio interno); vuoto = solo copia e incolla. */
  aiUrl: string;
  /** nifAI: nome del modello. */
  aiModel: string;
  /** nifAI: chiave, solo se il servizio interno la chiede. */
  aiKey: string;
  /** "View content" di NiFi aperto subito con il visualizzatore di StraNiFi (altrimenti solo un bottone). */
  viewer: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  lang: 'it',
  autoClose: false,
  showRunState: true,
  hideDisabled: false,
  aiOpen: 'tab',
  recentCount: 5,
  defaultTimeoutSec: 30,
  aiUrl: '',
  aiModel: '',
  aiKey: '',
  viewer: true,
};

const KEY = 'stranifi:settings';

/** Corregge valori mancanti o fuori scala (impostazioni salvate da versioni precedenti o modificate a mano). */
export function normalizeSettings(raw: unknown): Settings {
  const s = { ...DEFAULT_SETTINGS, ...((raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>) };
  return {
    lang: s.lang === 'en' ? 'en' : 'it',
    autoClose: !!s.autoClose,
    showRunState: s.showRunState !== false,
    hideDisabled: !!s.hideDisabled,
    aiOpen: s.aiOpen === 'window' || s.aiOpen === 'link' ? s.aiOpen : 'tab',
    recentCount: Math.max(0, Math.min(50, Math.floor(Number(s.recentCount) || 0))),
    defaultTimeoutSec: Math.max(5, Math.min(600, Math.floor(Number(s.defaultTimeoutSec) || 30))),
    aiUrl: typeof s.aiUrl === 'string' ? s.aiUrl.trim() : '',
    aiModel: typeof s.aiModel === 'string' ? s.aiModel.trim() : '',
    aiKey: typeof s.aiKey === 'string' ? s.aiKey.trim() : '',
    viewer: s.viewer !== false,
  };
}

let current: Settings = DEFAULT_SETTINGS;
const listeners = new Set<(s: Settings) => void>();

export const getSettings = () => current;

export async function loadSettings(): Promise<Settings> {
  try {
    const res = await chrome.storage.local.get(KEY);
    current = normalizeSettings(res[KEY]);
  } catch {
    current = DEFAULT_SETTINGS;
  }
  for (const l of listeners) l(current);
  return current;
}

export function saveSettings(next: Partial<Settings>) {
  current = normalizeSettings({ ...current, ...next });
  for (const l of listeners) l(current);
  try {
    chrome.storage.local.set({ [KEY]: current }).catch(() => {});
  } catch {
    /* fuori dall'estensione (test) */
  }
}

/** Il modello collegato, se le impostazioni ne indicano uno. */
export const aiLinkOf = (s: Settings) => (s.aiUrl && s.aiModel ? { url: s.aiUrl, model: s.aiModel, key: s.aiKey || undefined } : undefined);

export function onSettings(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useSettings(): Settings {
  const [s, set] = useState(current);
  useEffect(() => onSettings(set), []);
  return s;
}
