//! The workspaces the server has open and the windows people have on them
//! (ADR-0018): one core per workspace, its calls one at a time; every call
//! under what its person sees at that moment ([`strata_core::Sight`]); what
//! it changed told to the windows of those who see it.
//!
//! Locks are taken in one order: a workspace's core, then the windows, then
//! the database.

use crate::access::Access;
use crate::comments::{Said, Say, Talk, TalkError, named_in};
use crate::db::{Account, Db, DbError};
use crate::notices::Told;
use crate::roles::{self, Action, Refusal, action_of, writes};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use strata_core::api::{self, Request, Response};
use strata_core::sqlite::{
    SqliteStore, create_folder, create_folder_as, import_folder, open_folder,
};
use strata_core::{
    Changes, CoreError, Label, Noticed, Op, OwnedNode, Role, Session, Sight, Taken, Workspace,
    archive,
};
use strata_model::{NodeId, WorkspaceId};
use tokio::sync::{Notify, mpsc};

/// A workspace nobody has a window on leaves memory after this long (10 §6.2).
const IDLE: Duration = Duration::from_secs(10 * 60);
/// A window that lost its connection keeps its undo and its answers this long.
const WINDOW_KEPT: Duration = Duration::from_secs(60 * 60);
/// Answers of writes a window may ask for again (ADR-0018 п. 6).
const ANSWERS: usize = 256;
/// The lists' «edited» time is written at most this often.
const EDITED_EVERY: Duration = Duration::from_secs(10);

/// Whose a window is: an account's, or a guest's who came by a board's link
/// (☑ Q-11-14) — known by the link's token and by nothing else.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Person {
    Account(String),
    Guest(String),
}

impl Person {
    pub fn account(&self) -> Option<&str> {
        match self {
            Person::Account(id) => Some(id),
            Person::Guest(_) => None,
        }
    }
}

/// A window: a person's tab or desktop app, by the name it gave itself.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Who {
    pub person: Person,
    pub client: String,
}

/// A window's connection: where what it is told goes.
#[derive(Debug)]
struct Window {
    who: Who,
    /// The session it came with, by its token's hash; none — a guest's.
    session: Option<Vec<u8>>,
    /// The address it came from.
    ip: IpAddr,
    spaces: HashSet<String>,
    out: Line,
}

/// A queued frame on a live connection.
#[derive(Debug)]
pub enum Out {
    Text(Arc<str>),
    /// Flush everything queued before this point, then close the socket.
    Close,
}

/// The way to a connection: what it is to send, in order, and its end.
#[derive(Clone, Debug)]
pub struct Line {
    queue: mpsc::Sender<Out>,
    /// Apart from the queue: a connection too slow has it full.
    end: Arc<Notify>,
}

impl Line {
    /// A line of `size` messages at most, its queue and its end for the
    /// connection to read.
    pub fn new(size: usize) -> (Self, mpsc::Receiver<Out>, Arc<Notify>) {
        let (queue, incoming) = mpsc::channel(size);
        let end = Arc::new(Notify::new());
        let line = Self {
            queue,
            end: Arc::clone(&end),
        };
        (line, incoming, end)
    }

    /// A connection too slow for what it is told ends: it comes back and
    /// reads everything anew, rather than miss a change.
    fn tell(&self, e: &Value) {
        if self
            .queue
            .try_send(Out::Text(e.to_string().into()))
            .is_err()
        {
            self.close();
        }
    }

    /// Sends one last event and ends the connection right after it is flushed.
    fn tell_and_close(&self, e: &Value) {
        if self
            .queue
            .try_send(Out::Text(e.to_string().into()))
            .is_err()
            || self.queue.try_send(Out::Close).is_err()
        {
            self.close();
        }
    }

    /// An answer: whoever asks faster than reads, waits.
    pub async fn answer(&self, text: String) -> bool {
        self.queue.send(Out::Text(text.into())).await.is_ok()
    }

    /// The connection ends: signed out, a newer one of the same window, too slow.
    pub fn close(&self) {
        self.end.notify_one();
    }
}

/// What a person sees of a workspace, read once and kept till anyone's
/// access to it changes.
#[derive(Clone, Debug)]
struct Seer {
    sight: Arc<Sight>,
    blind: Arc<Blind>,
}

/// What is closed to a person: all who see the same nodes share the views.
#[derive(Debug, PartialEq, Eq, Hash)]
struct Blind {
    member: bool,
    closed: Vec<NodeId>,
}

impl Seer {
    fn new(sight: Sight) -> Self {
        let mut closed: Vec<NodeId> = sight
            .owned
            .iter()
            .filter(|(_, r)| r.is_none())
            .map(|(n, _)| *n)
            .collect();
        closed.sort();
        let member = sight.space.is_some();
        Self {
            sight: Arc::new(sight),
            blind: Arc::new(Blind { member, closed }),
        }
    }

    /// A window would be told of other roles. That there is one more board
    /// closed to them is not for them to know.
    fn differs(&self, other: &Seer) -> bool {
        fn open(s: &Seer) -> HashMap<NodeId, Role> {
            let owned = s.sight.owned.iter();
            owned.filter_map(|(n, r)| Some((*n, (*r)?))).collect()
        }
        self.sight.space != other.sight.space || open(self) != open(other)
    }

    /// Nothing here is open to them.
    fn out(&self) -> bool {
        self.sight.space.is_none() && self.sight.owned.values().all(Option::is_none)
    }

    /// The roles as a window is told them: in the workspace and on the
    /// boards it sees.
    fn told(&self) -> Value {
        let boards: BTreeMap<String, Role> = self
            .sight
            .owned
            .iter()
            .filter_map(|(n, r)| Some((n.to_text(), (*r)?)))
            .collect();
        json!({ "role": self.sight.space, "boards": boards })
    }
}

/// What an archive may unpack to: a server has everyone's memory in its hands.
const UNPACKED_MOST: u64 = 1 << 30;

/// The largest document of a board brought from a device: what one call to
/// the server may be (11 §8.4).
pub const BOARD_MAX: usize = crate::live::MESSAGE_MAX;
/// Bounds for cached network views per workspace to prevent memory exhaustion.
const VIEWS_MAX: usize = 256;
const VIEWS_BYTES_MAX: usize = 32 * 1024 * 1024;

#[derive(Default)]
struct Core {
    ws: Option<Workspace<SqliteStore>>,
    /// The comments beside it (ADR-0019): read as they are first asked for.
    talk: Option<Talk>,
    windows: HashMap<Who, Kept>,
    /// Grows with every write: a view computed at `rev` serves till the next.
    rev: u64,
    /// Networks as JSON, by the network and by who sees the same of it.
    views: HashMap<(String, Arc<Blind>), (u64, Arc<str>)>,
    views_bytes: usize,
    seers: HashMap<Person, Seer>,
    /// The nodes with an owner as the lists have them.
    owned: HashMap<String, Option<OwnedNode>>,
    /// When a list was last told of an edit: of the workspace (`""`), of a board.
    noted: HashMap<String, Instant>,
}

