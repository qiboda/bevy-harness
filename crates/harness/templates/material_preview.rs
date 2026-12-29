//! Windowless Bevy material viewer. Harness stages assets once per revision.
use bevy::{
    app::PluginsState,
    asset::{LoadState, RecursiveDependencyLoadState, uuid_handle},
    camera::{RenderTarget, primitives::MeshAabb},
    core_pipeline::tonemapping::Tonemapping,
    gltf::GltfLoaderSettings,
    image::{ImageAddressMode, ImageSampler, ImageSamplerDescriptor},
    math::Affine2,
    mesh::{MeshVertexBufferLayoutRef, VertexAttributeValues},
    pbr::{MATERIAL_BIND_GROUP_INDEX, MaterialPipeline, MaterialPipelineKey},
    prelude::*,
    reflect::TypePath,
    render::{
        RenderApp, RenderPlugin,
        pipelined_rendering::PipelinedRenderingPlugin,
        render_asset::RenderAssets,
        render_resource::{
            AsBindGroup, BufferDescriptor, BufferUsages, CachedPipelineState,
            CommandEncoderDescriptor, MapMode, PipelineCache, PollType, RenderPipelineDescriptor,
            SpecializedMeshPipelineError, TexelCopyBufferInfo, TexelCopyBufferLayout,
            TextureFormat, TextureUsages,
        },
        renderer::{RenderDevice, RenderQueue},
        texture::GpuImage,
    },
    shader::{ShaderCacheError, ValidateShader},
    window::ExitCondition,
};
use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageReader,
    codecs::png::{CompressionType, FilterType, PngEncoder},
};
use serde::Deserialize;
use std::{
    collections::HashMap,
    error::Error,
    fs,
    io::{self, BufRead, Write},
    path::Path,
    time::{Duration, Instant},
};

type PreviewResult<T> = Result<T, Box<dyn Error>>;

#[derive(Deserialize)]
struct Request {
    revision: u64,
    spec: Preview,
}

