//! The page's calls as JSON, like the core's (15 §2.5), and its requests to a
//! server as frames: their bodies are bytes, archives and pictures among them.

use crate::{Client, Error, Load, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::Path;

#[derive(Debug, Deserialize)]
#[serde(tag = "call", rename_all = "camelCase")]
enum Call {
    /// The servers known, the last visited first.
    Servers,
    /// The server at a typed address.
    Find {
        address: String,
    },
    /// The account's row goes.
    Forget {
        origin: String,
        account: String,
    },
    /// An answer of the server into a file the person chose.
    Download {
        origin: String,
        account: Option<String>,
        path: String,
        to: String,
    },
    /// A line's messages in their order: two calls of the page may arrive in
    /// another one.
    Send {
        line: u32,
        texts: Vec<String>,
    },
    Close {
        line: u32,
    },
}

fn error(e: &Error) -> Value {
    json!({ "error": e.code(), "message": e.to_string() })
}

/// Answers one call: its result, or `{error, message}`.
pub fn call(client: &Client, request: &str) -> String {
    let answer = serde_json::from_str(request)
        .map_err(|e| Error::Failed(format!("no such call: {e}")))
        .and_then(|call| answer(client, call));
    answer.unwrap_or_else(|e| error(&e)).to_string()
}

fn answer(client: &Client, call: Call) -> Result<Value> {
    Ok(match call {
        Call::Servers => json!({ "servers": client.servers() }),
        Call::Find { address } => json!({ "found": client.find(&address)? }),
        Call::Forget { origin, account } => {
            json!({ "servers": client.forget(&origin, &account)? })
        }
        Call::Download {
            origin,
            account,
            path,
            to,
        } => {
            let r = client.download(&origin, account.as_deref(), &path, Path::new(&to))?;
            json!({ "status": r.status, "body": String::from_utf8_lossy(&r.body) })
        }
        Call::Send { line, texts } => {
            for text in texts {
                client.send(line, text);
            }
            json!({})
        }
        Call::Close { line } => {
            client.close(line);
            json!({})
        }
    })
}

/// What a frame of the page asks.
#[derive(Debug, Deserialize)]
struct Head {
    origin: String,
    account: Option<String>,
    method: String,
    path: String,
    /// What the rest of the frame is; absent — the request has no body.
    kind: Option<Kind>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Json,
    Bytes,
}

/// A frame: the length of its head in four bytes, little-endian, the head as JSON, the body.
fn frame(head: &Value, body: &[u8]) -> Vec<u8> {
    let head = head.to_string().into_bytes();
    let mut f = Vec::with_capacity(4 + head.len() + body.len());
    f.extend_from_slice(&u32::try_from(head.len()).unwrap_or(0).to_le_bytes());
    f.extend_from_slice(&head);
    f.extend_from_slice(body);
    f
}

fn unframe(f: &[u8]) -> Option<(Head, &[u8])> {
    let (n, rest) = f.split_first_chunk::<4>()?;
    let (head, body) = rest.split_at_checked(usize::try_from(u32::from_le_bytes(*n)).ok()?)?;
    Some((serde_json::from_slice(head).ok()?, body))
}

/// One request to a server: a frame in, a frame out — `{status}` and the
/// answer's body, or `{error, message}` when there was none.
pub fn request(client: &Client, asked: &[u8]) -> Vec<u8> {
    let reply = unframe(asked)
        .ok_or_else(|| Error::Failed("not a request".into()))
        .and_then(|(h, body)| {
            let load = match h.kind {
                None => Load::None,
                Some(Kind::Json) => Load::Json(body.to_vec()),
                Some(Kind::Bytes) => Load::Bytes(body.to_vec()),
            };
            client.request(&h.origin, h.account.as_deref(), &h.method, &h.path, load)
        });
    match reply {
        Ok(r) => frame(&json!({ "status": r.status }), &r.body),
        Err(e) => frame(&error(&e), &[]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::MemoryKeys;

    fn client() -> (tokio::runtime::Runtime, Client) {
        let rt = tokio::runtime::Runtime::new().expect("a runtime");
        let dir = std::env::temp_dir().join("strata-client-api-nothing-here");
        let c = Client::load(
            &dir,
            Box::<MemoryKeys>::default(),
            "test",
            rt.handle().clone(),
        );
        (rt, c)
    }

    #[test]
    fn a_call_is_answered_in_json() {
        let (_rt, c) = client();
        assert_eq!(call(&c, r#"{"call":"servers"}"#), r#"{"servers":[]}"#);
        let refused = call(&c, r#"{"call":"find","address":"two words"}"#);
        assert!(refused.contains(r#""error":"bad-address""#), "{refused}");
        assert!(call(&c, r#"{"call":"other"}"#).contains(r#""error":"failed""#));
        assert_eq!(call(&c, r#"{"call":"close","line":7}"#), "{}");
    }

    #[test]
    fn a_request_is_a_frame_both_ways() {
        let (_rt, c) = client();
        let asked = frame(
            &json!({
                "origin": "http://nas", "account": null, "method": "GET", "path": "/api/v1/server",
            }),
            b"",
        );
        let answer = request(&c, &asked);
        let n = usize::from(answer[0]);
        let head: Value = serde_json::from_slice(&answer[4..4 + n]).expect("a head");
        assert_eq!(head["error"], "unknown-server");
        assert_eq!(answer.len(), 4 + n);
        // Cut short, or no frame at all: said, not a crash.
        for broken in [&asked[..3], &asked[..20], b"\xff\xff\xff\xff{}"] {
            assert!(String::from_utf8_lossy(&request(&c, broken)).contains("not a request"));
        }
    }
}
