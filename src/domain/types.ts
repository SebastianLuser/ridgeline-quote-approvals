export type Flag = { line: number | null; reason: string };

export type DraftLine = {
  line: number;
  part_number: string;
  description: string;
  quantity: number;
  unit: string;
  extraction_confidence: number;
};

export type Product = { part_number: string; list_price: number };

export type ContractPrice = {
  part_number: string;
  contract_price: number;
  valid_from: string;
  valid_to: string;
};

export type PriceSource = "contract" | "list";

export type PricedLine = {
  line: number;
  part_number: string;
  quantity: number;
  price_source: PriceSource | null;
  unit_price: number | null;
  line_list_total: number;
  line_net_total: number;
};

export type PricingResult = {
  lines: PricedLine[];
  list_total: number;
  net_total: number;
  effective_discount_pct: number | null;
  flags: Flag[];
};

export type StockReading = {
  part_number: string;
  warehouses: Record<string, number>;
  as_of: string;
};

export type StockResult =
  | { status: "ok"; readings: ReadonlyMap<string, StockReading>; not_found: ReadonlySet<string> }
  | { status: "unavailable"; attempts: number; error: string };
