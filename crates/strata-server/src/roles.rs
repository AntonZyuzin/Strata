//! Who may ask what (11 §5): each call of the core is one of three actions,
//! and the person's roles — in the workspace, on its boards — against it.
//! The table of calls has no «else»: a new call does not compile until
//! someone decides who may make it. Which nodes a call may then touch is
//! the core's to check, key by key (`strata_core::Sight`).

use strata_core::api::Request;
use strata_core::{Role, Sight};

/// What a call does to a workspace.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Action {
    /// See it: networks, texts, files, the journal, its people.
    Read,
    /// The graph, the texts, the files; one's own undo and reverts.
    Edit,
    /// Another's changeset, the trash emptied, who is in it, its name, its end.
    Manage,
}

/// The action of a core call; none — the server does not take it: an import
/// writes in the background on a device (13 §3.3), a workspace comes to the
/// server whole (11 §7.3), a board comes and goes as a file, by requests of
/// its own (05 §17).
pub fn action_of(request: &Request) -> Option<Action> {
    use Action::{Edit, Manage, Read};
    Some(match request {
        Request::Workspace
        | Request::View { .. }
        | Request::Placeable { .. }
        | Request::History
        | Request::Journal { .. }
        | Request::ChangesetNodes { .. }
        | Request::Trash
        | Request::TrashPreview { .. }
        | Request::OpenDoc { .. }
        | Request::PullDoc { .. }
        | Request::Edited { .. }
        | Request::Node { .. }
        | Request::Tree
        | Request::Wires
        | Request::External { .. }
        | Request::People
        | Request::OwnIcons
        | Request::Asset { .. }
        | Request::BoardFacts { .. }
        | Request::ImportProgress
        | Request::Interrupted
        | Request::Resolve { .. }
        | Request::LinkTargets { .. } => Read,
        Request::Apply { .. }
        | Request::CopyNode { .. }
        | Request::CopyNodes { .. }
        | Request::Undo
        | Request::Redo
        | Request::Cancel
        // Another's changeset takes the owner: the hub looks at its author.
        | Request::RevertChangeset { .. }
        | Request::PushDoc { .. }
        | Request::PutAsset { .. }
        | Request::PinLink { .. } => Edit,
        Request::PurgeTrash { dry } => {
            if *dry {
                Read
            } else {
                Manage
            }
        }
        Request::BoardArchive { .. }
        | Request::TakeBoard { .. }
        | Request::ImportVault { .. }
        | Request::ImportSynth { .. }
        | Request::ImportStep
        | Request::ImportCancel
        | Request::SettleInterrupted { .. } => return None,
    })
}

/// A call that may write: its answer is kept for a repeat (ADR-0018 п. 6).
pub fn writes(request: &Request) -> bool {
    !matches!(action_of(request), Some(Action::Read) | None)
}

/// The calls the board's own window makes: all that is open to someone who
/// was let in to a board and not to the workspace around it.
fn on_a_board(request: &Request) -> bool {
    matches!(
        request,
        Request::OpenDoc { .. }
            | Request::PullDoc { .. }
            | Request::PushDoc { .. }
            | Request::Node { .. }
            | Request::BoardFacts { .. }
            | Request::Apply { .. }
            | Request::Undo
            | Request::Redo
            | Request::Cancel
            | Request::History
    )
}

/// Why a person may not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// It is not there for them.
    Closed,
    /// They see it, and the role is not enough.
    Forbidden,
}

/// The person of `sight` may do `action` in the workspace itself.
pub fn may(sight: &Sight, action: Action) -> Result<(), Refusal> {
    let least = match action {
        Action::Read => Role::Viewer,
        Action::Edit => Role::Editor,
        Action::Manage => Role::Owner,
    };
    match sight.space {
        Some(role) if role >= least => Ok(()),
        Some(_) => Err(Refusal::Forbidden),
        None => Err(Refusal::Closed),
    }
}

/// The person of `sight` may ask `request`; what it touches the core checks.
pub fn may_ask(sight: &Sight, action: Action, request: &Request) -> Result<(), Refusal> {
    let refused = match may(sight, action) {
        Ok(()) => return Ok(()),
        Err(r) => r,
    };
    // By the role on a board: one who only looks at the workspace, or is not
    // in it at all.
    let best = sight.owned.values().copied().max().flatten();
    match best {
        None => Err(refused),
        Some(_) if !on_a_board(request) => Err(refused),
        Some(role) if action == Action::Edit && role < Role::Editor => Err(Refusal::Forbidden),
        Some(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use strata_core::Label;
    use strata_model::NodeId;

    fn sight(space: Option<Role>, board: Option<Role>) -> Sight {
        Sight {
            space,
            owned: [(NodeId::new(), board)].into(),
        }
    }

    #[test]
    fn a_role_in_the_workspace_may_what_the_weaker_may_and_its_own() {
        use Action::{Edit, Manage, Read};
        let all = [Read, Edit, Manage];
        let of = |r| all.map(|a| may(&sight(Some(r), None), a).is_ok());
        assert_eq!(of(Role::Viewer), [true, false, false]);
        assert_eq!(of(Role::Editor), [true, true, false]);
        assert_eq!(of(Role::Owner), [true, true, true]);
        let out = sight(None, None);
        assert_eq!(all.map(|a| may(&out, a)), [Err(Refusal::Closed); 3]);
    }

    #[test]
    fn a_role_on_a_board_opens_the_calls_of_its_window_only() {
        let doc = || "content/x".to_owned();
        let push = Request::PushDoc {
            doc: doc(),
            update: String::new(),
        };
        let apply = Request::Apply {
            ops: vec![],
            label: Label::new("t"),
            amend: false,
        };
        let ask = |space, board, r: &Request| {
            may_ask(&sight(space, board), action_of(r).expect("taken"), r)
        };
        for space in [None, Some(Role::Viewer)] {
            let open = Request::OpenDoc { doc: doc() };
            assert_eq!(ask(space, Some(Role::Viewer), &open), Ok(()));
            // A copy of it is anyone's it is shown to (05 §17 rule 6).
            let facts = Request::BoardFacts { id: "x".to_owned() };
            assert_eq!(ask(space, Some(Role::Viewer), &facts), Ok(()));
            for role in [Role::Viewer, Role::Commenter] {
                assert_eq!(ask(space, Some(role), &push), Err(Refusal::Forbidden));
            }
            assert_eq!(ask(space, Some(Role::Editor), &push), Ok(()));
            assert_eq!(ask(space, Some(Role::Owner), &apply), Ok(()));
        }
        // Not the workspace around it, whatever the role on the board.
        for r in [Request::Tree, Request::Workspace, Request::People] {
            assert_eq!(ask(None, Some(Role::Owner), &r), Err(Refusal::Closed));
        }
        let purge = Request::PurgeTrash { dry: false };
        assert_eq!(
            ask(Some(Role::Editor), Some(Role::Owner), &purge),
            Err(Refusal::Forbidden)
        );
        assert_eq!(ask(None, None, &push), Err(Refusal::Closed));
    }
}
