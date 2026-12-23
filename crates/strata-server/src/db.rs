//! `server.sqlite` (11 §2): accounts, sessions, the server's settings, its
//! workspaces with their members, the audit. The workspaces' own data stays
//! in their folders, the same as on a device (10 §3.1).
//!
//! The queries are short and by key; one connection under a lock serves the
//! whole server (a team of ten, 11 §8.5).

use rusqlite::{Connection, OptionalExtension as _, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};
use strata_core::Role;
use strata_model::NodeId;

/// The form of `server.sqlite`, kept in it as `user_version`: grows with a
/// change an older server would not understand (11 §8.1).
const FORMAT: i64 = 1;

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error("server.sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    /// An older server started over the data of a newer one: it would write
    /// what the newer does not expect.
    #[error("server.sqlite is of a newer Gexogon (format {0}, this one knows {known}): start the newer one", known = FORMAT)]
    Newer(i64),
}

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

fn read_settings(db: &Connection) -> rusqlite::Result<Settings> {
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

fn write_settings(db: &Connection, s: &Settings) -> rusqlite::Result<()> {
    let put = |key: &str, value: Option<&str>| match value {
        Some(v) => db.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value",
            params![key, v],
        ),
        None => db.execute("DELETE FROM meta WHERE key = ?1", [key]),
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
    Ok(())
}

/// Whether the login was free, and the account is there.
fn insert_account(db: &Connection, a: &Account) -> rusqlite::Result<bool> {
    let n = db.execute(
        "INSERT INTO accounts (id, login, name, password, must_change, admin, disabled, gate, created_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
         WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE login = ?2)",
        params![
            a.id, a.login, a.name, a.password, a.must_change, a.admin, a.disabled, a.gate,
            a.created_at
        ],
    )?;
    Ok(n == 1)
}

