//! `server.sqlite` (11 §2): accounts, sessions, the server's settings, its
//! workspaces with their members, the audit. The workspaces' own data stays
//! in their folders, the same as on a device (10 §3.1).
//!
//! The queries are short and by key; one connection under a lock serves the
//! whole server (a team of ten, 11 §8.5).

use rusqlite::{Connection, OptionalExtension as _, Row, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use strata_core::Role;

#[derive(Debug, thiserror::Error)]
#[error("server.sqlite: {0}")]
pub struct DbError(#[from] rusqlite::Error);

pub type Result<T> = std::result::Result<T, DbError>;

/// A session lives 30 days after it was last used (11 §6.0).
pub const SESSION_DAYS: i64 = 30;
pub const DAY_MS: i64 = 86_400_000;
/// The audit's rows are kept a year (11 §8.3).
const AUDIT_DAYS: i64 = 365;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS accounts (
  id          TEXT PRIMARY KEY,
  login       TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  password    TEXT NOT NULL,
  must_change INTEGER NOT NULL DEFAULT 0,
  admin       INTEGER NOT NULL DEFAULT 0,
  disabled    INTEGER NOT NULL DEFAULT 0,
  gate        INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  seen_at     INTEGER
);
CREATE TABLE IF NOT EXISTS sessions (
  token      BLOB PRIMARY KEY,
  account    TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  device     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  seen_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account);
CREATE TABLE IF NOT EXISTS spaces (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  owner      TEXT NOT NULL REFERENCES accounts (id),
  everyone   TEXT,
  created_at INTEGER NOT NULL,
  edited_at  INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE TABLE IF NOT EXISTS members (
  space    TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  account  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  role     TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (space, account)
);
CREATE INDEX IF NOT EXISTS members_account ON members (account);
CREATE TABLE IF NOT EXISTS opened (
  space   TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  account TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  at      INTEGER NOT NULL,
  PRIMARY KEY (space, account)
);
CREATE TABLE IF NOT EXISTS audit (
  id      INTEGER PRIMARY KEY,
  ts      INTEGER NOT NULL,
  actor   TEXT,
  event   TEXT NOT NULL,
  subject TEXT,
  detail  TEXT
);
";

#[derive(Clone, Debug, PartialEq)]
pub struct Account {
    pub id: String,
    pub login: String,
    pub name: String,
    /// Argon2id, as a PHC string.
    pub password: String,
    /// The password is one an administrator made: the next sign-in changes it.
    pub must_change: bool,
    pub admin: bool,
    pub disabled: bool,
    /// The server password this account has given, by its number.
    pub gate: i64,
    pub created_at: i64,
    pub seen_at: Option<i64>,
}

const ACCOUNT: &str =
    "id, login, name, password, must_change, admin, disabled, gate, created_at, seen_at";

fn account(r: &Row<'_>) -> rusqlite::Result<Account> {
    Ok(Account {
        id: r.get(0)?,
        login: r.get(1)?,
        name: r.get(2)?,
        password: r.get(3)?,
        must_change: r.get(4)?,
        admin: r.get(5)?,
        disabled: r.get(6)?,
        gate: r.get(7)?,
        created_at: r.get(8)?,
        seen_at: r.get(9)?,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub struct Space {
    pub id: String,
    pub name: String,
    pub owner: String,
    /// «Всем на сервере» (11 §5): the role of every account; none — closed.
    pub everyone: Option<Role>,
    pub created_at: i64,
    pub edited_at: i64,
    /// In `deleted/` since then, for thirty days.
    pub deleted_at: Option<i64>,
}

pub(crate) fn role_at(r: &Row<'_>, at: usize) -> rusqlite::Result<Option<Role>> {
    Ok(r.get::<_, Option<String>>(at)?
        .and_then(|s| Role::parse(&s)))
}

fn space(r: &Row<'_>) -> rusqlite::Result<Space> {
    Ok(Space {
        id: r.get(0)?,
        name: r.get(1)?,
        owner: r.get(2)?,
        everyone: role_at(r, 3)?,
        created_at: r.get(4)?,
        edited_at: r.get(5)?,
        deleted_at: r.get(6)?,
    })
}

const SPACE: &str = "s.id, s.name, s.owner, s.everyone, s.created_at, s.edited_at, s.deleted_at";

/// Who may join the server by themselves (11 §6.0).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Registration {
    Open,
    Closed,
}

/// Who may make workspaces on the server (11 §7.3 `workspace_creators`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Creators {
    All,
    Admins,
}

/// The server's settings, the administrator's to change (11 §9).
#[derive(Clone, Debug, PartialEq)]
pub struct Settings {
    pub name: String,
    pub registration: Registration,
    pub creators: Creators,
    /// A link to a board opens for one with no account, to look (☑ Q-11-14).
    pub guests: bool,
    /// The server password (11 §6.0) as a PHC string; none — no gate.
    pub password: Option<String>,
    /// Which server password it is: grows with every new one.
    pub gate: i64,
}

/// A row of the audit (11 §8.3).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AuditRow {
    pub id: i64,
    pub ts: i64,
    pub actor: Option<String>,
    pub event: String,
    pub subject: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug)]
pub struct Db {
    db: Mutex<Connection>,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch(crate::access::SCHEMA)?;
        db.execute_batch(crate::notices::SCHEMA)?;
        Ok(Self { db: Mutex::new(db) })
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic while it was held left at most a rolled back transaction.
        self.db.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // --- settings

    pub fn settings(&self) -> Result<Settings> {
        let db = self.lock();
        let get = |key: &str| -> rusqlite::Result<Option<String>> {
            db.prepare_cached("SELECT value FROM meta WHERE key = ?1")?
                .query_row([key], |r| r.get(0))
                .optional()
        };
        Ok(Settings {
            name: get("name")?.unwrap_or_else(|| "Gexogon".to_owned()),
            registration: match get("registration")?.as_deref() {
                Some("closed") => Registration::Closed,
                _ => Registration::Open,
            },
            creators: match get("creators")?.as_deref() {
                Some("admins") => Creators::Admins,
                _ => Creators::All,
            },
            guests: get("guests")?.as_deref() != Some("off"),
            password: get("password")?,
            gate: get("gate")?.and_then(|v| v.parse().ok()).unwrap_or(0),
        })
    }

    pub fn save_settings(&self, s: &Settings) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let put = |key: &str, value: Option<&str>| match value {
            Some(v) => tx.execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, v],
            ),
            None => tx.execute("DELETE FROM meta WHERE key = ?1", [key]),
        };
        put("name", Some(&s.name))?;
        put(
            "registration",
            Some(match s.registration {
                Registration::Open => "open",
                Registration::Closed => "closed",
            }),
        )?;
        put(
            "creators",
            Some(match s.creators {
                Creators::All => "all",
                Creators::Admins => "admins",
            }),
        )?;
        put("guests", Some(if s.guests { "on" } else { "off" }))?;
        put("password", s.password.as_deref())?;
        put("gate", Some(&s.gate.to_string()))?;
        Ok(tx.commit()?)
    }

    // --- accounts

    /// A new account; false — the login is taken. `first` makes it only
    /// while the server has none: two people at the setup page at once
    /// leave one administrator.
    pub fn add_account(&self, a: &Account, first: bool) -> Result<bool> {
        let n = self.lock().execute(
            "INSERT INTO accounts (id, login, name, password, must_change, admin, disabled, gate, created_at)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
             WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE login = ?2)
               AND (NOT ?10 OR NOT EXISTS (SELECT 1 FROM accounts))",
            params![
                a.id, a.login, a.name, a.password, a.must_change, a.admin, a.disabled, a.gate,
                a.created_at, first
            ],
        )?;
        Ok(n == 1)
    }

    pub fn account(&self, id: &str) -> Result<Option<Account>> {
        Ok(self
            .lock()
            .prepare_cached(&format!("SELECT {ACCOUNT} FROM accounts WHERE id = ?1"))?
            .query_row([id], account)
            .optional()?)
    }

    pub fn by_login(&self, login: &str) -> Result<Option<Account>> {
        Ok(self
            .lock()
            .prepare_cached(&format!("SELECT {ACCOUNT} FROM accounts WHERE login = ?1"))?
            .query_row([login.to_lowercase()], account)
            .optional()?)
    }

    pub fn accounts(&self) -> Result<Vec<Account>> {
        let db = self.lock();
        let mut q = db.prepare_cached(&format!(
            "SELECT {ACCOUNT} FROM accounts ORDER BY created_at, id"
        ))?;
        let rows = q.query_map([], account)?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    pub fn has_accounts(&self) -> Result<bool> {
        Ok(self
            .lock()
            .query_row("SELECT EXISTS (SELECT 1 FROM accounts)", [], |r| r.get(0))?)
    }

    /// The account written back whole, its login and id aside.
    pub fn save_account(&self, a: &Account) -> Result<()> {
        self.lock().execute(
            "UPDATE accounts SET name = ?2, password = ?3, must_change = ?4, admin = ?5,
               disabled = ?6, gate = ?7 WHERE id = ?1",
            params![
                a.id,
                a.name,
                a.password,
                a.must_change,
                a.admin,
                a.disabled,
                a.gate
            ],
        )?;
        Ok(())
    }

    /// [`Self::save_account`], unless it leaves the server with no
    /// administrator who can sign in: then nothing is written, false.
    pub fn save_account_but_last_admin(&self, a: &Account) -> Result<bool> {
        let n = self.lock().execute(
            "UPDATE accounts SET name = ?2, admin = ?3, disabled = ?4
             WHERE id = ?1 AND ((?3 AND NOT ?4) OR NOT (admin AND NOT disabled) OR EXISTS (
               SELECT 1 FROM accounts WHERE admin AND NOT disabled AND id <> ?1))",
            params![a.id, a.name, a.admin, a.disabled],
        )?;
        Ok(n == 1)
    }

    /// Workspaces and boards the account owns: what is left when it goes.
    pub fn owns(&self, account: &str) -> Result<i64> {
        Ok(self
            .lock()
            .prepare_cached(
                "SELECT (SELECT count(*) FROM spaces WHERE owner = ?1 AND deleted_at IS NULL)
                      + (SELECT count(*) FROM access a JOIN spaces s ON s.id = a.space
                         WHERE a.owner = ?1 AND NOT a.gone AND s.deleted_at IS NULL)",
            )?
            .query_row([account], |r| r.get(0))?)
    }

    // --- sessions, by the hash of their token

    pub fn add_session(&self, token: &[u8], account: &str, device: &str) -> Result<()> {
        let now = now_ms();
        let db = self.lock();
        db.execute(
            "INSERT INTO sessions (token, account, device, created_at, seen_at)
             VALUES (?1, ?2, ?3, ?4, ?4)",
            params![token, account, device, now],
        )?;
        db.execute(
            "UPDATE accounts SET seen_at = ?2 WHERE id = ?1",
            params![account, now],
        )?;
        db.execute(
            "DELETE FROM sessions WHERE seen_at < ?1",
            [now - SESSION_DAYS * DAY_MS],
        )?;
        Ok(())
    }

    /// The account of a session, if it lives: not past its days, the account
    /// not disabled. Its use prolongs it, written at most once an hour.
    pub fn session(&self, token: &[u8]) -> Result<Option<Account>> {
        let now = now_ms();
        let db = self.lock();
        let found = db
            .prepare_cached(
                "SELECT a.id, a.login, a.name, a.password, a.must_change, a.admin, a.disabled,
                        a.gate, a.created_at, a.seen_at, s.seen_at
                 FROM sessions s JOIN accounts a ON a.id = s.account
                 WHERE s.token = ?1 AND s.seen_at >= ?2 AND NOT a.disabled",
            )?
            .query_row(params![token, now - SESSION_DAYS * DAY_MS], |r| {
                Ok((account(r)?, r.get::<_, i64>(10)?))
            })
            .optional()?;
        let Some((a, seen)) = found else {
            return Ok(None);
        };
        if now - seen > 3_600_000 {
            db.execute(
                "UPDATE sessions SET seen_at = ?2 WHERE token = ?1",
                params![token, now],
            )?;
            db.execute(
                "UPDATE accounts SET seen_at = ?2 WHERE id = ?1",
                params![a.id, now],
            )?;
        }
        Ok(Some(a))
    }

    pub fn end_session(&self, token: &[u8]) -> Result<()> {
        self.lock()
            .execute("DELETE FROM sessions WHERE token = ?1", [token])?;
        Ok(())
    }

    /// «Выйти на всех устройствах», a password reset, an account disabled;
    /// `but` — the session that asked stays.
    pub fn end_sessions(&self, account: &str, but: Option<&[u8]>) -> Result<()> {
        self.lock().execute(
            "DELETE FROM sessions WHERE account = ?1 AND (?2 IS NULL OR token <> ?2)",
            params![account, but],
        )?;
        Ok(())
    }

    // --- workspaces

    pub fn add_space(&self, id: &str, name: &str, owner: &str) -> Result<()> {
        let now = now_ms();
        self.lock().execute(
            "INSERT INTO spaces (id, name, owner, created_at, edited_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            params![id, name, owner, now],
        )?;
        Ok(())
    }

    pub fn space(&self, id: &str) -> Result<Option<Space>> {
        Ok(self
            .lock()
            .prepare_cached(&format!(
                "SELECT {SPACE} FROM spaces s WHERE s.id = ?1 AND s.deleted_at IS NULL"
            ))?
            .query_row([id], space)
            .optional()?)
    }

    /// The id is known to the server, a deleted workspace's too: it is not
    /// given again while its folder is kept.
    pub fn knows_space(&self, id: &str) -> Result<bool> {
        Ok(self.lock().query_row(
            "SELECT EXISTS (SELECT 1 FROM spaces WHERE id = ?1)",
            [id],
            |r| r.get(0),
        )?)
    }

    /// Every workspace, the deleted that are still kept too: the administrator's list.
    pub fn spaces(&self) -> Result<Vec<Space>> {
        let db = self.lock();
        let mut q = db.prepare_cached(&format!(
            "SELECT {SPACE} FROM spaces s ORDER BY s.created_at, s.id"
        ))?;
        let rows = q.query_map([], space)?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    /// The workspaces `account` may see, each with its role and when it last
    /// opened it: the one it opened last first (✅ Q-16-12).
    pub fn spaces_of(&self, account: &str) -> Result<Vec<(Space, Role, Option<i64>)>> {
        let db = self.lock();
        let mut q = db.prepare_cached(&format!(
            "SELECT {SPACE}, m.role, o.at
             FROM spaces s
             LEFT JOIN members m ON m.space = s.id AND m.account = ?1
             LEFT JOIN opened o ON o.space = s.id AND o.account = ?1
             WHERE s.deleted_at IS NULL
               AND (s.owner = ?1 OR m.role IS NOT NULL OR s.everyone IS NOT NULL)
             ORDER BY COALESCE(o.at, 0) DESC, s.created_at DESC, s.id"
        ))?;
        let rows = q
            .query_map([account], |r| {
                Ok((space(r)?, role_at(r, 7)?, r.get::<_, Option<i64>>(8)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(s, own, at)| {
                let role = effective(&s, account, own)?;
                Some((s, role, at))
            })
            .collect())
    }

    /// The role `account` acts under in `id` (11 §5): the stronger of its
    /// own and «всем на сервере»; none — it may not see it, or it is gone.
    pub fn role(&self, account: &str, id: &str) -> Result<Option<Role>> {
        let db = self.lock();
        let found = db
            .prepare_cached(&format!(
                "SELECT {SPACE}, m.role FROM spaces s
                 LEFT JOIN members m ON m.space = s.id AND m.account = ?2
                 WHERE s.id = ?1 AND s.deleted_at IS NULL"
            ))?
            .query_row(params![id, account], |r| Ok((space(r)?, role_at(r, 7)?)))
            .optional()?;
        Ok(found.and_then(|(s, own)| effective(&s, account, own)))
    }

    /// The invited, by when they were (the owner is not among them).
    pub fn members(&self, id: &str) -> Result<Vec<(String, Role)>> {
        let db = self.lock();
        let mut q = db.prepare_cached(
            "SELECT account, role FROM members WHERE space = ?1 ORDER BY added_at, account",
        )?;
        let rows = q
            .query_map([id], |r| Ok((r.get::<_, String>(0)?, role_at(r, 1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(a, r)| Some((a, r?)))
            .collect())
    }

    /// Invites, changes the role, or — none — takes the member out.
    pub fn set_member(&self, id: &str, account: &str, role: Option<Role>) -> Result<()> {
        let db = self.lock();
        match role {
            Some(r) => db.execute(
                "INSERT INTO members (space, account, role, added_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (space, account) DO UPDATE SET role = excluded.role",
                params![id, account, r.as_str(), now_ms()],
            )?,
            None => db.execute(
                "DELETE FROM members WHERE space = ?1 AND account = ?2",
                params![id, account],
            )?,
        };
        Ok(())
    }

    pub fn set_everyone(&self, id: &str, role: Option<Role>) -> Result<()> {
        self.lock().execute(
            "UPDATE spaces SET everyone = ?2 WHERE id = ?1",
            params![id, role.map(Role::as_str)],
        )?;
        Ok(())
    }

    /// The workspace passes to `to`; who had it stays as an editor.
    pub fn set_owner(&self, id: &str, to: &str) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO members (space, account, role, added_at)
             SELECT id, owner, 'editor', ?2 FROM spaces WHERE id = ?1 AND owner <> ?3
             ON CONFLICT (space, account) DO UPDATE SET role = 'editor'",
            params![id, now_ms(), to],
        )?;
        tx.execute(
            "DELETE FROM members WHERE space = ?1 AND account = ?2",
            params![id, to],
        )?;
        tx.execute(
            "UPDATE spaces SET owner = ?2 WHERE id = ?1",
            params![id, to],
        )?;
        Ok(tx.commit()?)
    }

    pub fn rename_space(&self, id: &str, name: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE spaces SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        Ok(())
    }

    pub fn edited(&self, id: &str) -> Result<()> {
        self.lock()
            .prepare_cached("UPDATE spaces SET edited_at = ?2 WHERE id = ?1")?
            .execute(params![id, now_ms()])?;
        Ok(())
    }

    pub fn opened(&self, id: &str, account: &str) -> Result<()> {
        self.lock().execute(
            "INSERT INTO opened (space, account, at) VALUES (?1, ?2, ?3)
             ON CONFLICT (space, account) DO UPDATE SET at = excluded.at",
            params![id, account, now_ms()],
        )?;
        Ok(())
    }

    /// A deleted workspace leaves every list; its folder waits 30 days.
    pub fn delete_space(&self, id: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE spaces SET deleted_at = ?2 WHERE id = ?1 AND deleted_at IS NULL",
            params![id, now_ms()],
        )?;
        Ok(())
    }

    /// Back to the lists, as it was; false — there is no such deleted one.
    pub fn restore_space(&self, id: &str) -> Result<bool> {
        let n = self.lock().execute(
            "UPDATE spaces SET deleted_at = NULL WHERE id = ?1 AND deleted_at IS NOT NULL",
            [id],
        )?;
        Ok(n == 1)
    }

    /// The workspaces deleted before `ts`, taken off the server for good.
    pub fn forget_deleted(&self, ts: i64) -> Result<Vec<String>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let ids: Vec<String> = {
            let mut q = tx.prepare("SELECT id FROM spaces WHERE deleted_at < ?1")?;
            q.query_map([ts], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?
        };
        tx.execute("DELETE FROM spaces WHERE deleted_at < ?1", [ts])?;
        tx.commit()?;
        Ok(ids)
    }

    // --- audit

    /// A line of the audit; never a password, a token or what is in a
    /// workspace (11 §8.3). A failure to write it does not stop what it is about.
    pub fn log(
        &self,
        actor: Option<&str>,
        event: &str,
        subject: Option<&str>,
        detail: Option<&str>,
    ) {
        let now = now_ms();
        let db = self.lock();
        let _ = db.execute(
            "INSERT INTO audit (ts, actor, event, subject, detail) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![now, actor, event, subject, detail],
        );
        let _ = db.execute(
            "DELETE FROM audit WHERE ts < ?1",
            [now - AUDIT_DAYS * DAY_MS],
        );
    }

    /// A page of the audit, the newest first, older than row `before`.
    pub fn audit(&self, before: Option<i64>, limit: i64) -> Result<Vec<AuditRow>> {
        let db = self.lock();
        let mut q = db.prepare_cached(
            "SELECT id, ts, actor, event, subject, detail FROM audit
             WHERE ?1 IS NULL OR id < ?1 ORDER BY id DESC LIMIT ?2",
        )?;
        let rows = q
            .query_map(params![before, limit], |r| {
                Ok(AuditRow {
                    id: r.get(0)?,
                    ts: r.get(1)?,
                    actor: r.get(2)?,
                    event: r.get(3)?,
                    subject: r.get(4)?,
                    detail: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }
}

fn effective(s: &Space, account: &str, own: Option<Role>) -> Option<Role> {
    if s.owner == account {
        return Some(Role::Owner);
    }
    own.max(s.everyone)
}
