import { roundMoney } from "./money.ts";
import type {
  ContractPrice,
  DraftLine,
  Flag,
  PricedLine,
  PricingResult,
  Product,
} from "./types.ts";

export type PricingInput = {
  lines: readonly DraftLine[];
  proposedDiscountPct: number;
  products: ReadonlyMap<string, Product>;
  customerContracts: readonly ContractPrice[];
  today: string;
};

type Resolution =
  | { source: "contract" | "list"; unitPrice: number; flag: string | null }
  | { source: null; unitPrice: null; flag: string };

function resolveUnitPrice(
  product: Product | undefined,
  contracts: readonly ContractPrice[],
  today: string,
): Resolution {
  if (!product) {
    return {
      source: null,
      unitPrice: null,
      flag: "part not found in reporting database, excluded from totals",
    };
  }
  const valid = contracts.find((c) => c.valid_from <= today && today <= c.valid_to);
  if (valid) return { source: "contract", unitPrice: valid.contract_price, flag: null };

  const latest = contracts.reduce<ContractPrice | null>(
    (best, c) => (best === null || c.valid_to > best.valid_to ? c : best),
    null,
  );
  if (!latest) return { source: "list", unitPrice: product.list_price, flag: null };

  const flag =
    latest.valid_to < today
      ? `contract price expired on ${latest.valid_to}, list price used`
      : `contract price starts on ${latest.valid_from}, list price used`;
  return { source: "list", unitPrice: product.list_price, flag };
}

export function priceLines(input: PricingInput): PricingResult {
  const flags: Flag[] = [];
  const priced: PricedLine[] = [];
  let listTotal = 0;
  let netTotal = 0;

  for (const draftLine of input.lines) {
    const contracts = input.customerContracts.filter(
      (c) => c.part_number === draftLine.part_number,
    );
    const product = input.products.get(draftLine.part_number);
    const resolution = resolveUnitPrice(product, contracts, input.today);
    if (resolution.flag) flags.push({ line: draftLine.line, reason: resolution.flag });

    const lineList = product ? draftLine.quantity * product.list_price : 0;
    const lineNet =
      resolution.unitPrice === null
        ? 0
        : draftLine.quantity * resolution.unitPrice * (1 - input.proposedDiscountPct / 100);
    listTotal += lineList;
    netTotal += lineNet;
    priced.push({
      line: draftLine.line,
      part_number: draftLine.part_number,
      quantity: draftLine.quantity,
      price_source: resolution.source,
      unit_price: resolution.unitPrice,
      line_list_total: roundMoney(lineList),
      line_net_total: roundMoney(lineNet),
    });
  }

  return {
    lines: priced,
    list_total: roundMoney(listTotal),
    net_total: roundMoney(netTotal),
    effective_discount_pct: listTotal === 0 ? null : roundMoney((1 - netTotal / listTotal) * 100),
    flags,
  };
}