fn one() -> f32 {
    1.0
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    shape: String,
    material_index: Option<usize>,
    yaw: f32,
    #[serde(default)]
    pitch: f32,
    #[serde(default = "one")]
    zoom: f32,
    light: String,
    base_color: String,
    metallic: f32,
    roughness: f32,
    uv_scale: f32,
    base_texture: Option<String>,
    normal_texture: Option<String>,
    metallic_roughness_texture: Option<String>,
    occlusion_texture: Option<String>,
    emissive_texture: Option<String>,
    shader: Option<String>,
    gltf: Option<ModelSettings>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelSettings {
    alpha_mode: String,
    alpha: f32,
    alpha_cutoff: f32,
    emissive: [f32; 3],
    normal_scale: f32,
}

#[derive(Asset, TypePath, AsBindGroup, Debug, Clone)]
#[bind_group_data(FragmentKind)]
struct FragmentMaterial {
    kind: FragmentKind,
    #[uniform(0)]
    color: LinearRgba,
    #[texture(1)]
    #[sampler(2)]
    texture: Option<Handle<Image>>,
}

// Bevy tracks resolved WESL imports by shader handle. A WGSL shader must
// never reuse that handle, even when both use the same material layout.
#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
enum FragmentKind {
    Wgsl,
    Wesl,
}

impl FragmentKind {
    fn handle(self) -> Handle<Shader> {
        match self {
            Self::Wgsl => uuid_handle!("9f4de2c4-d5e6-4811-acda-f01c7c0a0283"),
            Self::Wesl => uuid_handle!("83007199-4166-48fe-b1fd-17157cdfe201"),
        }
    }
}

impl From<&FragmentMaterial> for FragmentKind {
    fn from(value: &FragmentMaterial) -> Self {
        value.kind
    }
}

impl Material for FragmentMaterial {
    fn specialize(
        _: &MaterialPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        _: &MeshVertexBufferLayoutRef,
        key: MaterialPipelineKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        if let Some(fragment) = &mut descriptor.fragment {
            fragment.shader = key.bind_group_data.handle();
        }
        Ok(())
    }
}

// Register sources directly. A shader import can only resolve against staged
// modules and Bevy's embedded libraries, never a path on the user's filesystem.
fn fragment(shaders: &mut Assets<Shader>, dir: &Path, name: &str) -> PreviewResult<FragmentKind> {
    let path = |name: &str| {
        format!(
            "preview_{}/{}",
            dir.file_name().unwrap().to_string_lossy(),
            name
        )
    };
    let mut shader = match name {
        "shader.wgsl" => Shader::from_wgsl(
            fs::read_to_string(dir.join(name))?.replace(
                "#{MATERIAL_BIND_GROUP}",
                &MATERIAL_BIND_GROUP_INDEX.to_string(),
            ),
            path(name),
        ),
        "shader.wesl" => {
            let mut shader = Shader::from_wesl(fs::read_to_string(dir.join(name))?, path(name));
            for entry in fs::read_dir(dir)? {
                let entry = entry?;
                let filename = entry.file_name();
                let Some(module) = filename.to_str().filter(|s| *s != name) else {
                    continue;
                };
                let Some(stem) = module.strip_suffix(".wesl") else {
                    continue;
                };
                if !entry.file_type()?.is_file()
                    || stem.is_empty()
                    || !stem.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    || shader.file_dependencies.len() >= 16
                {
                    return Err("无效的 WESL 模块名或模块数超过 16 个".into());
                }
                let mut import = Shader::from_wesl(fs::read_to_string(entry.path())?, path(module));
                import.validate_shader = ValidateShader::Enabled;
                shader.file_dependencies.push(shaders.add(import));
            }
            shader
        }
        _ => return Err("不支持的片元着色器".into()),
    };
    shader.validate_shader = ValidateShader::Enabled;
    let kind = if name == "shader.wesl" {
        FragmentKind::Wesl
    } else {
        FragmentKind::Wgsl
    };
    shaders.insert(kind.handle().id(), shader)?;
    Ok(kind)
}

fn check_size((w, h): (u32, u32)) -> PreviewResult<u64> {
    let pixels = u64::from(w) * u64::from(h);
    if w > 8192 || h > 8192 || pixels > 4096 * 4096 {
        return Err("贴图单边不能超过 8192 像素，总像素数不能超过 4096 × 4096".into());
    }
    Ok(pixels)
}

fn texture(
    images: &mut Assets<Image>,
    dir: &Path,
    file: Option<&str>,
    srgb: bool,
) -> PreviewResult<Option<Handle<Image>>> {
    let Some(name) = file else { return Ok(None) };
    if Path::new(name).file_name().and_then(|s| s.to_str()) != Some(name) {
        return Err("贴图路径无效".into());
    }
    let decoder = ImageReader::open(dir.join(name))?.into_decoder()?;
    check_size(decoder.dimensions())?;
    let pixels = DynamicImage::from_decoder(decoder)?.into_rgba8();
    let mut image = Image::from_dynamic(DynamicImage::ImageRgba8(pixels), srgb, default());
    image.sampler = ImageSampler::Descriptor(ImageSamplerDescriptor {
        address_mode_u: ImageAddressMode::Repeat,
        address_mode_v: ImageAddressMode::Repeat,
        ..ImageSamplerDescriptor::linear()
    });
    Ok(Some(images.add(image)))
}

// Keep the original values for restoring the old selection when switching slots.
// A single glTF material can have two handles when a node has negative scale.
struct Slot {
    index: Option<usize>,
    handle: Handle<StandardMaterial>,
    original: StandardMaterial,
}

struct Subject {
    revision: u64,
    root: Entity,
    fit: Transform,
    materials: Vec<Slot>,
    custom: Option<Handle<FragmentMaterial>>,
    last: Option<Preview>,
}

fn primitive(p: &Preview) -> PreviewResult<Mesh> {
    // Positive uniform UV scaling leaves tangent directions unchanged. Keep an
    // unmodified CPU mesh so changing a custom shader's tiling is inexpensive.
    static SPHERE: std::sync::LazyLock<Mesh> = std::sync::LazyLock::new(|| {
        Sphere::new(1.0)
            .mesh()
            .uv(128, 64)
            .with_generated_tangents()
            .expect("Bevy UV sphere has positions, normals and UVs")
    });
    let mut mesh = match p.shape.as_str() {
        "sphere" => SPHERE.clone(),
        "cube" => Mesh::from(Cuboid::new(1.35, 1.35, 1.35)).with_generated_tangents()?,
        "plane" => Mesh::from(Rectangle::new(2.04, 2.04)).with_generated_tangents()?,
        _ => return Err("不支持的预览形状".into()),
    };
    // StandardMaterial has a UV transform. Custom fragments read the mesh UVs directly.
    if p.shader.is_some()
        && let Some(VertexAttributeValues::Float32x2(uv)) = mesh.attribute_mut(Mesh::ATTRIBUTE_UV_0)
    {
        for point in uv {
            *point = (Vec2::from(*point) * p.uv_scale).to_array();
        }
    }
    Ok(mesh)
}

fn load_primitive(
    world: &mut World,
    revision: u64,
    dir: &Path,
    p: &Preview,
) -> PreviewResult<Subject> {
    let mesh = Mesh3d(world.resource_mut::<Assets<Mesh>>().add(primitive(p)?));
    let mut images = world.resource_mut::<Assets<Image>>();
    let mut load = |file: &Option<String>, srgb| texture(&mut images, dir, file.as_deref(), srgb);
    let base = load(&p.base_texture, true)?;
    let mut materials = Vec::new();
    let mut custom = None;
    let root = if let Some(name) = &p.shader {
        let kind = fragment(&mut world.resource_mut::<Assets<Shader>>(), dir, name)?;
        let material = world
            .resource_mut::<Assets<FragmentMaterial>>()
            .add(FragmentMaterial {
                kind,
                color: LinearRgba::WHITE,
                texture: base,
            });
        custom = Some(material.clone());
        world.spawn((mesh, MeshMaterial3d(material))).id()
    } else {
        let mut original = StandardMaterial {
            base_color_texture: base,
            normal_map_texture: load(&p.normal_texture, false)?,
            metallic_roughness_texture: load(&p.metallic_roughness_texture, false)?,
            occlusion_texture: load(&p.occlusion_texture, false)?,
            emissive_texture: load(&p.emissive_texture, true)?,
            emissive: if p.emissive_texture.is_some() {
                LinearRgba::WHITE
            } else {
                LinearRgba::BLACK
            },
            ..default()
        };
        if let Some(model) = &p.gltf {
            original.base_color.set_alpha(model.alpha);
            original.alpha_mode = match model.alpha_mode.as_str() {
                "BLEND" => AlphaMode::Blend,
                "MASK" => AlphaMode::Mask(model.alpha_cutoff),
                _ => AlphaMode::Opaque,
            };
            let [r, g, b] = model.emissive;
            original.emissive = LinearRgba::rgb(r, g, b);
            original.normal_map_scale = model.normal_scale;
        }
        let handle = world
            .resource_mut::<Assets<StandardMaterial>>()
            .add(original.clone());
        materials.push(Slot {
            index: None,
            handle: handle.clone(),
            original,
        });
        world.spawn((mesh, MeshMaterial3d(handle))).id()
    };
    Ok(Subject {
        revision,
        root,
        fit: Transform::IDENTITY,
        materials,
        custom,
        last: None,
    })
}

fn load_model(app: &mut App, revision: u64, dir: &Path) -> PreviewResult<Subject> {
    // The host externalizes all glTF images. Bound decoded pixels before the
    // loader fans out to parallel image decoders.
    let mut pixels = 0;
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("png" | "jpg" | "jpeg" | "webp")
        ) {
            pixels += check_size(ImageReader::open(path)?.into_dimensions()?)?;
            if pixels > 5 * 4096 * 4096 {
                return Err("模型贴图解码后总像素数超过限制".into());
            }
        }
    }
    let server = app.world().resource::<AssetServer>().clone();
    let handle: Handle<Gltf> = server
        .load_builder()
        .with_settings(|s: &mut GltfLoaderSettings| {
            s.load_cameras = false;
            s.load_lights = false;
            s.load_animations = false;
        })
        .load(format!("{revision}/model.gltf"));
    let start = Instant::now();
    while !server.is_loaded_with_dependencies(handle.id()) {
        if let LoadState::Failed(error) = server.load_state(handle.id()) {
            return Err(format!("加载 glTF 失败 · {error}").into());
        }
        if let RecursiveDependencyLoadState::Failed(error) =
            server.recursive_dependency_load_state(handle.id())
        {
            return Err(format!("加载模型依赖失败 · {error}").into());
        }
        if start.elapsed() > Duration::from_secs(25) {
            return Err("等待模型加载超时".into());
        }
        app.update();
        std::thread::sleep(Duration::from_millis(2));
    }
    let gltf = app
        .world()
        .resource::<Assets<Gltf>>()
        .get(&handle)
        .ok_or("未找到 glTF 数据")?;
    let scene = gltf
        .default_scene
        .as_ref()
        .or(gltf.scenes.first())
        .ok_or("模型没有场景")?
        .clone();
    let indexes: HashMap<_, _> = gltf
        .meshes
        .iter()
        .flat_map(|mesh| &mesh.primitives)
        .map(|part| (part.mesh.id(), part.material))
        .collect();
    // Use the native scene hierarchy so nested transforms, skinning and material
    // variants are handled identically to a game. The asset is already loaded.
    let root = app.world_mut().spawn(WorldAssetRoot(scene)).id();
    app.update();
    let world = app.world_mut();
    let mut meshes =
        world.query::<(&Mesh3d, &MeshMaterial3d<StandardMaterial>, &GlobalTransform)>();
    let mut materials = HashMap::new();
    let mut min = Vec3::splat(f32::INFINITY);
    let mut max = Vec3::splat(f32::NEG_INFINITY);
    for (mesh, material, transform) in meshes.iter(world) {
        let Some(index) = indexes.get(&mesh.id()) else {
            continue;
        };
        if let Some(bounds) = world
            .resource::<Assets<Mesh>>()
            .get(&mesh.0)
            .and_then(MeshAabb::get_aabb)
        {
            let affine = transform.affine();
            let center: Vec3 = affine.transform_point3a(bounds.center).into();
            let extent: Vec3 = (affine.matrix3.abs() * bounds.half_extents).into();
            min = min.min(center - extent);
            max = max.max(center + extent);
        }
        if let Some(original) = world
            .resource::<Assets<StandardMaterial>>()
            .get(&material.0)
        {
            materials.entry(material.id()).or_insert_with(|| Slot {
                index: *index,
                handle: material.0.clone(),
                original: original.clone(),
            });
        }
    }
    let size = (max - min).max_element();
    if !size.is_finite() || size <= 0.0 || materials.is_empty() {
        world.despawn(root);
        return Err("默认场景没有可显示的网格或材质".into());
    }
    let scale = 1.83 / size;
    let fit =
        Transform::from_scale(Vec3::splat(scale)).with_translation(-(max + min) * (scale * 0.5));
    Ok(Subject {
        revision,
        root,
        fit,
        materials: materials.into_values().collect(),
        custom: None,
        last: None,
    })
}

