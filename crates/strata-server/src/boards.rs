//! `/api/v1` on the boards (05 §16, 11 §5): the ones a person may open, in
//! every workspace; whom a board is open to, its owner's to change; its link;
//! a board brought from a device and a copy of one for a device (05 §17).

use crate::access::{Access, Via};
use crate::http::{
    Answer, GivenRole, Json, Me, NewOwner, Shared, blocking, fail, file, invited, may_create,
    named, one_owner, person,
};
use crate::space::{Hub, SpaceError};
use crate::{App, auth};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::Response;
use axum::routing::{get, post, put};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use std::sync::Arc;
use strata_core::Role;

pub fn router() -> Router<Arc<App>> {
    let of = "/spaces/{id}/boards/{node}";
    Router::new()
        .route("/boards", get(boards))
        .route(of, put(bring))
        .route(&format!("{of}/archive"), get(archive))
        .route(&format!("{of}/access"), get(access))
        .route(
            &format!("{of}/people/{{account}}"),
            put(let_in).delete(let_out),
        )
        .route(&format!("{of}/everyone"), put(open_to_all))
        .route(&format!("{of}/link"), put(set_link).post(new_link))
        .route(&format!("{of}/owner"), post(pass))
        .route("/links/{token}", get(link).post(come_by_link))
}

/// What the lists show of a board, for one whose role on it is `role`;
/// `space` — the name of the workspace, for one who is in it.
fn board_json(app: &App, a: &Access, space: Option<&str>, role: Role, via: Via) -> Answer<Value> {
    let owner = app.db.account(&a.owner)?.map(person);
    let mut v = json!({
        "space": a.space, "spaceName": space, "id": a.node, "name": a.name,
        "owner": owner, "role": role, "via": via, "editedAt": a.edited_at,
    });
    // Whether it is open to anyone is its owner's to see at a glance.
    if role == Role::Owner {
        v["shared"] = json!({
            "people": app.db.let_in(&a.space, &a.node)?.len(),
            "everyone": a.everyone,
            "link": a.link,
        });
    }
    Ok(v)
}

async fn boards(State(app): Shared, me: Me) -> Answer<Json<Value>> {
    let mine: HashSet<String> = app
        .db
        .spaces_of(&me.account.id)?
        .into_iter()
        .map(|(s, _, _)| s.id)
        .collect();
    let list = app
        .db
        .boards_of(&me.account.id)?
        .iter()
        .map(|(a, space, role, via)| {
            let space = mine.contains(&a.space).then_some(space.as_str());
            board_json(&app, a, space, *role, *via)
        })
        .collect::<Answer<Vec<_>>>()?;
    Ok(Json(json!({ "boards": list })))
}

#[derive(Deserialize)]
struct Bring {
    /// The workspace is a new one, of this name.
    name: Option<String>,
}

/// A board brought from a device (05 §17, 11 §7.3): a `.strata.zip` that
/// holds it alone. Its id is the device's to choose, so the same request
/// after a lost answer brings no second one.
async fn bring(
    State(app): Shared,
    me: Me,
    Path((id, node)): Path<(String, String)>,
    Query(new): Query<Bring>,
    zip: Bytes,
) -> Answer<Json<Value>> {
    let name = new.name.map(|n| named(&n)).transpose()?;
    blocking(&app, move |app| {
        if name.is_some() && !app.db.knows_space(&id)? {
            may_create(app, &me)?;
        }
        let taken = app
            .hub
            .take_board(&me.account, &id, &node, &zip, name.as_deref())?;
        if !taken.again {
            let what = format!("{id}/{}", taken.id);
            app.db
                .log(Some(&me.account.id), "board-brought", Some(&what), None);
        }
        Ok(Json(json!({ "again": taken.again })))
    })
    .await
}

/// A copy of the board for a device, or for a file (05 §17, 11 §7.4): for
/// any account it is shown to; its comments and access stay here.
async fn archive(
    State(app): Shared,
    me: Me,
    Path((id, node)): Path<(String, String)>,
) -> Answer<Response> {
    blocking(&app, move |app| {
        let by = &me.account.id;
        let zip = app.hub.board_archive(by, &id, &node)?;
        let what = format!("{id}/{node}");
        app.db.log(Some(by), "board-copied", Some(&what), None);
        Ok(file(zip, "application/zip", false))
    })
    .await
}

