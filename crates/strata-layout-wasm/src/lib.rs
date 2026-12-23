//! WASM bindings of `strata-layout` for the UI (15 §2.6): `L` on a network
//! (06 §9.2) runs in a worker. Arrays cross the boundary as typed arrays.

use strata_layout::{Kind, Net, Spacing};
use wasm_bindgen::prelude::*;

/// `L` on a network (06 §9.2): `kind` 0 layered, 1 radial, 2 force; positions
/// `[x, y]` per node; wires as parallel arrays, `text` 1 for a wire only from
/// text (☑ Q-13-3). Returns `[x, y]` per node; the caller checks the arrays.
#[wasm_bindgen(js_name = layoutNet)]
#[allow(clippy::too_many_arguments)]
pub fn layout_net(
    kind: u8,
    pos: Vec<f32>,
    radius: Vec<f32>,
    pinned: Vec<u8>,
    from: Vec<u32>,
    to: Vec<u32>,
    text: Vec<u8>,
    gap: f32,
    layer: f32,
) -> Vec<f32> {
    let net = Net {
        pos,
        radius,
        pinned: pinned.iter().map(|&p| p != 0).collect(),
        edges: from.iter().zip(&to).map(|(&a, &b)| [a, b]).collect(),
        text: text.iter().map(|&t| t != 0).collect(),
    };
    let kind = match kind {
        0 => Kind::Layered,
        1 => Kind::Radial,
        _ => Kind::Force,
    };
    strata_layout::layout(&net, kind, Spacing { gap, layer })
}
