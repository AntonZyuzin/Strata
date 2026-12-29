//! `/api/v1/admin` (11 §9): the server's settings, its accounts, its
//! workspaces, the audit. An administrator sees who owns what and how much
//! it takes, not what is inside (11 §5).

use crate::App;
use crate::auth;
use crate::db::{Account, Creators, Registration};
use crate::http::{
    Admin, Answer, Json, NewOwner, PageQuery, Shared, blocking, fail, invited, named, new_account,
    pass_space, person,
};
use axum::Router;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

/// Rows of the audit on a page.
const AUDIT_PAGE: i64 = 100;

pub fn router() -> Router<Arc<App>> {
    Router::new()
        .route("/settings", get(settings).put(save_settings))
        .route("/accounts", get(accounts).post(add_account))
        .route("/accounts/{id}", patch(change_account))
        .route("/accounts/{id}/reset", post(reset_password))
        .route("/accounts/{id}/hand-over", post(hand_over))
        .route("/spaces", get(spaces))
        .route("/spaces/{id}/owner", post(pass))
        .route("/spaces/{id}/restore", post(restore))
        .route("/spaces/{id}", axum::routing::delete(delete_space))
        .route("/audit", get(audit))
}

// --- settings

fn settings_json(app: &App) -> Answer<Json<Value>> {
    let s = app.db.settings()?;
    Ok(Json(json!({
        "name": s.name,
        "registration": s.registration,
        "creators": s.creators,
        "guests": s.guests,
        "serverPassword": s.password.is_some(),
    })))
}

async fn settings(State(app): Shared, _: Admin) -> Answer<Json<Value>> {
    settings_json(&app)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NewSettings {
    name: Option<String>,
    registration: Option<Registration>,
    creators: Option<Creators>,
    guests: Option<bool>,
    /// A new server password; an empty one takes it off (11 §6.0). Absent —
    /// it stays as it is.
    server_password: Option<String>,
}

/// A server password, hashed. One for a whole team, told in a chat: any
/// length a person's password may have, short ones too.
pub async fn gate_password(app: &App, given: &str) -> Answer<String> {
    if given.len() > auth::PASSWORD_MAX || given.chars().count() < 4 {
        return Err(fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "weak-server-password",
            "a server password of 4 characters or more",
        ));
    }
    Ok(app.passwords.hash(given).await)
}

/// What is given changes, the rest stays. A new server password is asked of
/// everyone once more; the signed in stay signed in.
async fn save_settings(
    State(app): Shared,
    Admin(me): Admin,
    Json(r): Json<NewSettings>,
) -> Answer<Json<Value>> {
    let name = r.name.as_deref().map(named).transpose()?;
    // Hashed first: what follows is one step.
    let password = match r.server_password.as_deref() {
        Some("") => Some(None),
        Some(p) => Some(Some(gate_password(&app, p).await?)),
        None => None,
    };
    let mut changed: Vec<&str> = Vec::new();
    let mut guests = false;
    app.db.change_settings(|s| {
        if let Some(name) = name {
            s.name = name;
            changed.push("name");
        }
        if let Some(v) = r.registration {
            s.registration = v;
            changed.push("registration");
        }
        if let Some(v) = r.creators {
            s.creators = v;
            changed.push("creators");
        }
        if let Some(v) = r.guests {
            guests = v != s.guests;
            s.guests = v;
            changed.push("guests");
        }
        match password {
            Some(None) => {
                s.password = None;
                changed.push("server password off");
            }
            Some(hash) => {
                s.password = hash;
                s.gate += 1;
                changed.push("server password");
            }
            None => {}
        }
    })?;
    app.db
        .log(Some(&me.id), "settings", None, Some(&changed.join(", ")));
    blocking(&app, move |app| {
        if guests {
            app.hub.sights_changed();
        }
        settings_json(app)
    })
    .await
}

// --- accounts