impl Subject {
    fn apply(&mut self, world: &mut World, p: Preview) -> PreviewResult<bool> {
        let last = self.last.as_ref();
        let model = p.shape == "model";
        let selected = if model {
            let index = p.material_index.ok_or("未指定模型材质")?;
            if !self.materials.iter().any(|m| m.index == Some(index)) {
                return Err("默认场景中未使用该材质，请选其他材质或切换到材质球".into());
            }
            Some(index)
        } else {
            None
        };
        let mesh_changed = last.is_some_and(|old| {
            !model
                && (p.shape != old.shape || (self.custom.is_some() && p.uv_scale != old.uv_scale))
        });
        if mesh_changed {
            let handle = world.resource_mut::<Assets<Mesh>>().add(primitive(&p)?);
            world.entity_mut(self.root).insert(Mesh3d(handle));
        }
        let yaw = p.yaw.to_radians();
        let pitch = p.pitch.to_radians();
        let pose = match p.shape.as_str() {
            // Bevy UV spheres have poles along Z. Move the poles to Y.
            "sphere" => Transform::from_rotation(
                Quat::from_rotation_x(pitch)
                    * Quat::from_rotation_y(yaw)
                    * Quat::from_rotation_x(-std::f32::consts::FRAC_PI_2),
            ),
            "cube" => Transform::from_rotation(
                Quat::from_rotation_x(pitch + 0.30) * Quat::from_rotation_y(yaw - 0.54),
            ),
            "plane" => {
                Transform::from_rotation(Quat::from_rotation_x(pitch) * Quat::from_rotation_z(yaw))
                    .with_scale(Vec3::splat(1.0 / (yaw.cos().abs() + yaw.sin().abs())))
            }
            "model" => {
                Transform::from_rotation(Quat::from_rotation_x(pitch) * Quat::from_rotation_y(yaw))
                    .mul_transform(self.fit)
            }
            _ => return Err("不支持的预览形状".into()),
        };
        world.entity_mut(self.root).insert(pose);

        if last.is_none_or(|old| {
            old.material_index != p.material_index
                || old.base_color != p.base_color
                || old.roughness != p.roughness
                || old.metallic != p.metallic
                || old.uv_scale != p.uv_scale
        }) {
            let color = Srgba::hex(&p.base_color)?;
            if let Some(handle) = &self.custom {
                world
                    .resource_mut::<Assets<FragmentMaterial>>()
                    .get_mut(handle)
                    .ok_or("着色器材质未就绪")?
                    .color = color.into();
            } else {
                let mut assets = world.resource_mut::<Assets<StandardMaterial>>();
                for m in &self.materials {
                    if m.index == selected {
                        let mut value = assets.get_mut(&m.handle).ok_or("材质未就绪")?;
                        value.base_color = color.with_alpha(m.original.base_color.alpha()).into();
                        value.metallic = p.metallic;
                        value.perceptual_roughness = p.roughness;
                        value.uv_transform =
                            m.original.uv_transform * Affine2::from_scale(Vec2::splat(p.uv_scale));
                    } else if last.is_some_and(|old| m.index == old.material_index) {
                        assets.insert(m.handle.id(), m.original.clone())?;
                    }
                }
            }
        }
        let cold = last.is_none() || mesh_changed;
        self.last = Some(p);
        Ok(cold)
    }
}

