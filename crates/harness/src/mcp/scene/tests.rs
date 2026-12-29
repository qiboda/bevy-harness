use super::*;
use anyhow::bail;

#[test]
fn filtering_keeps_ancestors_generation_and_sibling_order() {
    let read = |method: &str, params: Option<Value>| {
        assert_eq!(method, "world.query");
        let params = params.unwrap();
        assert!(params.get("filter").is_none());
        assert_eq!(params["include_entity_kind"], true);
        assert!(
            params["data"]["has"]
                .as_array()
                .unwrap()
                .contains(&json!(DISABLED))
        );
        Ok(json!([
            {"entity":"1v0","components":{(NAME):"old"}},
            {"entity":"1v1","components":{(NAME):"root",(CHILDREN):["3v0","2v0"]}},
            {"entity":"2v0","components":{(NAME):"branch",(CHILD_OF):"1v1"}},
            {"entity":"3v0","components":{(CHILD_OF):"1v1"}},
            {"entity":"4v0","components":{(NAME):"Player",(CHILD_OF):"2v0"}, "has":{"game::Unit":true,(DISABLED):true}},
            {"entity":"5v0","components":{(CHILD_OF):"5v0"}}
        ]))
    };
    let selected = query(
        json!({"view":"hierarchy","component":"game::Unit","search":"play"}),
        read,
    )
    .unwrap();
    assert_eq!(selected["total"], 1);
    let player = &selected["items"][0];
    assert_eq!(player["ancestors"][0]["entity"], "1v1");
    assert_eq!(player["ancestors"][1]["name"], "branch");
    assert_eq!(player["disabled"], true);
    let root = query(json!({"view":"hierarchy","entity":"1v1"}), read).unwrap();
    assert_eq!(root["items"][0]["children"][0]["entity"], "3v0");
    let cycle = query(json!({"view":"hierarchy","entity":"5v0"}), read).unwrap();
    assert_eq!(cycle["items"][0]["cycle"], "5v0");
}

#[test]
fn physics_types_are_discovered_without_serializing_unrelated_assets() {
    let collider = "custom_physics::collider::Collider";
    let result = query(json!({"view":"colliders"}), |method, params| match method {
        "world.list_components" => Ok(json!([collider, "physics::ColliderParent", "game::Mesh3d","game::Handle<physics::Collider>"])),
        "world.summarize" => Ok(json!({"archetype_summaries":[
            {"entity_count":2,"component_names":[collider,"game::WallCollider"]},
            {"entity_count":3,"component_names":["game::WallCollider"]}
        ]})),
        "world.query" => {
            let params = params.unwrap();
            assert!(!params.to_string().contains("Mesh3d"));
            assert_eq!(params["filter"]["with"], json!([collider]));
            assert!(params["data"]["has"].as_array().unwrap().contains(&json!(collider)));
            Ok(json!([
                {"entity":"2v0","components":{(TRANSFORM):{"translation":[1,2,3]},(collider):{"radius":4}}},
                {"entity":"3v0","components":{},"has":{(collider):true}},
                {"entity":"4v0","components":{(NAME):"Collider"}}
            ]))
        }
        _ => panic!("{method}"),
    }).unwrap();
    assert_eq!(result["componentTypes"], json!([collider]));
    assert_eq!(result["unreflectedCounts"]["game::WallCollider"], 5);
    assert_eq!(result["total"], 2);
    assert_eq!(result["items"][0]["components"][collider]["radius"], 4);
    assert_eq!(result["items"][1]["matched"], json!([collider]));
}

#[test]
fn camera_markers_are_alternatives_and_do_not_duplicate_entities() {
    let camera = "bevy_camera::camera::Camera";
    let marker = "bevy_camera::components::Camera3d";
    let result = query(json!({"view":"cameras"}), |method, params| match method {
        "world.list_components" => Ok(json!([camera,marker])),
        "world.summarize" => Ok(json!({"archetype_summaries":[]})),
        "world.query" => {
            let params = params.unwrap();
            let required = &params["filter"]["with"];
            assert!(required == &json!([camera]) || required == &json!([marker]));
            Ok(json!([{"entity":"15v2","components":{(camera):{"is_active":true}},"has":{(marker):true}}]))
        }
        _ => panic!("{method}"),
    }).unwrap();
    assert_eq!(result["total"], 1);
    assert_eq!(result["items"][0]["matched"], json!([camera, marker]));
}

#[test]
fn resource_presence_is_unknown_without_entity_kinds() {
    let result = query(json!({"view":"resources"}), |method, params| match method {
        "world.list_resources" => Ok(json!(["game::Score"])),
        "world.query" if params.unwrap().get("filter").is_some() => Ok(json!([])),
        "world.query" => Ok(json!([{"entity":"1v0","components":{}}])),
        _ => panic!("{method}"),
    })
    .unwrap();
    assert!(result["items"][0]["present"].is_null());
    assert_eq!(result["items"][0]["registered"], true);
}

