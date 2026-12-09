// Catalogo dei componenti disponibili, letto da /flow/runtime-manifest
// (presente sia in NiFi 1.x recenti sia in 2.x, stesso formato).

import type { NiFiApi } from './api.ts';
import { shortType, type Bundle, type TypeRef } from './types.ts';

export interface AllowableValue {
  value: string;
  displayName?: string;
  description?: string;
}

export interface PropDesc {
  name: string;
  displayName: string;
  description?: string;
  defaultValue?: string;
  required: boolean;
  sensitive: boolean;
  expressionLanguageScope?: string;
  allowableValues?: AllowableValue[];
  typeProvidedByValue?: Bundle & { type: string };
  dynamic?: boolean;
  /** Ha senso solo se queste property hanno un valore (fra quelli indicati, se ci sono). Tutte insieme. */
  dependencies?: { name: string; values?: string[] }[];
}

export interface RelDesc {
  name: string;
  description?: string;
}

export interface ProcDef {
  type: string;
  bundle: Bundle;
  shortName: string;
  description: string;
  tags: string[];
  relationships: RelDesc[];
  supportsDynamicRelationships: boolean;
  dynamicRelationship?: RelDesc;
  supportsDynamicProperties: boolean;
  inputRequirement?: 'INPUT_REQUIRED' | 'INPUT_ALLOWED' | 'INPUT_FORBIDDEN';
  propertyDescriptors: PropDesc[];
  supportedSchedulingStrategies: string[];
  defaultSchedulingStrategy?: string;
  defaultSchedulingPeriodBySchedulingStrategy: Record<string, string>;
  /** Catalogo di riserva: dettagli (property, relationship…) non ancora letti da NiFi. */
  pending?: boolean;
}

export interface ServiceDef {
  type: string;
  bundle: Bundle;
  shortName: string;
  description: string;
  tags: string[];
  propertyDescriptors: PropDesc[];
  providedApis: (Bundle & { type: string })[];
  supportsDynamicProperties: boolean;
  /** Catalogo di riserva: dettagli non ancora letti da NiFi. */
  pending?: boolean;
}

/** Quello che serve al modello per ragionare su un processor (permette test senza NiFi). */
export interface CatalogLike {
  processor(
    ref: TypeRef,
  ):
    | (Pick<ProcDef, 'type' | 'relationships' | 'inputRequirement' | 'supportsDynamicRelationships'> & {
        bundle?: Bundle;
        propertyDescriptors?: PropDesc[];
      })
    | undefined;
  /** Descrittori di un controller service (facoltativo: i test del modello ne fanno a meno). */
  service?(ref: TypeRef): Pick<ServiceDef, 'type' | 'propertyDescriptors'> | undefined;
}

const sameBundle = (a?: Bundle, b?: Bundle) =>
  !!a && !!b && a.group === b.group && a.artifact === b.artifact && a.version === b.version;

export class Catalog implements CatalogLike {
  private byType = new Map<string, ProcDef[]>();
  private svcByType = new Map<string, ServiceDef[]>();
  readonly processors: ProcDef[];
  readonly services: ServiceDef[];
  /**
   * Errore di /flow/runtime-manifest quando il catalogo è quello di riserva (elenco dei tipi senza dettagli,
   * completati un tipo alla volta da catalog-details.ts). Undefined se il manifest è stato letto.
   */
  readonly manifestError?: string;

  constructor(processors: ProcDef[], services: ServiceDef[], manifestError?: string) {
    this.processors = processors;
    this.services = services;
    this.manifestError = manifestError;
    for (const p of processors) {
      const list = this.byType.get(p.type) ?? [];
      list.push(p);
      this.byType.set(p.type, list);
    }
    this.processors.sort((a, b) => a.shortName.localeCompare(b.shortName));
    for (const s of services) {
      const list = this.svcByType.get(s.type) ?? [];
      list.push(s);
      this.svcByType.set(s.type, list);
    }
    this.services.sort((a, b) => a.shortName.localeCompare(b.shortName));
  }

