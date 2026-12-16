// Bozze salvate in chrome.storage.local, una per istanza NiFi (origin).

import { sanitizeAiTexts, type AiTexts } from './model/ai-texts.ts';
import type { FlowTree } from './model/compare.ts';
import { persistableTests, type HwTest } from './model/highway.ts';
import { migrateDraft, type StructureDraft } from './model/structure.ts';

const key = () => `stranifi:draft:${location.origin}`;

export async function loadDraft(): Promise<StructureDraft | undefined> {
  try {
    const res = await chrome.storage.local.get(key());
    return migrateDraft(res[key()]);
  } catch {
    return undefined;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
export function saveDraft(draft: StructureDraft) {
  clearTimeout(timer);
  timer = setTimeout(() => {
    chrome.storage.local.set({ [key()]: draft }).catch(() => {});
  }, 300);
}

// Testi per nifAI e Autostrade ("cosa ti aspettavi", richiesta, risposta incollata): restano anche dopo la chiusura
// della finestra. Caricati una volta (loadAiTexts, all'avvio della UI) e tenuti in memoria: aiTextsNow() è sincrono.
const aiKey = () => `stranifi:ai-text:${location.origin}`;
let aiTexts: AiTexts | undefined;

export async function loadAiTexts(): Promise<void> {
  if (aiTexts) return;
  try {
    const res = await chrome.storage.local.get(aiKey());
    aiTexts = aiTexts ?? sanitizeAiTexts(res[aiKey()]);
  } catch {
    aiTexts = aiTexts ?? {};
  }
}

export function aiTextsNow(): AiTexts {
  return aiTexts ?? {};
}

let aiTimer: ReturnType<typeof setTimeout> | undefined;
export function setAiTexts(next: AiTexts) {
  aiTexts = next;
  clearTimeout(aiTimer);
  aiTimer = setTimeout(() => {
    chrome.storage.local.set({ [aiKey()]: aiTexts }).catch(() => {});
  }, 300);
}

// Process group salvati per "Confronta": una chiave sola per tutte le istanze, così si confronta DEV con PROD.
const compareKey = 'stranifi:compare';
export const MAX_COMPARE_SAVES = 20;

export interface CompareSave {
  id: string;
  name: string;
  origin: string;
  date: string;
  tree: FlowTree;
}

export async function loadCompareSaves(): Promise<CompareSave[]> {
  try {
    const res = await chrome.storage.local.get(compareKey);
    return Array.isArray(res[compareKey]) ? (res[compareKey] as CompareSave[]) : [];
  } catch {
    return [];
  }
}

export async function saveCompareSaves(list: CompareSave[]): Promise<void> {
  await chrome.storage.local.set({ [compareKey]: list.slice(0, MAX_COMPARE_SAVES) });
}

// Resoconti dei test di Autostrade salvati in Markdown: una chiave sola, i più recenti in cima.
const reportsKey = 'stranifi:highway-reports';
export const MAX_HW_REPORTS = 30;

export interface HwReport {
  id: string;
  title: string;
  /** Ora di fine del test (ms). */
  at: number;
  origin: string;
  md: string;
}

export async function loadHwReports(): Promise<HwReport[]> {
  try {
    const res = await chrome.storage.local.get(reportsKey);
    return Array.isArray(res[reportsKey]) ? (res[reportsKey] as HwReport[]) : [];
  } catch {
    return [];
  }
}

export async function saveHwReports(list: HwReport[]): Promise<void> {
  await chrome.storage.local.set({ [reportsKey]: list.slice(0, MAX_HW_REPORTS) });
}

// Test di Highway: uno per processor (SINGLE) e uno per process group (FLOW).
const hwKey = () => `stranifi:highway:${location.origin}`;

export async function loadHighwayTests(): Promise<Record<string, HwTest>> {
  try {
    const res = await chrome.storage.local.get(hwKey());
    return (res[hwKey()] as Record<string, HwTest>) ?? {};
  } catch {
    return {};
  }
}

let hwTimer: ReturnType<typeof setTimeout> | undefined;
export function saveHighwayTests(tests: Record<string, HwTest>) {
  clearTimeout(hwTimer);
  hwTimer = setTimeout(() => {
    chrome.storage.local.set({ [hwKey()]: persistableTests(tests) }).catch(() => {});
  }, 300);
}
