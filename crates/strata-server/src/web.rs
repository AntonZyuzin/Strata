//! The web client (11 §7.2): the built interface from a folder, the same
//! page for every address of its own — the home, a workspace, a board, a
//! link (09 §5.5). With no folder the server is the API alone.

use crate::App;
use axum::Router;
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::get;
use std::path::Path;
use std::sync::Arc;
use tower_http::services::ServeDir;

/// Tells the interface that a server gave it: it signs in here, and does not
/// keep workspaces in the browser.
const MARK: &str = r#"<meta name="gexogon-server" content="1">"#;

/// What a page may do: the desktop's own policy (11 §8.7), with nothing of
/// Tauri's, and no page of another site around it.
const POLICY: &str = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; \
    img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; \
    media-src 'self' blob:; frame-src blob:; object-src 'none'; base-uri 'none'; \
    form-action 'self'; frame-ancestors 'none'; connect-src 'self'";

/// `'self'` is not the WebSocket of the same host for every browser (WebKit):
/// it is named.
fn policy(headers: &HeaderMap) -> String {
    let host = headers
        .get(header::HOST)
        .and_then(|h| h.to_str().ok())
        .filter(|h| {
            h.chars()
                .all(|c| c.is_ascii_alphanumeric() || ".-:[]".contains(c))
        });
    match host {
        Some(h) => format!("{POLICY} ws://{h} wss://{h}"),
        None => POLICY.to_owned(),
    }
}

fn marked(page: &str) -> String {
    page.replacen("<head>", &format!("<head>\n    {MARK}"), 1)
}

/// Files with a hash in the name never change; the rest is asked about.
async fn cached(request: Request, next: Next) -> Response {
    let forever = request.uri().path().starts_with("/assets/");
    let mut response = next.run(request).await;
    let kept = if forever && response.status().is_success() {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let h = response.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static(kept));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

pub fn router(dir: Option<&Path>) -> Router<Arc<App>> {
    let page = dir.and_then(|d| match std::fs::read_to_string(d.join("index.html")) {
        Ok(page) => Some((d.to_owned(), marked(&page))),
        Err(e) => {
            eprintln!("strata: no web client in {}: {e}", d.display());
            None
        }
    });
    let Some((dir, page)) = page else {
        return Router::new().route("/", get(|| async { "Gexogon server: the API alone\n" }));
    };
    let page: Arc<str> = page.into();
    let serve = move |headers: HeaderMap| {
        let page = Arc::clone(&page);
        async move {
            let mut response = Html(page.to_string()).into_response();
            let h = response.headers_mut();
            if let Ok(v) = HeaderValue::from_str(&policy(&headers)) {
                h.insert(header::CONTENT_SECURITY_POLICY, v);
            }
            // A board's link is a secret in the address: a site a board
            // links to does not learn it.
            h.insert(
                header::REFERRER_POLICY,
                HeaderValue::from_static("no-referrer"),
            );
            response
        }
    };
    Router::new()
        .route("/", get(serve.clone()))
        .route("/index.html", get(serve.clone()))
        .route("/w/{*rest}", get(serve.clone()))
        .route("/b/{token}", get(serve))
        // `app.js.gz` beside `app.js`, as the image has them, goes out as it is;
        // without one the file is packed on its way, for each who asks.
        .fallback_service(ServeDir::new(dir).precompressed_gzip())
        .layer(middleware::from_fn(cached))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_says_a_server_gave_it() {
        let page = marked("<!doctype html>\n<html>\n  <head>\n    <title>G</title>\n  </head>");
        assert!(page.contains("<head>\n    <meta name=\"gexogon-server\" content=\"1\">\n"));
    }

    #[test]
    fn the_policy_names_the_socket_of_its_host_and_nothing_a_header_adds() {
        let with = |host: &'static str| {
            let mut h = HeaderMap::new();
            h.insert(header::HOST, HeaderValue::from_static(host));
            policy(&h)
        };
        assert!(
            with("10.0.0.5:8080")
                .ends_with("connect-src 'self' ws://10.0.0.5:8080 wss://10.0.0.5:8080")
        );
        assert!(with("[::1]:8080").contains("ws://[::1]:8080"));
        assert!(with("x; script-src *").ends_with("connect-src 'self'"));
    }
}
