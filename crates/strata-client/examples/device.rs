//! A device for the tests of the interface: what the desktop shell does for
//! its page (`strata-desktop`, `servers`), over lines of JSON on stdin and
//! stdout. Its keys lie in a file beside the list — in a test they are to
//! outlive the program as the system's own do; the app itself never does so.
//!
//! `device <folder>`; a line in — `{id, call}`, `{id, frame}`,
//! `{id, connect: {origin, account, channel}}`; a line out — `{id, answer}`,
//! `{id, frame}`, `{id, line}`, `{channel, event}`. Frames are in base64.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead as _, Write as _};
use std::path::PathBuf;
use std::sync::Arc;
use strata_client::{Client, Keys, api};

struct FileKeys(PathBuf);

impl FileKeys {
    fn all(&self) -> HashMap<String, String> {
        std::fs::read(&self.0)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    fn change(&self, f: impl FnOnce(&mut HashMap<String, String>)) -> Result<(), String> {
        let mut all = self.all();
        f(&mut all);
        std::fs::write(&self.0, json!(all).to_string()).map_err(|e| e.to_string())
    }
}

impl Keys for FileKeys {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self.all().remove(name))
    }
    fn set(&self, name: &str, token: &str) -> Result<(), String> {
        self.change(|all| {
            all.insert(name.into(), token.into());
        })
    }
    fn delete(&self, name: &str) -> Result<(), String> {
        self.change(|all| {
            all.remove(name);
        })
    }
}

fn say(v: &Value) {
    // One write a line: answers come from several threads.
    let _ = std::io::stdout().write_all(format!("{v}\n").as_bytes());
    let _ = std::io::stdout().flush();
}

fn answer(client: &Client, m: &Value) -> Value {
    let id = &m["id"];
    if let Some(call) = m["call"].as_str() {
        return json!({ "id": id, "answer": api::call(client, call) });
    }
    if let Some(frame) = m["frame"].as_str() {
        let frame = STANDARD.decode(frame).unwrap_or_default();
        return json!({ "id": id, "frame": STANDARD.encode(api::request(client, &frame)) });
    }
    let to = &m["connect"];
    let channel = to["channel"].clone();
    let on = move |e| say(&json!({ "channel": channel, "event": e }));
    match client.connect(
        to["origin"].as_str().unwrap_or_default(),
        to["account"].as_str(),
        on,
    ) {
        Ok(line) => json!({ "id": id, "line": line }),
        Err(e) => json!({ "id": id, "error": e.code() }),
    }
}

fn main() {
    let dir = PathBuf::from(std::env::args().nth(1).expect("a folder for the device"));
    std::fs::create_dir_all(&dir).expect("the device's folder");
    let rt = tokio::runtime::Runtime::new().expect("a runtime");
    let keys = Box::new(FileKeys(dir.join("keys.json")));
    let client = Client::load(&dir, keys, "Gexogon, test", rt.handle().clone());
    let client = Arc::new(client);
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(m) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let client = Arc::clone(&client);
        rt.spawn_blocking(move || say(&answer(&client, &m)));
    }
    // The page's end is the device's: nothing waits for a server that is silent.
    rt.shutdown_background();
}