  service(ref: TypeRef): ServiceDef | undefined {
    const list = this.svcByType.get(ref.type);
    if (!list?.length) return undefined;
    return list.find((s) => sameBundle(s.bundle, ref.bundle)) ?? list[list.length - 1];
  }

  /** Tipi di controller service che implementano un'interfaccia (es. RecordReaderFactory), uno per tipo. */
  servicesProviding(apiType: string): ServiceDef[] {
    const seen = new Set<string>();
    const out: ServiceDef[] = [];
    for (const s of this.services) {
      if (!s.providedApis.some((a) => a.type === apiType) || seen.has(s.type)) continue;
      seen.add(s.type);
      out.push(this.service({ type: s.type })!);
    }
    return out;
  }

  processor(ref: TypeRef): ProcDef | undefined {
    const list = this.byType.get(ref.type);
    if (!list?.length) return undefined;
    return list.find((p) => sameBundle(p.bundle, ref.bundle)) ?? list[list.length - 1];
  }

  /** Cerca per nome breve, tag e descrizione; tutti i termini devono comparire. */
  searchProcessors(query: string, limit = 80): ProcDef[] {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return this.processors.slice(0, limit);
    const scored: { p: ProcDef; score: number }[] = [];
    for (const p of this.processors) {
      const name = p.shortName.toLowerCase();
      const tags = p.tags.join(' ').toLowerCase();
      const desc = p.description.toLowerCase();
      let score = 0;
      let all = true;
      for (const t of terms) {
        if (name.startsWith(t)) score += 6;
        else if (name.includes(t)) score += 4;
        else if (tags.includes(t)) score += 2;
        else if (desc.includes(t)) score += 1;
        else {
          all = false;
          break;
        }
      }
      if (all) scored.push({ p, score });
    }
    scored.sort((a, b) => b.score - a.score || a.p.shortName.localeCompare(b.p.shortName));
    return scored.slice(0, limit).map((s) => s.p);
  }

  /** Tipi con lo stesso nome breve in più bundle: serve per mostrare il bundle solo quando conta. */
  isAmbiguous(type: string) {
    return (this.byType.get(type)?.length ?? 0) > 1;
  }

  /** Nuovo catalogo con le definizioni complete al posto di quelle in attesa (stesso tipo e bundle). */
  withDetails(procs: ProcDef[], svcs: ServiceDef[]): Catalog {
    if (!procs.length && !svcs.length) return this;
    const swap = <T extends { type: string; bundle: Bundle }>(list: T[], fresh: T[]) => {
      const byKey = new Map(fresh.map((d) => [defKey(d), d]));
      return list.map((d) => byKey.get(defKey(d)) ?? d);
    };
    return new Catalog(swap(this.processors, procs), swap(this.services, svcs), this.manifestError);
  }
}

/** Chiave di un tipo in un bundle preciso. */
export const defKey = (d: { type: string; bundle?: Bundle }) =>
  `${d.bundle?.group}:${d.bundle?.artifact}:${d.bundle?.version}:${d.type}`;

function toProps(raw: any): PropDesc[] {
  if (!raw) return [];
  const values: any[] = Array.isArray(raw) ? raw : Object.values(raw);
  return values.map((d) => ({
    name: d.name,
    displayName: d.displayName ?? d.name,
    description: d.description,
    defaultValue: d.defaultValue,
    required: !!d.required,
    sensitive: !!d.sensitive,
    expressionLanguageScope: d.expressionLanguageScope,
    allowableValues: d.allowableValues,
    typeProvidedByValue: d.typeProvidedByValue,
    dynamic: !!d.dynamic,
    dependencies: d.dependencies?.length
      ? d.dependencies.map((x: any) => ({ name: x.propertyName, values: x.dependentValues?.length ? x.dependentValues : undefined }))
      : undefined,
  }));
}

