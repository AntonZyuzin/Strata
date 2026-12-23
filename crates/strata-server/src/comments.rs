//! Comments on a workspace's canvases (05 §15, 06 §20, ADR-0019): threads at
//! points of a board, answers, reactions, who has read what. Tables of the
//! workspace's own `store.sqlite`, so that a copy of a day has the talk
//! beside what it is about; only the server writes them, and it is the
//! server that says who the author is. Whether one may is decided by
//! `space.rs`, by one's role on the canvas; here is what is one's own.

use crate::db::now_ms;
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;
use strata_core::Role;

/// The longest comment (05 §15).
pub const TEXT_MAX: usize = 10_000;
/// Threads on one canvas and comments in one thread: far past any talk, short of a flood.
const THREADS_MAX: i64 = 2_000;
const COMMENTS_MAX: i64 = 1_000;
/// Different signs under one comment.
const SIGNS_MAX: i64 = 24;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS comment_threads (
  id          TEXT PRIMARY KEY,
  canvas      TEXT NOT NULL,
  x           REAL NOT NULL,
  y           REAL NOT NULL,
  w           REAL,
  h           REAL,
  item        TEXT,
  dx          REAL,
  dy          REAL,
  made_at     INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS comment_threads_canvas ON comment_threads (canvas);
CREATE TABLE IF NOT EXISTS comments (
  n         INTEGER PRIMARY KEY AUTOINCREMENT,
  id        TEXT NOT NULL UNIQUE,
  thread    TEXT NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
  author    TEXT NOT NULL,
  ts        INTEGER NOT NULL,
  text      TEXT NOT NULL,
  edited_at INTEGER
);
CREATE INDEX IF NOT EXISTS comments_thread ON comments (thread, n);
CREATE TABLE IF NOT EXISTS comment_reactions (
  comment TEXT NOT NULL REFERENCES comments (id) ON DELETE CASCADE,
  sign    TEXT NOT NULL,
  account TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  PRIMARY KEY (comment, sign, account)
);
CREATE TABLE IF NOT EXISTS comment_reads (
  account TEXT NOT NULL,
  thread  TEXT NOT NULL REFERENCES comment_threads (id) ON DELETE CASCADE,
  upto    INTEGER NOT NULL,
  PRIMARY KEY (account, thread)
);
";

/// Where a thread stands (05 §15): a point of the canvas, or the corner of a
/// region on it; fixed to an item, also the way from the item's corner to it.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Spot {
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dx: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dy: Option<f64>,
}

impl Spot {
    fn sound(&self) -> bool {
        let near = |v: f64| v.is_finite() && v.abs() <= 1e9;
        let side = |v: Option<f64>| v.is_none_or(|v| near(v) && v > 0.0);
        near(self.x)
            && near(self.y)
            && side(self.w)
            && side(self.h)
            && self.w.is_some() == self.h.is_some()
            && self.dx.is_none_or(near)
            && self.dy.is_none_or(near)
            && self.item.as_ref().is_none_or(|i| i.len() <= 64)
            && self.item.is_some() == self.dx.is_some()
            && self.item.is_some() == self.dy.is_some()
    }
}

/// What a window asks of the talk on a canvas: beside the core's calls, by
/// the same line, numbered the same.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "call", rename_all = "camelCase", deny_unknown_fields)]
pub enum Say {
    Threads {
        canvas: String,
    },
    StartThread {
        canvas: String,
        at: Spot,
        text: String,
    },
    Reply {
        thread: String,
        text: String,
    },
    EditComment {
        comment: String,
        text: String,
    },
    DeleteComment {
        comment: String,
    },
    MoveThread {
        thread: String,
        at: Spot,
    },
    ResolveThread {
        thread: String,
        on: bool,
    },
    React {
        comment: String,
        sign: String,
        on: bool,
    },
    /// Read or not by oneself; without `thread` — all of the canvas.
    ReadThreads {
        canvas: String,
        #[serde(default)]
        thread: Option<String>,
        on: bool,
    },
}

