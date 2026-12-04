import type pg from "pg";
import type { ApprovalRow, AuditRecord, QuoteRepo } from "../app/ports.ts";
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

const UNIQUE_VIOLATION = "23505";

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

    async list(filter) {
      const { rows } = await pool.query<QuoteRow>(
        `SELECT * FROM app.quotes
          WHERE ($1::text IS NULL OR status = $1)
            AND ($2::text IS NULL
                 OR (status = 'pending_specialist' AND specialist_id = $2)
                 OR (status = 'pending_approver' AND approver_id = $2))
          ORDER BY created_at, draft_id`,
        [filter.status ?? null, filter.assignedTo ?? null],
      );
      return rows.map(rowToRecord);
    },

    async getApprovals(draftId) {
      const { rows } = await pool.query<ApprovalRow>(
        "SELECT * FROM app.approvals WHERE draft_id = $1 ORDER BY decided_at, step DESC",
        [draftId],
      );
      return rows;
    },

    async getAudit(draftId) {
      const { rows } = await pool.query<AuditRecord & { id: string }>(
        "SELECT * FROM app.audit_log WHERE draft_id = $1 ORDER BY id",
        [draftId],
      );
      return rows.map((r) => ({ ...r, id: Number(r.id) }));
    },

    async appendAudit(entry) {
      await insertAudit(pool, [entry]);
    },

    async transition(input) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const updated = await client.query<QuoteRow>(
          `UPDATE app.quotes
              SET status = $3, version = version + 1,
                  approved_snapshot = COALESCE($4::jsonb, approved_snapshot)
            WHERE draft_id = $1 AND status = $2
        RETURNING *`,
          [
            input.draft_id,
            input.expected_status,
            input.new_status,
            input.snapshot ? JSON.stringify(input.snapshot) : null,
          ],
        );
        const row = updated.rows[0];
        if (!row) {
          await client.query("ROLLBACK");
          return null;
        }
        if (input.approval) {
          const a = input.approval;
          await client.query(
            `INSERT INTO app.approvals (draft_id, step, user_id, on_behalf_of, decision, comment, decided_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [a.draft_id, a.step, a.user_id, a.on_behalf_of, a.decision, a.comment, a.decided_at],
          );
        }
        await insertAudit(client, [input.audit]);
        await client.query("COMMIT");
        return rowToRecord(row);
      } catch (error) {
        await client.query("ROLLBACK");
        if ((error as { code?: string }).code === UNIQUE_VIOLATION) return null;
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