struct Studio {
    target: Handle<Image>,
    camera: Entity,
    lights: [Entity; 2],
    subject: Option<Subject>,
}

impl Studio {
    fn new(world: &mut World) -> Self {
        let mut images = world.resource_mut::<Assets<Image>>();
        let mut target = Image::new_target_texture(640, 640, TextureFormat::Rgba8UnormSrgb, None);
        target.texture_descriptor.usage |= TextureUsages::COPY_SRC;
        let target = images.add(target);
        let environment = EnvironmentMapLight::hemispherical_gradient(
            &mut images,
            Color::srgb(0.87, 0.9, 1.0),
            Color::srgb(0.46, 0.51, 0.59),
            Color::srgb(0.23, 0.22, 0.25),
        )
        .with_intensity(530.0);
        let mut light = |position, intensity, radius| {
            world
                .spawn((
                    PointLight {
                        intensity,
                        radius,
                        ..default()
                    },
                    Transform::from_translation(position),
                ))
                .id()
        };
        let key = light(Vec3::new(-2.5, 3.1, 2.8), 360_000.0, 1.2);
        light(Vec3::new(3.0, 0.1, 2.2), 74_000.0, 1.0);
        let rim = light(Vec3::new(1.7, 2.0, -2.5), 370_000.0, 0.8);
        let camera = world
            .spawn((
                Camera3d::default(),
                RenderTarget::Image(target.clone().into()),
                Transform::from_xyz(0.0, 0.0, 4.8),
                environment,
                Tonemapping::KhronosPbrNeutral,
            ))
            .id();
        Self {
            target,
            camera,
            lights: [key, rim],
            subject: None,
        }
    }