/// The calls of the talk; the rest are the core's.
pub fn is_talk(req: &Value) -> bool {
    matches!(
        req["call"].as_str(),
        Some(
            "threads"
                | "startThread"
                | "reply"
                | "editComment"
                | "deleteComment"
                | "moveThread"
                | "resolveThread"
                | "react"
                | "readThreads"
        )
    )
}

/// What a call is about: named by the canvas, a thread or a comment.
#[derive(Debug)]
pub enum About<'a> {
    Canvas(&'a str),
    Thread(&'a str),
    Comment(&'a str),
}

impl Say {
    pub fn about(&self) -> About<'_> {
        match self {
            Say::Threads { canvas }
            | Say::StartThread { canvas, .. }
            | Say::ReadThreads { canvas, .. } => About::Canvas(canvas),
            Say::Reply { thread, .. }
            | Say::MoveThread { thread, .. }
            | Say::ResolveThread { thread, .. } => About::Thread(thread),
            Say::EditComment { comment, .. }
            | Say::DeleteComment { comment }
            | Say::React { comment, .. } => About::Comment(comment),
        }
    }

    /// The least role on the canvas that may (05 §15, 11 §5). What is one's
    /// own is checked beside it.
    pub fn needs(&self) -> Role {
        match self {
            Say::Threads { .. } | Say::ReadThreads { .. } => Role::Viewer,
            _ => Role::Commenter,
        }
    }
}

/// Whom a comment is to be told of: the accounts it names, and those in its thread.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Heard {
    pub thread: String,
    pub comment: String,
    pub text: String,
    pub named: BTreeSet<String>,
    pub taking_part: BTreeSet<String>,
}

/// What a call came to.
#[derive(Debug, PartialEq)]
pub enum Said {
    /// The thread as it is now; `Heard` — someone is to be told.
    Thread(String, Option<Heard>),
    /// The first comment went, and the thread with it.
    ThreadGone(String),
    /// One of its comments went.
    CommentGone { thread: String, comment: String },
    /// Only one's own marks changed.
    Read,
}

#[derive(Debug, thiserror::Error)]
pub enum TalkError {
    #[error("no such thread or comment")]
    Closed,
    #[error("only its author may")]
    Forbidden,
    #[error("{0}")]
    Invalid(&'static str),
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
}

type Result<T, E = TalkError> = std::result::Result<T, E>;

/// The talk of one workspace.
#[derive(Debug)]
pub struct Talk {
    db: Connection,
}

/// The accounts a text names: `<@id>` (05 §15).
pub fn named_in(text: &str) -> BTreeSet<String> {
    let mut out = BTreeSet::new();
    let mut rest = text;
    while let Some(at) = rest.find("<@") {
        rest = &rest[at + 2..];
        let Some(end) = rest.find('>') else { break };
        let id = &rest[..end];
        if (1..=64).contains(&end) && id.chars().all(|c| c.is_ascii_alphanumeric()) {
            out.insert(id.to_owned());
        }
    }
    out
}

fn worded(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > TEXT_MAX {
        return Err(TalkError::Invalid("a comment is 1 to 10 000 characters"));
    }
    Ok(text)
}

struct Thread {
    id: String,
    at: Spot,
    made_at: i64,
    resolved: Option<(i64, String)>,
}

fn thread(r: &Row<'_>) -> rusqlite::Result<Thread> {
    let resolved_at: Option<i64> = r.get(9)?;
    let resolved_by: Option<String> = r.get(10)?;
    Ok(Thread {
        id: r.get(0)?,
        at: Spot {
            x: r.get(1)?,
            y: r.get(2)?,
            w: r.get(3)?,
            h: r.get(4)?,
            item: r.get(5)?,
            dx: r.get(6)?,
            dy: r.get(7)?,
        },
        made_at: r.get(8)?,
        resolved: resolved_at.zip(resolved_by),
    })
}

const THREAD: &str = "id, x, y, w, h, item, dx, dy, made_at, resolved_at, resolved_by";

impl Talk {
    /// The talk beside the workspace of folder `dir`, already open there.
    pub fn open(dir: &Path) -> Result<Self> {
        let mut db = Connection::open(dir.join("store.sqlite"))?;
        db.busy_timeout(std::time::Duration::from_secs(10))?;
        // A step reads before it writes: begun as a reader, it could not
        // become a writer after the day's copy has touched the file.
        db.set_transaction_behavior(TransactionBehavior::Immediate);
        db.pragma_update(None, "foreign_keys", "ON")?;
        db.execute_batch(SCHEMA)?;
        Ok(Self { db })
    }

