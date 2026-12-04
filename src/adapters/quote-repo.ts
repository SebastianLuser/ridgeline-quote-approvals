import type pg from "pg";
import type { QuoteRepo } from "../app/ports.ts";
import type { DuplicateCandidate } from "../domain/duplicates.ts";
import type { AuditEntry, QuoteRecord } from "../domain/quote.ts";

type QuoteRow = Omit<
  QuoteRecord,
  "list_total" | "net_total" | "effective_discount_pct" | "proposed_discount_pct"
> & {
  list_total: string | null;
  net_total: string | null;
  effective_discount_pct: string | null;
  proposed_discount_pct: string;
};

const toNumber = (value: string | null): number | null => (value === null ? null : Number(value));

export function rowToRecord(row: QuoteRow): QuoteRecord {
  return {
    ...row,
    proposed_discount_pct: Number(row.proposed_discount_pct),
    list_total: toNumber(row.list_total),
    net_total: toNumber(row.net_total),
    effective_discount_pct: toNumber(row.effective_discount_pct),
  };
}

export async function insertAudit(
  client: pg.Pool | pg.PoolClient,
  entries: readonly AuditEntry[],
): Promise<void> {
  for (const e of entries) {
    await client.query(
      `INSERT INTO app.audit_log (draft_id, actor_id, action, status_before, status_after, details, at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [e.draft_id, e.actor_id, e.action, e.status_before, e.status_after, e.details, e.at],
    );
  }
}

export function createQuoteRepo(pool: pg.Pool): QuoteRepo {
  return {
    async findByDraftId(draftId) {
      const { rows } = await pool.query<QuoteRow>("SELECT * FROM app.quotes WHERE draft_id = $1", [
        draftId,
      ]);
      return rows[0] ? rowToRecord(rows[0]) : null;
    },

    async findDuplicateCandidates(rfqId, fingerprint) {
      const { rows } = await pool.query<DuplicateCandidate>(
        `SELECT draft_id, rfq_id, lines_fingerprint, created_at
           FROM app.quotes
          WHERE rfq_id = $1 AND lines_fingerprint = $2 AND status <> 'duplicate'`,
        [rfqId, fingerprint],
      );
      return rows;
    },

    async insertWithAudit(record, entries) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const inserted = await client.query(
          `INSERT INTO app.quotes (
             draft_id, rfq_id, customer_id, prepared_by, created_at, proposed_discount_pct,
             lines_fingerprint, routing_status, status, list_total, net_total,
             effective_discount_pct, specialist_id, approver_id, original_approver_id,
             duplicate_of, lines, flags, approved_snapshot, raw_draft, version, processed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
           ON CONFLICT (draft_id) DO NOTHING
           RETURNING draft_id`,
          [
            record.draft_id,
            record.rfq_id,
            record.customer_id,
            record.prepared_by,
            record.created_at,
            record.proposed_discount_pct,
            record.lines_fingerprint,
            record.routing_status,
            record.status,
            record.list_total,
            record.net_total,
            record.effective_discount_pct,
            record.specialist_id,
            record.approver_id,
            record.original_approver_id,
            record.duplicate_of,
            JSON.stringify(record.lines),
            JSON.stringify(record.flags),
            record.approved_snapshot,
            JSON.stringify(record.raw_draft),
            record.version,
            record.processed_at,
          ],
        );
        if (inserted.rowCount === 0) {
          await client.query("ROLLBACK");
          return false;
        }
        await insertAudit(client, entries);
        await client.query("COMMIT");
        return true;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