    fn render(&mut self, app: &mut App, request: Request) -> PreviewResult<()> {
        let Request { revision, spec } = request;
        if self
            .subject
            .as_ref()
            .is_none_or(|subject| subject.revision != revision)
        {
            if let Some(old) = self.subject.take() {
                app.world_mut().despawn(old.root);
            }
            let dir = Path::new("assets").join(revision.to_string());
            self.subject = Some(if spec.shape == "model" {
                load_model(app, revision, &dir)?
            } else {
                load_primitive(app.world_mut(), revision, &dir, &spec)?
            });
        }
        let color = match spec.light.as_str() {
            "warm" => Color::srgb(1.0, 0.77, 0.55),
            "cool" => Color::srgb(0.59, 0.78, 1.0),
            _ => Color::srgb(1.0, 0.98, 0.94),
        };
        let world = app.world_mut();
        for light in self.lights {
            world.get_mut::<PointLight>(light).unwrap().color = color;
        }
        world
            .entity_mut(self.camera)
            .insert(Projection::Perspective(PerspectiveProjection {
                fov: 2.0 * (14.0_f32.to_radians().tan() / spec.zoom).atan(),
                ..default()
            }));
        let cold = self.subject.as_mut().unwrap().apply(world, spec)?;
        capture(app, &self.target, cold)
    }
}