export function parseRuntimeManifest(json: any): Catalog {
  const manifest = json.runtimeManifest ?? json;
  const processors: ProcDef[] = [];
  const services: ServiceDef[] = [];
  for (const b of manifest.bundles ?? []) {
    const cm = b.componentManifest ?? {};
    for (const p of cm.processors ?? []) {
      processors.push({
        type: p.type,
        bundle: { group: p.group ?? b.group, artifact: p.artifact ?? b.artifact, version: p.version ?? b.version },
        shortName: shortType(p.type),
        description: p.typeDescription ?? '',
        tags: p.tags ?? [],
        relationships: (p.supportedRelationships ?? []).map((r: any) => ({ name: r.name, description: r.description })),
        supportsDynamicRelationships: !!p.supportsDynamicRelationships,
        dynamicRelationship: p.dynamicRelationship,
        supportsDynamicProperties: !!p.supportsDynamicProperties,
        inputRequirement: p.inputRequirement,
        propertyDescriptors: toProps(p.propertyDescriptors),
        supportedSchedulingStrategies: p.supportedSchedulingStrategies ?? ['TIMER_DRIVEN', 'CRON_DRIVEN'],
        defaultSchedulingStrategy: p.defaultSchedulingStrategy,
        defaultSchedulingPeriodBySchedulingStrategy: p.defaultSchedulingPeriodBySchedulingStrategy ?? {},
      });
    }
    for (const s of cm.controllerServices ?? []) {
      services.push({
        type: s.type,
        bundle: { group: s.group ?? b.group, artifact: s.artifact ?? b.artifact, version: s.version ?? b.version },
        shortName: shortType(s.type),
        description: s.typeDescription ?? '',
        tags: s.tags ?? [],
        propertyDescriptors: toProps(s.propertyDescriptors),
        providedApis: (s.providedApiImplementations ?? []).map((a: any) => ({ ...a })),
        supportsDynamicProperties: !!s.supportsDynamicProperties,
      });
    }
  }
  return new Catalog(processors, services);
}

// ---- Catalogo di riserva ----
// Se /flow/runtime-manifest fallisce (in NiFi 1.x basta un NAR con la documentazione illeggibile perché
// risponda 500), l'elenco dei tipi viene da /flow/processor-types e /flow/controller-service-types.
// Lì mancano property e relationship: catalog-details.ts le legge da un'istanza del componente.

const bundleOf = (b: any): Bundle => ({ group: b?.group, artifact: b?.artifact, version: b?.version });

/** Catalogo dagli elenchi dei tipi: tutte le definizioni sono "pending". */
export function parseTypeLists(procTypes: any, svcTypes: any, manifestError: string): Catalog {
  const processors: ProcDef[] = (procTypes?.processorTypes ?? []).map((t: any) => ({
    type: t.type,
    bundle: bundleOf(t.bundle),
    shortName: shortType(t.type),
    description: t.description ?? '',
    tags: [...(t.tags ?? [])],
    relationships: [],
    supportsDynamicRelationships: false,
    // finché non si sa, si accettano anche property non previste (come quando il tipo è sconosciuto)
    supportsDynamicProperties: true,
    propertyDescriptors: [],
    supportedSchedulingStrategies: ['TIMER_DRIVEN', 'CRON_DRIVEN'],
    defaultSchedulingPeriodBySchedulingStrategy: {},
    pending: true,
  }));
  const services: ServiceDef[] = (svcTypes?.controllerServiceTypes ?? []).map((t: any) => ({
    type: t.type,
    bundle: bundleOf(t.bundle),
    shortName: shortType(t.type),
    description: t.description ?? '',
    tags: [...(t.tags ?? [])],
    propertyDescriptors: [],
    providedApis: (t.controllerServiceApis ?? []).map((a: any) => ({ type: a.type, ...bundleOf(a.bundle) })),
    supportsDynamicProperties: true,
    pending: true,
  }));
  return new Catalog(processors, services, manifestError);
}