#[test]
fn state_only_inspects_live_current_states_and_explicit_resources() {
    let current = "bevy_state::state::resources::State<game::Phase>";
    let next = "bevy_state::state::resources::NextState<game::Phase>";
    let read = |method: &str, params: Option<Value>| match method {
        "app.info" => Ok(json!({"app_name":"test"})),
        "world.summarize" => Ok(json!({"total_entities":3,"archetype_summaries":[]})),
        "stepping.status" => bail!("unsupported"),
        "diagnostics.get" => Ok(json!({"diagnostics":[]})),
        "world.list_resources" => Ok(json!([
            current,
            next,
            "game::Score",
            "game::State<Unused>",
            "game::Time<()>",
            VIRTUAL_TIME
        ])),
        "registry.component_metadata" => {
            Ok(json!({"map":{"4":{"name":"game::Time","type_path":"game::Time<()>"}}}))
        }
        "world.query" => Ok(json!([
            {"entity":"1v0","components":{},"entity_kind":"Resource","kind_name":current},
            {"entity":"2v0","components":{},"entity_kind":"Resource","kind_name":next},
            {"entity":"3v0","components":{},"entity_kind":"Resource","kind_name":"game::Score"},
            {"entity":"4v0","components":{},"entity_kind":"Resource","kind_name":"game::Time"},
            {"entity":"5v0","components":{},"entity_kind":"Resource","kind_name":VIRTUAL_TIME}
        ])),
        "world.inspect_resource" => {
            let params = params.unwrap();
            if params["resource"] == current {
                Ok(json!({"serialized_value":"Exploring"}))
            } else if params["resource"] == VIRTUAL_TIME {
                Ok(json!({"serialized_value":{"context":{"paused":true},"elapsed_secs_f64":4.5}}))
            } else {
                assert_eq!(params["resource"], "game::Score");
                Ok(json!({"serialized_value":17}))
            }
        }
        _ => panic!("{method}"),
    };
    let result = query(json!({"view":"state","resource":"game::Score"}), read).unwrap();
    assert_eq!(result["total"], 1);
    assert_eq!(
        result["items"][0]["inspection"]["serialized_value"],
        "Exploring"
    );
    assert_eq!(result["resource"]["serialized_value"], 17);
    assert_eq!(result["virtualTime"]["paused"], true);
    assert_eq!(result["virtualTime"]["elapsedSeconds"], 4.5);
    assert_eq!(result["stepping"]["error"], "unsupported");
    assert!(result["world"].get("archetype_summaries").is_none());
    let list = query(json!({"view":"resources","search":"unused"}), read).unwrap();
    assert_eq!(list["items"][0]["registered"], true);
    assert_eq!(list["items"][0]["present"], false);
    let clock = query(json!({"view":"resources","search":"game::Time"}), read).unwrap();
    assert_eq!(clock["total"], 1);
    assert_eq!(clock["items"][0]["resource"], "game::Time");
    assert_eq!(clock["items"][0]["typePath"], "game::Time<()>");
    assert_eq!(clock["items"][0]["present"], true);
}

#[test]
fn schedule_edges_cross_page_boundaries_and_distinguish_sets() {
    let page = query(
        json!({"view":"schedule","schedule":"Update","offset":1,"limit":1}),
        |method, params| {
            assert_eq!(method, "schedule.graph");
            assert_eq!(params.unwrap()["schedule_label"], "Update");
            Ok(json!({"schedule_data":{
                "systems":[{"name":"setup"},{"name":"move"}],"system_sets":[{"name":"physics"}],
                "dependency":[[{"System":0},{"System":1},{"kind":"Strict"}]],
                "hierarchy":[[0,{"System":1}]]
            }}))
        },
    )
    .unwrap();
    assert_eq!(page["total"], 3);
    assert_eq!(page["items"][0]["name"], "move");
    assert_eq!(page["dependencies"][0]["from"]["name"], "setup");
    assert_eq!(page["dependencies"][0]["to"]["name"], "move");
    assert_eq!(page["membership"][0]["set"]["name"], "physics");
}

#[test]
fn invalid_requests_never_call_the_game() {
    for args in [
        json!({"view":"entities","limit":0}),
        json!({"view":"components","limit":101}),
        json!({"view":"schedule","entity":"1v0"}),
        json!({"view":"state","method":"world.spawn_entity"}),
        json!({"view":"entities","port":1234}),
    ] {
        assert!(query(args, |_, _| panic!("unexpected BRP call")).is_err());
    }
}