fn capture(app: &mut App, target: &Handle<Image>, cold: bool) -> PreviewResult<()> {
    let mut ready = 0;
    for _ in 0..180 {
        app.update();
        let world = app.sub_app(RenderApp).world();
        let cache = world.resource::<PipelineCache>();
        for pipeline in cache.pipelines() {
            if let CachedPipelineState::Err(
                error @ (ShaderCacheError::ProcessShaderError(_)
                | ShaderCacheError::CreateShaderModule(_)),
            ) = &pipeline.state
            {
                return Err(error.to_string().into());
            }
        }
        ready = if cache.waiting_pipelines().next().is_none() {
            ready + 1
        } else {
            0
        };
        if ready >= if cold { 3 } else { 1 } {
            return readback(world, target);
        }
    }
    Err("等待 Bevy 渲染超时，请检查着色器导入和图形设备".into())
}

// The render sub-app runs synchronously. Read its finished target directly so
// an interactive edit needs no extra frames just to deliver a screenshot.
fn readback(world: &World, target: &Handle<Image>) -> PreviewResult<()> {
    let image = world
        .resource::<RenderAssets<GpuImage>>()
        .get(target)
        .ok_or("预览纹理未就绪")?;
    let device = world.resource::<RenderDevice>();
    let size = image.texture_descriptor.size;
    let stride = size.width * 4;
    // 640 RGBA8 pixels per row already meets wgpu's 256-byte alignment.
    let buffer = device.create_buffer(&BufferDescriptor {
        label: None,
        size: u64::from(stride) * u64::from(size.height),
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&CommandEncoderDescriptor::default());
    encoder.copy_texture_to_buffer(
        image.texture.as_image_copy(),
        TexelCopyBufferInfo {
            buffer: &buffer,
            layout: TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(stride),
                rows_per_image: None,
            },
        },
        size,
    );
    world.resource::<RenderQueue>().submit([encoder.finish()]);
    let (send, recv) = std::sync::mpsc::sync_channel(1);
    let slice = buffer.slice(..);
    slice.map_async(MapMode::Read, move |result| {
        let _ = send.send(result);
    });
    device.poll(PollType::wait_indefinitely())?;
    recv.recv_timeout(Duration::from_secs(5))??;
    let mapped = slice.get_mapped_range()?;
    let pixels = image::RgbaImage::from_raw(size.width, size.height, mapped.to_vec())
        .ok_or("预览目标尺寸无效")?;
    drop(mapped);
    buffer.unmap();
    let pixels = DynamicImage::ImageRgba8(pixels).into_rgb8();
    if pixels
        .as_chunks::<3>()
        .0
        .iter()
        .all(|p| p == &pixels.as_raw()[..3])
    {
        return Err("材质预览为空，请检查贴图和着色器的输出及绑定".into());
    }
    let mut file = io::BufWriter::new(fs::File::create("preview.png")?);
    PngEncoder::new_with_quality(&mut file, CompressionType::Fast, FilterType::Sub).write_image(
        &pixels,
        size.width,
        size.height,
        ExtendedColorType::Rgb8,
    )?;
    file.flush()?;
    Ok(())
}

fn main() -> PreviewResult<()> {
    let mut app = App::new();
    app.add_plugins(
        DefaultPlugins
            .set(WindowPlugin {
                primary_window: None,
                exit_condition: ExitCondition::DontExit,
                ..default()
            })
            .set(RenderPlugin {
                synchronous_pipeline_compilation: true,
                ..default()
            })
            .disable::<PipelinedRenderingPlugin>(),
    )
    .insert_resource(ClearColor(Color::srgb_u8(40, 45, 54)))
    .add_plugins(MaterialPlugin::<FragmentMaterial>::default());
    while app.plugins_state() == PluginsState::Adding {
        bevy::tasks::tick_global_task_pools_on_main_thread();
    }
    app.finish();
    app.cleanup();
    let mut studio = Studio::new(app.world_mut());
    // No app.update() or GPU work while blocked on stdin. Never treat the
    // previous frame on disk as a successful response to a failed request.
    for line in io::stdin().lock().lines() {
        let line = line?;
        let (revision, error) = match serde_json::from_str::<Request>(&line) {
            Ok(request) => (
                request.revision,
                studio
                    .render(&mut app, request)
                    .err()
                    .map(|e| e.to_string()),
            ),
            Err(error) => (0, Some(format!("无效的预览请求 · {error}"))),
        };
        let reply = serde_json::json!({ "revision": revision, "error": error });
        println!("HARNESS_FRAME {reply}");
        io::stdout().flush()?;
    }
    Ok(())
}
