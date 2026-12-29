use crate::mcp::tool;
use serde_json::{Value, json};

pub fn blender(computer: bool) -> Value {
    let vector = json!({"type":"array","items":{"type":"number"},"minItems":3,"maxItems":3});
    let transform = json!({
        "position":vector,"rotation":vector,"size":vector
    });
    let mut keyframe = transform.clone();
    keyframe["frame"] = json!({"type":"integer","minimum":1,"maximum":600});
    let mut object = json!({
        "shape":{"type":"string","enum":["box","sphere","ico","cone","cylinder","torus","mesh"]},
        "name":{"type":"string","maxLength":48},
        "color":{"type":"string","description":"sRGB #RRGGBB"},
        "metallic":{"type":"number","minimum":0,"maximum":1},
        "roughness":{"type":"number","minimum":0,"maximum":1},
        "smooth":{"type":"boolean"},
        "segments":{"type":"integer","minimum":3,"maximum":64},
        "bevel":{"type":"number","minimum":0,"maximum":1},
        "vertices":{"type":"array","items":vector,"maxItems":4096},
        "faces":{"type":"array","items":{"type":"array","items":{"type":"integer","minimum":0},"minItems":3,"maxItems":8},"maxItems":4096},
        "keyframes":{"type":"array","maxItems":32,"items":{"type":"object","properties":keyframe,"required":["frame"],"additionalProperties":false}}
    });
    object
        .as_object_mut()
        .unwrap()
        .extend(transform.as_object().unwrap().clone());
    let mut formats = vec!["glb", "png"];
    if computer {
        formats.push("draft");
    }
    tool(
        "bevy_blender",
        "Build original art with Blender bpy. Z up, meters, XYZ Euler rotation in degrees. Unit primitives scaled by size [x,y,z], centered on position. mesh uses local vertices and indexed faces. Optional transform keyframes at 24 fps. glb imports a Y-up model, png renders a transparent 512px sprite. If available, draft opens an unsaved Computer Use viewport instead. Use a fresh short ASCII name without extension.",
        json!({
            "name":{"type":"string","pattern":"^[A-Za-z][A-Za-z0-9_-]{0,63}$"},
            "format":{"type":"string","enum":formats},
            "objects":{"type":"array","minItems":1,"maxItems":192,
                "items":{"type":"object","properties":object,"required":["shape"],"additionalProperties":false}}
        }),
        &["name", "format", "objects"],
    )
}

pub fn texture() -> Value {
    tool(
        "bevy_texture",
        "Use FFmpeg to resize a PNG in this package's assets directory into a new PNG texture. Source relative to assets/, for example generated/tree.png. Supply a new name without extension.",
        json!({
            "source":{"type":"string"},
            "name":{"type":"string","pattern":"^[A-Za-z][A-Za-z0-9_-]{0,63}$"},
            "width":{"type":"integer","minimum":1,"maximum":2048},
            "height":{"type":"integer","minimum":1,"maximum":2048}
        }),
        &["source", "name", "width", "height"],
    )
}

pub fn computer() -> Value {
    tool(
        "bevy_computer",
        "Control only this turn's live Blender draft. Each observation returns a viewport PNG and object centers in pixels from its top left. Use the latest frame for every action except screenshot. Click selects. Drag orbits, scroll zooms (+ in). Keys operate in the viewport. G/R/S require axis X/Y/Z and numeric amount (meters/degrees/factor). Export publishes the draft under its original name, then closes it. No desktop-wide input.",
        json!({
            "action":{"type":"string","enum":["screenshot","click","drag","scroll","key","export"]},
            "frame":{"type":"integer","minimum":1},
            "x":{"type":"integer","minimum":0},"y":{"type":"integer","minimum":0},
            "toX":{"type":"integer","minimum":0},"toY":{"type":"integer","minimum":0},
            "steps":{"type":"integer","minimum":-8,"maximum":8},
            "key":{"type":"string","enum":["front","top","right","perspective","frameAll","frameSelected","selectAll","deselect","G","R","S"]},
            "axis":{"type":"string","enum":["X","Y","Z"]},
            "amount":{"type":"number","minimum":-360,"maximum":360},
            "format":{"type":"string","enum":["glb","png"]}
        }),
        &["action"],
    )
}
