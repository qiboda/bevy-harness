//! Read-only projections of the running world for the two agents and external MCP clients.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

mod schedule;
#[cfg(test)]
mod tests;

const NAME: &str = "bevy_ecs::name::Name";
const CHILD_OF: &str = "bevy_ecs::hierarchy::ChildOf";
const CHILDREN: &str = "bevy_ecs::hierarchy::Children";
const DISABLED: &str = "bevy_ecs::entity_disabling::Disabled";
const IS_RESOURCE: &str = "bevy_ecs::resource::IsResource";
const TRANSFORM: &str = "bevy_transform::components::transform::Transform";
const VIRTUAL_TIME: &str = "bevy_time::time::Time<bevy_time::virt::Virtual>";

pub(super) fn tool() -> Value {
    super::tool(
        "bevy_scene",
        "Read a live Bevy scene. List entities, hierarchy (ancestors and ordered children), components or resources. Discover colliders, cameras and lights with transforms and reflected values. Use view=schedule for labels or add a schedule for systems, dependencies and set membership. State reports app, world, diagnostics, virtual time, stepping and current State<T> resources.",
        json!({
            "view":{"type":"string","enum":["entities","components","resources","hierarchy","colliders","cameras","lights","schedule","state"]},
            "runId":{"type":"string","description":"Job id returned by bevy_start. Required with multiple active jobs."},
            "search":{"type":"string","description":"Case-insensitive name, type or id substring for lists."},
            "entity":{"type":"string","description":"Exact entity id including generation. Select in entity views or list its components."},
            "component":{"type":"string","description":"Full component path. In components, inspect its type or its value on entity. In entity views, require this type instead of automatic detection."},
            "resource":{"type":"string","description":"Full resource path to inspect in resources, or a custom gameplay resource to read in state."},
            "schedule":{"type":"string","description":"Exact label for view=schedule, e.g. Update or PostUpdate."},
            "offset":{"type":"integer","minimum":0},
            "limit":{"type":"integer","minimum":1,"maximum":100,"default":25}
        }),
        &["view"],
    )
}

