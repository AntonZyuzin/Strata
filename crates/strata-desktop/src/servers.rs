//! Servers of Gexogon for the page (11 §7.5, ADR-0018): `strata-client`
//! behind the shell's IPC. The page's own policy lets it reach no other
//! machine, so its calls, requests and live lines go through here; the tokens
//! stay on this side, in the system's store of keys.

use std::path::Path;
use std::sync::Arc;
use strata_client::{Client, Event, SystemKeys, api};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{State, async_runtime};

/// How the tokens are named in the system's own list of keys.
const SERVICE: &str = "Gexogon";

/// What a server calls this device in its list of sign-ins.
const DEVICE: &str = if cfg!(target_os = "macos") {
    "Gexogon, macOS"
} else if cfg!(target_os = "windows") {
    "Gexogon, Windows"
} else {
    "Gexogon, Linux"
};

/// The device's servers, or why its data folder could not be found.
#[derive(Debug)]
pub struct Servers(Result<Arc<Client>, String>);

impl Servers {
    pub fn load(dir: Result<&Path, &str>) -> Self {
        let rt = async_runtime::handle().inner().clone();
        let load = |dir| Client::load(dir, Box::new(SystemKeys::new(SERVICE)), DEVICE, rt);
        Self(dir.map(|d| Arc::new(load(d))).map_err(str::to_owned))
    }
}

/// `f` off the thread that draws: the network, and the system's store of
/// keys, which may ask the person first.
async fn off<T: Send + 'static>(
    servers: &Servers,
    f: impl FnOnce(&Client) -> T + Send + 'static,
) -> Result<T, String> {
    let client = servers.0.clone()?;
    async_runtime::spawn_blocking(move || f(&client))
        .await
        .map_err(|e| e.to_string())
}

/// One call as JSON: the list, a server by its address, «Забыть», an archive into a file.
#[tauri::command]
pub async fn servers(state: State<'_, Servers>, request: String) -> Result<String, String> {
    off(&state, move |c| api::call(c, &request)).await
}

/// A request to a server: a frame in, a frame out (`strata_client::api`).
#[tauri::command]
pub async fn server_request(
    state: State<'_, Servers>,
    request: Request<'_>,
) -> Result<Response, String> {
    let frame = bytes(request.body()).ok_or("not a frame")?;
    off(&state, move |c| Response::new(api::request(c, &frame))).await
}

/// The bytes of a call: as they are, or — over a WebView whose own protocol
/// carries no bodies — as numbers.
fn bytes(body: &InvokeBody) -> Option<Vec<u8>> {
    match body {
        InvokeBody::Raw(b) => Some(b.clone()),
        InvokeBody::Json(v) => serde_json::from_value(v.clone()).ok(),
    }
}

/// A live line to a server; what comes over it goes to `on` in its order.
#[tauri::command]
pub async fn server_connect(
    state: State<'_, Servers>,
    origin: String,
    account: Option<String>,
    on: Channel<Event>,
) -> Result<u32, String> {
    let dial = move |c: &Client| {
        c.connect(&origin, account.as_deref(), move |e| {
            // The page is gone: nothing to tell it.
            let _ = on.send(e);
        })
    };
    off(&state, dial).await?.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::ipc::{CallbackFn, InvokeResponseBody};
    use tauri::test::{INVOKE_KEY, MockRuntime, mock_builder, mock_context, noop_assets};
    use tauri::webview::InvokeRequest;

    /// The commands as the page calls them, over Tauri's own IPC.
    fn page(dir: &Path) -> tauri::WebviewWindow<MockRuntime> {
        let app = mock_builder()
            .manage(Servers::load(Ok(dir)))
            .invoke_handler(tauri::generate_handler![
                servers,
                server_request,
                server_connect
            ])
            .build(mock_context(noop_assets()))
            .expect("the app");
        tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
            .build()
            .expect("the window")
    }

    fn call(
        page: &tauri::WebviewWindow<MockRuntime>,
        cmd: &str,
        body: InvokeBody,
    ) -> Result<InvokeResponseBody, serde_json::Value> {
        let url = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        let request = InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: url.parse().expect("the page's address"),
            body,
            headers: tauri::http::HeaderMap::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        };
        tauri::test::get_ipc_response(page, request)
    }

    #[test]
    fn the_page_reaches_its_servers_over_the_shell() {
        let dir = std::env::temp_dir().join("strata-desktop-no-servers");
        let page = page(&dir);
        let list = call(
            &page,
            "servers",
            InvokeBody::Json(serde_json::json!({ "request": r#"{"call":"servers"}"# })),
        )
        .expect("an answer");
        let InvokeResponseBody::Json(list) = list else {
            panic!("JSON");
        };
        let list: String = serde_json::from_str(&list).expect("a string");
        assert_eq!(list, r#"{"servers":[]}"#);

        // A frame both ways, as bytes and as numbers.
        let head = br#"{"origin":"http://nas","account":null,"method":"GET","path":"/api/v1/me"}"#;
        let mut frame = u32::try_from(head.len())
            .expect("short")
            .to_le_bytes()
            .to_vec();
        frame.extend_from_slice(head);
        for body in [
            InvokeBody::Raw(frame.clone()),
            InvokeBody::Json(serde_json::json!(frame)),
        ] {
            let answer = call(&page, "server_request", body).expect("an answer");
            let InvokeResponseBody::Raw(answer) = answer else {
                panic!("bytes");
            };
            let answer = String::from_utf8_lossy(&answer).into_owned();
            assert!(answer.contains("unknown-server"), "{answer}");
        }

        // Only a server the person named is dialled.
        let refused = call(
            &page,
            "server_connect",
            InvokeBody::Json(serde_json::json!({
                "origin": "http://nas", "account": null, "on": "__CHANNEL__:7",
            })),
        );
        assert!(refused.is_err());
    }
}
