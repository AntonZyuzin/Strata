//! What a person is told of (06 §20.5): they were named in a comment, or
//! someone answered in a thread they take part in. Kept beside the accounts:
//! one list over all the workspaces. What a board closed to them since says
//! is not shown.

use crate::db::{Db, DbError, now_ms};
use rusqlite::params;
use serde::Serialize;

type Result<T, E = DbError> = std::result::Result<T, E>;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS notices (
  account TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  space   TEXT NOT NULL,
  node    TEXT NOT NULL,
  thread  TEXT NOT NULL,
  comment TEXT NOT NULL,
  named   INTEGER NOT NULL,
  author  TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  text    TEXT NOT NULL,
  seen    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account, comment),
  FOREIGN KEY (space, node) REFERENCES access (space, node) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS notices_account ON notices (account, ts);
CREATE INDEX IF NOT EXISTS notices_thread ON notices (thread);
";

/// Kept for a person: the older ones go.
const KEPT: i64 = 200;
/// Shown at once.
const SHOWN: usize = 50;

/// One thing a person is told of.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub space: String,
    pub board: String,
    pub name: String,
    pub thread: String,
    pub comment: String,
    /// Named in it; else an answer in a thread of theirs.
    pub named: bool,
    pub author: String,
    pub author_name: String,
    pub ts: i64,
    pub text: String,
    pub seen: bool,
}

/// A comment to be told of: where it is, whose, what it says.
#[derive(Clone, Copy, Debug)]
pub struct Told<'a> {
    pub space: &'a str,
    pub node: &'a str,
    pub thread: &'a str,
    pub comment: &'a str,
    pub author: &'a str,
    pub text: &'a str,
}

impl Db {
    pub fn notice(&self, account: &str, named: bool, t: &Told<'_>) -> Result<()> {
        let db = self.lock();
        db.execute(
            "INSERT INTO notices (account, space, node, thread, comment, named, author, ts, text)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT (account, comment) DO UPDATE SET named = excluded.named, text = excluded.text",
            params![
                account, t.space, t.node, t.thread, t.comment, named, t.author, now_ms(), t.text
            ],
        )?;
        db.execute(
            "DELETE FROM notices WHERE account = ?1 AND rowid NOT IN
               (SELECT rowid FROM notices WHERE account = ?1 ORDER BY ts DESC LIMIT ?2)",
            params![account, KEPT],
        )?;
        Ok(())
    }

    /// The comment says something else now; whoever was told of it reads that.
    pub fn renotice(&self, comment: &str, text: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE notices SET text = ?2 WHERE comment = ?1",
            [comment, text],
        )?;
        Ok(())
    }

    /// A board is gone for good, and what was said on it (05 §15 rule 4).
    pub fn forget_notices(&self, space: &str, node: &str) -> Result<()> {
        self.lock().execute(
            "DELETE FROM notices WHERE space = ?1 AND node = ?2",
            params![space, node],
        )?;
        Ok(())
    }

    /// A comment or a whole thread is deleted: nobody is told of it any more.
    /// Back — whose lists changed.
    pub fn unnotice(&self, thread: &str, comment: Option<&str>) -> Result<Vec<String>> {
        let db = self.lock();
        let whose = db
            .prepare_cached(
                "SELECT DISTINCT account FROM notices
                 WHERE thread = ?1 AND (?2 IS NULL OR comment = ?2)",
            )?
            .query_map(params![thread, comment], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        db.execute(
            "DELETE FROM notices WHERE thread = ?1 AND (?2 IS NULL OR comment = ?2)",
            params![thread, comment],
        )?;
        Ok(whose)
    }

    /// The person has read a thread, a board's talk, or — with neither named
    /// — looked through all of it. True — something was new to them.
    pub fn noticed(&self, account: &str, node: Option<&str>, thread: Option<&str>) -> Result<bool> {
        Ok(self.lock().execute(
            "UPDATE notices SET seen = 1 WHERE account = ?1 AND NOT seen
               AND (?2 IS NULL OR node = ?2) AND (?3 IS NULL OR thread = ?3)",
            params![account, node, thread],
        )? > 0)
    }

    /// The latest first; those on boards closed to the person left out.
    pub fn notices(&self, account: &str) -> Result<Vec<Notice>> {
        let rows = {
            let db = self.lock();
            db.prepare_cached(
                "SELECT n.space, n.node, a.name, n.thread, n.comment, n.named, n.author,
                   coalesce(p.name, ''), n.ts, n.text, n.seen
                 FROM notices n JOIN access a ON a.space = n.space AND a.node = n.node
                 LEFT JOIN accounts p ON p.id = n.author
                 WHERE n.account = ?1 AND NOT a.trashed AND NOT a.gone
                 ORDER BY n.ts DESC, n.comment DESC",
            )?
            .query_map([account], |r| {
                Ok(Notice {
                    space: r.get(0)?,
                    board: r.get(1)?,
                    name: r.get(2)?,
                    thread: r.get(3)?,
                    comment: r.get(4)?,
                    named: r.get(5)?,
                    author: r.get(6)?,
                    author_name: r.get(7)?,
                    ts: r.get(8)?,
                    text: r.get(9)?,
                    seen: r.get(10)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
        };
        let mut out = Vec::new();
        for n in rows {
            if out.len() == SHOWN {
                break;
            }
            if self.role_on(account, &n.space, &n.board)?.is_some() {
                out.push(n);
            }
        }
        Ok(out)
    }
}