type Read<'a> = dyn Fn(&str, Option<Value>) -> Result<Value> + 'a;

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum View {
    Entities,
    Hierarchy,
    Components,
    Resources,
    Colliders,
    Cameras,
    Lights,
    Schedule,
    State,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    view: View,
    #[serde(default)]
    search: String,
    entity: Option<String>,
    component: Option<String>,
    resource: Option<String>,
    schedule: Option<String>,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

impl Query {
    fn limit(&self) -> usize {
        self.limit.unwrap_or(25)
    }

    fn matches(&self, text: &str) -> bool {
        self.search.is_empty() || text.to_lowercase().contains(&self.search)
    }

    // Only expand relationships and retrieve resource values for the requested page.
    fn page<T>(&self, items: impl Iterator<Item = T>, show: impl Fn(T) -> Value) -> Value {
        let mut page = Vec::new();
        let mut total = 0;
        for item in items {
            if total >= self.offset && page.len() < self.limit() {
                page.push(show(item));
            }
            total += 1;
        }
        json!({"total":total, "offset":self.offset, "items":page})
    }
}

pub(super) fn query(
    mut args: Value,
    read: impl Fn(&str, Option<Value>) -> Result<Value>,
) -> Result<Value> {
    args.as_object_mut()
        .context("场景查询需要参数对象")?
        .remove("runId");
    let mut q: Query = serde_json::from_value(args)?;
    q.search = q.search.trim().to_lowercase();
    ensure!((1..=100).contains(&q.limit()), "limit 应为 1 到 100");
    ensure!(
        q.schedule.is_none() || q.view == View::Schedule,
        "schedule 仅用于调度查询"
    );
    ensure!(
        q.resource.is_none() || matches!(q.view, View::Resources | View::State),
        "resource 仅用于资源或状态查询"
    );
    ensure!(
        (q.component.is_none() && q.entity.is_none())
            || !matches!(q.view, View::Resources | View::State | View::Schedule),
        "此视图不支持 entity 或 component"
    );
    match q.view {
        View::Components => {
            let entity = q.entity.as_ref().map(|entity| json!({"entity":entity}));
            if let Some(component) = &q.component {
                return match &q.entity {
                    Some(id) => read(
                        "world.inspect_component",
                        Some(json!({"entity":id,"component":component})),
                    ),
                    None => read(
                        "world.inspect_component_type",
                        Some(json!({"component":component})),
                    ),
                };
            }
            let types: Vec<String> =
                serde_json::from_value(read("world.list_components", entity)?)?;
            Ok(q.page(types.into_iter().filter(|s| q.matches(s)), Value::String))
        }
        View::Resources | View::State => resources(&q, &read),
        View::Schedule => schedule::query(&q, &read),
        _ => entities(&q, &read),
    }
}

// Match the outer type only. A Handle<Camera> or a ColliderMassProperties is not a scene object.
fn type_name(path: &str) -> &str {
    path.split('<')
        .next()
        .unwrap_or_default()
        .rsplit("::")
        .next()
        .unwrap_or_default()
}

fn category(view: View, path: &str) -> bool {
    let name = type_name(path);
    match view {
        View::Cameras => matches!(name, "Camera" | "Camera2d" | "Camera3d"),
        View::Lights => matches!(
            name,
            "PointLight"
                | "DirectionalLight"
                | "SpotLight"
                | "RectLight"
                | "AreaLight"
                | "AmbientLight"
                | "EnvironmentMapLight"
                | "GeneratedEnvironmentMapLight"
                | "AtmosphereEnvironmentMapLight"
        ),
        View::Colliders => {
            name.ends_with("Collider")
                || matches!(
                    name,
                    "Collider2d" | "Collider3d" | "Collider2D" | "Collider3D" | "ColliderShape"
                )
        }
        _ => false,
    }
}

#[derive(Deserialize)]
struct Row {
    entity: String,
    components: BTreeMap<String, Value>,
    #[serde(default)]
    has: HashMap<String, bool>,
    entity_kind: Option<String>,
    kind_name: Option<String>,
}

impl Row {
    fn name(&self) -> Option<&str> {
        self.components
            .get(NAME)
            .and_then(Value::as_str)
            .or(self.kind_name.as_deref())
    }

    fn parent(&self) -> Option<&str> {
        self.components.get(CHILD_OF)?.as_str()
    }

    fn has(&self, path: &str) -> bool {
        self.components.contains_key(path) || self.has.get(path) == Some(&true)
    }
}

fn entities(q: &Query, read: &Read<'_>) -> Result<Value> {
    let objects = matches!(q.view, View::Colliders | View::Cameras | View::Lights);
    let mut types = BTreeSet::new();
    let mut unreflected = BTreeMap::<String, u64>::new();
    let mut ambient = None;
    if objects {
        let registered: Vec<String> = serde_json::from_value(read("world.list_components", None)?)?;
        let wanted = |path: &str| match &q.component {
            Some(component) => component == path,
            None => category(q.view, path),
        };
        types.extend(registered.into_iter().filter(|path| wanted(path)));
        // world.query cannot match unreflected markers, even in data.has. Count these
        // from live archetypes so an empty match is never confused with no colliders.
        let summary = read("world.summarize", None)?;
        for row in summary["archetype_summaries"]
            .as_array()
            .context("缺少原型统计")?
        {
            for path in row["component_names"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if wanted(path) && !types.contains(path) {
                    *unreflected.entry(path.to_owned()).or_default() +=
                        row["entity_count"].as_u64().context("缺少实体数")?;
                }
                if q.view == View::Lights
                    && q.component.is_none()
                    && type_name(path) == "GlobalAmbientLight"
                {
                    ambient = Some(inspect_resource(read, path));
                }
            }
        }
    } else if let Some(component) = &q.component {
        types.insert(component.clone());
    }
    let mut option = BTreeSet::from([NAME]);
    if q.view == View::Hierarchy {
        option.extend([CHILD_OF, CHILDREN]);
    }
    if objects {
        option.insert(TRANSFORM);
        option.extend(types.iter().map(String::as_str));
    }
    let mut has = BTreeSet::from([DISABLED]);
    has.extend(types.iter().map(String::as_str));
    let mut params = json!({
        "include_entity_kind":true,"strict":false,"data":{"option":option,"has":has}
    });
    let mut rows: Vec<Row> = if q.view == View::Hierarchy || (!objects && types.is_empty()) {
        serde_json::from_value(read("world.query", Some(params))?)?
    } else {
        // BRP's "with" is an intersection. Query each type separately to avoid returning
        // every transform in a level. Each row already includes the other matching types.
        let mut by_id = BTreeMap::new();
        for path in &types {
            params["filter"] = json!({"with":[path]});
            let batch: Vec<Row> =
                serde_json::from_value(read("world.query", Some(params.clone()))?)?;
            for row in batch {
                by_id.entry(row.entity.clone()).or_insert(row);
            }
        }
        by_id.into_values().collect()
    };
    // Prioritize named gameplay entities. Keep all ancestors until after filtering.
    rows.sort_by_key(|r| {
        (
            r.entity_kind.as_deref().is_some_and(|k| k != "Entity"),
            r.name().is_none(),
        )
    });
    let tree = (q.view == View::Hierarchy).then(|| Tree::new(&rows));
    let matches = rows.iter().filter_map(|row| {
        if q.entity.as_ref().is_some_and(|id| id != &row.entity) {
            return None;
        }
        let matched: Vec<_> = types.iter().filter(|path| row.has(path)).collect();
        if !types.is_empty() && matched.is_empty() {
            return None;
        }
        if !q.matches(&row.entity)
            && !row.name().is_some_and(|name| q.matches(name))
            && !matched.iter().any(|path| q.matches(path))
        {
            return None;
        }
        Some((row, matched))
    });
    let mut result = q.page(matches, |(row, matched)| {
        let mut item = json!({"entity":row.entity,"name":row.name(),"kind":row.entity_kind,"disabled":row.has(DISABLED)});
        if let Some(tree) = &tree {
            tree.describe(row, &mut item);
        }
        if objects {
            item["matched"] = json!(matched);
            let values = row.components.iter()
                .filter(|(path,_)| types.contains(*path) || path.as_str() == TRANSFORM)
                .map(|(k,v)| (k.clone(),v.clone()));
            item["components"] = Value::Object(values.collect());
        }
        item
    });
    if objects {
        result["componentTypes"] = json!(types);
        result["unreflectedCounts"] = json!(unreflected);
    }
    if let Some(ambient) = ambient {
        result["globalAmbientLight"] = ambient;
    }
    Ok(result)
}

struct Tree<'a> {
    nodes: HashMap<&'a str, &'a Row>,
    children: HashMap<&'a str, Vec<&'a str>>,
}

