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

  constructor(processors: ProcDef[], services: ServiceDef[]) {
    this.processors = processors;
    this.services = services;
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
}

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

let cached: Promise<Catalog> | undefined;

/** Il manifest pesa qualche MB: lo scarichiamo una volta per pagina. */
export function loadCatalog(api: NiFiApi): Promise<Catalog> {
  cached ??= api.get('/flow/runtime-manifest').then(parseRuntimeManifest);
  cached.catch(() => (cached = undefined));
  return cached;
}