/// Whom the board is open to: for anyone with a role on it (11 §5). The
/// link itself is its owner's to give.
async fn access(
    State(app): Shared,
    me: Me,
    Path((id, node)): Path<(String, String)>,
) -> Answer<Json<Value>> {
    let (role, via) = app
        .db
        .role_on(&me.account.id, &id, &node)?
        .ok_or(SpaceError::Closed)?;
    let a = app
        .db
        .access(&id, &node)?
        .filter(Access::alive)
        .ok_or(SpaceError::Closed)?;
    let mut people = Vec::new();
    for (account, role) in app.db.let_in(&id, &node)? {
        if let Some(who) = app.db.account(&account)? {
            people.push(json!({ "person": person(who), "role": role }));
        }
    }
    let token = a.token.filter(|_| role == Role::Owner && a.link.is_some());
    Ok(Json(json!({
        "name": a.name,
        "role": role,
        "via": via,
        "owner": app.db.account(&a.owner)?.map(person),
        "people": people,
        "everyone": a.everyone,
        "link": { "role": a.link, "token": token },
        "guests": app.db.settings()?.guests,
    })))
}

/// A role one may give on a board: it has one owner, and passes apart.
fn giveable(role: Role) -> Answer<Role> {
    if role == Role::Owner {
        return Err(one_owner());
    }
    Ok(role)
}

/// `f` with the board, done by its owner; written in the audit as `event` —
/// with whom and what, never with the board's name (11 §8.3).
async fn by_owner<T: Send + 'static>(
    app: &Arc<App>,
    me: Me,
    (id, node): (String, String),
    event: &'static str,
    detail: String,
    f: impl FnOnce(&crate::db::Db, &Access) -> crate::space::Result<T> + Send + 'static,
) -> Answer<T> {
    blocking(app, move |app| {
        let by = &me.account.id;
        let out = app.hub.change_access(by, &id, Some(&node), |db| {
            let a = Hub::owned_by(db, by, &id, &node)?;
            f(db, &a)
        })?;
        app.db.log(
            Some(by),
            event,
            Some(&format!("{id}/{node}")),
            Some(&detail),
        );
        Ok(out)
    })
    .await
}

async fn let_in(
    State(app): Shared,
    me: Me,
    Path((id, node, account)): Path<(String, String, String)>,
    Json(r): Json<GivenRole>,
) -> Answer<Json<Value>> {
    let role = giveable(r.role.unwrap_or(Role::Viewer))?;
    let who = invited(&app, &account)?;
    if who.id == me.account.id {
        return Err(one_owner());
    }
    let detail = format!("{}: {}", who.login, role.as_str());
    by_owner(
        &app,
        me,
        (id, node),
        "board-shared",
        detail,
        move |db, a| Ok(db.set_let_in(&a.space, &a.node, &who.id, Some(role))?),
    )
    .await?;
    Ok(Json(json!({})))
}

/// Let in no more — by the owner, or by themselves: the board leaves their list.
async fn let_out(
    State(app): Shared,
    me: Me,
    Path((id, node, account)): Path<(String, String, String)>,
) -> Answer<Json<Value>> {
    if account != me.account.id {
        let login = app.db.account(&account)?.map(|a| a.login);
        by_owner(
            &app,
            me,
            (id, node),
            "board-unshared",
            login.unwrap_or_default(),
            move |db, a| Ok(db.set_let_in(&a.space, &a.node, &account, None)?),
        )
        .await?;
        return Ok(Json(json!({})));
    }
    blocking(&app, move |app| {
        app.hub
            .change_access(&me.account.id, &id, Some(&node), |db| {
                match db.role_on(&me.account.id, &id, &node)? {
                    None => Err(SpaceError::Closed),
                    // The owner passes it on or deletes it.
                    Some((Role::Owner, _)) => Err(SpaceError::Forbidden),
                    Some(_) => Ok(db.set_let_in(&id, &node, &me.account.id, None)?),
                }
            })?;
        Ok(Json(json!({})))
    })
    .await
}

