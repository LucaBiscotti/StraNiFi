// Casi di prova del motore Jolt: usati dai test unitari (output atteso) e dal test d'integrazione,
// che li fa eseguire anche al Jolt vero di NiFi per controllare che il motore dia lo stesso risultato.

export interface JoltCase {
  name: string;
  dsl: string;
  spec: unknown;
  input: unknown;
  expected: unknown;
}

const shift = (spec: unknown) => [{ operation: 'shift', spec }];

export const JOLT_CASES: JoltCase[] = [
  {
    name: 'shift: chiavi letterali, *, &1',
    dsl: 'jolt-transform-chain',
    spec: shift({ rating: { primary: { value: 'Rating' }, '*': { value: 'SecondaryRatings.&1.Value', max: 'SecondaryRatings.&1.Range' } } }),
    input: { rating: { primary: { value: 3, max: 5 }, quality: { value: 4, max: 5 } } },
    expected: { Rating: 3, SecondaryRatings: { quality: { Value: 4, Range: 5 } } },
  },
  {
    name: 'shift: liste con [] e [&1]',
    dsl: 'jolt-transform-chain',
    spec: shift({ items: { '*': { id: 'ids[]', name: 'out[&1].nome' } } }),
    input: { items: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }] },
    expected: { ids: [1, 2], out: [{ nome: 'a' }, { nome: 'b' }] },
  },
  {
    name: 'shift: $ (la chiave) e # (un valore fisso)',
    dsl: 'jolt-transform-chain',
    spec: shift({ '*': { $: 'chiavi[]', '#fisso': 'tipo' } }),
    input: { a: 1, b: 2 },
    expected: { chiavi: ['a', 'b'], tipo: ['fisso', 'fisso'] },
  },
  {
    name: 'shift: @ copia il valore, due destinazioni',
    dsl: 'jolt-transform-chain',
    spec: shift({ user: { '@': ['utente', 'copia'], id: 'id' } }),
    input: { user: { id: 7, nome: 'Ada' } },
    expected: { utente: { id: 7, nome: 'Ada' }, copia: { id: 7, nome: 'Ada' }, id: 7 },
  },
  {
    name: 'shift: jolly con prefisso e &(0,1), alternative a|b',
    dsl: 'jolt-transform-chain',
    spec: shift({ 'tag_*': 'tags.&(0,1)', 'nome|name': 'nome' }),
    input: { tag_x: 1, tag_y: 2, name: 'Ada', altro: 0 },
    expected: { tags: { x: 1, y: 2 }, nome: 'Ada' },
  },
  {
    name: 'shift: valori uguali sullo stesso percorso diventano una lista',
    dsl: 'jolt-transform-chain',
    spec: shift({ a: 'x', b: 'x' }),
    input: { a: 1, b: 2 },
    expected: { x: [1, 2] },
  },
  {
    name: 'shift: confronto sul valore',
    dsl: 'jolt-transform-chain',
    spec: shift({ stato: { ok: { '#verde': 'colore' }, '*': { '#rosso': 'colore' } } }),
    input: { stato: 'ok' },
    expected: { colore: 'verde' },
  },
  {
    name: 'shift: @(2,...) e [#2]',
    dsl: 'jolt-transform-chain',
    spec: shift({ righe: { '*': { qta: 'out[#2].q', '@(2,cliente)': 'out[#2].c' } }, cliente: 'cliente' }),
    input: { cliente: 'Ada', righe: [{ qta: 1 }, { qta: 2 }] },
    expected: { out: [{ q: 1, c: 'Ada' }, { q: 2, c: 'Ada' }], cliente: 'Ada' },
  },
  {
    name: 'default, remove, cardinality, sort in catena',
    dsl: 'jolt-transform-chain',
    spec: [
      { operation: 'default', spec: { stato: 'nuovo', dati: { lingua: 'it' } } },
      { operation: 'remove', spec: { segreto: '', dati: { tmp: '' } } },
      { operation: 'cardinality', spec: { tags: 'MANY', primo: 'ONE' } },
      { operation: 'sort' },
    ],
    input: { segreto: 'x', dati: { tmp: 1, b: 2 }, tags: 'a', primo: [1, 2] },
    expected: { dati: { b: 2, lingua: 'it' }, primo: 1, stato: 'nuovo', tags: ['a'] },
  },
  {
    name: 'modify-overwrite: funzioni su stringhe e numeri',
    dsl: 'jolt-transform-chain',
    spec: [
      {
        operation: 'modify-overwrite-beta',
        spec: {
          nome: '=toUpper',
          completo: "=concat(@(1,nome),' ',@(1,cognome))",
          n: '=toInteger',
          media: '=avg(@(1,voti))',
          primo: '=firstElement(@(1,voti))',
          quanti: '=size(@(1,voti))',
          parti: "=split(',',@(1,csv))",
        },
      },
    ],
    input: { nome: 'ada', cognome: 'Lovelace', n: '42', voti: [6, 8], csv: 'a,b' },
    expected: { nome: 'ADA', cognome: 'Lovelace', n: 42, voti: [6, 8], csv: 'a,b', completo: 'ADA Lovelace', media: 7.0, primo: 6, quanti: 2, parti: ['a', 'b'] },
  },
  {
    name: 'modify-default: solo dove manca',
    dsl: 'jolt-transform-chain',
    spec: [{ operation: 'modify-default-beta', spec: { a: 'nuovo', b: 'nuovo', c: { d: 1 } } }],
    input: { a: 'vecchio' },
    expected: { a: 'vecchio', b: 'nuovo', c: { d: 1 } },
  },
  {
    name: 'shift: da lista a mappa per id, con @ e &',
    dsl: 'jolt-transform-chain',
    spec: shift({ persone: { '*': { '@': 'perId.@(1,id)' } } }),
    input: { persone: [{ id: 'a1', n: 1 }, { id: 'b2', n: 2 }] },
    expected: { perId: { a1: { id: 'a1', n: 1 }, b2: { id: 'b2', n: 2 } } },
  },
  {
    name: 'shift: da mappa a lista con $ e @',
    dsl: 'jolt-transform-chain',
    spec: shift({ prezzi: { '*': { $: 'lista[#2].codice', '@': 'lista[#2].prezzo' } } }),
    input: { prezzi: { x: 10, y: 20 } },
    expected: { lista: [{ codice: 'x', prezzo: 10 }, { codice: 'y', prezzo: 20 }] },
  },
  {
    name: 'shift: livelli annidati con &2 e $1',
    dsl: 'jolt-transform-chain',
    spec: shift({ '*': { '*': { valore: '&2.&1', '$1': 'gruppi[]' } } }),
    input: { g1: { a: { valore: 1 } }, g2: { b: { valore: 2 } } },
    expected: { g1: { a: 1 }, g2: { b: 2 }, gruppi: ['g1', 'g2'] },
  },
  {
    name: 'modify-overwrite con * su ogni elemento di una lista',
    dsl: 'jolt-transform-chain',
    spec: [{ operation: 'modify-overwrite-beta', spec: { righe: { '*': { totale: '=intSum(@(1,a),@(1,b))', nome: '=trim' } } } }],
    input: { righe: [{ a: 1, b: 2, nome: ' x ' }, { a: 3, b: 4, nome: 'y' }] },
    expected: { righe: [{ a: 1, b: 2, nome: 'x', totale: 3 }, { a: 3, b: 4, nome: 'y', totale: 7 }] },
  },
  {
    name: 'cardinality su ogni elemento; default su una lista solo con "chiave[]"',
    dsl: 'jolt-transform-chain',
    spec: [
      { operation: 'cardinality', spec: { righe: { '*': { tag: 'ONE' } } } },
      { operation: 'default', spec: { righe: { '*': { attivo: true } } } },
      { operation: 'default', spec: { 'altre[]': { '*': { attivo: true } } } },
    ],
    input: { righe: [{ tag: ['a', 'b'] }, { tag: 'c', attivo: false }], altre: [{}, { attivo: false }] },
    expected: { righe: [{ tag: 'a' }, { tag: 'c', attivo: false }], altre: [{ attivo: true }, { attivo: false }] },
  },
  {
    name: 'remove con * dentro una lista',
    dsl: 'jolt-transform-chain',
    spec: [{ operation: 'remove', spec: { righe: { '*': { tmp: '' } } } }],
    input: { righe: [{ tmp: 1, a: 1 }, { a: 2 }] },
    expected: { righe: [{ a: 1 }, { a: 2 }] },
  },
  {
    name: 'trasformazione singola (non chain): shift',
    dsl: 'jolt-transform-shift',
    spec: { a: { b: 'x.y' } },
    input: { a: { b: 1 } },
    expected: { x: { y: 1 } },
  },
];
