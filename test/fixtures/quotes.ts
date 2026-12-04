import type { ContractPrice, DraftLine, Product } from "../../src/domain/types.ts";

export const line = (n: number, part: string, quantity: number, confidence = 0.97): DraftLine => ({
  line: n,
  part_number: part,
  description: `part ${part}`,
  quantity,
  unit: "EA",
  extraction_confidence: confidence,
});

export const catalog = (...entries: [string, number][]): Map<string, Product> =>
  new Map(entries.map(([part, price]) => [part, { part_number: part, list_price: price }]));

export const contract = (
  part: string,
  price: number,
  validFrom: string,
  validTo: string,
): ContractPrice => ({
  part_number: part,
  contract_price: price,
  valid_from: validFrom,
  valid_to: validTo,
});
