import type { Flag } from "./types.ts";

export type Approver = {
  approver_id: string;
  name: string;
  role: string;
  region: string | null;
  backup_approver_id: string | null;
  out_of_office_from: string | null;
  out_of_office_to: string | null;
};

export type Assignment = { assignee_id: string | null; flags: Flag[] };

export function isOutOfOffice(approver: Approver, date: string): boolean {
  return (
    approver.out_of_office_from !== null &&
    approver.out_of_office_to !== null &&
    approver.out_of_office_from <= date &&
    date <= approver.out_of_office_to
  );
}

/** Follows backup_approver_id while the person is out of office, stopping on a cycle or a dead end. */
export function resolveAssignee(
  startId: string,
  approvers: ReadonlyMap<string, Approver>,
  date: string,
): Assignment {
  const visited = new Set<string>();
  let currentId = startId;

  for (;;) {
    const current = approvers.get(currentId);
    if (!current) {
      return {
        assignee_id: null,
        flags: [{ line: null, reason: `approver ${currentId} not found` }],
      };
    }
    if (!isOutOfOffice(current, date)) return { assignee_id: currentId, flags: [] };
    visited.add(currentId);
    const next: string | null = current.backup_approver_id;
    if (next === null || visited.has(next)) {
      return {
        assignee_id: null,
        flags: [
          {
            line: null,
            reason: `no available backup for ${startId}: ${[...visited].join(" -> ")} are out of office`,
          },
        ],
      };
    }
    currentId = next;
  }
}

/** True when the user may act for the assigned person: the person, or their backup chain when out. */
export function canActFor(
  userId: string,
  assignedId: string,
  approvers: ReadonlyMap<string, Approver>,
  date: string,
): boolean {
  return (
    userId === assignedId || resolveAssignee(assignedId, approvers, date).assignee_id === userId
  );
}
