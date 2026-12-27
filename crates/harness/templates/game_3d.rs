//! 使用左右方向键旋转立方体。

use bevy::prelude::*;

fn main() {
    App::new()
        .add_plugins(DefaultPlugins)
        .insert_resource(ClearColor(Color::srgb_u8(19, 26, 36)))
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
) {
    commands.spawn((
        Name::new("Player"),
        Player,
        Mesh3d(meshes.add(Cuboid::new(1.5, 1.5, 1.5))),
        MeshMaterial3d(materials.add(Color::srgb_u8(100, 233, 188))),
        Transform::from_xyz(0.0, 0.75, 0.0),
    ));
    commands.spawn((
        Name::new("Ground"),
        Mesh3d(meshes.add(Cuboid::new(7.0, 0.2, 7.0))),
        MeshMaterial3d(materials.add(Color::srgb_u8(83, 97, 121))),
        Transform::from_xyz(0.0, -0.1, 0.0),
    ));
    commands.spawn((
        PointLight {
            shadow_maps_enabled: true,
            ..default()
        },
        Transform::from_xyz(3.0, 6.0, 2.0),
    ));
    commands.spawn((
        Camera3d::default(),
        Transform::from_xyz(5.0, 4.5, 8.0).looking_at(Vec3::ZERO, Vec3::Y),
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
