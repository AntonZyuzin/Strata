//! `strata serve` and what goes with it (11 §3.4, §9).

use crate::words::{self, Lang};
use std::io::{Read as _, Write as _};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;
use strata_server::{App, Config};
use tokio::net::TcpListener;
use tokio::runtime::Runtime;

fn failed(e: &dyn std::fmt::Display) -> ExitCode {
    eprintln!("error: {e}");
    ExitCode::FAILURE
}

/// Ctrl+C, or — what Docker and systemd send — SIGTERM.
async fn stopped() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

pub fn serve(lang: Lang, s: crate::Serve) -> ExitCode {
    let config = Config {
        web: s.web,
        behind_proxy: s.behind_proxy,
        ..Config::new(s.data)
    };
    let run = async move {
        let app = App::open(config)?;
        let listener = TcpListener::bind(s.listen).await?;
        println!("{}", words::serving(lang, listener.local_addr()?));
        if !s.behind_proxy {
            println!("{}", words::in_the_open(lang));
        }
        strata_server::serve(app, listener, stopped()).await
    };
    match Runtime::new().and_then(|r| r.block_on(run)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => failed(&e),
    }
}

pub fn reset_password(lang: Lang, data: &Path, login: &str) -> ExitCode {
    // A folder with no server in it is not to become one.
    if !data.join("server.sqlite").is_file() {
        eprintln!("{}", words::no_server(lang, &data.display().to_string()));
        return ExitCode::FAILURE;
    }
    let run = async {
        let app = App::open(Config::new(data))?;
        app.reset_password(login)
            .await
            .map_err(std::io::Error::other)
    };
    match Runtime::new().and_then(|r| r.block_on(run)) {
        Ok(Some(password)) => {
            println!("{}", words::temporary(lang, login, &password));
            ExitCode::SUCCESS
        }
        Ok(None) => {
            eprintln!("{}", words::no_login(lang, login));
            ExitCode::FAILURE
        }
        Err(e) => failed(&e),
    }
}

/// `GET /healthz` of the server here: an image with no curl asks so.
pub fn health(listen: SocketAddr) -> ExitCode {
    let here = match listen.ip() {
        IpAddr::V4(ip) if ip.is_unspecified() => IpAddr::from([127, 0, 0, 1]),
        IpAddr::V6(ip) if ip.is_unspecified() => IpAddr::V6(std::net::Ipv6Addr::LOCALHOST),
        ip => ip,
    };
    let wait = Duration::from_secs(3);
    let ask = || -> std::io::Result<String> {
        let mut to = TcpStream::connect_timeout(&SocketAddr::new(here, listen.port()), wait)?;
        to.set_read_timeout(Some(wait))?;
        to.write_all(b"GET /healthz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut said = String::new();
        to.take(4096).read_to_string(&mut said)?;
        Ok(said)
    };
    match ask() {
        Ok(said) if said.starts_with("HTTP/1.1 200") => ExitCode::SUCCESS,
        Ok(said) => failed(&said.lines().next().unwrap_or("no answer")),
        Err(e) => failed(&e),
    }
}