impl Core {
    /// Everything read from the workspace is to be read again.
    fn forget(&mut self) {
        self.ws = None;
        self.talk = None;
        self.windows.clear();
        self.views.clear();
        self.views_bytes = 0;
        self.seers.clear();
        self.owned.clear();
    }

    fn ws(&mut self) -> Result<&mut Workspace<SqliteStore>> {
        self.ws.as_mut().ok_or(SpaceError::Closed)
    }

    /// The comments of the workspace in `dir`, without those of canvases
    /// that went while nobody asked for them.
    fn talk(&mut self, dir: &Path) -> Result<&mut Talk> {
        if self.talk.is_none() {
            let talk = Talk::open(dir)?;
            let gone: Vec<String> = self
                .owned
                .iter()
                .filter(|(_, now)| now.is_none())
                .map(|(id, _)| id.clone())
                .collect();
            talk.forget(&gone)?;
            self.talk = Some(talk);
        }
        self.talk.as_mut().ok_or(SpaceError::Closed)
    }
}

/// What a window has in a workspace between its calls.
#[derive(Debug)]
struct Kept {
    undo: Session,
    answers: VecDeque<(u64, Arc<str>)>,
    last: Instant,
}

struct Room {
    dir: PathBuf,
    core: Mutex<Core>,
    used: Mutex<Instant>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    // A call that panicked dropped its workspace itself (`Hub::called`).
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Hub {
    db: Arc<Db>,
    data: PathBuf,
    rooms: Mutex<HashMap<String, Arc<Room>>>,
    windows: Mutex<HashMap<u64, Window>>,
    next: Mutex<u64>,
    /// Incremented whenever cached call answers are evicted (idle room, aged window, panic)
    /// so reconnecting clients treat in-flight writes as unsure instead of re-running them.
    evicted: AtomicU64,
    /// Held while an archive someone brought is taken in.
    unpacking: Mutex<()>,
}

impl std::fmt::Debug for Hub {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Hub")
            .field("data", &self.data)
            .field("open", &lock(&self.rooms).len())
            .field("windows", &lock(&self.windows).len())
            .finish_non_exhaustive()
    }
}

/// Why the server did not do what it was asked.
#[derive(Debug, thiserror::Error)]
pub enum SpaceError {
    #[error(transparent)]
    Db(#[from] DbError),
    #[error(transparent)]
    Core(#[from] CoreError),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    /// Not there, or not open to them: the two are told alike.
    #[error("no such workspace or board, or it is closed to you")]
    Closed,
    #[error("your role does not let you do this")]
    Forbidden,
    /// An archive would carry boards closed to who asks (11 §5).
    #[error("the workspace holds others' closed boards")]
    OthersBoards,
    #[error(transparent)]
    Talk(TalkError),
    #[error("the call failed on the server")]
    Failed,
}

impl From<TalkError> for SpaceError {
    fn from(e: TalkError) -> Self {
        match e {
            TalkError::Closed => SpaceError::Closed,
            TalkError::Forbidden => SpaceError::Forbidden,
            e => SpaceError::Talk(e),
        }
    }
}

impl SpaceError {
    /// The server's own trouble, not a refusal: for whoever runs it to read.
    /// What is asked for is named by ids alone (11 §8.3).
    pub fn note(&self, what: &str) {
        let ours = match self {
            SpaceError::Db(_) | SpaceError::Io(_) | SpaceError::Failed => true,
            SpaceError::Talk(e) => matches!(e, TalkError::Db(_)),
            SpaceError::Core(e) => {
                !matches!(e, CoreError::Invalid(_) | CoreError::Forbidden) && e.code().is_none()
            }
            _ => false,
        };
        if ours {
            eprintln!("strata: {what}: {self}");
        }
    }

    pub fn code(&self) -> &'static str {
        match self {
            SpaceError::Closed => "closed",
            SpaceError::Forbidden => "forbidden",
            SpaceError::OthersBoards => "others-boards",
            SpaceError::Core(e) => e.code().unwrap_or("core"),
            SpaceError::Talk(TalkError::Invalid(_)) => "bad-request",
            SpaceError::Db(_) | SpaceError::Io(_) | SpaceError::Talk(_) | SpaceError::Failed => {
                "failed"
            }
        }
    }
}

impl From<Refusal> for SpaceError {
    fn from(r: Refusal) -> Self {
        match r {
            Refusal::Closed => SpaceError::Closed,
            Refusal::Forbidden => SpaceError::Forbidden,
        }
    }
}

pub type Result<T> = std::result::Result<T, SpaceError>;

/// A refusal in the core's own words (`api::Response::Error`).
fn refusal(code: &str, message: &str, invalid: bool) -> Arc<str> {
    json!({ "type": "error", "message": message, "invalid": invalid, "code": code })
        .to_string()
        .into()
}

fn refused(e: &SpaceError) -> Arc<str> {
    let refused = matches!(
        e,
        SpaceError::Closed | SpaceError::Forbidden | SpaceError::Talk(TalkError::Invalid(_))
    );
    refusal(e.code(), &e.to_string(), refused)
}

impl Hub {
    pub fn new(db: Arc<Db>, data: &Path) -> std::io::Result<Self> {
        for d in ["workspaces", "deleted", "previews"] {
            std::fs::create_dir_all(data.join(d))?;
        }
        Ok(Self {
            db,
            data: data.to_owned(),
            rooms: Mutex::default(),
            unpacking: Mutex::default(),
            windows: Mutex::default(),
            next: Mutex::default(),
            evicted: AtomicU64::new(0),
        })
    }

    /// Monotonic counter of answer-cache evictions; non-zero values are
    /// appended to `welcome.epoch` so reconnecting windows will not replay
    /// non-idempotent writes after their dedup history was dropped.
    pub fn epoch_suffix(&self) -> u64 {
        self.evicted.load(Ordering::Acquire)
    }

    fn folder(&self, id: &str) -> PathBuf {
        self.data.join("workspaces").join(id)
    }

    /// The picture of a workspace's card, one's own: it shows what one sees.
    pub fn preview_file(&self, space: &str, account: &str) -> PathBuf {
        self.data
            .join("previews")
            .join(space)
            .join(format!("{account}.png"))
    }

    /// The room of a workspace the server has; the ids are of the lists, so
    /// a made-up one takes no memory and reaches no path.
    fn room(&self, id: &str) -> Result<Arc<Room>> {
        if let Some(room) = lock(&self.rooms).get(id) {
            return Ok(Arc::clone(room));
        }
        self.db.space(id)?.ok_or(SpaceError::Closed)?;
        let mut rooms = lock(&self.rooms);
        let room = rooms.entry(id.to_owned()).or_insert_with(|| {
            Arc::new(Room {
                dir: self.folder(id),
                core: Mutex::default(),
                used: Mutex::new(Instant::now()),
            })
        });
        Ok(Arc::clone(room))
    }

