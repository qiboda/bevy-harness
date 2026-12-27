//! 使用方向键移动方块。

use bevy::prelude::*;

fn main() {
    App::new()
        .add_plugins(DefaultPlugins)
        .insert_resource(ClearColor(Color::srgb_u8(19, 26, 36)))
        .add_systems(Startup, setup)
        .add_systems(Update, move_player)
        .run();
}

#[derive(Component)]
struct Player;

fn setup(mut commands: Commands) {
    commands.spawn(Camera2d);
    commands.spawn((
        Name::new("Player"),
        Player,
        Sprite::from_color(Color::srgb_u8(100, 233, 188), Vec2::splat(64.0)),
    ));
}

fn move_player(
    keys: Res<ButtonInput<KeyCode>>,
    time: Res<Time>,
    mut players: Query<&mut Transform, With<Player>>,
) {
    let axis = |a, b| keys.pressed(a) as i8 - keys.pressed(b) as i8;
    let direction = Vec2::new(
        axis(KeyCode::ArrowRight, KeyCode::ArrowLeft) as f32,
        axis(KeyCode::ArrowUp, KeyCode::ArrowDown) as f32,
    );
    for mut player in &mut players {
        player.translation += direction.normalize_or_zero().extend(0.0) * 300.0 * time.delta_secs();
    }
}