impl<'a> Tree<'a> {
    fn new(rows: &'a [Row]) -> Self {
        let nodes: HashMap<_, _> = rows.iter().map(|row| (row.entity.as_str(), row)).collect();
        let mut children = HashMap::<_, Vec<_>>::new();
        for row in rows {
            if let Some(parent) = row.parent() {
                children
                    .entry(parent)
                    .or_default()
                    .push(row.entity.as_str());
            }
        }
        for (parent, ids) in &mut children {
            if let Some(order) = nodes
                .get(parent)
                .and_then(|r| r.components.get(CHILDREN))
                .and_then(Value::as_array)
            {
                let index: HashMap<_, _> = order
                    .iter()
                    .filter_map(Value::as_str)
                    .enumerate()
                    .map(|(i, id)| (id, i))
                    .collect();
                ids.sort_by_key(|id| index.get(id).copied().unwrap_or(usize::MAX));
            }
        }
        Self { nodes, children }
    }

    fn describe(&self, row: &Row, item: &mut Value) {
        let describe =
            |id: &str| json!({"entity":id,"name":self.nodes.get(id).and_then(|n| n.name())});
        let mut seen = HashSet::from([row.entity.as_str()]);
        let mut ancestors = Vec::new();
        let mut parent = row.parent();
        while let Some(id) = parent {
            if !seen.insert(id) {
                item["cycle"] = json!(id);
                break;
            }
            ancestors.push(describe(id));
            parent = self.nodes.get(id).and_then(|n| n.parent());
        }
        ancestors.reverse();
        item["parent"] = json!(row.parent());
        item["ancestors"] = Value::Array(ancestors);
        item["children"] = Value::Array(
            self.children
                .get(row.entity.as_str())
                .into_iter()
                .flatten()
                .map(|id| describe(id))
                .collect(),
        );
    }
}

fn optional(result: Result<Value>) -> Value {
    result.unwrap_or_else(|error| json!({"error":format!("{error:#}")}))
}

