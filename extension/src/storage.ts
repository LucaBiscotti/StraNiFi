// Bozze salvate in chrome.storage.local, una per istanza NiFi (origin).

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
