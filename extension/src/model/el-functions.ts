// Le funzioni dell'Expression Language di NiFi, per il riquadro di consultazione in Life.
// Ogni voce ha un esempio da inserire nel campo e una descrizione breve nelle due lingue dell'interfaccia
// (qui il testo è già bilingue: non passa dal dizionario).

export interface ElFn {
  /** Nome della funzione (o del costrutto). */
  name: string;
  /** Cosa si inserisce nel campo: un pezzo da attaccare a un soggetto (":toUpper()") o un'espressione intera. */
  insert: string;
  it: string;
  en: string;
}

export interface ElCategory {
  id: string;
  it: string;
  en: string;
  fns: ElFn[];
}

const f = (name: string, insert: string, it: string, en: string): ElFn => ({ name, insert, it, en });

export const EL_CATEGORIES: ElCategory[] = [
  {
    id: 'basics',
    it: 'Basi',
    en: 'Basics',
    fns: [
      f('${attribute}', '${filename}', "Il valore di un attributo del flowfile. Le funzioni si attaccano con i due punti: ${filename:toUpper()}.", 'The value of a flowfile attribute. Functions are chained with a colon: ${filename:toUpper()}.'),
      f("${'attribute name'}", "${'my attribute'}", 'Un attributo con spazi o caratteri speciali nel nome: tra apici.', 'An attribute with spaces or special characters in its name: in quotes.'),
      f('#{parameter}', '#{my_parameter}', 'Il valore di un parametro del parameter context.', 'The value of a parameter from the parameter context.'),
      f('${a}${b}', '${a}-${b}', 'Più espressioni e testo libero si possono mettere uno dopo l\'altro.', 'Several expressions and plain text can be put one after the other.'),
      f('$${', '$${', 'Un "${" letterale, che non viene valutato.', 'A literal "${" that is not evaluated.'),
    ],
  },
  {
    id: 'bool',
    it: 'Condizioni (vero / falso)',
    en: 'Conditions (true / false)',
    fns: [
      f('isNull', ':isNull()', "Vero se l'attributo non esiste.", 'True if the attribute does not exist.'),
      f('notNull', ':notNull()', "Vero se l'attributo esiste.", 'True if the attribute exists.'),
      f('isEmpty', ':isEmpty()', 'Vero se manca, è vuoto o contiene solo spazi.', 'True if missing, empty or only whitespace.'),
      f('equals', ":equals('value')", 'Vero se il valore è uguale.', 'True if the value is equal.'),
      f('equalsIgnoreCase', ":equalsIgnoreCase('value')", 'Uguale, senza distinguere maiuscole e minuscole.', 'Equal, ignoring upper and lower case.'),
      f('gt / ge', ':gt(10)', 'Maggiore di (gt) o maggiore o uguale a (ge) un numero.', 'Greater than (gt) or greater than or equal to (ge) a number.'),
      f('lt / le', ':lt(10)', 'Minore di (lt) o minore o uguale a (le) un numero.', 'Less than (lt) or less than or equal to (le) a number.'),
      f('and', ":and(${b:equals('x')})", 'Vero se sono vere entrambe le condizioni.', 'True if both conditions are true.'),
      f('or', ":or(${b:equals('x')})", 'Vero se almeno una delle due condizioni è vera.', 'True if at least one of the two conditions is true.'),
      f('not', ':not()', 'Inverte vero e falso.', 'Turns true into false and vice versa.'),
      f('ifElse', ":ifElse('yes', 'no')", 'Se il soggetto è vero restituisce il primo valore, altrimenti il secondo.', 'If the subject is true it returns the first value, otherwise the second.'),
    ],
  },
  {
    id: 'string',
    it: 'Testo',
    en: 'Text',
    fns: [
      f('toUpper', ':toUpper()', 'Tutto maiuscolo.', 'All upper case.'),
      f('toLower', ':toLower()', 'Tutto minuscolo.', 'All lower case.'),
      f('trim', ':trim()', "Toglie gli spazi all'inizio e alla fine.", 'Removes leading and trailing whitespace.'),
      f('substring', ':substring(0, 5)', 'Il pezzo tra due posizioni (la prima è 0; la fine è esclusa e si può omettere).', 'The part between two positions (the first is 0; the end is excluded and can be omitted).'),
      f('substringBefore', ":substringBefore('.')", 'Quello che viene prima della prima occorrenza.', 'What comes before the first occurrence.'),
      f('substringBeforeLast', ":substringBeforeLast('.')", "Quello che viene prima dell'ultima occorrenza.", 'What comes before the last occurrence.'),
      f('substringAfter', ":substringAfter('.')", 'Quello che viene dopo la prima occorrenza.', 'What comes after the first occurrence.'),
      f('substringAfterLast', ":substringAfterLast('.')", "Quello che viene dopo l'ultima occorrenza (es. l'estensione di un file).", 'What comes after the last occurrence (e.g. a file extension).'),
      f('getDelimitedField', ':getDelimitedField(2)', 'Il campo n-esimo (da 1) di un testo separato da virgole (o dal separatore indicato).', 'The n-th field (from 1) of a comma-separated text (or of the given delimiter).'),
      f('append', ":append('.json')", 'Aggiunge un testo in fondo.', 'Adds text at the end.'),
      f('prepend', ":prepend('pre_')", "Aggiunge un testo all'inizio.", 'Adds text at the beginning.'),
      f('replace', ":replace('a', 'b')", 'Sostituisce ogni occorrenza di un testo.', 'Replaces every occurrence of a text.'),
      f('replaceFirst', ":replaceFirst('\\\\d+', 'N')", 'Sostituisce la prima corrispondenza di una regex.', 'Replaces the first match of a regex.'),
      f('replaceAll', ":replaceAll('\\\\s+', '_')", 'Sostituisce tutte le corrispondenze di una regex (con gruppi $1, $2…).', 'Replaces all matches of a regex (with groups $1, $2…).'),
      f('replaceNull', ":replaceNull('default')", "Un valore di ripiego se l'attributo non esiste.", 'A fallback value if the attribute does not exist.'),
      f('replaceEmpty', ":replaceEmpty('default')", "Un valore di ripiego se l'attributo manca o è vuoto.", 'A fallback value if the attribute is missing or empty.'),
      f('length', ':length()', 'Quanti caratteri.', 'How many characters.'),
      f('repeat', ':repeat(3)', 'Ripete il testo n volte.', 'Repeats the text n times.'),
      f('padLeft / padRight', ":padLeft(8, '0')", 'Allunga il testo fino a n caratteri aggiungendo un carattere a sinistra (o a destra).', 'Pads the text up to n characters by adding a character on the left (or right).'),
      f('evaluateELString', ':evaluateELString()', "Valuta l'Expression Language contenuta nel valore.", 'Evaluates the Expression Language contained in the value.'),
    ],
  },
  {
    id: 'search',
    it: 'Ricerca',
    en: 'Searching',
    fns: [
      f('startsWith', ":startsWith('abc')", 'Vero se inizia con il testo.', 'True if it starts with the text.'),
      f('endsWith', ":endsWith('.csv')", 'Vero se finisce con il testo.', 'True if it ends with the text.'),
      f('contains', ":contains('abc')", 'Vero se contiene il testo.', 'True if it contains the text.'),
      f('in', ":in('a', 'b', 'c')", 'Vero se il valore è uno di quelli elencati.', 'True if the value is one of those listed.'),
      f('find', ":find('[0-9]+')", 'Vero se una parte corrisponde alla regex.', 'True if a part matches the regex.'),
      f('matches', ":matches('[0-9]+')", 'Vero se tutto il valore corrisponde alla regex.', 'True if the whole value matches the regex.'),
      f('indexOf', ":indexOf('.')", 'Posizione della prima occorrenza (-1 se non c\'è).', 'Position of the first occurrence (-1 if absent).'),
      f('lastIndexOf', ":lastIndexOf('.')", "Posizione dell'ultima occorrenza (-1 se non c'è).", 'Position of the last occurrence (-1 if absent).'),
      f('jsonPath', ":jsonPath('$.field')", 'Legge un valore da un attributo che contiene JSON.', 'Reads a value from an attribute containing JSON.'),
      f('jsonPathSet', ":jsonPathSet('$.field', 'value')", 'Cambia un valore nel JSON di un attributo.', 'Changes a value in the JSON of an attribute.'),
      f('jsonPathAdd', ":jsonPathAdd('$.list', 'value')", 'Aggiunge un elemento a una lista nel JSON.', 'Adds an element to a list in the JSON.'),
      f('jsonPathPut', ":jsonPathPut('$', 'key', 'value')", 'Aggiunge o cambia una chiave in un oggetto del JSON.', 'Adds or changes a key in an object of the JSON.'),
      f('jsonPathDelete', ":jsonPathDelete('$.field')", 'Toglie un campo dal JSON.', 'Removes a field from the JSON.'),
    ],
  },
  {
    id: 'math',
    it: 'Numeri',
    en: 'Numbers',
    fns: [
      f('toNumber', ':toNumber()', 'Converte in numero intero.', 'Converts to a whole number.'),
      f('toDecimal', ':toDecimal()', 'Converte in numero decimale.', 'Converts to a decimal number.'),
      f('plus / minus', ':plus(1)', 'Somma (plus) o sottrae (minus).', 'Adds (plus) or subtracts (minus).'),
      f('multiply / divide', ':multiply(2)', 'Moltiplica o divide (tra interi la divisione è intera).', 'Multiplies or divides (between whole numbers the division is integer).'),
      f('mod', ':mod(10)', 'Il resto della divisione.', 'The remainder of the division.'),
      f('toRadix', ':toRadix(16)', 'Il numero scritto in un\'altra base (es. esadecimale).', 'The number written in another base (e.g. hexadecimal).'),
      f('fromRadix', ':fromRadix(16)', 'Legge un numero scritto in un\'altra base.', 'Reads a number written in another base.'),
      f('math', ":math('abs')", 'Una funzione di java.lang.Math (abs, round, max, pow…).', 'A java.lang.Math function (abs, round, max, pow…).'),
      f('random', '${random():mod(100)}', 'Un numero casuale (senza soggetto).', 'A random number (no subject).'),
    ],
  },
  {
    id: 'date',
    it: 'Date e ore',
    en: 'Dates and times',
    fns: [
      f('now', '${now()}', 'Il momento attuale (senza soggetto).', 'The current moment (no subject).'),
      f('format', ":format('yyyy-MM-dd HH:mm:ss')", 'Scrive una data con un formato Java (e un fuso orario facoltativo).', 'Writes a date with a Java format (and an optional time zone).'),
      f('toDate', ":toDate('yyyy-MM-dd')", 'Legge una data scritta con un formato Java.', 'Reads a date written with a Java format.'),
      f('toNumber (data)', '${now():toNumber()}', 'Una data come millisecondi dal 1970.', 'A date as milliseconds since 1970.'),
      f('toInstant / formatInstant', ":toInstant('yyyy-MM-dd', 'UTC')", 'Come toDate e format, con precisione al nanosecondo.', 'Like toDate and format, with nanosecond precision.'),
      f('toMicros / toNanos', ':toMicros()', 'Una data come microsecondi o nanosecondi dal 1970.', 'A date as microseconds or nanoseconds since 1970.'),
    ],
  },
  {
    id: 'encode',
    it: 'Codifica',
    en: 'Encoding',
    fns: [
      f('base64Encode / base64Decode', ':base64Encode()', 'Codifica o decodifica in Base64.', 'Encodes or decodes Base64.'),
      f('urlEncode / urlDecode', ':urlEncode()', 'Codifica o decodifica per un URL.', 'Encodes or decodes for a URL.'),
      f('escapeJson / unescapeJson', ':escapeJson()', 'Prepara il testo per stare dentro una stringa JSON (e viceversa).', 'Prepares the text to go inside a JSON string (and back).'),
      f('escapeXml / unescapeXml', ':escapeXml()', 'Prepara il testo per un XML (e viceversa).', 'Prepares the text for XML (and back).'),
      f('escapeCsv / unescapeCsv', ':escapeCsv()', 'Prepara il testo per un campo CSV (e viceversa).', 'Prepares the text for a CSV field (and back).'),
      f('escapeHtml4 / unescapeHtml4', ':escapeHtml4()', 'Prepara il testo per HTML (e viceversa); c\'è anche escapeHtml3.', 'Prepares the text for HTML (and back); escapeHtml3 also exists.'),
      f('hash', ":hash('SHA-256')", "L'impronta del valore (MD5, SHA-1, SHA-256…).", 'The hash of the value (MD5, SHA-1, SHA-256…).'),
      f('UUID3 / UUID5', ":UUID5('namespace')", 'Un UUID ricavato dal valore (sempre uguale per lo stesso valore).', 'A UUID derived from the value (always the same for the same value).'),
    ],
  },
  {
    id: 'subjectless',
    it: 'Senza soggetto',
    en: 'Subjectless',
    fns: [
      f('UUID', '${UUID()}', 'Un identificativo nuovo ogni volta.', 'A new identifier every time.'),
      f('hostname', '${hostname(false)}', 'Il nome della macchina (true: il nome completo).', 'The machine name (true: the fully qualified name).'),
      f('ip', '${ip()}', "L'indirizzo IP della macchina.", 'The IP address of the machine.'),
      f('nextInt', '${nextInt()}', 'Un contatore che sale di uno a ogni chiamata.', 'A counter that goes up by one at each call.'),
      f('literal', "${literal('text')}", 'Un valore fisso, da usare come soggetto di altre funzioni.', 'A fixed value, to be used as the subject of other functions.'),
      f('thread', '${thread()}', 'Il nome del thread che sta lavorando.', 'The name of the thread at work.'),
      f('getStateValue', "${getStateValue('key')}", 'Un valore dallo stato del processor (solo dove il processor lo permette).', 'A value from the processor state (only where the processor allows it).'),
      f('getUri', "${getUri('https', 'host', '', '', '/path', '', '')}", 'Compone un URI dai suoi pezzi.', 'Builds a URI from its parts.'),
    ],
  },
  {
    id: 'multi',
    it: 'Più attributi insieme',
    en: 'Several attributes',
    fns: [
      f('anyAttribute', "${anyAttribute('a', 'b'):contains('x')}", 'Vero se la condizione vale per almeno uno degli attributi.', 'True if the condition holds for at least one of the attributes.'),
      f('allAttributes', "${allAttributes('a', 'b'):isEmpty():not()}", 'Vero se la condizione vale per tutti gli attributi.', 'True if the condition holds for all the attributes.'),
      f('anyMatchingAttribute', "${anyMatchingAttribute('http\\\\..*'):contains('x')}", 'Come anyAttribute, sugli attributi il cui nome corrisponde a una regex.', 'Like anyAttribute, on the attributes whose name matches a regex.'),
      f('allMatchingAttributes', "${allMatchingAttributes('http\\\\..*'):notNull()}", 'Come allAttributes, sugli attributi il cui nome corrisponde a una regex.', 'Like allAttributes, on the attributes whose name matches a regex.'),
      f('anyDelimitedValue', "${anyDelimitedValue(${list}, ','):equals('x')}", 'Vero se la condizione vale per almeno un valore di una lista separata.', 'True if the condition holds for at least one value of a delimited list.'),
      f('allDelimitedValues', "${allDelimitedValues(${list}, ','):isEmpty():not()}", 'Vero se la condizione vale per tutti i valori di una lista separata.', 'True if the condition holds for all the values of a delimited list.'),
      f('join', "${allAttributes('a', 'b'):join(', ')}", 'Unisce i valori di più attributi con un separatore.', 'Joins the values of several attributes with a separator.'),
      f('count', "${allMatchingAttributes('.*'):isNull():not():count()}", 'Quanti attributi soddisfano la condizione.', 'How many attributes satisfy the condition.'),
    ],
  },
];

/** Le voci che contengono il testo cercato (nel nome, nell'esempio o nella descrizione della lingua scelta). */
export function searchEl(query: string, lang: 'it' | 'en'): ElCategory[] {
  const q = query.trim().toLowerCase();
  if (!q) return EL_CATEGORIES;
  return EL_CATEGORIES.map((c) => ({
    ...c,
    fns: c.fns.filter((x) => [x.name, x.insert, x[lang]].some((s) => s.toLowerCase().includes(q))),
  })).filter((c) => c.fns.length);
}