fn inspect_resource(read: &Read<'_>, name: &str) -> Value {
    optional(read(
        "world.inspect_resource",
        Some(json!({"resource":name})),
    ))
}

fn resources(q: &Query, read: &Read<'_>) -> Result<Value> {
    if q.view == View::Resources
        && let Some(path) = &q.resource
    {
        return read("world.inspect_resource", Some(json!({"resource":path})));
    }
    let mut rows: Vec<Row> = serde_json::from_value(read(
        "world.query",
        Some(json!({"data":{}, "filter":{"with":[IS_RESOURCE]}, "include_entity_kind":true})),
    )?)?;
    // An engine without reflection for IsResource returns no rows for a required filter.
    if rows.is_empty() {
        rows = serde_json::from_value(read(
            "world.query",
            Some(json!({"data":{},"include_entity_kind":true})),
        )?)?;
    }
    let live = rows.iter().any(|row| row.entity_kind.is_some());
    let present: BTreeMap<_, _> = rows
        .iter()
        .filter(|r| r.entity_kind.as_deref() == Some("Resource"))
        .filter_map(|r| Some((r.kind_name.as_deref()?, r.entity.as_str())))
        .collect();
    let mut paths: BTreeSet<_> = present.keys().copied().collect();
    let registered: BTreeSet<String> = if !live || q.view == View::Resources {
        serde_json::from_value(read("world.list_resources", None)?)?
    } else {
        BTreeSet::new()
    };
    paths.extend(registered.iter().map(String::as_str));
    if q.view == View::Resources {
        // Rust debug names can omit default type arguments (Time vs Time<()>).
        // Inspection uses the debug name, while world.get_resources requires the type path.
        let mut aliases = BTreeMap::new();
        if live
            && registered
                .iter()
                .any(|path| !present.contains_key(path.as_str()))
        {
            let metadata = read("registry.component_metadata", None)?;
            for entry in metadata["map"]
                .as_object()
                .context("缺少组件元数据")?
                .values()
            {
                if let (Some(name), Some(path)) =
                    (entry["name"].as_str(), entry["type_path"].as_str())
                    && name != path
                    && present.contains_key(name)
                    && registered.contains(path)
                {
                    aliases.insert(name.to_string(), path.to_string());
                    paths.remove(path);
                }
            }
        }
        let matches = paths
            .into_iter()
            .filter(|name| q.matches(name) || aliases.get(*name).is_some_and(|p| q.matches(p)));
        return Ok(q.page(matches, |name| {
            let path = aliases.get(name).map(String::as_str).unwrap_or(name);
            json!({
                "resource": name, "typePath":registered.get(path), "registered":registered.contains(path),
                "entity":present.get(name), "present":live.then(|| present.contains_key(name))
            })
        }));
    }

    let app = read("app.info", None)?;
    let mut world = read(
        "world.summarize",
        Some(json!({"settings":{"include_component_names":false}})),
    )?;
    if let Some(map) = world.as_object_mut() {
        map.remove("archetype_summaries");
    }
    // Never dump all resource values, or report NextState / PreviousState as the current state.
    let states = paths.into_iter().filter(|path| {
        (type_name(path) == "State" && path.contains('<') || type_name(path) == "GameState")
            && q.matches(path)
    });
    let mut result = q.page(
        states,
        |name| json!({"resource":name, "inspection":inspect_resource(read, name)}),
    );
    result["app"] = app;
    result["world"] = world;
    result["stepping"] = optional(read("stepping.status", None));
    result["diagnostics"] = optional(read("diagnostics.get", None));
    if present.contains_key(VIRTUAL_TIME) || (!live && registered.contains(VIRTUAL_TIME)) {
        let clock = inspect_resource(read, VIRTUAL_TIME);
        let time = &clock["serialized_value"];
        result["virtualTime"] = if time.is_object() {
            json!({"paused":time["context"]["paused"], "relativeSpeed":time["context"]["relative_speed"],
                "elapsedSeconds":time["elapsed_secs_f64"],"deltaSeconds":time["delta_secs_f64"]})
        } else {
            clock
        };
    }
    if let Some(path) = &q.resource {
        result["resource"] = inspect_resource(read, path);
    }
    Ok(result)
}
