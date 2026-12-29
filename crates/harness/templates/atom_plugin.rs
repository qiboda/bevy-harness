//! 在 DefaultPlugins 之后安装 AtomPlugin。示例按键和外观由 pulse_demo 单独提供。

use atom_ability::{
    AbilitySubsystemPlugin,
    config::LayerTagConfig,
    graph::node::implement::log::EffectNodeLogPlugin,
    script::{
        AbilityScriptList, AbilityScriptRef, AbilityScripts, BuffScriptList, BuffScripts,
        MetaRules, NodeCatalog, ScriptedAbilityPlugin, ScriptedBuffPlugin, cast_owner_bundle,
        spawn_cast,
    },
    stateset::{StateLayerTagContainer, StateLayerTagRegistry},
};
use atom_data::{DataRegistry, DataRegistryPlugin, DataTable};
use bevy::{input::common_conditions::input_just_pressed, prelude::*};

pub struct AtomPlugin;

impl Plugin for AtomPlugin {
    fn build(&self, app: &mut App) {
        let catalog = NodeCatalog::new(MetaRules {
            slots: vec!["Q".into()],
            ..default()
        });
        if !app.is_plugin_added::<DataRegistryPlugin>() {
            app.add_plugins(DataRegistryPlugin);
        }
        app.add_plugins((
            AbilitySubsystemPlugin,
            EffectNodeLogPlugin,
            ScriptedAbilityPlugin::new(catalog.clone()),
            ScriptedBuffPlugin::new(catalog),
        ));

        // 首帧 First 阶段，技能系统会从这张表构建状态标签注册表。
        let tags: DataTable<LayerTagConfig> =
            serde_json::from_str(include_str!("../assets/datatables/LayerTagConfig.json"))
                .expect("请检查 LayerTagConfig.json 的字段和主键");
        app.world_mut().resource_mut::<DataRegistry>().insert(tags);
        app.world_mut()
            .resource_mut::<AbilityScriptList>()
            .push("pulse");
        app.world_mut()
            .resource_mut::<BuffScriptList>()
            .push("pulse");
    }
}

/// 按 Q 施放脉冲。用游戏自己的角色标记组件指定施法者。
pub fn pulse_demo<P: Component>(app: &mut App) {
    app.add_systems(
        Update,
        cast_pulse::<P>.run_if(input_just_pressed(KeyCode::KeyQ)),
    )
    .add_systems(Last, show_pulse);
}

#[derive(Component)]
struct Pulse {
    cast: Entity,
    scale: Vec3,
}

fn cast_pulse<P: Component>(
    mut commands: Commands,
    players: Query<(Entity, &Transform), (With<P>, Without<Pulse>)>,
    abilities: Res<AbilityScripts>,
    buffs: Res<BuffScripts>,
) {
    if !abilities.is_ready("pulse") || !buffs.is_ready("pulse") {
        return;
    }
    for (player, transform) in &players {
        let cast = spawn_cast(
            &mut commands,
            player,
            AbilityScriptRef::new("pulse", 1),
            (Name::new("Pulse"), cast_owner_bundle()),
        );
        commands.entity(player).insert(Pulse {
            cast,
            scale: transform.scale,
        });
    }
}

fn show_pulse(
    mut commands: Commands,
    mut players: Query<(Entity, &Pulse, &mut Transform)>,
    casts: Query<&StateLayerTagContainer>,
    registry: Res<StateLayerTagRegistry>,
) {
    for (player, pulse, mut transform) in &mut players {
        let Ok(tags) = casts.get(pulse.cast) else {
            transform.scale = pulse.scale;
            commands.entity(player).remove::<Pulse>();
            continue;
        };
        let active = registry
            .0
            .get_raw("state.pulse")
            .is_some_and(|tag| tags.0.count_of(tag) > 0);
        transform.scale = if active {
            pulse.scale * 1.4
        } else {
            pulse.scale
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy::{asset::AssetPlugin, scene::ScenePlugin, time::TimeUpdateStrategy};
    use std::time::{Duration, Instant};

    #[derive(Component)]
    struct Avatar;

    #[test]
    fn reuses_the_game_data_registry() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            ScenePlugin,
            DataRegistryPlugin,
            AtomPlugin,
        ));
        app.update();
        assert!(app.world().contains_resource::<DataRegistry>());
    }

    #[test]
    fn pulse_loads_casts_and_expires() {
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin::default(),
            ScenePlugin,
            AtomPlugin,
            pulse_demo::<Avatar>,
        ))
        .init_resource::<ButtonInput<KeyCode>>()
        .insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(
            20,
        )));
        let avatar = app.world_mut().spawn((Avatar, Transform::default())).id();
        app.update();
        assert!(
            app.world()
                .resource::<StateLayerTagRegistry>()
                .0
                .get_raw("state.pulse")
                .is_some()
        );

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let abilities = app.world().resource::<AbilityScripts>();
            let buffs = app.world().resource::<BuffScripts>();
            assert_eq!(
                abilities.failed_count() + buffs.failed_count(),
                0,
                "脚本校验失败"
            );
            if abilities.is_ready("pulse") && buffs.is_ready("pulse") {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "加载 pulse.ability 或 pulse.buff 超时"
            );
            std::thread::sleep(Duration::from_millis(1));
            app.update();
        }

        app.world_mut()
            .resource_mut::<ButtonInput<KeyCode>>()
            .press(KeyCode::KeyQ);
        app.update();
        app.world_mut()
            .resource_mut::<ButtonInput<KeyCode>>()
            .clear();
        let mut active = false;
        for _ in 0..100 {
            app.update();
            active |= app.world().get::<Transform>(avatar).unwrap().scale.x > 1.0;
        }
        assert!(active, "脉冲应通过 Buff 添加状态标签");
        assert!(app.world().get::<Pulse>(avatar).is_none());
        assert_eq!(
            app.world().get::<Transform>(avatar).unwrap().scale,
            Vec3::ONE
        );
    }
}
