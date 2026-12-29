//! 体素地形上的旋转方块。所有根实体跟随地形浮动原点，左右方向键旋转方块。
use atom_terrain::{ResidentTerrainPlugin, TerrainAnchor, TerrainFocus};
use bevy::prelude::*;

fn main() {
    App::new()
        .add_plugins(DefaultPlugins)
        .add_plugins(ResidentTerrainPlugin)
        .insert_resource(ClearColor(Color::srgb(0.64, 0.81, 0.93)))
        .add_systems(Startup, setup)
        .add_systems(Update, rotate_cube)
        .run();
}

#[derive(Component)]
struct Player;

fn setup(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut focus: ResMut<TerrainFocus>,
) {
    let eye = Vec3::new(6.0, 17.0, 34.0);
    let view = Transform::from_translation(eye).looking_at(Vec3::new(0.0, 13.0, -8.0), Vec3::Y);
    focus.0 = eye.as_dvec3();
    commands.spawn((Camera3d::default(), Msaa::Off, TerrainAnchor(focus.0), view));
    let player = eye + view.forward() * 5.0 - Vec3::Y * 0.75;
    commands.spawn((
        Name::new("Player"),
        Player,
        TerrainAnchor(player.as_dvec3()),
        Mesh3d(meshes.add(Cuboid::from_length(0.65))),
        MeshMaterial3d(materials.add(Color::srgb_u8(100, 233, 188))),
        Transform::from_translation(player),
    ));
    let light = player + Vec3::new(2.0, 3.0, 2.0);
    commands.spawn((
        PointLight::default(),
        TerrainAnchor(light.as_dvec3()),
        Transform::from_translation(light),
    ));
}

fn rotate_cube(
    keys: Res<ButtonInput<KeyCode>>,
    time: Res<Time>,
    mut players: Query<&mut Transform, With<Player>>,
) {
    let turn = keys.pressed(KeyCode::ArrowLeft) as i8 - keys.pressed(KeyCode::ArrowRight) as i8;
    for mut player in &mut players {
        player.rotate_y(turn as f32 * 2.0 * time.delta_secs());
    }
}
