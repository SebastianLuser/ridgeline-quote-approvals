import type { Approver } from "../../src/domain/approvers.ts";

const person = (
  id: string,
  role: string,
  region: string | null,
  backup: string | null,
  outFrom: string | null = null,
  outTo: string | null = null,
): Approver => ({
  approver_id: id,
  name: id,
  role,
  region,
  backup_approver_id: backup,
  out_of_office_from: outFrom,
  out_of_office_to: outTo,
});

export const sampleApprovers = (overrides: Approver[] = []): Map<string, Approver> => {
  const base = [
    person("U01", "regional_manager", "West", "U04"),
    person("U02", "regional_manager", "Central", "U04", "2026-10-12", "2026-10-16"),
    person("U03", "regional_manager", "East", "U04"),
    person("U04", "sales_operations_director", null, "U05"),
    person("U05", "vp_sales", null, null),
    person("S01", "quote_specialist", null, "S02"),
    person("S02", "quote_specialist", null, "S03"),
    person("S03", "quote_specialist", null, "S01"),
  ];
  const byId = new Map(base.map((a) => [a.approver_id, a]));
  for (const override of overrides) byId.set(override.approver_id, override);
  return byId;
};

export const outOfOffice = (
  approvers: Map<string, Approver>,
  id: string,
  from = "2026-10-12",
  to = "2026-10-16",
): Approver => {
  const current = approvers.get(id);
  if (!current) throw new Error(`fixture has no approver ${id}`);
  return { ...current, out_of_office_from: from, out_of_office_to: to };
};