/** Descrittori come li restituisce NiFi su un componente (config.descriptors) -> formato del manifest. */
export function propsFromDescriptors(raw: any): PropDesc[] {
  return Object.values(raw ?? {}).map((d: any) => {
    const service = d.identifiesControllerService as string | undefined;
    return {
      name: d.name,
      displayName: d.displayName ?? d.name,
      description: d.description,
      defaultValue: d.defaultValue ?? undefined,
      required: !!d.required,
      sensitive: !!d.sensitive,
      expressionLanguageScope: d.expressionLanguageScope,
      // per i servizi NiFi elenca le istanze esistenti, non valori ammessi: non servono qui
      allowableValues:
        !service && d.allowableValues?.length
          ? d.allowableValues.map((a: any) => a.allowableValue ?? a).map((a: any) => ({ value: a.value, displayName: a.displayName, description: a.description }))
          : undefined,
      typeProvidedByValue: service ? { type: service, ...bundleOf(d.identifiesControllerServiceBundle) } : undefined,
      dynamic: !!d.dynamic,
      dependencies: d.dependencies?.length
        ? d.dependencies.map((x: any) => ({ name: x.propertyName, values: x.dependentValues?.length ? x.dependentValues : undefined }))
        : undefined,
    };
  });
}

export interface DocInfo {
  dynamicProperties: boolean;
  dynamicRelationship?: RelDesc;
}

const unescapeHtml = (s: string) =>
  s
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();

/**
 * Pagina di documentazione di un componente (/nifi-docs/components/…/index.html, generata da NiFi 1.x):
 * le uniche informazioni che un'istanza non dà sono le property e le relationship dinamiche.
 */
export function parseDocPage(html: string): DocInfo {
  const info: DocInfo = { dynamicProperties: /<h3>\s*Dynamic Properties:/i.test(html) };
  const rel = html.search(/<h3>\s*Dynamic Relationships:/i);
  if (rel >= 0) {
    const m = html.slice(rel).match(/<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
    info.dynamicRelationship = m ? { name: unescapeHtml(m[1]), description: unescapeHtml(m[2]) } : { name: '' };
  }
  return info;
}

/** Definizione completa da un processor creato (o esistente) in NiFi. */
export function procDefFromInstance(base: ProcDef, dto: any, doc?: DocInfo): ProcDef {
  const cfg = dto.config ?? {};
  const strategies = ['TIMER_DRIVEN', 'CRON_DRIVEN'];
  if (dto.supportsEventDriven) strategies.push('EVENT_DRIVEN');
  return {
    ...base,
    description: base.description || dto.description || '',
    relationships: (dto.relationships ?? []).map((r: any) => ({ name: r.name, description: r.description })),
    supportsDynamicRelationships: !!doc?.dynamicRelationship,
    dynamicRelationship: doc?.dynamicRelationship?.name ? doc.dynamicRelationship : undefined,
    // senza documentazione si resta permissivi
    supportsDynamicProperties: doc ? doc.dynamicProperties : true,
    inputRequirement: dto.inputRequirement,
    propertyDescriptors: propsFromDescriptors(cfg.descriptors),
    supportedSchedulingStrategies: strategies,
    defaultSchedulingStrategy: cfg.schedulingStrategy ?? 'TIMER_DRIVEN',
    defaultSchedulingPeriodBySchedulingStrategy: { ...(cfg.defaultSchedulingPeriod ?? {}) },
    pending: undefined,
  };
}

/** Definizione completa da un controller service creato in NiFi. */
export function serviceDefFromInstance(base: ServiceDef, dto: any, doc?: DocInfo): ServiceDef {
  return {
    ...base,
    propertyDescriptors: propsFromDescriptors(dto.descriptors),
    providedApis: base.providedApis.length
      ? base.providedApis
      : (dto.controllerServiceApis ?? []).map((a: any) => ({ type: a.type, ...bundleOf(a.bundle) })),
    supportsDynamicProperties: doc ? doc.dynamicProperties : true,
    pending: undefined,
  };
}

let cached: Promise<Catalog> | undefined;

/** Il manifest pesa qualche MB: lo scarichiamo una volta per pagina. Se NiFi non riesce a darlo, catalogo di riserva. */
export function loadCatalog(api: NiFiApi): Promise<Catalog> {
  cached ??= api.get('/flow/runtime-manifest').then(parseRuntimeManifest, async (e: Error) => {
    const [procs, svcs] = await Promise.all([api.get('/flow/processor-types'), api.get('/flow/controller-service-types')]);
    return parseTypeLists(procs, svcs, e.message);
  });
  cached.catch(() => (cached = undefined));
  return cached;
}
