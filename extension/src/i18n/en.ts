// Dizionario italiano → inglese, diviso in più file solo per comodità.
import { P1 } from './en-1.ts';
import { P2 } from './en-2.ts';
import { P3 } from './en-3.ts';
import { P4 } from './en-4.ts';
import { P5 } from './en-5.ts';
import { P6 } from './en-6.ts';
import { P7 } from './en-7.ts';
import { P8 } from './en-8.ts';

export const EN: [string, string][] = [...P1, ...P2, ...P3, ...P4, ...P5, ...P6, ...P7, ...P8];