    /// The workspace opened, if it is not: its boards known, each with its
    /// owner (05 §16 rule 1). One the lists do not know — the folder was put
    /// back from a copy — is its maker's, or else the workspace owner's.
    fn ready(&self, space: &str, room: &Room, core: &mut Core) -> Result<()> {
        *lock(&room.used) = Instant::now();
        if core.ws.is_some() {
            return Ok(());
        }
        let read = self.read_in(space, room, core);
        if read.is_err() {
            // Whose the boards are is not all known: the next call begins anew.
            core.forget();
        }
        read
    }

    fn read_in(&self, space: &str, room: &Room, core: &mut Core) -> Result<()> {
        let owner = self.db.space(space)?.ok_or(SpaceError::Closed)?.owner;
        core.forget();
        core.ws = Some(open_folder(&room.dir)?);
        let known: HashSet<String> = self
            .db
            .accesses(space)?
            .into_iter()
            .map(|a| a.node)
            .collect();
        let ws = core.ws()?;
        let owned = ws.owned_nodes();
        let new: HashSet<String> = owned
            .iter()
            .filter(|n| !known.contains(&n.id))
            .map(|n| n.id.clone())
            .collect();
        let makers = ws.makers(&new)?;
        let mut rows = Vec::new();
        for n in owned.iter().filter(|n| new.contains(&n.id)) {
            let maker = makers.get(&n.id).map(String::as_str).unwrap_or_default();
            let here = self.db.account(maker)?.is_some();
            rows.push((n, if here { maker } else { owner.as_str() }));
        }
        self.db.register(space, &rows)?;
        let mut now: HashMap<String, OwnedNode> =
            owned.into_iter().map(|n| (n.id.clone(), n)).collect();
        for id in known.into_iter().chain(new) {
            let n = now.remove(&id);
            self.db.follow_node(space, &id, n.as_ref())?;
            core.owned.insert(id, n);
        }
        self.close_names(space, core, &owner)?;
        Ok(())
    }

    /// Tells the workspace which boards are closed to someone in it (05 §16
    /// rule 6); what its links changed by that, as `by`'s doing.
    fn close_names(&self, space: &str, core: &mut Core, by: &str) -> Result<Changes> {
        let closed: HashMap<NodeId, String> = self
            .db
            .accesses(space)?
            .into_iter()
            .filter(|a| a.everyone.is_none())
            .filter_map(|a| Some((NodeId::parse(&a.node).ok()?, a.owner)))
            .collect();
        let (done, changes) = core.ws()?.as_server(by, |ws| ws.set_closed(closed));
        done?;
        if changes.graph || !changes.docs.is_empty() {
            core.rev += 1;
        }
        Ok(changes)
    }

    fn seer(&self, core: &mut Core, space: &str, person: &Person) -> Result<Seer> {
        if let Some(seer) = core.seers.get(person) {
            return Ok(seer.clone());
        }
        let seer = Seer::new(match person {
            Person::Account(id) => self.db.sight(id, space)?,
            Person::Guest(token) => self.db.guest_sight(token, space)?,
        });
        core.seers.insert(person.clone(), seer.clone());
        Ok(seer)
    }

    /// Runs `f` on workspace `space` for an account that may do `action` in
    /// it, under what it sees. The right is asked for once the workspace is
    /// ours: a call that waited its turn while its person was taken out
    /// does not run.
    pub fn with<T>(
        &self,
        account: &str,
        space: &str,
        action: Action,
        f: impl FnOnce(&mut Workspace<SqliteStore>) -> Result<T>,
    ) -> Result<T> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        self.ready(space, &room, &mut core)?;
        let seer = self.seer(&mut core, space, &Person::Account(account.to_owned()))?;
        roles::may(&seer.sight, action)?;
        core.ws()?
            .with_session(account, &seer.sight, &mut Session::default(), f)
            .0
    }

    // --- calls of the core

    /// A call of window `who` (15 §2.5 as JSON). `n` numbers the window's
    /// calls: one asked again after a lost answer is answered, not run.
    pub fn call(&self, who: &Who, space: &str, n: u64, request: Request) -> Arc<str> {
        let Some(action) = action_of(&request) else {
            return refusal("unsupported", "the server does not take this call", true);
        };
        self.called(who, space, n, action, request)
            .unwrap_or_else(|e| {
                e.note(space);
                refused(&e)
            })
    }

