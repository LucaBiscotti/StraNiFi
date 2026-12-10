// Bozze salvate in chrome.storage.local, una per istanza NiFi (origin).

import { sanitizeAiTexts, type AiTexts } from './model/ai-texts.ts';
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
