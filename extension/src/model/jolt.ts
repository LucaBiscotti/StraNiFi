// Ponte con il Jolt playground di jolt-guide: link #s=<base64url(JSON)> con dsl, spec, input, expected.

export const PLAYGROUND_URL = 'https://lucabiscotti.github.io/jolt-guide.github.io/playground.html';

// NiFi e playground chiamano "Cardinality" in due modi diversi.
const TO_PLAYGROUND: Record<string, string> = { 'jolt-transform-card': 'jolt-transform-cardinality' };
const FROM_PLAYGROUND: Record<string, string> = { 'jolt-transform-cardinality': 'jolt-transform-card' };

export interface JoltState {
  dsl: string; // valore NiFi della property "jolt-transform"
  spec: string;
  input?: string;
  expected?: string;
}

function b64encode(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64decode(s: string): string {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function playgroundLink(st: JoltState): string {
  const data = {
    dsl: TO_PLAYGROUND[st.dsl] ?? st.dsl,
    spec: st.spec,
    input: st.input ?? '',
    expected: st.expected ?? '',
  };
  return `${PLAYGROUND_URL}#s=${b64encode(JSON.stringify(data))}`;
}

/** Legge un link "Copy link" del playground. */
export function readPlaygroundLink(link: string): JoltState | undefined {
  const m = link.trim().match(/[#&]s=([A-Za-z0-9_\-]+)/);
  if (!m) return undefined;
  try {
    const d = JSON.parse(b64decode(m[1]));
    if (typeof d !== 'object' || d === null) return undefined;
    const asText = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    return {
      dsl: FROM_PLAYGROUND[d.dsl] ?? d.dsl ?? 'jolt-transform-chain',
      spec: asText(d.spec),
      input: asText(d.input),
      expected: asText(d.expected),
    };
  } catch {
    return undefined;
  }
}

/** Endpoint dell'interfaccia "Advanced" di JoltTransformJSON: esegue la trasformazione con il Jolt vero di NiFi. */
export const nifiJoltPath = (version: string) => `/nifi-jolt-transform-json-ui-${version}/api/standard/transformjson/execute`;

interface PostAt {
  postAt(path: string, body: unknown): Promise<string>;
}

/** Prova la spec con il Jolt di NiFi (stessa sessione dell'utente): restituisce l'output o un errore leggibile. */
export async function runOnNiFi(api: PostAt, version: string, dsl: string, spec: string, input: string, attributes: Record<string, string> = {}): Promise<unknown> {
  try {
    const text = await api.postAt(nifiJoltPath(version), {
      transform: dsl,
      specification: spec,
      input,
      customClass: null,
      modules: null,
      // Attributi con cui NiFi valuta l'Expression Language della spec (usati dal tester dell'EL).
      expressionLanguageAttributes: attributes,
    });
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  } catch (e) {
    const body = (e as { body?: string }).body;
    throw new Error(body && body.length < 600 && !body.includes('<html') ? body : (e as Error).message.slice(0, 300));
  }
}
