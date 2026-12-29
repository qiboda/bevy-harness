use super::{Query, Read};
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
struct Node {
    name: String,
}

// Bevy indexes systems and sets independently. The same numeric index can refer to both.
#[derive(Deserialize, Serialize, Copy, Clone, Eq, PartialEq, Hash)]
enum Index {
    System(usize),
    SystemSet(usize),
}

#[derive(Deserialize)]
struct Edge {
    kind: String,
}

#[derive(Deserialize)]
struct Graph {
    systems: Vec<Node>,
    system_sets: Vec<Node>,
    dependency: Vec<(Index, Index, Edge)>,
    hierarchy: Vec<(usize, Index)>,
}

impl Graph {
    fn node(&self, id: Index) -> Result<Value> {
        let node = match id {
            Index::System(i) => self.systems.get(i),
            Index::SystemSet(i) => self.system_sets.get(i),
        }
        .context("调度图包含无效节点索引")?;
        Ok(json!({"id":id,"name":node.name}))
    }
}

pub(super) fn query(q: &Query, read: &Read<'_>) -> Result<Value> {
    let Some(label) = &q.schedule else {
        return read("schedule.list", None);
    };
    let mut response = read("schedule.graph", Some(json!({"schedule_label":label})))?;
    let graph: Graph = serde_json::from_value(
        response
            .get_mut("schedule_data")
            .context("缺少调度图")?
            .take(),
    )?;
    let systems = graph
        .systems
        .iter()
        .enumerate()
        .map(|(i, n)| (Index::System(i), n));
    let sets = graph
        .system_sets
        .iter()
        .enumerate()
        .map(|(i, n)| (Index::SystemSet(i), n));
    let matches: Vec<_> = systems
        .chain(sets)
        .filter(|(_, n)| q.matches(&n.name))
        .map(|(id, _)| id)
        .collect();
    let ids = matches.iter().copied().skip(q.offset).take(q.limit());
    let selected: HashSet<_> = ids.clone().collect();
    let items = ids.map(|i| graph.node(i)).collect::<Result<Vec<_>>>()?;
    let mut dependencies = Vec::new();
    for &(from, to, ref edge) in &graph.dependency {
        if selected.contains(&from) || selected.contains(&to) {
            dependencies
                .push(json!({"from":graph.node(from)?,"to":graph.node(to)?,"kind":edge.kind}));
        }
    }
    let mut membership = Vec::new();
    for &(group, child) in &graph.hierarchy {
        let parent = Index::SystemSet(group);
        if selected.contains(&parent) || selected.contains(&child) {
            membership.push(json!({"set":graph.node(parent)?,"member":graph.node(child)?}));
        }
    }
    Ok(
        json!({"schedule":label, "total":matches.len(), "offset":q.offset, "items":items,
        "dependencies":dependencies, "membership":membership}),
    )
}
