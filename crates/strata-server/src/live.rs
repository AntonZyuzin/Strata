//! `/sync` (ADR-0018): one WebSocket per window, for all the workspaces it
//! has open. JSON both ways:
//!
//! | Client | Server |
//! |---|---|
//! | `hello {client, link?}` | `welcome {me, epoch}` |
//! | `open {ws}`, `leave {ws}` | `opened {ws, role, boards}` or `opened {ws, error}` |
//! | `call {n, ws, req}` | `answer {n, res}` — `res` as the core's own |
//! | | `changed {ws, by, graph, docs}` — read again |
//! | | `access {ws, role, boards}` — one's roles now; none at all — out |
//! | | `here {ws, people}`, `lists` — the lists are to be read again |
//!
//! `me` is the account, `null` for a guest, who has no account and says a
//! board's link instead (☑ Q-11-14). `epoch` is the server's run: a write
//! asked again with its number `n` is answered once within one run only.

use crate::App;
use crate::comments;
use crate::db::Account;
use crate::http::Me;
use crate::space::{Line, Out, Person, Who};
use axum::extract::ws::{Message, WebSocket};
use futures_util::stream::SplitSink;
use futures_util::{SinkExt as _, StreamExt as _};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::IpAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Notify, mpsc};

/// The largest call: a long text pasted at once; files go over HTTP.
pub const MESSAGE_MAX: usize = 32 * 1024 * 1024;
/// What a window may be behind by before its connection ends.
const QUEUE: usize = 1024;
/// The proxies between close a silent connection (11 §8.6).
const PING: Duration = Duration::from_secs(25);
const SILENCE: Duration = Duration::from_secs(70);
/// Who connects without saying who they are does not stay.
const HELLO: Duration = Duration::from_secs(10);
/// Messages a second a window is served at (11 §8.4); more wait.
const PACE: u32 = 200;
/// Guests at once — on the whole server, by one link, from one address: they
/// come with no account to limit, and one of them is not to take all the room.
const GUESTS: [usize; 3] = [200, 100, 50];

#[derive(Deserialize)]
#[serde(tag = "t", rename_all = "lowercase")]
enum In {
    Hello {
        client: String,
        #[serde(default)]
        link: Option<String>,
    },
    Open {
        ws: String,
    },
    Leave {
        ws: String,
    },
    Call {
        n: u64,
        ws: String,
        /// Read as the core's call later: one it does not know is an
        /// error to answer, not the end of the connection.
        req: Value,
    },
    Ping,
}

async fn write(
    mut sink: SplitSink<WebSocket, Message>,
    mut queue: mpsc::Receiver<Out>,
    end: Arc<Notify>,
) {
    let mut ping = tokio::time::interval(PING);
    loop {
        let message = tokio::select! {
            biased;
            () = end.notified() => break,
            t = queue.recv() => match t {
                Some(Out::Text(t)) => Message::Text(t.as_ref().into()),
                Some(Out::Close) | None => break,
            },
            _ = ping.tick() => Message::Ping(Vec::new().into()),
        };
        if sink.send(message).await.is_err() {
            return;
        }
    }
    let _ = sink.send(Message::Close(None)).await;
}

/// Whose the window is; none — neither signed in nor let in by a link.
fn person(app: &App, account: Option<&Account>, link: Option<String>) -> Option<Person> {
    if let Some(a) = account {
        return Some(Person::Account(a.id.clone()));
    }
    let link = link.filter(|_| app.db.settings().is_ok_and(|s| s.guests))?;
    let known = app.db.access_by_link(&link).ok().flatten().is_some();
    known.then_some(Person::Guest(link))
}

/// Work on a workspace, off the threads that serve connections.
async fn on_the_side<T: Send + 'static>(
    app: &Arc<App>,
    f: impl FnOnce(&App) -> T + Send + 'static,
) -> Option<T> {
    let app = Arc::clone(app);
    tokio::task::spawn_blocking(move || f(&app)).await.ok()
}