fn account_json(app: &App, a: &Account) -> Answer<Value> {
    Ok(json!({
        "id": a.id, "login": a.login, "name": a.name, "admin": a.admin,
        "disabled": a.disabled, "mustChange": a.must_change,
        "createdAt": a.created_at, "seenAt": a.seen_at,
        "owns": app.db.owns(&a.id)?,
    }))
}

async fn accounts(State(app): Shared, _: Admin) -> Answer<Json<Value>> {
    let list = app
        .db
        .accounts()?
        .iter()
        .map(|a| account_json(&app, a))
        .collect::<Answer<Vec<_>>>()?;
    Ok(Json(json!({ "accounts": list })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AddAccount {
    login: String,
    name: String,
    #[serde(default)]
    admin: bool,
}

/// An account an administrator makes: its temporary password is shown once,
/// and the first sign-in changes it.
async fn add_account(
    State(app): Shared,
    Admin(me): Admin,
    Json(r): Json<AddAccount>,
) -> Answer<Json<Value>> {
    let password = auth::temporary_password();
    let account = Account {
        admin: r.admin,
        must_change: true,
        // Whom an administrator lets in is not asked for the server password.
        gate: app.db.settings()?.gate,
        ..new_account(&app, &r.login, &r.name, &password).await?
    };
    if !app.db.add_account(&account)? {
        return Err(fail(
            StatusCode::CONFLICT,
            "login-taken",
            "the login is taken",
        ));
    }
    app.db.log(
        Some(&me.id),
        "account-made",
        Some(&account.id),
        Some(&account.login),
    );
    Ok(Json(json!({
        "account": account_json(&app, &account)?,
        "password": password,
    })))
}

fn account_of(app: &App, id: &str) -> Answer<Account> {
    app.db
        .account(id)?
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "no-account", "no such account"))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeAccount {
    name: Option<String>,
    admin: Option<bool>,
    disabled: Option<bool>,
}

async fn change_account(
    State(app): Shared,
    Admin(me): Admin,
    Path(id): Path<String>,
    Json(r): Json<ChangeAccount>,
) -> Answer<Json<Value>> {
    account_of(&app, &id)?;
    let name = r.name.as_deref().map(named).transpose()?;
    let changed = app.db.change_account(&id, |a| {
        a.name = name.unwrap_or_else(|| a.name.clone());
        a.admin = r.admin.unwrap_or(a.admin);
        a.disabled = r.disabled.unwrap_or(a.disabled);
    })?;
    let Some((was, now)) = changed else {
        return Err(fail(
            StatusCode::CONFLICT,
            "last-admin",
            "the server's last administrator stays one",
        ));
    };
    for (event, changed) in [
        (
            if now.admin {
                "admin-given"
            } else {
                "admin-taken"
            },
            now.admin != was.admin,
        ),
        (
            if now.disabled {
                "account-off"
            } else {
                "account-on"
            },
            now.disabled != was.disabled,
        ),
    ] {
        if changed {
            app.db.log(Some(&me.id), event, Some(&id), Some(&was.login));
        }
    }
    blocking(&app, move |app| {
        if now.disabled && !was.disabled {
            app.db.end_sessions(&now.id)?;
            app.hub.sights_changed();
            app.hub.sign_out(&now.id, None);
        } else if was.disabled && !now.disabled {
            app.hub.sights_changed();
        }
        if now.name != was.name {
            for (space, _, _) in app.db.spaces_of(&now.id)? {
                app.hub.follow_member(&space.id, &now)?;
            }
        }
        Ok(Json(account_json(app, &now)?))
    })
    .await
}

/// «Сбросить пароль»: a temporary one, shown to the administrator once to
/// pass on; whoever was signed in is out, the next sign-in chooses one's own.
async fn reset_password(
    State(app): Shared,
    Admin(me): Admin,
    Path(id): Path<String>,
) -> Answer<Json<Value>> {
    let account = account_of(&app, &id)?;
    if account.id == me.id {
        return Err(fail(
            StatusCode::CONFLICT,
            "own-password",
            "change your own password in your profile",
        ));
    }
    let password = auth::temporary_password();
    let hash = app.passwords.hash(&password).await;
    app.db.reset_password(&account.id, &hash, false)?;
    app.hub.sign_out(&account.id, None);
    app.db.log(
        Some(&me.id),
        "password-reset",
        Some(&account.id),
        Some(&account.login),
    );
    Ok(Json(json!({ "password": password })))
}

/// Everything the account owns — workspaces, boards — passes to another: the
/// person left, the work stays (11 §5).
async fn hand_over(
    State(app): Shared,
    Admin(me): Admin,
    Path(id): Path<String>,
    Json(r): Json<NewOwner>,
) -> Answer<Json<Value>> {
    let from = account_of(&app, &id)?;
    let to = invited(&app, &r.account)?;
    if to.id == from.id {
        return Err(fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "same-account",
            "they are one account",
        ));
    }
    blocking(&app, move |app| {
        let mut spaces = 0;
        for (space, _, _) in app.db.spaces_of(&from.id)? {
            if space.owner == from.id {
                pass_space(app, &me.id, &space.id, &to.id, true)?;
                spaces += 1;
            }
        }
        let mut boards = 0;
        for space in app.db.spaces_with_nodes_of(&from.id)? {
            boards += app.hub.change_access(&me.id, &space, None, |db| {
                let mut n = 0;
                for a in db.accesses(&space)? {
                    if a.owner == from.id {
                        db.pass_node(&space, &a.node, &to.id)?;
                        n += usize::from(a.alive());
                    }
                }
                Ok(n)
            })?;
        }
        app.db.log(
            Some(&me.id),
            "handed-over",
            Some(&from.id),
            Some(&format!("{} → {}", from.login, to.login)),
        );
        Ok(Json(json!({ "spaces": spaces, "boards": boards })))
    })
    .await
}

// --- workspaces

async fn spaces(State(app): Shared, _: Admin) -> Answer<Json<Value>> {
    blocking(&app, |app| {
        let mut list = Vec::new();
        for s in app.db.spaces()? {
            let boards = app.db.accesses(&s.id)?.iter().filter(|a| a.alive()).count();
            list.push(json!({
                "id": s.id, "name": s.name, "everyone": s.everyone,
                "owner": app.db.account(&s.owner)?.map(person),
                "members": app.db.members(&s.id)?.len() + 1,
                "boards": boards, "size": app.hub.size(&s.id),
                "createdAt": s.created_at, "editedAt": s.edited_at, "deletedAt": s.deleted_at,
            }));
        }
        Ok(Json(json!({ "spaces": list })))
    })
    .await
}

async fn pass(
    State(app): Shared,
    Admin(me): Admin,
    Path(id): Path<String>,
    Json(r): Json<NewOwner>,
) -> Answer<Json<Value>> {
    blocking(&app, move |app| {
        pass_space(app, &me.id, &id, &r.account, true)?;
        Ok(Json(json!({})))
    })
    .await
}

async fn delete_space(
    State(app): Shared,
    Admin(me): Admin,
    Path(id): Path<String>,
) -> Answer<Json<Value>> {
    blocking(&app, move |app| {
        let name = app.db.space(&id)?.map(|s| s.name);
        app.hub.delete(None, &id)?;
        app.db
            .log(Some(&me.id), "space-deleted", Some(&id), name.as_deref());
        Ok(Json(json!({})))
    })
    .await
}

/// A deleted workspace back, while its folder is kept: thirty days.
async fn restore(
    State(app): Shared,
    Admin(me): Admin,
    Path(id): Path<String>,
) -> Answer<Json<Value>> {
    blocking(&app, move |app| {
        app.hub.restore(&id)?;
        app.db.log(Some(&me.id), "space-restored", Some(&id), None);
        Ok(Json(json!({})))
    })
    .await
}

// --- the audit (11 §8.3)

async fn audit(State(app): Shared, _: Admin, page: PageQuery) -> Answer<Json<Value>> {
    let rows = app.db.audit(page.before, AUDIT_PAGE)?;
    let names: Vec<_> = app.db.accounts()?.into_iter().map(person).collect();
    Ok(Json(json!({ "rows": rows, "people": names })))
}