/// The account's sessions end; `but` — the one that asked stays.
fn drop_sessions(db: &Connection, account: &str, but: Option<&[u8]>) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM sessions WHERE account = ?1 AND (?2 IS NULL OR token <> ?2)",
        params![account, but],
    )?;
    Ok(())
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let mut db = Connection::open(path)?;
        // `strata admin` writes here from a process of its own.
        db.set_transaction_behavior(TransactionBehavior::Immediate);
        let format: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if format > FORMAT {
            return Err(DbError::Newer(format));
        }
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", "ON")?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch(SCHEMA)?;
        db.execute_batch(crate::access::SCHEMA)?;
        db.execute_batch(crate::notices::SCHEMA)?;
        // Which server it is, for as long as its data lives.
        db.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES ('id', ?1)",
            [NodeId::new().to_text()],
        )?;
        if format < FORMAT {
            db.pragma_update(None, "user_version", FORMAT)?;
        }
        Ok(Self { db: Mutex::new(db) })
    }

    /// The server's own mark, the end of its id: the start is the time.
    pub fn id(&self) -> Result<String> {
        let id: String =
            self.lock()
                .query_row("SELECT value FROM meta WHERE key = 'id'", [], |r| r.get(0))?;
        Ok(id[id.len().saturating_sub(10)..].to_owned())
    }

    pub(crate) fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic while it was held left at most a rolled back transaction.
        self.db.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // --- settings

    pub fn settings(&self) -> Result<Settings> {
        Ok(read_settings(&self.lock())?)
    }

    /// Read, changed and written in one step: two administrators at once do
    /// not put back what the other has just changed.
    pub fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let mut s = read_settings(&tx)?;
        change(&mut s);
        write_settings(&tx, &s)?;
        Ok(tx.commit()?)
    }

    // --- accounts

    /// A new account; false — the login is taken.
    pub fn add_account(&self, a: &Account) -> Result<bool> {
        Ok(insert_account(&self.lock(), a)?)
    }

    /// The first account with the settings it begins with; false — there is
    /// one already: two people at the setup page at once leave one
    /// administrator, and one server password.
    pub fn set_up(&self, a: &Account, change: impl FnOnce(&mut Settings)) -> Result<bool> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let taken = tx.query_row("SELECT EXISTS (SELECT 1 FROM accounts)", [], |r| r.get(0))?;
        if taken || !insert_account(&tx, a)? {
            return Ok(false);
        }
        let mut s = read_settings(&tx)?;
        change(&mut s);
        write_settings(&tx, &s)?;
        tx.commit()?;
        Ok(true)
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

    /// What an administrator changes of an account — its name, its right, on
    /// or off: how it was and how it is. None — the server would be left with
    /// no administrator who can sign in, and nothing is written. Read and
    /// written in one step: two at once do not undo each other.
    pub fn change_account(
        &self,
        id: &str,
        change: impl FnOnce(&mut Account),
    ) -> Result<Option<(Account, Account)>> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let was = tx.query_row(
            &format!("SELECT {ACCOUNT} FROM accounts WHERE id = ?1"),
            [id],
            account,
        )?;
        let mut now = was.clone();
        change(&mut now);
        let leads = |a: &Account| a.admin && !a.disabled;
        if leads(&was) && !leads(&now) {
            let others: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM accounts WHERE admin AND NOT disabled AND id <> ?1)",
                [id],
                |r| r.get(0),
            )?;
            if !others {
                return Ok(None);
            }
        }
        tx.execute(
            "UPDATE accounts SET name = ?2, admin = ?3, disabled = ?4 WHERE id = ?1",
            params![id, now.name, now.admin, now.disabled],
        )?;
        tx.commit()?;
        Ok(Some((was, now)))
    }

    pub fn set_name(&self, id: &str, name: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE accounts SET name = ?2 WHERE id = ?1",
            params![id, name],
        )?;
        Ok(())
    }

    /// The account was let in by the server password of this number (11 §6.0).
    pub fn pass_gate(&self, id: &str, gate: i64) -> Result<()> {
        self.lock().execute(
            "UPDATE accounts SET gate = ?2 WHERE id = ?1",
            params![id, gate],
        )?;
        Ok(())
    }

    /// One's own new password in the place of the one kept as `was`; the
    /// sessions begun with that one end, but for `stay`. False — it is not
    /// that one by now: an administrator gave another while it was checked.
    pub fn change_password(
        &self,
        id: &str,
        was: &str,
        password: &str,
        stay: Option<&[u8]>,
    ) -> Result<bool> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        let n = tx.execute(
            "UPDATE accounts SET password = ?3, must_change = 0 WHERE id = ?1 AND password = ?2",
            params![id, was, password],
        )?;
        if n == 1 {
            drop_sessions(&tx, id, stay)?;
        }
        tx.commit()?;
        Ok(n == 1)
    }

    /// A temporary password in the place of whatever there was; every session
    /// ends with it. `on` — a disabled account is on again.
    pub fn reset_password(&self, id: &str, password: &str, on: bool) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        tx.execute(
            "UPDATE accounts SET password = ?2, must_change = 1, disabled = disabled AND NOT ?3
             WHERE id = ?1",
            params![id, password, on],
        )?;
        drop_sessions(&tx, id, None)?;
        Ok(tx.commit()?)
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

    /// A session of the account that was let in; false — its password is
    /// another by now, or it is off: that came while the password was checked.
    pub fn begin_session(&self, token: &[u8], a: &Account, device: &str) -> Result<bool> {
        let now = now_ms();
        let db = self.lock();
        let n = db.execute(
            "INSERT INTO sessions (token, account, device, created_at, seen_at)
             SELECT ?1, id, ?4, ?5, ?5 FROM accounts
             WHERE id = ?2 AND password = ?3 AND NOT disabled",
            params![token, a.id, a.password, device, now],
        )?;
        if n == 1 {
            db.execute(
                "UPDATE accounts SET seen_at = ?2 WHERE id = ?1",
                params![a.id, now],
            )?;
        }
        db.execute(
            "DELETE FROM sessions WHERE seen_at < ?1",
            [now - SESSION_DAYS * DAY_MS],
        )?;
        Ok(n == 1)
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

    /// «Выйти на всех устройствах», an account disabled.
    pub fn end_sessions(&self, account: &str) -> Result<()> {
        Ok(drop_sessions(&self.lock(), account, None)?)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A server's list with one administrator, «ann», whose password is `one`.
    fn db() -> (Db, Account) {
        let db = Db::open(Path::new(":memory:")).expect("a database");
        let ann = person("ann", true);
        assert!(db.set_up(&ann, |_| {}).expect("written"));
        (db, ann)
    }

    fn person(login: &str, admin: bool) -> Account {
        Account {
            id: format!("id-{login}"),
            login: login.to_owned(),
            name: login.to_owned(),
            password: "one".to_owned(),
            must_change: false,
            admin,
            disabled: false,
            gate: 0,
            created_at: 1,
            seen_at: None,
        }
    }

    #[test]
    fn the_data_of_a_newer_server_is_not_opened() {
        let file =
            std::env::temp_dir().join(format!("gexogon-{}.sqlite", crate::auth::new_token().0));
        drop(Db::open(&file).expect("a new one"));
        let db = Connection::open(&file).unwrap();
        let format = |db: &Connection| -> i64 {
            db.query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(format(&db), FORMAT);
        db.pragma_update(None, "user_version", FORMAT + 1).unwrap();
        let refused = Db::open(&file).expect_err("not opened");
        assert!(matches!(refused, DbError::Newer(n) if n == FORMAT + 1));
        assert_eq!(format(&db), FORMAT + 1, "and not touched");
        drop(db);
        for end in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{end}", file.display()));
        }
    }

    #[test]
    fn a_password_reset_while_the_old_one_was_checked_stands() {
        let (db, ann) = db();
        assert!(db.begin_session(b"before", &ann, "web").unwrap());
        // `ann` is the account as it was read before the check of `one`.
        db.reset_password(&ann.id, "given", false).unwrap();
        assert!(db.session(b"before").unwrap().is_none());
        assert!(!db.begin_session(b"late", &ann, "web").unwrap());
        assert!(db.session(b"late").unwrap().is_none());
        assert!(
            !db.change_password(&ann.id, "one", "two", None).unwrap(),
            "the old password chooses no new one"
        );
        let now = db.account(&ann.id).unwrap().unwrap();
        assert_eq!((now.password.as_str(), now.must_change), ("given", true));
        // By the one given one's own is chosen, and it lets one in.
        assert!(db.change_password(&ann.id, "given", "two", None).unwrap());
        let now = db.account(&ann.id).unwrap().unwrap();
        assert!(!now.must_change);
        assert!(db.begin_session(b"after", &now, "web").unwrap());
        assert_eq!(db.session(b"after").unwrap().unwrap().login, "ann");
    }

    #[test]
    fn one_s_own_password_ends_the_other_sessions_only() {
        let (db, ann) = db();
        for token in [b"here", b"home"] {
            assert!(db.begin_session(token, &ann, "web").unwrap());
        }
        assert!(
            db.change_password(&ann.id, "one", "two", Some(b"here"))
                .unwrap()
        );
        assert!(db.session(b"here").unwrap().is_some());
        assert!(db.session(b"home").unwrap().is_none());
    }

    #[test]
    fn what_a_person_changes_leaves_what_an_administrator_did() {
        let (db, _) = db();
        let bob = person("bob", true);
        assert!(db.add_account(&bob).unwrap());
        let changed = db.change_account(&bob.id, |a| {
            a.disabled = true;
            a.admin = false;
        });
        let (was, now) = changed.unwrap().unwrap();
        assert!(was.admin && !was.disabled && !now.admin && now.disabled);
        // Asked before they were switched off, written after.
        db.set_name(&bob.id, "Bob").unwrap();
        db.pass_gate(&bob.id, 3).unwrap();
        db.change_password(&bob.id, "one", "two", None).unwrap();
        let bob = db.account(&bob.id).unwrap().unwrap();
        assert!(bob.disabled && !bob.admin);
        assert_eq!((bob.name.as_str(), bob.gate), ("Bob", 3));
        assert!(!db.begin_session(b"t", &bob, "web").unwrap());
        // The command at the server itself turns them on (11 §9).
        db.reset_password(&bob.id, "given", true).unwrap();
        assert!(!db.account(&bob.id).unwrap().unwrap().disabled);
    }

    #[test]
    fn the_last_administrator_who_can_sign_in_stays_one() {
        let (db, ann) = db();
        let off = |id: &str| db.change_account(id, |a| a.disabled = true).unwrap();
        let plain = |id: &str| db.change_account(id, |a| a.admin = false).unwrap();
        assert!(off(&ann.id).is_none() && plain(&ann.id).is_none());
        let bob = person("bob", true);
        assert!(db.add_account(&bob).unwrap());
        assert!(off(&ann.id).is_some());
        assert!(plain(&bob.id).is_none(), "ann cannot sign in");
        let ann = db.account(&ann.id).unwrap().unwrap();
        assert!(ann.disabled && ann.admin);
    }

    #[test]
    fn the_server_is_set_up_once() {
        let (db, _) = db();
        let late = db.set_up(&person("eve", true), |s| s.name = "Eve's".into());
        assert!(!late.unwrap());
        assert_eq!(db.settings().unwrap().name, "Gexogon");
        assert!(db.by_login("eve").unwrap().is_none());
        // Each change of the settings keeps what another has just changed.
        db.change_settings(|s| s.guests = false).unwrap();
        db.change_settings(|s| s.name = "Ours".into()).unwrap();
        let s = db.settings().unwrap();
        assert!(!s.guests && s.name == "Ours");
    }
}