    fn called(
        &self,
        who: &Who,
        space: &str,
        n: u64,
        action: Action,
        request: Request,
    ) -> Result<Arc<str>> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let seer = self.seer(core, space, &who.person)?;
        roles::may_ask(&seer.sight, action, &request)?;
        let write = writes(&request);
        let purge = matches!(request, Request::PurgeTrash { dry: false });
        let view = match &request {
            Request::View { net } => NodeId::parse(net)
                .ok()
                .map(|id| (id.to_text(), Arc::clone(&seer.blind))),
            _ => None,
        };
        // A member is named as their account is (05 §10): not here.
        if let Request::Apply { ops, .. } = &request {
            for op in ops {
                match op {
                    Op::RenamePerson { id, .. } if self.db.account(id)?.is_some() => {
                        return Err(SpaceError::Forbidden);
                    }
                    Op::AddPerson { id: Some(id), .. } if self.db.account(id)?.is_some() => {
                        return Err(SpaceError::Forbidden);
                    }
                    _ => {}
                }
            }
        }
        // An undo may skip what others changed: the window itself reads again
        // too. And it takes back nothing others have spoken on (ADR-0018 п. 4).
        let back = matches!(
            request,
            Request::Undo | Request::Redo | Request::Cancel | Request::RevertChangeset { .. }
        );
        let talked = match who.person.account() {
            Some(me) if back => core.talk(&room.dir)?.others_on(me)?,
            _ => BTreeSet::new(),
        };
        let Core {
            ws,
            windows,
            views,
            rev,
            ..
        } = &mut *core;
        let ws = ws.as_mut().ok_or(SpaceError::Closed)?;
        let kept = windows.entry(who.clone()).or_insert_with(|| Kept {
            undo: Session::default(),
            answers: VecDeque::new(),
            last: Instant::now(),
        });
        kept.last = Instant::now();
        kept.undo.talked = talked;
        if write && let Some((_, answer)) = kept.answers.iter().find(|(k, _)| *k == n) {
            return Ok(Arc::clone(answer));
        }
        if let Some(key) = &view
            && let Some((at, answer)) = views.get(key)
            && at == rev
        {
            return Ok(Arc::clone(answer));
        }
        // One's own changesets, and any for the owner (11 §5).
        if let Request::RevertChangeset { id } = &request
            && seer.sight.space < Some(Role::Owner)
            && !matches!(ws.author_of(id), Ok(Some(a)) if Some(a.as_str()) == who.person.account())
        {
            return Err(SpaceError::Forbidden);
        }
        // A guest writes nothing: the name is never in the journal.
        let author = who.person.account().unwrap_or("guest");
        let done = catch_unwind(AssertUnwindSafe(|| {
            let (r, changes) = ws.with_session(author, &seer.sight, &mut kept.undo, |ws| {
                api::handle(ws, request)
            });
            let cacheable = matches!(r, Response::View { .. });
            (answer_of(&r), cacheable, changes)
        }));
        let Ok((answer, cacheable, changes)) = done else {
            // The workspace in memory is not to be trusted: the next call
            // reads it from its store, where every step is whole (10 §3.3).
            core.forget();
            self.evicted.fetch_add(1, Ordering::AcqRel);
            return Err(SpaceError::Failed);
        };
        if write {
            kept.answers.push_back((n, Arc::clone(&answer)));
            if kept.answers.len() > ANSWERS {
                kept.answers.pop_front();
            }
        }
        if changes.graph || !changes.docs.is_empty() {
            self.spread(core, space, author, &changes, (!back).then_some(who))?;
            if purge {
                let gone = |(id, now): (&String, &Option<_>)| now.is_none().then(|| id.clone());
                let gone: Vec<String> = core.owned.iter().filter_map(gone).collect();
                core.talk(&room.dir)?.forget(&gone)?;
            }
        } else if back {
            let e = json!({ "t": "changed", "ws": space, "by": author, "graph": true, "docs": [] });
            self.tell_window(who, &e);
        }
        if cacheable
            && let Some(key) = view
            && answer.len() <= VIEWS_BYTES_MAX
        {
            let rev = core.rev;
            core.views.retain(|_, (at, _)| *at == rev);
            if core.views.is_empty() {
                core.views_bytes = 0;
            }
            if let Some((_, old)) = core.views.remove(&key) {
                core.views_bytes = core.views_bytes.saturating_sub(old.len());
            }
            if core.views.len() >= VIEWS_MAX || core.views_bytes + answer.len() > VIEWS_BYTES_MAX {
                core.views.clear();
                core.views_bytes = 0;
            }
            core.views_bytes += answer.len();
            core.views.insert(key, (rev, Arc::clone(&answer)));
        }
        Ok(answer)
    }

    // --- the talk on a canvas (05 §15, ADR-0019)

    /// A call about comments: rights are one's role on the canvas; its
    /// answer is kept as a core call's is, so one asked again is not said
    /// twice. A guest by a link has no part in the talk: it is said among
    /// those with an account (05 §15, 11 §5).
    pub fn talk(&self, who: &Who, space: &str, n: u64, say: &Say) -> Arc<str> {
        self.said(who, space, n, say).unwrap_or_else(|e| {
            e.note(space);
            refused(&e)
        })
    }

    fn said(&self, who: &Who, space: &str, n: u64, say: &Say) -> Result<Arc<str>> {
        let me = who.person.account().ok_or(SpaceError::Forbidden)?;
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let seer = self.seer(core, space, &who.person)?;
        core.talk(&room.dir)?;
        let talk = core.talk.as_mut().ok_or(SpaceError::Closed)?;
        let canvas = talk.canvas_of(&say.about())?.ok_or(SpaceError::Closed)?;
        // A canvas closed to them, in the trash or gone: there is no talk on it.
        let node = NodeId::parse(&canvas).map_err(|_| SpaceError::Closed)?;
        let role = seer.sight.owned.get(&node).copied().flatten();
        let alive = self.db.access(space, &canvas)?.is_some_and(|a| a.alive());
        let role = role.filter(|_| alive).ok_or(SpaceError::Closed)?;
        if role < say.needs() {
            return Err(SpaceError::Forbidden);
        }
        if let Say::Threads { .. } = say {
            let threads = talk.threads(&canvas, me, None)?;
            let people = self.people_of(space, &canvas, &threads)?;
            let v = json!({
                "type": "threads", "canvas": canvas, "threads": threads, "people": people,
            });
            return Ok(v.to_string().into());
        }
        let kept = core.windows.entry(who.clone()).or_insert_with(|| Kept {
            undo: Session::default(),
            answers: VecDeque::new(),
            last: Instant::now(),
        });
        kept.last = Instant::now();
        if let Some((_, answer)) = kept.answers.iter().find(|(k, _)| *k == n) {
            return Ok(Arc::clone(answer));
        }
        let done = talk.say(&canvas, me, role, say)?;
        let one = |talk: &Talk, id: &str| -> Result<Value> {
            let thread = talk.threads(&canvas, me, Some(id))?.pop();
            Ok(json!({ "type": "thread", "thread": thread }))
        };
        let answer = match &done {
            Said::Thread(id, _) | Said::CommentGone { thread: id, .. } => one(talk, id)?,
            Said::ThreadGone(id) => json!({ "type": "threadGone", "thread": id }),
            Said::Read => json!({ "type": "done" }),
        };
        let answer: Arc<str> = answer.to_string().into();
        kept.answers.push_back((n, Arc::clone(&answer)));
        if kept.answers.len() > ANSWERS {
            kept.answers.pop_front();
        }
        self.tell_talk(core, who, space, &node, &done, say)?;
        Ok(answer)
    }

    /// Whom the talk names: its authors, and everyone who sees the canvas, to
    /// be named in it (06 §20.3).
    fn people_of(&self, space: &str, canvas: &str, threads: &[Value]) -> Result<Vec<Value>> {
        let mut said: HashSet<String> = HashSet::new();
        for t in threads {
            said.extend(t["resolved"]["by"].as_str().map(str::to_owned));
            for c in t["comments"].as_array().into_iter().flatten() {
                said.extend(c["author"].as_str().map(str::to_owned));
                said.extend(named_in(c["text"].as_str().unwrap_or_default()));
                for r in c["reactions"].as_array().into_iter().flatten() {
                    let people = r["people"].as_array().into_iter().flatten();
                    said.extend(people.filter_map(Value::as_str).map(str::to_owned));
                }
            }
        }
        let mut out = Vec::new();
        for a in self.db.accounts()? {
            let sees = !a.disabled && self.db.role_on(&a.id, space, canvas)?.is_some();
            if sees || said.contains(&a.id) {
                out.push(json!({ "id": a.id, "name": a.name, "login": a.login, "sees": sees }));
            }
        }
        Ok(out)
    }

    /// Every window that sees the canvas reads the talk again; whoever is
    /// named, or takes part in the thread, finds it among their notices.
    fn tell_talk(
        &self,
        core: &mut Core,
        by: &Who,
        space: &str,
        canvas: &NodeId,
        done: &Said,
        say: &Say,
    ) -> Result<()> {
        let node = canvas.to_text();
        let me = by.person.account().unwrap_or_default();
        let news = json!({ "t": "notices" });
        let mut told: HashSet<String> = HashSet::new();
        match done {
            Said::Thread(_, Some(heard)) => {
                self.db.renotice(&heard.comment, &heard.text)?;
                let t = Told {
                    space,
                    node: &node,
                    thread: &heard.thread,
                    comment: &heard.comment,
                    author: me,
                    text: &heard.text,
                };
                for (people, named) in [(&heard.named, true), (&heard.taking_part, false)] {
                    for a in people {
                        // One who does not see the board is told nothing of it.
                        if self.db.role_on(a, space, &node)?.is_some() {
                            self.db.notice(a, named, &t)?;
                            told.insert(a.clone());
                        }
                    }
                }
            }
            Said::ThreadGone(thread) => told.extend(self.db.unnotice(thread, None)?),
            Said::CommentGone { thread, comment } => {
                told.extend(self.db.unnotice(thread, Some(comment))?);
            }
            Said::Thread(_, None) | Said::Read => {}
        }
        let read = match say {
            Say::ReadThreads { thread, on, .. } => on.then_some(thread.as_deref()),
            Say::Reply { thread, .. } => Some(Some(thread.as_str())),
            _ => None,
        };
        if let Some(thread) = read
            && self.db.noticed(me, Some(&node), thread)?
        {
            told.insert(me.to_owned());
        }
        for a in told {
            self.tell_person(&Person::Account(a), &news);
        }
        // What one has read is news for one's own windows only.
        let own = matches!(done, Said::Read);
        self.tell_board(core, space, canvas, |who| {
            who != by && (!own || who.person == by.person)
        })
    }

    /// The windows that see the board, those of `to`, read its talk again; a
    /// guest's has none.
    fn tell_board(
        &self,
        core: &mut Core,
        space: &str,
        canvas: &NodeId,
        to: impl Fn(&Who) -> bool,
    ) -> Result<()> {
        let e = json!({ "t": "talk", "ws": space, "canvas": canvas.to_text() });
        for (_, who, out) in self.windows_on(space) {
            if who.person.account().is_none() || !to(&who) {
                continue;
            }
            let seer = self.seer(core, space, &who.person)?;
            if matches!(seer.sight.owned.get(canvas), Some(Some(_))) {
                out.tell(&e);
            }
        }
        Ok(())
    }

    /// What `by` changed, told to every window on the workspace that sees
    /// it, `but` one — the window that did it knows. New boards get their
    /// owner first: till then they are nobody's to see.
    fn spread(
        &self,
        core: &mut Core,
        space: &str,
        by: &str,
        changes: &Changes,
        but: Option<&Who>,
    ) -> Result<()> {
        core.rev += 1;
        let before = self.seers_here(core, space)?;
        let mut all = vec![changes.clone()];
        if !changes.made.is_empty() {
            let made = core.ws()?.owned_nodes();
            let rows: Vec<(&OwnedNode, &str)> = made
                .iter()
                .filter(|n| changes.made.contains(&n.id))
                .map(|n| (n, by))
                .collect();
            self.db.register(space, &rows)?;
            core.seers.clear();
            all.push(self.close_names(space, core, by)?);
        }
        self.follow_nodes(core, space, changes)?;
        self.follow_name(core, space, changes.graph)?;
        for (id, who, out) in self.windows_on(space) {
            let seer = self.seer(core, space, &who.person)?;
            // A board one has just made, or that came with an undo.
            if before.get(&who.person).is_some_and(|b| b.differs(&seer)) {
                self.tell_access(id, space, &seer, &out);
            }
            if Some(&who) == but {
                continue;
            }
            let mut seen = Noticed::default();
            for c in &all {
                let n = core.ws()?.noticed(c, &seer.sight);
                seen.graph |= n.graph;
                seen.docs.extend(n.docs);
            }
            if seen.graph || !seen.docs.is_empty() {
                let e = json!({
                    "t": "changed", "ws": space, "by": by,
                    "graph": seen.graph, "docs": seen.docs,
                });
                out.tell(&e);
            }
        }
        Ok(())
    }

    /// The lists follow the boards: their names, the trash, when they were edited.
    fn follow_nodes(&self, core: &mut Core, space: &str, changes: &Changes) -> Result<()> {
        let touched: Vec<String> = changes
            .nodes()
            .into_iter()
            .filter(|n| core.owned.contains_key(*n) || changes.made.iter().any(|m| m == n))
            .map(str::to_owned)
            .collect();
        let mut listed = Vec::new();
        if !touched.is_empty() {
            let mut now: HashMap<String, OwnedNode> = core
                .ws()?
                .owned_nodes()
                .into_iter()
                .map(|n| (n.id.clone(), n))
                .collect();
            for id in touched {
                let n = now.remove(&id);
                let prev = core.owned.get(&id);
                if prev != Some(&n) {
                    let state_changed = prev.map(|p| p.as_ref().map(|x| x.trashed))
                        != Some(n.as_ref().map(|x| x.trashed));
                    self.db.follow_node(space, &id, n.as_ref())?;
                    if n.is_none() {
                        self.db.forget_notices(space, &id)?;
                    }
                    core.owned.insert(id.clone(), n);
                    if state_changed {
                        // A board trashed, restored, or purged changes guest/member sight.
                        core.seers.clear();
                    }
                    listed.extend(NodeId::parse(&id));
                }
            }
        }
        for doc in &changes.docs {
            let id = doc.trim_start_matches("content/");
            if core.owned.contains_key(id) && noted(core, id) {
                self.db.node_edited(space, id)?;
            }
        }
        if !listed.is_empty() {
            self.lists_changed(core, space, &listed)?;
        }
        Ok(())
    }

    /// The list's name and time follow the workspace: its name is its root
    /// network's (05 §3).
    fn follow_name(&self, core: &mut Core, space: &str, graph: bool) -> Result<()> {
        if noted(core, "") {
            self.db.edited(space)?;
        }
        if !graph {
            return Ok(());
        }
        let name = core.ws()?.root_name();
        if self.db.space(space)?.is_some_and(|s| s.name != name) {
            self.db.rename_space(space, &name)?;
            self.lists_changed(core, space, &[])?;
        }
        Ok(())
    }

    // --- windows

    /// A connection of window `who`; an older one of the same window ends.
    /// Its number, to be given back at its end.
    pub fn connect(&self, who: Who, session: Option<Vec<u8>>, ip: IpAddr, out: Line) -> u64 {
        self.connect_checked(who, session, ip, out, None)
            .expect("unbounded connect always succeeds")
    }

    /// Like [`Self::connect`], atomically enforcing `guest_limits` (`[total, per-link, per-ip]`)
    /// under the windows lock when `who.person` is a guest.
    pub fn connect_checked(
        &self,
        who: Who,
        session: Option<Vec<u8>>,
        ip: IpAddr,
        out: Line,
        guest_limits: Option<[usize; 3]>,
    ) -> Option<u64> {
        let mut windows = lock(&self.windows);
        if let (Some(limits), Person::Guest(link)) = (guest_limits, &who.person) {
            let mut n = [0; 3];
            for w in windows.values() {
                if w.who == who {
                    // Replacing this exact window keeps its slot.
                    continue;
                }
                if let Person::Guest(by) = &w.who.person {
                    n[0] += 1;
                    n[1] += usize::from(by == link);
                    n[2] += usize::from(w.ip == ip);
                }
            }
            if n.iter().zip(limits).any(|(have, most)| *have >= most) {
                return None;
            }
        }
        let id = {
            let mut next = lock(&self.next);
            *next += 1;
            *next
        };
        for w in windows.values().filter(|w| w.who == who) {
            w.out.close();
        }
        windows.insert(
            id,
            Window {
                who,
                session,
                ip,
                spaces: HashSet::new(),
                out,
            },
        );
        Some(id)
    }

    pub fn disconnect(&self, id: u64) {
        lock(&self.windows).remove(&id);
    }

    /// Guests with a window now: all of them, those by `link` and those from
    /// `ip` — each number has a limit of its own.
    pub fn guests(&self, link: &str, ip: IpAddr) -> [usize; 3] {
        let mut n = [0; 3];
        for w in lock(&self.windows).values() {
            if let Person::Guest(by) = &w.who.person {
                n[0] += 1;
                n[1] += usize::from(by == link);
                n[2] += usize::from(w.ip == ip);
            }
        }
        n
    }

    /// A window opens workspace `space`: from now on it hears of its
    /// changes. A member joins the workspace's people (05 §10). The roles
    /// the window has there.
    pub fn open(&self, id: u64, person: &Person, space: &str) -> Result<Value> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let seer = self.seer(core, space, person)?;
        if seer.out() {
            return Err(SpaceError::Closed);
        }
        if let (Some(a), Some(_)) = (person.account(), seer.sight.space) {
            if let Some(account) = self.db.account(a)? {
                self.join(core, space, &account)?;
            }
            self.db.opened(space, a)?;
        }
        if let Some(w) = lock(&self.windows).get_mut(&id) {
            w.spaces.insert(space.to_owned());
        }
        Ok(seer.told())
    }

    pub fn leave(&self, id: u64, space: &str) {
        if let Some(w) = lock(&self.windows).get_mut(&id) {
            w.spaces.remove(space);
        }
    }

    /// The account as a person of the workspace, named as it is now.
    fn join(&self, core: &mut Core, space: &str, account: &Account) -> Result<()> {
        let (written, changes) = core.ws()?.as_server(&account.id, |ws| {
            ws.follow_member(&account.id, &account.name)
        });
        if written? {
            self.spread(core, space, &account.id, &changes, None)?;
        }
        Ok(())
    }

    /// [`Self::join`] for one who has not come yet: the invited may be given
    /// a task before they do (05 §10).
    pub fn follow_member(&self, space: &str, account: &Account) -> Result<()> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        self.ready(space, &room, &mut core)?;
        self.join(&mut core, space, account)
    }

    /// The windows on `space`: their numbers, whose they are, where to tell them.
    fn windows_on(&self, space: &str) -> Vec<(u64, Who, Line)> {
        lock(&self.windows)
            .iter()
            .filter(|(_, w)| w.spaces.contains(space))
            .map(|(id, w)| (*id, w.who.clone(), w.out.clone()))
            .collect()
    }

    fn seers_here(&self, core: &mut Core, space: &str) -> Result<HashMap<Person, Seer>> {
        let people: HashSet<Person> = lock(&self.windows)
            .values()
            .map(|w| w.who.person.clone())
            .collect();
        people
            .into_iter()
            .map(|p| Ok((p.clone(), self.seer(core, space, &p)?)))
            .collect()
    }

    fn tell_window(&self, who: &Who, e: &Value) {
        for w in lock(&self.windows).values().filter(|w| w.who == *who) {
            w.out.tell(e);
        }
    }

    /// Says `e` to every window of a person.
    fn tell_person(&self, person: &Person, e: &Value) {
        for w in lock(&self.windows).values() {
            if w.who.person == *person {
                w.out.tell(e);
            }
        }
    }

    /// The roles of a window as they are now; one left with none is taken
    /// out of the workspace at once.
    fn tell_access(&self, id: u64, space: &str, seer: &Seer, out: &Line) {
        let mut e = seer.told();
        e["t"] = "access".into();
        e["ws"] = space.into();
        let mut close_guest = false;
        if seer.out()
            && let Some(w) = lock(&self.windows).get_mut(&id)
        {
            w.spaces.remove(space);
            close_guest = w.who.person.account().is_none();
        }
        if close_guest {
            out.tell_and_close(&e);
        } else {
            out.tell(&e);
        }
    }

    /// The lists are to be read again: by those who see one of `boards`, or
    /// — with none named — by the members.
    fn lists_changed(&self, core: &mut Core, space: &str, boards: &[NodeId]) -> Result<()> {
        for (person, seer) in self.seers_here(core, space)? {
            let listed = |n| matches!(seer.sight.owned.get(n), Some(Some(_)));
            if boards.iter().any(listed) || (boards.is_empty() && seer.sight.space.is_some()) {
                self.tell_person(&person, &json!({ "t": "lists" }));
            }
        }
        Ok(())
    }

    /// Changes who may see what of `space`: `f` checks the right to and
    /// writes it, with no call of the workspace in between. Whoever gained
    /// or lost something is told at once; a window left with nothing is out.
    /// `board` — the one board it is about, if it is: others may be named
    /// in its comments now (06 §20.3).
    pub fn change_access<T>(
        &self,
        by: &str,
        space: &str,
        board: Option<&str>,
        f: impl FnOnce(&Db) -> Result<T>,
    ) -> Result<T> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let before = self.seers_here(core, space)?;
        let out = f(&self.db)?;
        core.seers.clear();
        let changes = self.close_names(space, core, by)?;
        self.retell(core, space, &before)?;
        if changes.graph || !changes.docs.is_empty() {
            self.spread(core, space, by, &changes, None)?;
        }
        if let Some(canvas) = board.and_then(|b| NodeId::parse(b).ok()) {
            self.tell_board(core, space, &canvas, |_| true)?;
        }
        Ok(out)
    }

    fn retell(&self, core: &mut Core, space: &str, before: &HashMap<Person, Seer>) -> Result<()> {
        let mut changed = HashSet::new();
        for (person, was) in before {
            if self.seer(core, space, person)?.differs(was) {
                self.tell_person(person, &json!({ "t": "lists" }));
                changed.insert(person.clone());
            }
        }
        for (id, who, out) in self.windows_on(space) {
            if !changed.contains(&who.person) {
                continue;
            }
            let seer = self.seer(core, space, &who.person)?;
            self.tell_access(id, space, &seer, &out);
            if !seer.out() {
                let e = json!({ "t": "changed", "ws": space, "graph": true, "docs": [] });
                out.tell(&e);
            }
        }
        Ok(())
    }

    /// Something outside a workspace decides who sees it — guests let in or
    /// not, an account turned off: everyone's sight is read again.
    pub fn sights_changed(&self) {
        let rooms: Vec<(String, Arc<Room>)> = lock(&self.rooms)
            .iter()
            .map(|(id, r)| (id.clone(), Arc::clone(r)))
            .collect();
        for (space, room) in rooms {
            let mut core = lock(&room.core);
            if core.ws.is_none() {
                continue;
            }
            let before = std::mem::take(&mut core.seers);
            let _ = self.retell(&mut core, &space, &before);
        }
    }

    /// The account's connections end: signed out everywhere, a new
    /// password, disabled. `but` — the session that asked: its windows stay.
    pub fn sign_out(&self, account: &str, but: Option<&[u8]>) {
        for w in lock(&self.windows).values() {
            let stays = but.is_some() && w.session.as_deref() == but;
            if w.who.person.account() == Some(account) && !stays {
                w.out.close();
            }
        }
    }

    /// «Выйти»: every window of that session, another tab's too.
    pub fn end_session(&self, session: &[u8]) {
        for w in lock(&self.windows).values() {
            if w.session.as_deref() == Some(session) {
                w.out.close();
            }
        }
    }

    /// Every connection ends: the server stops.
    pub fn sign_out_all(&self) {
        for w in lock(&self.windows).values() {
            w.out.close();
        }
    }

    // --- the workspaces themselves

    /// A new workspace of `owner`, open to nobody else.
    pub fn create(&self, owner: &Account, name: &str) -> Result<String> {
        let tmp = self.fresh_folder();
        let made = create_folder(&tmp, name);
        self.adopt(owner, &tmp, made)
    }

    /// An archive (10 §3.5) as a workspace of `owner`: «Опубликовать на
    /// сервер» (11 §7.3). Its ids stay, so its links do; one the server has
    /// already comes in as a copy (10 §3.6).
    pub fn import(&self, owner: &Account, bytes: &[u8]) -> Result<String> {
        // One at a time: each may take that much memory while it comes in.
        let _one = lock(&self.unpacking);
        let unpacked = archive::unpack_within(bytes, UNPACKED_MOST)?;
        let known = self.db.knows_space(&unpacked.info.workspace_id)?;
        let tmp = self.fresh_folder();
        let made = import_folder(&tmp, &unpacked, known);
        self.adopt(owner, &tmp, made)
    }

    fn fresh_folder(&self) -> PathBuf {
        let name = NodeId::new().to_text();
        self.data.join("workspaces").join(format!("new-{name}"))
    }

    /// The workspace just made in `tmp` gets its place by its id and its row.
    fn adopt(
        &self,
        owner: &Account,
        tmp: &Path,
        made: strata_core::workspace::Result<Workspace<SqliteStore>>,
    ) -> Result<String> {
        let placed = made.map_err(SpaceError::from).and_then(|mut ws| {
            ws.follow_member(&owner.id, &owner.name)?;
            let (id, name) = (ws.id().to_owned(), ws.root_name());
            // An id is a folder's name here: of the shape we make them in.
            NodeId::parse(&id).map_err(|_| CoreError::Invalid(format!("workspace id {id}")))?;
            // Whoever brings a workspace has all of it: its boards are
            // theirs, whoever drew them elsewhere.
            let (boards, gone) = (ws.owned_nodes(), ws.owned_gone()?);
            drop(ws);
            std::fs::rename(tmp, self.folder(&id))?;
            self.db.add_space(&id, &name, &owner.id)?;
            let gone: Vec<OwnedNode> = gone
                .into_iter()
                .map(|id| OwnedNode {
                    id,
                    name: String::new(),
                    trashed: true,
                })
                .collect();
            let all = boards.iter().chain(&gone);
            let rows: Vec<_> = all.map(|n| (n, owner.id.as_str())).collect();
            self.db.register(&id, &rows)?;
            self.tell_person(&Person::Account(owner.id.clone()), &json!({ "t": "lists" }));
            Ok(id)
        });
        if placed.is_err() {
            let _ = std::fs::remove_dir_all(tmp);
        }
        placed
    }

    /// A board of a device (05 §17, 11 §7.3) as node `board` of the root of
    /// `space`: `by`'s, and closed to the rest. Asked again, the same
    /// transfer finds it there. `new` — the name of a workspace that may not
    /// be there yet: it is made with the board in it, or not at all; its id
    /// is the sender's choice too, and one that is not theirs is `taken`.
    pub fn take_board(
        &self,
        by: &Account,
        space: &str,
        board: &str,
        zip: &[u8],
        new: Option<&str>,
    ) -> Result<Taken> {
        // One at a time: each may take that much memory while it comes in.
        let _one = lock(&self.unpacking);
        let from = archive::unpack_within(zip, UNPACKED_MOST)?;
        if from.docs.iter().any(|(_, bytes)| bytes.len() > BOARD_MAX) {
            let why = format!("the board is over {BOARD_MAX} bytes");
            return Err(CoreError::Refused("too-large", why).into());
        }
        let Some(name) = new else {
            return self.board_into(by, space, board, &from);
        };
        if self.db.knows_space(space)? {
            return match self.board_into(by, space, board, &from) {
                Err(SpaceError::Closed) => {
                    let why = format!("workspace {space} is not to be had");
                    Err(CoreError::Refused("taken", why).into())
                }
                done => done,
            };
        }
        let id = WorkspaceId::parse(space)
            .map_err(|_| CoreError::Invalid(format!("workspace id {space}")))?;
        let tmp = self.fresh_folder();
        let mut taken = None;
        let made = create_folder_as(&tmp, &id, name).and_then(|mut ws| {
            let own = Arc::new(Sight {
                space: Some(Role::Owner),
                ..Sight::default()
            });
            let (done, _) = ws.with_session(&by.id, &own, &mut Session::default(), |ws| {
                ws.take_board(&from, Some(board))
            });
            taken = Some(done?);
            Ok(ws)
        });
        self.adopt(by, &tmp, made)?;
        taken.ok_or(SpaceError::Closed)
    }

    fn board_into(
        &self,
        by: &Account,
        space: &str,
        board: &str,
        from: &archive::Unpacked,
    ) -> Result<Taken> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let seer = self.seer(core, space, &Person::Account(by.id.clone()))?;
        roles::may(&seer.sight, Action::Edit)?;
        let mut undo = Session::default();
        let (done, changes) = core
            .ws()?
            .with_session(&by.id, &seer.sight, &mut undo, |ws| {
                ws.take_board(from, Some(board))
            });
        let taken = done?;
        if changes.graph || !changes.docs.is_empty() {
            self.spread(core, space, &by.id, &changes, None)?;
        }
        Ok(taken)
    }

    /// One board as an archive (05 §17 rule 6): for an account it is shown
    /// to, a viewer's too. For anyone else it is not there.
    pub fn board_archive(&self, account: &str, space: &str, board: &str) -> Result<Vec<u8>> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let seer = self.seer(core, space, &Person::Account(account.to_owned()))?;
        let mut undo = Session::default();
        let (zip, _) = core
            .ws()?
            .with_session(account, &seer.sight, &mut undo, |ws| {
                ws.board_archive(board)
            });
        // As every address of a board one does not see (11 §5).
        zip.map_err(|e| match e.code() {
            Some("gone") => SpaceError::Closed,
            _ => e.into(),
        })
    }

    /// The whole workspace as an archive (10 §3.5): for whoever sees all of
    /// it, a board gone for good too — the journal inside still names it.
    /// `admin` — the server's administrator, whose disk it is on (11 §5).
    pub fn export(&self, account: &str, space: &str, admin: bool) -> Result<Vec<u8>> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        self.ready(space, &room, &mut core)?;
        if !admin {
            let seer = self.seer(&mut core, space, &Person::Account(account.to_owned()))?;
            roles::may(&seer.sight, Action::Read)?;
            if seer.sight.owned.values().any(Option::is_none) {
                return Err(SpaceError::OthersBoards);
            }
        }
        Ok(archive::export(core.ws()?)?)
    }

    /// Renames it: its root network (05 §3).
    pub fn rename(&self, account: &Account, space: &str, name: &str) -> Result<()> {
        let mut label = Label::new("home.change.rename");
        label.params.insert("name".into(), name.into());
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        let seer = self.seer(core, space, &Person::Account(account.id.clone()))?;
        roles::may(&seer.sight, Action::Manage)?;
        let ws = core.ws()?;
        let op = Op::Rename {
            id: ws.root(),
            name: name.to_owned(),
        };
        let mut undo = Session::default();
        let (done, changes) = ws.with_session(&account.id, &seer.sight, &mut undo, |ws| {
            ws.apply(&[op], label)
        });
        done?;
        self.spread(core, space, &account.id, &changes, None)
    }

    /// Off every list at once, its folder kept for 30 days in `deleted/`.
    /// When `by` is `Some`, ownership is re-verified under the room lock to avoid TOCTOU.
    pub fn delete(&self, by: Option<&str>, space: &str) -> Result<()> {
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        if let Some(account) = by {
            match self.db.role(account, space)? {
                Some(Role::Owner) => {}
                Some(_) => return Err(SpaceError::Forbidden),
                None => return Err(SpaceError::Closed),
            }
        }
        self.ready(space, &room, core)?;
        let before = self.seers_here(core, space)?;
        // Closed before it moves: its `.lock` and its last backup (10 §3.6).
        core.forget();
        let src = self.folder(space);
        let dst = self.data.join("deleted").join(space);
        std::fs::rename(&src, &dst)?;
        if let Err(e) = self.db.delete_space(space) {
            let _ = std::fs::rename(&dst, &src);
            return Err(e.into());
        }
        self.retell(core, space, &before)?;
        lock(&self.rooms).remove(space);
        Ok(())
    }

    /// A deleted one comes back as it was: its members, its boards' owners.
    pub fn restore(&self, space: &str) -> Result<()> {
        let known = self.db.spaces()?;
        if !known
            .iter()
            .any(|s| s.id == space && s.deleted_at.is_some())
        {
            return Err(SpaceError::Closed);
        }
        let src = self.data.join("deleted").join(space);
        let dst = self.folder(space);
        std::fs::rename(&src, &dst)?;
        if let Err(e) = self.db.restore_space(space) {
            let _ = std::fs::rename(&dst, &src);
            return Err(e.into());
        }
        let room = self.room(space)?;
        let mut core = lock(&room.core);
        let core = &mut *core;
        self.ready(space, &room, core)?;
        for (person, seer) in self.seers_here(core, space)? {
            if !seer.out() {
                self.tell_person(&person, &json!({ "t": "lists" }));
            }
        }
        Ok(())
    }

    /// Bytes a workspace takes on the disk, deleted or not.
    pub fn size(&self, space: &str) -> u64 {
        fn walk(dir: &Path) -> u64 {
            std::fs::read_dir(dir).map_or(0, |entries| {
                entries
                    .flatten()
                    .map(|e| match e.metadata() {
                        Ok(m) if m.is_dir() => walk(&e.path()),
                        Ok(m) => m.len(),
                        Err(_) => 0,
                    })
                    .sum()
            })
        }
        walk(&self.folder(space)) + walk(&self.data.join("deleted").join(space))
    }

    /// Once a minute: workspaces nobody looks at leave memory, windows gone
    /// for an hour are forgotten.
    pub fn tidy(&self) {
        self.tidy_after(IDLE, WINDOW_KEPT);
    }

    fn tidy_after(&self, idle: Duration, kept: Duration) {
        let (looked_at, connected): (HashSet<String>, HashSet<Who>) = {
            let windows = lock(&self.windows);
            (
                windows.values().flat_map(|w| w.spaces.clone()).collect(),
                windows.values().map(|w| w.who.clone()).collect(),
            )
        };
        let mut rooms = lock(&self.rooms);
        let before_rooms = rooms.len();
        rooms.retain(|id, room| {
            looked_at.contains(id)
                || Arc::strong_count(room) > 1
                || lock(&room.used).elapsed() < idle
        });
        let mut evicted = rooms.len() < before_rooms;
        for room in rooms.values() {
            // A room busy with a call is tidied the next minute.
            if let Ok(mut core) = room.core.try_lock() {
                let before_windows = core.windows.len();
                core.windows
                    .retain(|who, k| connected.contains(who) || k.last.elapsed() < kept);
                evicted |= core.windows.len() < before_windows;
            }
        }
        drop(rooms);
        if evicted {
            self.evicted.fetch_add(1, Ordering::AcqRel);
        }
    }

    /// Deleted workspaces past their 30 days go for good.
    pub fn empty_deleted(&self, before: i64) -> Result<()> {
        for id in self.db.forget_deleted(before)? {
            let _ = std::fs::remove_dir_all(self.data.join("deleted").join(&id));
            let _ = std::fs::remove_dir_all(self.data.join("previews").join(&id));
        }
        Ok(())
    }

    /// Every workspace closed as it should be, at the server's end (NFR-76).
    pub fn close(&self) {
        let rooms: Vec<Arc<Room>> = lock(&self.rooms).drain().map(|(_, r)| r).collect();
        for room in rooms {
            lock(&room.core).forget();
        }
    }

    /// The board and the person's right to say who sees it: its owner's alone.
    pub fn owned_by(db: &Db, account: &str, space: &str, node: &str) -> Result<Access> {
        let role = db.role_on(account, space, node)?;
        let access = db.access(space, node)?.ok_or(SpaceError::Closed)?;
        match role {
            Some((Role::Owner, _)) => Ok(access),
            Some(_) => Err(SpaceError::Forbidden),
            None => Err(SpaceError::Closed),
        }
    }
}

/// Whether it is time to write down that `what` was edited.
fn noted(core: &mut Core, what: &str) -> bool {
    let now = Instant::now();
    let due = core
        .noted
        .get(what)
        .is_none_or(|t| now.duration_since(*t) > EDITED_EVERY);
    if due {
        core.noted.insert(what.to_owned(), now);
    }
    due
}

fn answer_of(r: &Response) -> Arc<str> {
    match serde_json::to_string(r) {
        Ok(s) => s.into(),
        Err(e) => refusal("failed", &e.to_string(), false),
    }
}
