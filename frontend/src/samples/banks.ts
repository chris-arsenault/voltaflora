import catalog from "./banks.json";
export interface BankZone {
  root: number;
  layer: number;
  lo: number;
  hi: number;
  cents: number;
  start: number;
  duration: number;
}
export interface Bank {
  name: string;
  group: string;
  zones: BankZone[];
  release: boolean;
  layers: number;
}
export const banks: Record<string, Bank> = catalog;
