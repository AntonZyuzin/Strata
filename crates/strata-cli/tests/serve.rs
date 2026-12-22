//! `strata serve` as Docker runs it (11 §3): up, healthy, told to stop.
#![cfg(unix)]

use std::io::{BufRead as _, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use strata_model::NodeId;

fn strata(args: &[&str]) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_strata"));
    c.args(args).env("LC_ALL", "ru_RU.UTF-8");
    c
}

fn said(o: &Output) -> String {
    let (out, err) = (&o.stdout, &o.stderr);
    String::from_utf8_lossy(out).into_owned() + &String::from_utf8_lossy(err)
}

/// Stopped even when the test fails.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn the_server_comes_up_answers_and_stops_when_told() {
    let data: PathBuf = std::env::temp_dir().join(format!("strata-serve-{}", NodeId::new()));
    let folder = data.to_str().expect("a path");
    // Beside no server the reset makes none.
    let reset = ["admin", "reset-password", "ann", "--data", folder];
    let none = strata(&reset).output().expect("runs");
    assert!(!none.status.success() && said(&none).contains("нет данных сервера"));
    assert!(!data.exists());

    let mut server = Running(
        strata(&["serve", "--listen", "127.0.0.1:0", "--data", folder])
            .stdout(Stdio::piped())
            .spawn()
            .expect("starts"),
    );
    let mut lines = BufReader::new(server.0.stdout.take().expect("its words")).lines();
    let up = lines.next().expect("a line").expect("text");
    let at = up.split("http://").nth(1).expect("an address").trim();
    let warned = lines.next().expect("a line").expect("text");
    assert!(warned.contains("не зашифровано"), "{warned}");
    let health = ["health", "--listen", at];
    assert!(strata(&health).status().expect("runs").success());

    let reset = strata(&reset).output().expect("runs");
    assert!(!reset.status.success() && said(&reset).contains("Нет учётной записи ann"));

    // SIGTERM is what `docker stop` sends.
    let pid = server.0.id().to_string();
    assert!(
        Command::new("kill")
            .arg(&pid)
            .status()
            .expect("sent")
            .success()
    );
    assert!(server.0.wait().expect("ends").success());
    assert!(!strata(&health).status().expect("runs").success());
    let _ = std::fs::remove_dir_all(&data);
}
