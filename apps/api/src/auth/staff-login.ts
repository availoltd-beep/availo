import { HttpStatus } from "@nestjs/common";
import type pg from "pg";
import { ApiError } from "../common/errors.js";
import { normaliseUsername, verifyPassword } from "./password.js";

/** Five wrong passwords lock the account for 15 minutes; a correct one clears the count. */
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_LOCK_MINUTES = 15;

export interface StaffRow { id: string; username: string; display_name: string; role: string; lot_id: string | null; active: boolean; pending: boolean }

/**
 * Checks a staff username and password for one of `roles`. The same answer is given for an
 * unknown username and a wrong password, and both take the same time. Whether an account is
 * pending or switched off is only said once the password is right.
 */
export async function checkStaffPassword(pool: pg.Pool, now: Date, rawUsername: string, password: string, roles: string[]): Promise<StaffRow> {
  const username = normaliseUsername(rawUsername);
  const { rows: [a] } = await pool.query<StaffRow & { password_hash: string | null; failed_logins: number; locked: boolean }>(
    `SELECT id, username, display_name, role::text, lot_id, active, pending, password_hash, failed_logins,
            coalesce(login_locked_until > $3, false) AS locked
       FROM staff_account WHERE username = $1 AND role = ANY($2::staff_role[])`,
    [username, roles, now]);
  if (a?.locked) throw new ApiError(HttpStatus.TOO_MANY_REQUESTS, "LOGIN_LOCKED", `Too many wrong passwords. Try again in ${LOGIN_LOCK_MINUTES} minutes, or ask an administrator to reset it.`);
  const ok = await verifyPassword(password, a?.password_hash);
  if (!a || !ok) {
    if (a) {
      const failures = a.failed_logins + 1;
      const lock = failures >= LOGIN_MAX_FAILURES;
      await pool.query("UPDATE staff_account SET failed_logins = $2, login_locked_until = CASE WHEN $3 THEN $4::timestamptz ELSE login_locked_until END WHERE id = $1",
        [a.id, lock ? 0 : failures, lock, new Date(now.getTime() + LOGIN_LOCK_MINUTES * 60_000)]);
    }
    throw new ApiError(HttpStatus.UNAUTHORIZED, "LOGIN_FAILED", "That username and password don't match.");
  }
  if (a.pending) throw new ApiError(HttpStatus.FORBIDDEN, "ACCOUNT_PENDING", "Your account is waiting for a platform administrator to approve it.");
  if (!a.active) throw new ApiError(HttpStatus.FORBIDDEN, "ACCOUNT_DISABLED", "This account has been switched off. Ask a platform administrator.");
  await pool.query("UPDATE staff_account SET failed_logins = 0, login_locked_until = NULL, last_login_at = $2 WHERE id = $1", [a.id, now]);
  return a;
}