    /// The canvas a thread or a comment is on.
    pub fn canvas_of(&self, about: &About<'_>) -> Result<Option<String>> {
        let (sql, id) = match about {
            About::Canvas(c) => return Ok(Some((*c).to_owned())),
            About::Thread(t) => ("SELECT canvas FROM comment_threads WHERE id = ?1", t),
            About::Comment(c) => (
                "SELECT t.canvas FROM comments c JOIN comment_threads t ON t.id = c.thread
                 WHERE c.id = ?1",
                c,
            ),
        };
        Ok(self
            .db
            .prepare_cached(sql)?
            .query_row([id], |r| r.get(0))
            .optional()?)
    }

    /// The threads of a canvas as `me` reads them, the first begun first;
    /// `me` none — a guest, for whom nothing is new. `only` — one thread.
    pub fn threads(
        &self,
        canvas: &str,
        me: Option<&str>,
        only: Option<&str>,
    ) -> Result<Vec<Value>> {
        let threads = self
            .db
            .prepare_cached(&format!(
                "SELECT {THREAD} FROM comment_threads
                 WHERE canvas = ?1 AND (?2 IS NULL OR id = ?2) ORDER BY made_at, id"
            ))?
            .query_map(params![canvas, only], thread)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut signs: HashMap<String, Vec<(String, Vec<String>)>> = HashMap::new();
        let mut q = self.db.prepare_cached(
            "SELECT r.comment, r.sign, r.account FROM comment_reactions r
             JOIN comments c ON c.id = r.comment JOIN comment_threads t ON t.id = c.thread
             WHERE t.canvas = ?1 AND (?2 IS NULL OR t.id = ?2) ORDER BY r.ts, r.account",
        )?;
        let mut rows = q.query(params![canvas, only])?;
        while let Some(r) = rows.next()? {
            let (comment, sign, who): (String, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
            // As they came: the first sign given stands first.
            let of = signs.entry(comment).or_default();
            match of.iter_mut().find(|(s, _)| *s == sign) {
                Some((_, people)) => people.push(who),
                None => of.push((sign, vec![who])),
            }
        }
        let mut reads: HashMap<String, i64> = HashMap::new();
        if let Some(me) = me {
            let mut q = self
                .db
                .prepare_cached("SELECT thread, upto FROM comment_reads WHERE account = ?1")?;
            let mut rows = q.query([me])?;
            while let Some(r) = rows.next()? {
                reads.insert(r.get(0)?, r.get(1)?);
            }
        }
        let mut talk: BTreeMap<String, (Vec<Value>, bool)> = BTreeMap::new();
        let mut q = self.db.prepare_cached(
            "SELECT c.n, c.id, c.thread, c.author, c.ts, c.text, c.edited_at FROM comments c
             JOIN comment_threads t ON t.id = c.thread
             WHERE t.canvas = ?1 AND (?2 IS NULL OR t.id = ?2) ORDER BY c.n",
        )?;
        let mut rows = q.query(params![canvas, only])?;
        while let Some(r) = rows.next()? {
            let (n, id, thread, author): (i64, String, String, String) =
                (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
            let (list, unread) = talk.entry(thread.clone()).or_default();
            *unread |= me.is_some_and(|me| me != author)
                && n > reads.get(&thread).copied().unwrap_or_default();
            let given = signs.remove(&id).unwrap_or_default();
            list.push(json!({
                "id": id, "author": author, "ts": r.get::<_, i64>(4)?,
                "text": r.get::<_, String>(5)?, "editedAt": r.get::<_, Option<i64>>(6)?,
                "reactions": given.into_iter()
                    .map(|(sign, people)| json!({ "sign": sign, "people": people }))
                    .collect::<Vec<_>>(),
            }));
        }
        Ok(threads
            .into_iter()
            .filter_map(|t| {
                let (comments, unread) = talk.remove(&t.id)?;
                Some(json!({
                    "id": t.id, "at": t.at, "ts": t.made_at, "unread": unread,
                    "resolved": t.resolved.map(|(ts, by)| json!({ "ts": ts, "by": by })),
                    "comments": comments,
                }))
            })
            .collect())
    }

    /// Does what `me`, whose role on the canvas is `role`, asks. That the
    /// role is enough for the call is already known.
    pub fn say(&mut self, canvas: &str, me: &str, role: Role, say: &Say) -> Result<Said> {
        let db = self.db.transaction()?;
        let done = match say {
            Say::Threads { .. } => Said::Read,
            Say::StartThread { at, text, .. } => {
                let text = worded(text)?;
                if !at.sound() {
                    return Err(TalkError::Invalid("no such place"));
                }
                let there: i64 = db.query_row(
                    "SELECT count(*) FROM comment_threads WHERE canvas = ?1",
                    [canvas],
                    |r| r.get(0),
                )?;
                if there >= THREADS_MAX {
                    return Err(TalkError::Invalid("too many threads on one board"));
                }
                let id = strata_model::NodeId::new().to_text();
                db.execute(
                    "INSERT INTO comment_threads (id, canvas, x, y, w, h, item, dx, dy, made_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        id,
                        canvas,
                        at.x,
                        at.y,
                        at.w,
                        at.h,
                        at.item,
                        at.dx,
                        at.dy,
                        now_ms()
                    ],
                )?;
                Said::Thread(id.clone(), Some(add(&db, &id, me, text)?))
            }
            Say::Reply { thread, text } => {
                let text = worded(text)?;
                let there: i64 = db.query_row(
                    "SELECT count(*) FROM comments WHERE thread = ?1",
                    [thread],
                    |r| r.get(0),
                )?;
                if there >= COMMENTS_MAX {
                    return Err(TalkError::Invalid("too many answers in one thread"));
                }
                // An answer opens the talk again (05 §15 rule 3).
                db.execute(
                    "UPDATE comment_threads SET resolved_at = NULL, resolved_by = NULL WHERE id = ?1",
                    [thread],
                )?;
                Said::Thread(thread.clone(), Some(add(&db, thread, me, text)?))
            }
            Say::EditComment { comment, text } => {
                let text = worded(text)?;
                let (thread, author, was) = one(&db, comment)?;
                if author != me {
                    return Err(TalkError::Forbidden);
                }
                if was == text {
                    Said::Thread(thread, None)
                } else {
                    db.execute(
                        "UPDATE comments SET text = ?2, edited_at = ?3 WHERE id = ?1",
                        params![comment, text, now_ms()],
                    )?;
                    // Named in it before, one has been told.
                    let named = &named_in(text) - &named_in(&was);
                    let heard = Heard {
                        thread: thread.clone(),
                        comment: comment.clone(),
                        text: text.to_owned(),
                        named,
                        taking_part: BTreeSet::new(),
                    };
                    Said::Thread(thread, Some(heard))
                }
            }
            Say::DeleteComment { comment } => {
                let (thread, author, _) = one(&db, comment)?;
                // One's own; anyone's — for the board's owner (05 §15 rule 2).
                if author != me && role < Role::Owner {
                    return Err(TalkError::Forbidden);
                }
                let first: String = db.query_row(
                    "SELECT id FROM comments WHERE thread = ?1 ORDER BY n LIMIT 1",
                    [&thread],
                    |r| r.get(0),
                )?;
                if first == *comment {
                    db.execute("DELETE FROM comment_threads WHERE id = ?1", [&thread])?;
                    Said::ThreadGone(thread)
                } else {
                    db.execute("DELETE FROM comments WHERE id = ?1", [comment])?;
                    Said::CommentGone {
                        thread,
                        comment: comment.clone(),
                    }
                }
            }
            Say::MoveThread { thread, at } => {
                if !at.sound() {
                    return Err(TalkError::Invalid("no such place"));
                }
                let author: String = db.query_row(
                    "SELECT author FROM comments WHERE thread = ?1 ORDER BY n LIMIT 1",
                    [thread],
                    |r| r.get(0),
                )?;
                // Its own author's, or whoever arranges the board itself.
                if author != me && role < Role::Editor {
                    return Err(TalkError::Forbidden);
                }
                db.execute(
                    "UPDATE comment_threads SET x = ?2, y = ?3, w = ?4, h = ?5, item = ?6,
                       dx = ?7, dy = ?8 WHERE id = ?1",
                    params![thread, at.x, at.y, at.w, at.h, at.item, at.dx, at.dy],
                )?;
                Said::Thread(thread.clone(), None)
            }
            Say::ResolveThread { thread, on } => {
                db.execute(
                    "UPDATE comment_threads SET
                       resolved_at = CASE WHEN ?2 THEN ?3 END,
                       resolved_by = CASE WHEN ?2 THEN ?4 END
                     WHERE id = ?1 AND (resolved_at IS NOT NULL) <> ?2",
                    params![thread, on, now_ms(), me],
                )?;
                Said::Thread(thread.clone(), None)
            }
            Say::React { comment, sign, on } => {
                let (thread, ..) = one(&db, comment)?;
                if !is_sign(sign) {
                    return Err(TalkError::Invalid("a reaction is one sign"));
                }
                if *on {
                    let there: i64 = db.query_row(
                        "SELECT count(DISTINCT sign) FROM comment_reactions
                         WHERE comment = ?1 AND sign <> ?2",
                        [comment, sign],
                        |r| r.get(0),
                    )?;
                    if there >= SIGNS_MAX {
                        return Err(TalkError::Invalid("too many reactions"));
                    }
                    db.execute(
                        "INSERT OR IGNORE INTO comment_reactions VALUES (?1, ?2, ?3, ?4)",
                        params![comment, sign, me, now_ms()],
                    )?;
                } else {
                    db.execute(
                        "DELETE FROM comment_reactions WHERE comment = ?1 AND sign = ?2 AND account = ?3",
                        [comment, sign, me],
                    )?;
                }
                Said::Thread(thread, None)
            }
            Say::ReadThreads { thread, on, .. } => {
                db.execute(
                    "INSERT INTO comment_reads (account, thread, upto)
                     SELECT ?1, t.id, CASE WHEN ?4 THEN
                       (SELECT max(n) FROM comments WHERE thread = t.id) ELSE 0 END
                     FROM comment_threads t WHERE t.canvas = ?2 AND (?3 IS NULL OR t.id = ?3)
                     ON CONFLICT (account, thread) DO UPDATE SET upto = excluded.upto",
                    params![me, canvas, thread, on],
                )?;
                Said::Read
            }
        };
        db.commit()?;
        Ok(done)
    }

    /// The canvases someone other than `me` has said something on: taking
    /// back the making of one would take their words along (ADR-0018 п. 4).
    pub fn others_on(&self, me: &str) -> Result<BTreeSet<String>> {
        let mut q = self.db.prepare_cached(
            "SELECT DISTINCT t.canvas FROM comment_threads t
             JOIN comments c ON c.thread = t.id WHERE c.author <> ?1",
        )?;
        let rows = q.query_map([me], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The talk of canvases gone for good goes with them (05 §15 rule 1).
    pub fn forget(&self, gone: &[String]) -> Result<()> {
        for canvas in gone {
            self.db
                .execute("DELETE FROM comment_threads WHERE canvas = ?1", [canvas])?;
        }
        Ok(())
    }
}

/// One sign of emoji (06 §20.3): a picture with its tone and its kind, more
/// of them joined into one, a flag of two letters, a digit in its key.
fn is_sign(sign: &str) -> bool {
    let picture = |c: char| {
        matches!(u32::from(c),
            0xa9 | 0xae | 0x203c | 0x2049 | 0x2122 | 0x2139 | 0x3030 | 0x303d | 0x3297 | 0x3299
            | 0x2190..=0x21ff | 0x2300..=0x27bf | 0x2900..=0x297f | 0x2b00..=0x2bff
            | 0x1f000..=0x1f1e5 | 0x1f200..=0x1f3fa | 0x1f400..=0x1faff)
    };
    let letter = |c: char| ('\u{1f1e6}'..='\u{1f1ff}').contains(&c);
    let kept =
        |c: &char| matches!(c, '\u{fe0f}' | '\u{1f3fb}'..='\u{1f3ff}' | '\u{e0020}'..='\u{e007f}');
    if sign.len() > 48 {
        return false;
    }
    let mut c = sign.chars().peekable();
    match c.next() {
        Some('0'..='9' | '#' | '*') => {
            c.next_if_eq(&'\u{fe0f}');
            return c.eq(['\u{20e3}']);
        }
        Some(a) if letter(a) => return c.next().is_some_and(letter) && c.next().is_none(),
        Some(a) if picture(a) => {}
        _ => return false,
    }
    loop {
        while c.next_if(kept).is_some() {}
        match (c.next(), c.next()) {
            (None, _) => return true,
            (Some('\u{200d}'), Some(more)) if picture(more) => {}
            _ => return false,
        }
    }
}

/// A comment's thread, author and text.
fn one(db: &Connection, comment: &str) -> Result<(String, String, String)> {
    db.query_row(
        "SELECT thread, author, text FROM comments WHERE id = ?1",
        [comment],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?
    .ok_or(TalkError::Closed)
}

/// Adds a comment; whoever wrote in the thread or was named there hears of it.
fn add(db: &Connection, thread: &str, me: &str, text: &str) -> Result<Heard> {
    let mut taking_part = BTreeSet::new();
    let mut q = db.prepare_cached("SELECT author, text FROM comments WHERE thread = ?1")?;
    let mut rows = q.query([thread])?;
    while let Some(r) = rows.next()? {
        taking_part.insert(r.get::<_, String>(0)?);
        taking_part.extend(named_in(&r.get::<_, String>(1)?));
    }
    let id = strata_model::NodeId::new().to_text();
    db.execute(
        "INSERT INTO comments (id, thread, author, ts, text) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, thread, me, now_ms(), text],
    )?;
    // What one answers, one has read.
    db.execute(
        "INSERT INTO comment_reads (account, thread, upto) VALUES (?1, ?2, ?3)
         ON CONFLICT (account, thread) DO UPDATE SET upto = excluded.upto",
        params![me, thread, db.last_insert_rowid()],
    )?;
    let named = named_in(text);
    let quiet = |set: BTreeSet<String>| set.into_iter().filter(|a| a != me).collect();
    Ok(Heard {
        thread: thread.to_owned(),
        comment: id,
        text: text.to_owned(),
        taking_part: quiet(&taking_part - &named),
        named: quiet(named),
    })
}

#[cfg(test)]
mod tests {
    use super::{Role, Say, Talk, is_sign};
    use std::time::Duration;

    #[test]
    fn a_comment_waits_for_whoever_writes_in_the_store() {
        let dir = std::env::temp_dir().join(format!("gexogon-talk-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("a folder");
        let mut talk = Talk::open(&dir).expect("open");
        let other = rusqlite::Connection::open(dir.join("store.sqlite")).expect("open");
        other
            .pragma_update(None, "journal_mode", "WAL")
            .expect("WAL");
        other
            .execute_batch("BEGIN IMMEDIATE; CREATE TABLE other (x);")
            .expect("begin");
        let copy = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            other.execute_batch("COMMIT").expect("commit");
        });
        let say: Say = serde_json::from_value(serde_json::json!({
            "call": "startThread", "canvas": "c", "at": { "x": 1.0, "y": 2.0 }, "text": "Вот",
        }))
        .expect("a call");
        talk.say("c", "ann", Role::Commenter, &say)
            .expect("waits, and is said");
        copy.join().expect("the copy");
        drop(talk);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_reaction_is_one_sign() {
        for ok in ["👍", "❤️", "⭐", "👍🏽", "👩‍💻", "🏳️‍🌈", "🇷🇺", "1️⃣", "#️⃣"]
        {
            assert!(is_sign(ok), "{ok}");
        }
        let long = "👩‍".repeat(9);
        for bad in [
            "",
            "a",
            "1",
            "слово",
            "<b>",
            "👍👍",
            "👍а",
            "🇷",
            "\u{202e}",
            "\u{fe0f}",
            "👩‍",
            &long,
        ] {
            assert!(!is_sign(bad), "{bad}");
        }
    }
}