async fn open_to_all(
    State(app): Shared,
    me: Me,
    Path(at): Path<(String, String)>,
    Json(r): Json<GivenRole>,
) -> Answer<Json<Value>> {
    let role = r.role.map(giveable).transpose()?;
    let detail = role.map_or("closed", Role::as_str).to_owned();
    by_owner(&app, me, at, "board-everyone", detail, move |db, a| {
        Ok(db.set_open_to_all(&a.space, &a.node, role)?)
    })
    .await?;
    Ok(Json(json!({})))
}

/// The link's token now, for its owner to copy.
fn link_of(db: &crate::db::Db, a: &Access) -> crate::space::Result<Json<Value>> {
    let now = db.access(&a.space, &a.node)?.ok_or(SpaceError::Closed)?;
    let token = now.token.filter(|_| now.link.is_some());
    Ok(Json(json!({ "role": now.link, "token": token })))
}

async fn set_link(
    State(app): Shared,
    me: Me,
    Path(at): Path<(String, String)>,
    Json(r): Json<GivenRole>,
) -> Answer<Json<Value>> {
    let role = r.role.map(giveable).transpose()?;
    let detail = role.map_or("off", Role::as_str).to_owned();
    by_owner(&app, me, at, "board-link", detail, move |db, a| {
        db.set_link(&a.space, &a.node, role, &auth::link_token(), false)?;
        link_of(db, a)
    })
    .await
}

/// «Заменить ссылку»: whoever has the old one is let in by it no more.
async fn new_link(
    State(app): Shared,
    me: Me,
    Path(at): Path<(String, String)>,
) -> Answer<Json<Value>> {
    by_owner(
        &app,
        me,
        at,
        "board-link-new",
        String::new(),
        move |db, a| {
            db.set_link(&a.space, &a.node, a.link, &auth::link_token(), true)?;
            link_of(db, a)
        },
    )
    .await
}

async fn pass(
    State(app): Shared,
    me: Me,
    Path(at): Path<(String, String)>,
    Json(r): Json<NewOwner>,
) -> Answer<Json<Value>> {
    let who = invited(&app, &r.account)?;
    let detail = who.login.clone();
    by_owner(&app, me, at, "board-owner", detail, move |db, a| {
        Ok(db.pass_node(&a.space, &a.node, &who.id)?)
    })
    .await?;
    Ok(Json(json!({})))
}

// --- by the link

/// What is behind a link, before one goes in: for whoever has it. With no
/// account one looks as a guest, where the server lets them, or signs in.
async fn link(
    State(app): Shared,
    me: Answer<Me>,
    Path(token): Path<String>,
) -> Answer<Json<Value>> {
    let a = app.db.access_by_link(&token)?.ok_or_else(dead)?;
    let me = me.ok();
    let guests = app.db.settings()?.guests;
    if me.is_none() && !guests {
        return Err(fail(
            StatusCode::UNAUTHORIZED,
            "signed-out",
            "sign in to open the board",
        ));
    }
    Ok(Json(json!({
        "space": a.space,
        "id": a.node,
        "name": a.name,
        "owner": app.db.account(&a.owner)?.map(|o| o.name),
        "role": a.link,
        "guest": me.is_none(),
    })))
}

/// An account opens the link: from now on the link's role is theirs, as
/// long as it gives one, and the board is in their list.
async fn come_by_link(
    State(app): Shared,
    me: Me,
    Path(token): Path<String>,
) -> Answer<Json<Value>> {
    let a = app.db.access_by_link(&token)?.ok_or_else(dead)?;
    blocking(&app, move |app| {
        let role = app
            .hub
            .change_access(&me.account.id, &a.space, Some(&a.node), |db| {
                // Asked again with the workspace in hand: it may be off by now.
                if db.access_by_link(&token)?.is_none() {
                    return Err(SpaceError::Closed);
                }
                db.visit(&a.space, &a.node, &me.account.id, &token)?;
                Ok(db.role_on(&me.account.id, &a.space, &a.node)?)
            })?;
        let (role, via) = role.ok_or(SpaceError::Closed)?;
        Ok(Json(
            json!({ "space": a.space, "id": a.node, "role": role, "via": via }),
        ))
    })
    .await
}

/// Off, replaced or never there: the three are told alike.
fn dead() -> crate::http::Fail {
    fail(
        StatusCode::NOT_FOUND,
        "no-link",
        "the link is off or was replaced",
    )
}
