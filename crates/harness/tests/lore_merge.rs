use anyhow::Result;
use bevy_harness_core::{
    branches,
    lore::{
        self, Status,
        merge::{Choice, Resolution, apply, compare},
    },
    project::Project,
};
use std::{
    fs,
    path::{Path, PathBuf},
};

const KEY: &str = "combat";
const STATS: &str = "hp=10\nmp=5\natk=8\ndef=4\nagi=3\nint=6\nluk=7\nspeed=1\n";

fn game(parent: &Path) -> Result<(Project, PathBuf, Status)> {
    let root = parent.join("game");
    fs::create_dir_all(root.join("src"))?;
    fs::create_dir(root.join("assets"))?;
    fs::write(
        root.join("Cargo.toml"),
        "[package]\nname='game'\nversion='0.1.0'\n[workspace]\n",
    )?;
    fs::write(root.join("src/main.rs"), "fn main() {}\n")?;
    fs::write(root.join("stats.txt"), STATS)?;
    fs::write(root.join("mode.txt"), "normal\n")?;
    fs::write(root.join("palette.bin"), [0, 255, 0, 255])?;
    let base = Project::load(&root, None)?;
    let initial = lore::initialize_game(&base.root)?;
    let source = branches::create(&base, KEY)?.root;
    Ok((base, source, initial))
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_skips_identical_edits_and_handles_an_empty_assets_directory() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    let asset = "assets/map.txt";
    for dir in [root, &source] {
        fs::write(dir.join("mode.txt"), "hard\n")?;
        fs::remove_file(dir.join("stats.txt"))?;
        let mut paths = vec!["mode.txt".into(), "stats.txt".into()];
        if dir == &source {
            fs::create_dir_all(source.join("assets"))?;
            fs::write(source.join(asset), "forest\n")?;
            paths.push(asset.into());
        }
        lore::commit(dir, &initial.revision, &paths, "相同的难度调整")?;
    }
    let preview = compare(&base, KEY)?;
    assert!(preview.blocked.is_none(), "{:?}", preview.blocked);
    assert_eq!(preview.files.len(), 1);
    assert_eq!(preview.files[0].path, asset);
    apply(&base, KEY, &preview.expected(), &[], "合并地图")?;
    assert_eq!(fs::read_to_string(root.join(asset))?, "forest\n");
    assert_eq!(fs::read_to_string(root.join("mode.txt"))?, "hard\n");
    assert!(!root.join("stats.txt").try_exists()?);
    assert!(compare(&base, KEY)?.files.is_empty());
    Ok(())
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_distinguishes_deletion_from_restoration() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    fs::remove_file(root.join("mode.txt"))?;
    fs::write(root.join("stats.txt"), "hp=99\n")?;
    fs::write(source.join("mode.txt"), "hard\n")?;
    fs::remove_file(source.join("stats.txt"))?;
    for dir in [root, &source] {
        lore::commit(
            dir,
            &initial.revision,
            &["mode.txt".into(), "stats.txt".into()],
            "调整模式",
        )?;
    }
    let preview = compare(&base, KEY)?;
    assert_eq!(preview.files.len(), 2);
    assert!(preview.files.iter().all(|file| file.conflict));
    assert!(
        preview
            .files
            .iter()
            .any(|file| file.path == "mode.txt" && file.mine_deleted && file.action == "add")
    );
    assert!(
        preview
            .files
            .iter()
            .any(|file| file.path == "stats.txt" && !file.mine_deleted && file.action == "delete")
    );
    let choices = preview
        .files
        .iter()
        .map(|file| Resolution {
            path: file.path.clone(),
            choice: Choice::Theirs,
        })
        .collect::<Vec<_>>();
    apply(&base, KEY, &preview.expected(), &choices, "采用来源")?;
    assert_eq!(fs::read_to_string(root.join("mode.txt"))?, "hard\n");
    assert!(!root.join("stats.txt").try_exists()?);
    Ok(())
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_combines_divergent_branches_and_tracks_the_next_base() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    let empty = compare(&base, KEY)?;
    assert!(empty.files.is_empty());
    assert!(apply(&base, KEY, &empty.expected(), &[], "空合并").is_err());

    fs::write(root.join("level.txt"), "forest\n")?;
    fs::write(root.join("stats.txt"), STATS.replace("hp=10", "hp=20"))?;
    let target = lore::commit(
        root,
        &initial.revision,
        &["level.txt".into(), "stats.txt".into()],
        "调整关卡与生命值",
    )?;
    let added = "assets/角色/attack.txt";
    fs::create_dir_all(source.join("assets/角色"))?;
    fs::write(source.join(added), "pulse\n")?;
    fs::remove_file(source.join("mode.txt"))?;
    fs::write(
        source.join("stats.txt"),
        STATS.replace("speed=1", "speed=2"),
    )?;
    let incoming = lore::commit(
        &source,
        &initial.revision,
        &[added.into(), "mode.txt".into(), "stats.txt".into()],
        "添加技能并调整移速",
    )?;
    assert_eq!(incoming.repository, target.repository);
    assert_ne!(incoming.branch, target.branch);
    let preview = compare(&base, KEY)?;
    assert!(preview.blocked.is_none(), "{:?}", preview.blocked);
    assert_eq!(preview.base_revision, initial.revision);
    assert_eq!(preview.source.branch, incoming.branch);
    assert_eq!(preview.source.revision, incoming.revision);
    assert_eq!(preview.target.branch, target.branch);
    assert_eq!(preview.target.revision, target.revision);
    assert_eq!(preview.files.len(), 3);
    for (path, action) in [
        (added, "add"),
        ("mode.txt", "delete"),
        ("stats.txt", "modify"),
    ] {
        let file = preview.files.iter().find(|f| f.path == path).unwrap();
        assert_eq!(file.action, action);
        assert!(!file.conflict);
        if path == "stats.txt" {
            assert!(file.auto_merged && file.patch.contains("speed=2"));
        }
    }
    let revision = apply(&base, KEY, &preview.expected(), &[], "合并战斗")?;
    let merged = lore::status(root)?;
    assert_eq!(merged.revision, revision);
    assert_ne!(revision, target.revision);
    assert_ne!(revision, incoming.revision);
    assert_eq!(merged.branch, initial.branch);
    assert!(merged.blocked.is_none() && merged.changes.is_empty());
    assert_eq!(fs::read_to_string(root.join(added))?, "pulse\n");
    assert!(!root.join("mode.txt").try_exists()?);
    assert_eq!(fs::read_to_string(root.join("level.txt"))?, "forest\n");
    assert_eq!(
        fs::read_to_string(root.join("stats.txt"))?,
        STATS
            .replace("hp=10", "hp=20")
            .replace("speed=1", "speed=2")
    );
    assert!(!source.join("level.txt").try_exists()?);
    assert!(lore::status(&source)?.changes.is_empty());

    fs::write(source.join(added), "pulse 2\n")?;
    lore::commit(&source, &incoming.revision, &[added.into()], "技能升级")?;
    let next = compare(&base, KEY)?;
    assert_eq!(next.base_revision, incoming.revision);
    assert_eq!(next.files.len(), 1);
    assert_eq!(next.files[0].path, added);
    assert!(!next.files[0].conflict);
    Ok(())
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_requires_an_explicit_choice_for_each_conflict() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    for (dir, mode, hp) in [(root, "easy", "hp=20"), (&source, "hard", "hp=30")] {
        fs::write(dir.join("mode.txt"), mode)?;
        fs::write(dir.join("stats.txt"), STATS.replace("hp=10", hp))?;
        lore::commit(
            dir,
            &initial.revision,
            &["mode.txt".into(), "stats.txt".into()],
            mode,
        )?;
    }
    let preview = compare(&base, KEY)?;
    assert_eq!(preview.files.len(), 2);
    assert!(preview.files.iter().all(|f| f.conflict));
    let expected = preview.expected();
    let choices = [
        Resolution {
            path: "mode.txt".into(),
            choice: Choice::Mine,
        },
        Resolution {
            path: "stats.txt".into(),
            choice: Choice::Theirs,
        },
    ];
    assert!(apply(&base, KEY, &expected, &choices[..1], "缺少选择").is_err());
    assert_eq!(lore::status(root)?.revision, preview.target.revision);
    apply(&base, KEY, &expected, &choices, "解决冲突")?;
    assert_eq!(fs::read_to_string(root.join("mode.txt"))?, "easy");
    assert_eq!(fs::read_to_string(source.join("mode.txt"))?, "hard");
    assert_eq!(
        fs::read_to_string(root.join("stats.txt"))?,
        STATS.replace("hp=10", "hp=30")
    );
    let merged = lore::status(root)?;
    assert!(merged.blocked.is_none() && merged.changes.is_empty());
    Ok(())
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_rechecks_both_locks_working_trees_and_tips() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    let file = "mode.txt";
    fs::write(source.join(file), "hard\n")?;
    let incoming = lore::commit(&source, &initial.revision, &[file.into()], "提高难度")?;
    let expected = compare(&base, KEY)?.expected();
    for (dir, original) in [(root, "normal\n"), (&source, "hard\n")] {
        let lock = branches::edit_lease(dir)?;
        assert!(apply(&base, KEY, &expected, &[], "编辑锁").is_err());
        drop(lock);
        fs::write(dir.join(file), "pending\n")?;
        assert!(apply(&base, KEY, &expected, &[], "有未保存变更").is_err());
        assert_eq!(fs::read_to_string(dir.join(file))?, "pending\n");
        fs::write(dir.join(file), original)?;
    }
    fs::write(source.join(file), "expert\n")?;
    lore::commit(&source, &incoming.revision, &[file.into()], "再次修改")?;
    assert!(apply(&base, KEY, &expected, &[], "过期来源").is_err());
    let latest = compare(&base, KEY)?.expected();
    fs::write(root.join("level.txt"), "forest\n")?;
    let target = lore::commit(root, &initial.revision, &["level.txt".into()], "更新关卡")?;
    assert!(apply(&base, KEY, &latest, &[], "过期目标").is_err());
    assert_eq!(lore::status(root)?.revision, target.revision);
    assert_eq!(fs::read_to_string(root.join(file))?, "normal\n");
    assert_eq!(fs::read_to_string(source.join(file))?, "expert\n");
    Ok(())
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_preserves_an_ignored_local_file_in_the_way_of_an_addition() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    let ignore = root.join(".loreignore");
    fs::write(&ignore, fs::read_to_string(&ignore)? + "\nlocal-only/\n")?;
    let target = lore::commit(
        root,
        &initial.revision,
        &[".loreignore".into()],
        "忽略本地预览",
    )?;
    let path = "local-only/preview.txt";
    for (dir, text) in [(root, "local"), (&source, "incoming")] {
        fs::create_dir_all(dir.join("local-only"))?;
        fs::write(dir.join(path), text)?;
    }
    assert!(lore::status(root)?.changes.is_empty());
    fs::write(source.join("mode.txt"), "hard\n")?;
    let incoming = lore::commit(
        &source,
        &initial.revision,
        &[path.into(), "mode.txt".into()],
        "追加预览并修改模式",
    )?;
    if let Ok(preview) = compare(&base, KEY) {
        let choices = preview
            .files
            .iter()
            .filter(|f| f.conflict)
            .map(|f| Resolution {
                path: f.path.clone(),
                choice: Choice::Theirs,
            })
            .collect::<Vec<_>>();
        assert!(apply(&base, KEY, &preview.expected(), &choices, "同名文件").is_err());
    }
    assert_eq!(fs::read_to_string(root.join(path))?, "local");
    assert_eq!(fs::read_to_string(root.join("mode.txt"))?, "normal\n");
    assert_eq!(fs::read_to_string(source.join(path))?, "incoming");
    for (dir, before) in [(root, target), (&source, incoming)] {
        let after = lore::status(dir)?;
        assert_eq!(after.branch, before.branch);
        assert_eq!(after.revision, before.revision);
        assert!(after.blocked.is_none() && after.changes.is_empty());
    }
    Ok(())
}