/// A window's connection from its hello to its end. `me` — the session it
/// came with, if any.
pub async fn serve(app: Arc<App>, me: Option<Me>, ip: IpAddr, socket: WebSocket) {
    let (sink, mut incoming) = socket.split();
    let (line, queue, end) = Line::new(QUEUE);
    let mut writer = tokio::spawn(write(sink, queue, end));
    let mut window: Option<(u64, Who)> = None;
    let mut second = (Instant::now(), 0u32);
    let mut looked = Instant::now();
    // A session or guest link that has ended: signed out, turned off, or revoked.
    let over = |m: &Me| !app.db.session(&m.token).is_ok_and(|a| a.is_some());
    let guest_over = |link: &str| {
        !app.db.settings().is_ok_and(|s| s.guests)
            || !app.db.access_by_link(link).is_ok_and(|a| a.is_some())
    };
    let mut written = false;
    loop {
        let patience = if window.is_some() { SILENCE } else { HELLO };
        let next = tokio::select! {
            m = tokio::time::timeout(patience, incoming.next()) => m,
            _ = &mut writer => {
                written = true;
                break;
            }
        };
        let Ok(Some(Ok(message))) = next else { break };
        // A window that only listens answers a ping: it is looked at as well.
        if looked.elapsed() >= app.config.session_look {
            looked = Instant::now();
            if me.as_ref().is_some_and(over) {
                break;
            }
            if let Some((
                _,
                Who {
                    person: Person::Guest(link),
                    ..
                },
            )) = &window
                && guest_over(link)
            {
                break;
            }
        }
        let text = match message {
            Message::Text(t) => t,
            Message::Close(_) => break,
            // Pongs and pings: it lives.
            _ => continue,
        };
        if second.0.elapsed() >= Duration::from_secs(1) {
            second = (Instant::now(), 0);
        }
        second.1 += 1;
        if second.1 > PACE {
            tokio::time::sleep(Duration::from_secs(1).saturating_sub(second.0.elapsed())).await;
        }
        let Ok(message) = serde_json::from_str::<In>(&text) else {
            break;
        };
        let reply = match (message, &window) {
            (In::Hello { client, link }, None) if (8..=64).contains(&client.len()) => {
                let refused = json!({ "t": "refused", "error": "signed-out" }).to_string();
                let Some(person) = person(&app, me.as_ref().map(|m| &m.account), link) else {
                    line.answer(refused).await;
                    break;
                };
                let account = person.account().map(str::to_owned);
                let who = Who { person, client };
                let session = me.as_ref().map(|m| m.token.clone());
                let Some(id) =
                    app.hub
                        .connect_checked(who.clone(), session, ip, line.clone(), Some(GUESTS))
                else {
                    line.answer(refused).await;
                    break;
                };
                window = Some((id, who));
                // Looked at once more now that the window is on the list: a
                // session that ended before is not found, one that ends from
                // here on closes the window.
                if me.as_ref().is_some_and(over)
                    || matches!(
                        &window,
                        Some((_, Who { person: Person::Guest(link), .. })) if guest_over(link)
                    )
                {
                    line.answer(refused).await;
                    break;
                }
                let ev = app.hub.epoch_suffix();
                let epoch = if ev == 0 {
                    app.epoch.clone()
                } else {
                    format!("{}-{ev}", app.epoch)
                };
                let welcome = json!({ "t": "welcome", "me": account, "epoch": epoch,
                    "max": MESSAGE_MAX });
                Some(welcome.to_string())
            }
            (In::Open { ws }, Some((id, who))) => {
                let (id, person) = (*id, who.person.clone());
                on_the_side(&app, move |app| {
                    let mut told = match app.hub.open(id, &person, &ws) {
                        Ok(roles) => roles,
                        Err(e) => {
                            e.note(&ws);
                            json!({ "error": e.code() })
                        }
                    };
                    told["t"] = "opened".into();
                    told["ws"] = ws.into();
                    told.to_string()
                })
                .await
            }
            (In::Leave { ws }, Some((id, _))) => {
                let id = *id;
                on_the_side(&app, move |app| app.hub.leave(id, &ws)).await;
                continue;
            }
            (In::Call { n, ws, req }, Some((_, who))) => {
                let who = who.clone();
                on_the_side(&app, move |app| {
                    let done = if comments::is_talk(&req) {
                        serde_json::from_value(req).map(|say| app.hub.talk(&who, &ws, n, &say))
                    } else {
                        serde_json::from_value(req).map(|r| app.hub.call(&who, &ws, n, r))
                    };
                    let res = done.unwrap_or_else(|e| {
                        json!({
                            "type": "error", "invalid": true, "message": format!("bad request: {e}"),
                        })
                        .to_string()
                        .into()
                    });
                    // `res` is JSON already: not read and written once more.
                    format!(r#"{{"t":"answer","n":{n},"res":{res}}}"#)
                })
                .await
            }
            (In::Ping, _) => Some(json!({ "t": "pong" }).to_string()),
            // A call before the hello, a second hello: not our client.
            _ => break,
        };
        let Some(reply) = reply else { break };
        if !line.answer(reply).await {
            break;
        }
    }
    if let Some((id, _)) = window {
        on_the_side(&app, move |app| app.hub.disconnect(id)).await;
    }
    // What was answered goes out; then, with nobody to write to it, the
    // queue ends, and the connection with it.
    drop(line);
    if !written
        && tokio::time::timeout(Duration::from_secs(2), &mut writer)
            .await
            .is_err()
    {
        writer.abort();
    }
}
