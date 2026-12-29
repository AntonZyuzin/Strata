//! A live connection to a server's `/sync` (ADR-0018): the page's messages
//! out, the server's in, in their order. What they say is the page's concern.

use futures_util::{SinkExt as _, StreamExt as _};
use serde::Serialize;
use std::time::Duration;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::time::timeout;
use tokio_tungstenite::connect_async_tls_with_config;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::http::Request;
use tokio_tungstenite::tungstenite::http::header::AUTHORIZATION;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

const CONNECT: Duration = Duration::from_secs(10);
/// How long sending a single frame may take on a half-open connection.
const SEND: Duration = Duration::from_secs(10);
/// How long a closing connection may take to say goodbye.
const GOODBYE: Duration = Duration::from_secs(1);
/// A server's message is a workspace at most: one read whole.
const MESSAGE_MAX: usize = 1 << 30;

/// What becomes of a connection; `Close` is the last, said once, also when it did not open.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    Open,
    Message { text: String },
    Close,
}

/// The page's end of a connection: let go, it closes.
#[derive(Debug)]
pub struct Line(UnboundedSender<String>);

impl Line {
    pub fn send(&self, text: String) {
        // A line gone says so by its event.
        let _ = self.0.send(text);
    }
}

fn request(origin: &str, token: Option<&str>) -> Option<Request<()>> {
    let at = format!("{}/sync", origin.replacen("http", "ws", 1));
    let mut request = at.into_client_request().ok()?;
    if let Some(token) = token {
        let bearer = format!("Bearer {token}").parse().ok()?;
        request.headers_mut().insert(AUTHORIZATION, bearer);
    }
    Some(request)
}

/// Dials `origin` on `rt`; `on` is told what comes, from one task.
pub fn dial(
    rt: &tokio::runtime::Handle,
    origin: &str,
    token: Option<&str>,
    on: impl Fn(Event) + Send + Sync + 'static,
) -> Line {
    let (tx, rx) = unbounded_channel();
    let request = request(origin, token);
    rt.spawn(async move {
        if let Some(request) = request {
            run(request, rx, &on).await;
        }
        on(Event::Close);
    });
    Line(tx)
}

async fn run(
    request: Request<()>,
    mut rx: UnboundedReceiver<String>,
    on: &(impl Fn(Event) + Sync),
) {
    let config = WebSocketConfig::default()
        .max_message_size(Some(MESSAGE_MAX))
        .max_frame_size(Some(MESSAGE_MAX));
    // Small messages go at once: a caret's move does not wait for the next one.
    let dialled = connect_async_tls_with_config(request, Some(config), true, None);
    let Ok(Ok((mut socket, _))) = timeout(CONNECT, dialled).await else {
        return;
    };
    on(Event::Open);
    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Some(text) => if !matches!(
                    timeout(SEND, socket.send(Message::text(text))).await,
                    Ok(Ok(()))
                ) {
                    return;
                },
                None => {
                    let _ = timeout(GOODBYE, socket.close(None)).await;
                    return;
                }
            },
            got = socket.next() => match got {
                Some(Ok(Message::Text(text))) => on(Event::Message { text: text.to_string() }),
                // Pings are answered by the library as the socket is read.
                Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Binary(_) | Message::Frame(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => return,
            },
        }
    }
}