#[test]
#[ignore = "需要本机 Lore CLI 0.16.0"]
fn lore_merge_keeps_binary_conflicts_byte_exact_after_explicit_selection() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let (base, source, initial) = game(temp.path())?;
    let root = &base.root;
    let path = "palette.bin";
    let mine = [255, 0, 0, 255];
    let theirs = [0, 0, 255, 128];
    for (dir, bytes) in [(root, mine), (&source, theirs)] {
        fs::write(dir.join(path), bytes)?;
        lore::commit(dir, &initial.revision, &[path.into()], "调整色板")?;
    }
    let preview = compare(&base, KEY)?;
    assert!(preview.blocked.is_none(), "{:?}", preview.blocked);
    assert_eq!(preview.files.len(), 1);
    let file = &preview.files[0];
    assert_eq!(file.path, path);
    assert!(file.conflict && !file.auto_merged);
    let expected = preview.expected();
    assert!(apply(&base, KEY, &expected, &[], "未选择色板").is_err());
    assert_eq!(lore::status(root)?.revision, preview.target.revision);
    assert_eq!(fs::read(root.join(path))?, mine);
    let choice = Resolution {
        path: path.into(),
        choice: Choice::Theirs,
    };
    let revision = apply(&base, KEY, &expected, &[choice], "使用来源色板")?;
    assert_eq!(fs::read(root.join(path))?, theirs);
    assert_eq!(fs::read(source.join(path))?, theirs);
    assert_eq!(lore::status(&source)?.revision, preview.source.revision);
    let merged = lore::status(root)?;
    assert_eq!(merged.revision, revision);
    assert!(merged.blocked.is_none() && merged.changes.is_empty());
    Ok(())
}
