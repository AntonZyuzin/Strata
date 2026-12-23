//! Layouts of Strata, pure and without IO: the same code runs natively in the
//! core and as WASM in a worker of the UI (15 §2.6, ☑ Q-06-9).
//!
//! - [`net`]: `L` on a network (06 §9.2, spike 10): layered, radial and force
//!   layouts in 2D, with pinned nodes and no overlapping bubbles.
//! - `force3d`: the forces under the free layout: Barnes–Hut repulsion,
//!   springs, centring, damping. Written for the star map (spike 2, ADR-0005),
//!   which «Стан» has replaced (ADR-0020).

mod force2d;
mod force3d;
mod layered;
pub mod net;
mod radial;

pub use net::{Kind, Net, Spacing, layout};
