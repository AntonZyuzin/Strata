//! Whose a board is and whom it is open to (05 §16, 11 §5): the owner, the
//! people let in with their roles, «всем на сервере», the link. Kept by node,
//! whatever its kind: which kinds have an owner is the core's to say
//! (`strata_core::OWNED`).

use crate::db::{Db, Result, now_ms, role_at};
use rusqlite::{OptionalExtension as _, Row, params};
use serde::Serialize;
use strata_core::{OwnedNode, Role, Sight};
use strata_model::NodeId;

pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS access (
  space      TEXT NOT NULL REFERENCES spaces (id) ON DELETE CASCADE,
  node       TEXT NOT NULL,
  owner      TEXT NOT NULL REFERENCES accounts (id),
  name       TEXT NOT NULL,
  everyone   TEXT,
  link_role  TEXT,
  link_token TEXT UNIQUE,
  made_at    INTEGER NOT NULL,
  edited_at  INTEGER NOT NULL,
  trashed    INTEGER NOT NULL DEFAULT 0,
  gone       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (space, node)
);
CREATE INDEX IF NOT EXISTS access_owner ON access (owner);
CREATE TABLE IF NOT EXISTS access_people (
  space    TEXT NOT NULL,
  node     TEXT NOT NULL,
  account  TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  role     TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (space, node, account),
  FOREIGN KEY (space, node) REFERENCES access (space, node) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS access_people_account ON access_people (account);
CREATE TABLE IF NOT EXISTS access_visits (
  space   TEXT NOT NULL,
  node    TEXT NOT NULL,
  account TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  token   TEXT NOT NULL,
  PRIMARY KEY (space, node, account),
  FOREIGN KEY (space, node) REFERENCES access (space, node) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS access_visits_account ON access_visits (account);
";

/// A node with an owner, and whom it is open to.
#[derive(Clone, Debug, PartialEq)]
pub struct Access {
    pub space: String,
    pub node: String,
    pub owner: String,
    /// Its name as the workspace has it: the lists read it here.
    pub name: String,
    pub everyone: Option<Role>,
    /// The role by the link; none — the link is off.
    pub link: Option<Role>,
    /// The link's token, once there was one: off and on again it is the same.
    pub token: Option<String>,
    pub edited_at: i64,
    pub trashed: bool,
    /// Gone for good: the row stays, the journal still tells of the node.
    pub gone: bool,
}

const ACCESS: &str = "a.space, a.node, a.owner, a.name, a.everyone, a.link_role, a.link_token,
    a.edited_at, a.trashed, a.gone";

fn access(r: &Row<'_>) -> rusqlite::Result<Access> {
    Ok(Access {
        space: r.get(0)?,
        node: r.get(1)?,
        owner: r.get(2)?,
        name: r.get(3)?,
        everyone: role_at(r, 4)?,
        link: role_at(r, 5)?,
        token: r.get(6)?,
        edited_at: r.get(7)?,
        trashed: r.get(8)?,
        gone: r.get(9)?,
    })
}

/// Where a person's role on a node comes from: the interface says it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Via {
    Own,
    Person,
    Everyone,
    Link,
}

impl Access {
    pub fn alive(&self) -> bool {
        !self.trashed && !self.gone
    }

    /// The role of `account`, let in as `own`, who opened the link when its
    /// token was `visited` (05 §16 rule 3): the greatest there is, and by what.
    fn role_of(
        &self,
        account: &str,
        own: Option<Role>,
        visited: Option<&str>,
    ) -> Option<(Role, Via)> {
        if self.owner == account {
            return Some((Role::Owner, Via::Own));
        }
        let link = self
            .link
            .filter(|_| visited.is_some() && visited == self.token.as_deref());
        // Of equal ones the first: what was given to the person themselves.
        let mut best: Option<(Role, Via)> = None;
        for (role, via) in [
            (own, Via::Person),
            (self.everyone, Via::Everyone),
            (link, Via::Link),
        ] {
            if let Some(r) = role
                && best.is_none_or(|(b, _)| r > b)
            {
                best = Some((r, via));
            }
        }
        best
    }
}

/// The row beside the account's own role and the token it came by.
/// Link visits are ignored while the board's owner is disabled (05 §16, 11 §5).
const JOINED: &str = "FROM access a
    JOIN accounts o ON o.id = a.owner
    LEFT JOIN access_people p ON p.space = a.space AND p.node = a.node AND p.account = ?1
    LEFT JOIN access_visits v ON v.space = a.space AND v.node = a.node AND v.account = ?1
        AND NOT o.disabled";

fn joined(r: &Row<'_>) -> rusqlite::Result<(Access, Option<Role>, Option<String>)> {
    Ok((access(r)?, role_at(r, 10)?, r.get(11)?))
}

impl Db {
    /// What `account` sees and may change in `space` (05 §16): nothing for
    /// an account that is off, nothing in a workspace deleted.
    pub fn sight(&self, account: &str, space: &str) -> Result<Sight> {
        let role = self.role(account, space)?;
        let db = self.lock();
        let lives: bool = db
            .prepare_cached(
                "SELECT EXISTS (SELECT 1 FROM spaces WHERE id = ?1 AND deleted_at IS NULL)
                    AND EXISTS (SELECT 1 FROM accounts WHERE id = ?2 AND NOT disabled)",
            )?
            .query_row([space, account], |r| r.get(0))?;
        let mut sight = Sight {
            space: role.filter(|_| lives),
            ..Sight::default()
        };
        let mut q = db.prepare_cached(&format!(
            "SELECT {ACCESS}, p.role, v.token {JOINED} WHERE a.space = ?2"
        ))?;
        for row in q.query_map([account, space], joined)? {
            let (a, own, visited) = row?;
            if let Ok(n) = NodeId::parse(&a.node) {
                let role = a.role_of(account, own, visited.as_deref());
                sight
                    .owned
                    .insert(n, role.map(|(r, _)| r).filter(|_| lives));
            }
        }
        Ok(sight)
    }

    /// What a guest with the link's `token` sees (☑ Q-11-14): the board it
    /// leads to, to look at, whatever role the link gives an account.
    pub fn guest_sight(&self, token: &str, space: &str) -> Result<Sight> {
        let board = match self.settings()?.guests {
            true => self.access_by_link(token)?,
            false => None,
        };
        let mut sight = Sight::default();
        for a in self.accesses(space)? {
            let let_in = board
                .as_ref()
                .is_some_and(|b| b.space == a.space && b.node == a.node);
            if let Ok(n) = NodeId::parse(&a.node) {
                sight.owned.insert(n, let_in.then_some(Role::Viewer));
            }
        }
        Ok(sight)
    }

    pub fn accesses(&self, space: &str) -> Result<Vec<Access>> {
        let db = self.lock();
        let mut q = db.prepare_cached(&format!(
            "SELECT {ACCESS} FROM access a JOIN spaces s ON s.id = a.space
             WHERE a.space = ?1 AND s.deleted_at IS NULL ORDER BY a.node"
        ))?;
        let rows = q
            .query_map([space], access)?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }

    pub fn access(&self, space: &str, node: &str) -> Result<Option<Access>> {
        Ok(self
            .lock()
            .prepare_cached(&format!(
                "SELECT {ACCESS} FROM access a JOIN spaces s ON s.id = a.space
                 WHERE a.space = ?1 AND a.node = ?2 AND s.deleted_at IS NULL"
            ))?
            .query_row([space, node], access)
            .optional()?)
    }

    /// The board a link leads to: one alive, its link on, its owner's account
    /// too — an account turned off lets nobody in, and its links come back
    /// with it.
    pub fn access_by_link(&self, token: &str) -> Result<Option<Access>> {
        Ok(self
            .lock()
            .prepare_cached(&format!(
                "SELECT {ACCESS} FROM access a JOIN spaces s ON s.id = a.space
                 JOIN accounts o ON o.id = a.owner AND NOT o.disabled
                 WHERE a.link_token = ?1 AND a.link_role IS NOT NULL
                   AND NOT a.trashed AND NOT a.gone AND s.deleted_at IS NULL"
            ))?
            .query_row([token], access)
            .optional()?)
    }

    /// The role of `account` on a node, and where it comes from.
    pub fn role_on(&self, account: &str, space: &str, node: &str) -> Result<Option<(Role, Via)>> {
        let db = self.lock();
        let found = db
            .prepare_cached(&format!(
                "SELECT {ACCESS}, p.role, v.token {JOINED}
                 JOIN spaces s ON s.id = a.space
                 WHERE a.space = ?2 AND a.node = ?3 AND s.deleted_at IS NULL"
            ))?
            .query_row([account, space, node], joined)
            .optional()?;
        Ok(found.and_then(|(a, own, visited)| a.role_of(account, own, visited.as_deref())))
    }

    /// Every board `account` may open, in every workspace, with the name of
    /// the workspace: the one edited last first.
    pub fn boards_of(&self, account: &str) -> Result<Vec<(Access, String, Role, Via)>> {
        let db = self.lock();
        let mut q = db.prepare_cached(&format!(
            "SELECT {ACCESS}, p.role, v.token, s.name {JOINED}
             JOIN spaces s ON s.id = a.space
             WHERE NOT a.trashed AND NOT a.gone AND s.deleted_at IS NULL
               AND (a.owner = ?1 OR p.role IS NOT NULL OR a.everyone IS NOT NULL
                    OR v.token = a.link_token)
             ORDER BY a.edited_at DESC, a.node"
        ))?;
        let rows = q
            .query_map([account], |r| Ok((joined(r)?, r.get::<_, String>(12)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|((a, own, visited), space)| {
                let (role, via) = a.role_of(account, own, visited.as_deref())?;
                Some((a, space, role, via))
            })
            .collect())
    }

    /// Nodes the server has not known yet, each with its owner; one it knows
    /// keeps the owner it has.
    pub fn register(&self, space: &str, nodes: &[(&OwnedNode, &str)]) -> Result<()> {
        let now = now_ms();
        let mut db = self.lock();
        let tx = db.transaction()?;
        for (n, owner) in nodes {
            tx.execute(
                "INSERT INTO access (space, node, owner, name, made_at, edited_at, trashed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6) ON CONFLICT DO NOTHING",
                params![space, n.id, owner, n.name, now, n.trashed],
            )?;
        }
        Ok(tx.commit()?)
    }

    /// A node as the workspace has it now; none — it is gone for good.
    pub fn follow_node(&self, space: &str, node: &str, now: Option<&OwnedNode>) -> Result<()> {
        self.lock().execute(
            "UPDATE access SET name = COALESCE(?3, name), trashed = ?4, gone = ?5
             WHERE space = ?1 AND node = ?2",
            params![
                space,
                node,
                now.map(|n| n.name.as_str()),
                now.is_none_or(|n| n.trashed),
                now.is_none()
            ],
        )?;
        Ok(())
    }

    pub fn node_edited(&self, space: &str, node: &str) -> Result<()> {
        self.lock()
            .prepare_cached("UPDATE access SET edited_at = ?3 WHERE space = ?1 AND node = ?2")?
            .execute(params![space, node, now_ms()])?;
        Ok(())
    }

    /// The people let in, by when they were (the owner is not among them).
    pub fn let_in(&self, space: &str, node: &str) -> Result<Vec<(String, Role)>> {
        let db = self.lock();
        let mut q = db.prepare_cached(
            "SELECT account, role FROM access_people WHERE space = ?1 AND node = ?2
             ORDER BY added_at, account",
        )?;
        let rows = q
            .query_map([space, node], |r| {
                Ok((r.get::<_, String>(0)?, role_at(r, 1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .filter_map(|(a, r)| Some((a, r?)))
            .collect())
    }

    /// Lets a person in, changes their role, or — none — lets them in no
    /// more: a link they opened before does not either, until they open it again.
    pub fn set_let_in(
        &self,
        space: &str,
        node: &str,
        account: &str,
        role: Option<Role>,
    ) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        match role {
            Some(r) => {
                tx.execute(
                    "INSERT INTO access_people (space, node, account, role, added_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT (space, node, account) DO UPDATE SET role = excluded.role",
                    params![space, node, account, r.as_str(), now_ms()],
                )?;
            }
            None => {
                for table in ["access_people", "access_visits"] {
                    tx.execute(
                        &format!(
                            "DELETE FROM {table} WHERE space = ?1 AND node = ?2 AND account = ?3"
                        ),
                        params![space, node, account],
                    )?;
                }
            }
        }
        Ok(tx.commit()?)
    }

    pub fn set_open_to_all(&self, space: &str, node: &str, role: Option<Role>) -> Result<()> {
        self.lock().execute(
            "UPDATE access SET everyone = ?3 WHERE space = ?1 AND node = ?2",
            params![space, node, role.map(Role::as_str)],
        )?;
        Ok(())
    }

    /// Turns the link on with `role`, or — none — off. `fresh` is its token
    /// when it has none yet, or — `anew` — instead of the one it has.
    pub fn set_link(
        &self,
        space: &str,
        node: &str,
        role: Option<Role>,
        fresh: &str,
        anew: bool,
    ) -> Result<()> {
        self.lock().execute(
            "UPDATE access SET link_role = ?3,
                link_token = CASE WHEN ?5 OR (link_token IS NULL AND ?3 IS NOT NULL)
                                  THEN ?4 ELSE link_token END
             WHERE space = ?1 AND node = ?2",
            params![space, node, role.map(Role::as_str), fresh, anew],
        )?;
        Ok(())
    }

    /// `account` opened the link `token` of the node.
    pub fn visit(&self, space: &str, node: &str, account: &str, token: &str) -> Result<()> {
        self.lock().execute(
            "INSERT INTO access_visits (space, node, account, token) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (space, node, account) DO UPDATE SET token = excluded.token",
            params![space, node, account, token],
        )?;
        Ok(())
    }

    /// The node passes to `to`; who had it stays as an editor.
    pub fn pass_node(&self, space: &str, node: &str, to: &str) -> Result<()> {
        let mut db = self.lock();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO access_people (space, node, account, role, added_at)
             SELECT space, node, owner, 'editor', ?3 FROM access
             WHERE space = ?1 AND node = ?2 AND owner <> ?4
             ON CONFLICT (space, node, account) DO UPDATE SET role = 'editor'",
            params![space, node, now_ms(), to],
        )?;
        tx.execute(
            "DELETE FROM access_people WHERE space = ?1 AND node = ?2 AND account = ?3",
            params![space, node, to],
        )?;
        tx.execute(
            "UPDATE access SET owner = ?3 WHERE space = ?1 AND node = ?2",
            params![space, node, to],
        )?;
        Ok(tx.commit()?)
    }

    /// The workspaces where `account` owns a node, the deleted aside.
    pub fn spaces_with_nodes_of(&self, account: &str) -> Result<Vec<String>> {
        let db = self.lock();
        let mut q = db.prepare_cached(
            "SELECT DISTINCT a.space FROM access a JOIN spaces s ON s.id = a.space
             WHERE a.owner = ?1 AND s.deleted_at IS NULL ORDER BY a.space",
        )?;
        let rows = q
            .query_map([account], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }
}
