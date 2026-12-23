import {
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { query } from "./db";
import { fail } from "./http";
import {
  activityInsertSql,
  activityParams,
  actorName,
  type ActivityActor,
} from "./activity";

const scryptAsync = promisify(scrypt) as (
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number }
) => Promise<Buffer>;

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
export const SESSION_COOKIE = "st_session";
const SESSION_DAYS = 30;

export interface AuthUser {
  id: string;
  role: "owner" | "staff";
  staffId: string | null;
  displayName: string;
  /** From the linked staff row (staff logins only). */
  staffName: string | null;
  staffRole: "owner" | "operator" | null;
  assignedBusinessId: string | null;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt:${salt.toString("hex")}:${hash.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  stored: string
): Promise<boolean> {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  if (!salt.length || !expected.length) return false;
  const actual = await scryptAsync(password, salt, expected.length, SCRYPT_PARAMS);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * Create a session in ONE database hop. When `clearAttemptsFor` is given
 * (successful login), that id's failed-attempt rows are deleted in the
 * same statement. Expired-session cleanup used to be awaited on every
 * login; it is now probabilistic and fire-and-forget — expiry is always
 * enforced at lookup time, so a skipped sweep is harmless.
 */
export async function createSession(
  userId: string,
  clearAttemptsFor?: string,
  /** When given (successful login), the auth.login activity row is
   *  written in the SAME statement as the session insert: login can
   *  never succeed without its log row. */
  logActor?: ActivityActor
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const logParams = logActor
    ? activityParams(logActor, {
        action: "auth.login",
        entityType: "auth",
        entityId: logActor.id,
        entityLabel: actorName(logActor),
        summary: `${actorName(logActor)} logged in`,
      })
    : [];
  if (clearAttemptsFor) {
    await query(
      `with cleared as (
         delete from login_attempts where login_id = $4 returning 1
       ), session as (
         insert into sessions (token_hash, user_id, expires_at)
         values ($1, $2, $3) returning user_id
       )${logActor ? `, logged as (${activityInsertSql(5, "session")})` : ""}
       select user_id from session`,
      [tokenHash(token), userId, expires.toISOString(), clearAttemptsFor, ...logParams]
    );
  } else if (logActor) {
    await query(
      `with session as (
         insert into sessions (token_hash, user_id, expires_at)
         values ($1, $2, $3) returning user_id
       ), logged as (${activityInsertSql(4, "session")})
       select user_id from session`,
      [tokenHash(token), userId, expires.toISOString(), ...logParams]
    );
  } else {
    await query(
      "insert into sessions (token_hash, user_id, expires_at) values ($1, $2, $3)",
      [tokenHash(token), userId, expires.toISOString()]
    );
  }
  if (Math.random() < 0.02) {
    // Opportunistic cleanup; never awaited, never on the hot path.
    void query("delete from sessions where expires_at < now()").catch(() => {});
  }
  return token;
}

export function sessionCookieOptions(maxAgeSeconds = SESSION_DAYS * 24 * 60 * 60) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
    secure: process.env.NODE_ENV === "production",
  };
}

export function readSessionToken(req: Request): string | null {
  const cookie = req.headers.get("cookie") || "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      const value = rest.join("=").trim();
      return value ? decodeURIComponent(value) : null;
    }
  }
  return null;
}

export async function deleteSession(
  req: Request,
  /** When the caller resolved the session user, the auth.logout
   *  activity row is written in the SAME statement as the session
   *  delete (only if a session row actually went away). */
  logActor?: ActivityActor | null
): Promise<void> {
  const token = readSessionToken(req);
  if (!token) return;
  if (logActor) {
    await query(
      `with deleted as (
         delete from sessions where token_hash = $1 returning user_id
       ), logged as (${activityInsertSql(2, "deleted")})
       select user_id from deleted`,
      [
        tokenHash(token),
        ...activityParams(logActor, {
          action: "auth.logout",
          entityType: "auth",
          entityId: logActor.id,
          entityLabel: actorName(logActor),
          summary: `${actorName(logActor)} logged out`,
        }),
      ]
    );
  } else {
    await query("delete from sessions where token_hash = $1", [tokenHash(token)]);
  }
}

interface UserRow {
  id: string;
  role: "owner" | "staff";
  staff_id: string | null;
  display_name: string;
  staff_name: string | null;
  staff_role: "owner" | "operator" | null;
  staff_business_id: string | null;
}

export async function getAuthUser(req: Request): Promise<AuthUser | null> {
  const token = readSessionToken(req);
  if (!token) return null;
  const rows = await query<UserRow>(
    `select u.id, u.role, u.staff_id, u.display_name,
            s.name as staff_name, s.role as staff_role, s.business_id as staff_business_id
       from sessions sess
       join users u on u.id = sess.user_id
       left join staff s on s.id = u.staff_id
      where sess.token_hash = $1 and sess.expires_at > now()`,
    [tokenHash(token)]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    role: row.role,
    staffId: row.staff_id,
    displayName: row.display_name,
    staffName: row.staff_name,
    staffRole: row.staff_role,
    assignedBusinessId: row.staff_business_id,
  };
}

export async function requireUser(req: Request): Promise<AuthUser> {
  const user = await getAuthUser(req);
  if (!user) fail(401, "Please log in.");
  return user as AuthUser;
}

export async function requireOwner(req: Request): Promise<AuthUser> {
  const user = await requireUser(req);
  if (user.role !== "owner") fail(403, "Only the owner can do this.");
  return user;
}

/** Permissions object, same shape the UI store already uses (CONTRACT.md). */
export function permissionsFor(user: AuthUser) {
  if (user.role === "owner") {
    return {
      isOwner: true,
      canViewInventory: true,
      canDeleteItems: true,
      canEditEntries: true,
      canDeleteEntries: true,
      canManageStaff: true,
      canManageCatalog: true,
      allowedEntryTypes: ["store_in", "store_out"],
      assignedBusinessId: null as string | null,
      canCheckEntries: true,
    };
  }
  return {
    isOwner: false,
    canViewInventory: false,
    canDeleteItems: false,
    canEditEntries: false,
    canDeleteEntries: false,
    canManageStaff: false,
    canManageCatalog: false,
    allowedEntryTypes:
      user.staffRole === "operator" ? ["store_in", "store_out"] : [],
    assignedBusinessId: user.assignedBusinessId,
    // Transfer checker: any logged-in user may verify any Stock Out
    // entry (the receiver can be anyone on the app).
    canCheckEntries: true,
  };
}
