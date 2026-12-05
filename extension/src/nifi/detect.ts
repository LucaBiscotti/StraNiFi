import { NiFiApi, NiFiError } from './api.ts';

export interface NiFiInfo {
  version: string;
  major: number;
  minor: number;
}

export type Detection =
  | { state: 'ready'; info: NiFiInfo }
  | { state: 'login' } // NiFi c'è ma l'utente non ha ancora fatto login
  | { state: 'absent' }; // non è una pagina NiFi

export function parseVersion(version: string): NiFiInfo {
  const [major, minor] = version.split(/[.-]/).map((p) => parseInt(p, 10));
  return { version, major: major || 0, minor: minor || 0 };
}

export async function detectNiFi(api: NiFiApi): Promise<Detection> {
  try {
    const res = await api.get<{ about: { version: string } }>('/flow/about');
    return { state: 'ready', info: parseVersion(res.about.version) };
  } catch (e) {
    if (e instanceof NiFiError && (e.status === 401 || e.status === 403)) return { state: 'login' };
    return { state: 'absent' };
  }
}
