export interface Bundle {
  group: string;
  artifact: string;
  version: string;
}

export interface TypeRef {
  type: string;
  bundle?: Bundle;
}

export interface Position {
  x: number;
  y: number;
}

export const shortType = (type: string) => type.slice(type.lastIndexOf('.') + 1);
