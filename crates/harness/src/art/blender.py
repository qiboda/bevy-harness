"""Bundled Blender worker. Scene descriptions are data, never Python source."""
import json
import math
from pathlib import Path

import bpy
from mathutils import Vector

ROOT = Path(__file__).resolve().parent
TRANSFORMS = {"size", "position", "rotation"}
FIELDS = TRANSFORMS | {"shape", "name", "color", "roughness", "metallic", "smooth",
                       "bevel", "segments", "vertices", "faces", "keyframes"}


def reply(result):
    path = ROOT / "reply.tmp"
    path.write_text(json.dumps(result, allow_nan=False), encoding="utf8")
    path.replace(ROOT / "reply.json")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value, low, high):
    require(type(value) in (int, float) and low <= value <= high, f"数值须在 {low} 到 {high} 之间")
    return value


def vector(value, low=-10000, high=10000):
    require(type(value) is list and len(value) == 3, "向量需要 3 个数")
    return [number(v, low, high) for v in value]


def transform(obj, props, frame=None):
    for key, attr in [("position", "location"), ("rotation", "rotation_euler"), ("size", "scale")]:
        if key not in props:
            continue
        values = vector(props[key], 0.0001 if key == "size" else -10000)
        if key == "rotation":
            values = list(map(math.radians, values))
        setattr(obj, attr, values)
        if frame is not None:
            obj.keyframe_insert(data_path=attr, frame=frame)


def geometry(desc):
    shape = desc.get("shape")
    segments = desc.get("segments", 16)
    require(type(segments) is int and 3 <= segments <= 64, "segments 需要 3 到 64 的整数")
    if shape == "box":
        bpy.ops.mesh.primitive_cube_add(size=1)
    elif shape == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(radius=.5, segments=segments, ring_count=max(3, segments // 2))
    elif shape == "ico":
        bpy.ops.mesh.primitive_ico_sphere_add(radius=.5, subdivisions=2)
    elif shape == "torus":
        bpy.ops.mesh.primitive_torus_add(major_segments=segments, minor_segments=10,
                                         major_radius=.375, minor_radius=.125)
    elif shape == "cone":
        bpy.ops.mesh.primitive_cone_add(vertices=segments, radius1=.5, radius2=0, depth=1)
    elif shape == "cylinder":
        bpy.ops.mesh.primitive_cylinder_add(vertices=segments, radius=.5, depth=1)
    elif shape == "mesh":
        vertices, faces = desc.get("vertices"), desc.get("faces")
        require(type(vertices) is list and 3 <= len(vertices) <= 4096 and
                type(faces) is list and 1 <= len(faces) <= 4096, "自定义网格需要 vertices 和 faces")
        for face in faces:
            require(type(face) is list and 3 <= len(face) <= 8 and
                    all(type(i) is int and 0 <= i < len(vertices) for i in face) and
                    len(set(face)) == len(face), "面索引无效")
        mesh = bpy.data.meshes.new("Mesh")
        mesh.from_pydata([vector(v) for v in vertices], [], faces)
        require(not mesh.validate(), "请检查网格顶点和面")
        obj = bpy.data.objects.new("Mesh", mesh)
        bpy.context.collection.objects.link(obj)
        return obj
    else:
        raise ValueError("不支持的 shape")
    return bpy.context.object


def material(desc):
    color = desc.get("color", "#9dd5c4")
    require(type(color) is str and len(color) == 7 and color[0] == "#" and
            all(c in "0123456789ABCDEFabcdef" for c in color[1:]), "请使用 #RRGGBB 颜色")
    def linear(x):
        return x / 12.92 if x <= .04045 else ((x + .055) / 1.055) ** 2.4
    rgba = [linear(int(color[n:n+2], 16) / 255) for n in (1, 3, 5)] + [1.0]
    mat = bpy.data.materials.new(color)
    mat.diffuse_color = rgba
    mat.use_nodes = True
    shader = next(n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    shader.inputs["Base Color"].default_value = rgba
    shader.inputs["Metallic"].default_value = number(desc.get("metallic", 0), 0, 1)
    shader.inputs["Roughness"].default_value = number(desc.get("roughness", .65), 0, 1)
    return mat


def build(objects):
    scene = bpy.context.scene
    for obj in list(scene.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    scene.render.fps = 24
    scene.frame_end = 1
    parts = []
    for desc in objects:
        require(type(desc) is dict and desc.keys() <= FIELDS, "无效的物体属性")
        obj = geometry(desc)
        label = desc.get("name", obj.name)
        require(type(label) is str and 1 <= len(label) <= 48 and label.isprintable(), "物体名无效")
        obj.name = label
        obj.data.materials.append(material(desc))
        if desc.get("smooth") is True:
            for poly in obj.data.polygons:
                poly.use_smooth = True
        bevel = number(desc.get("bevel", 0), 0, 1)
        if bevel:
            mod = obj.modifiers.new("Bevel", 'BEVEL')
            mod.width, mod.segments = bevel, 2
        transform(obj, desc)
        keys = desc.get("keyframes", [])
        require(type(keys) is list and len(keys) <= 32, "单个物体最多 32 个关键帧")
        for key in keys:
            require(type(key) is dict and key.keys() <= TRANSFORMS | {"frame"}, "关键帧格式无效")
            frame = key.get("frame")
            require(type(frame) is int and 1 <= frame <= 600, "帧号须在 1 到 600 之间")
            transform(obj, key, frame)
            scene.frame_end = max(scene.frame_end, frame)
        parts.append(obj)
    scene.frame_set(1)
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = parts[0]
    bpy.context.view_layer.update()
    return parts


def sprite(parts):
    scene = bpy.context.scene
    bounds = [obj.matrix_world @ Vector(v) for obj in parts for v in obj.bound_box]
    center = Vector([(min(axis)+max(axis))/2 for axis in zip(*bounds)])
    radius = max(.01, max((p-center).length for p in bounds))
    bpy.ops.object.camera_add(location=center + Vector((3, -4, 3)) * radius)
    camera = bpy.context.object
    camera.rotation_euler = (center-camera.location).to_track_quat('-Z', 'Y').to_euler()
    camera.data.type = 'ORTHO'
    camera.data.ortho_scale = radius * 2.18
    camera.data.clip_start, camera.data.clip_end = radius * .01, radius * 20
    scene.camera = camera
    bpy.ops.object.light_add(type='SUN', location=center + Vector((-3, -4, 6)) * radius)
    sun = bpy.context.object
    sun.rotation_euler = (center-sun.location).to_track_quat('-Z', 'Y').to_euler()
    sun.data.energy = 3.0
    scene.world.color = (.55, .55, .55)
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 8
    scene.cycles.use_denoising = False
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.filepath = str(ROOT / "result.png")
    bpy.ops.render.render(write_still=True)


def export(parts, fmt):
    if fmt == "png":
        sprite(parts)
    else:
        require(fmt == "glb", "不支持的导出格式")
        bpy.ops.object.select_all(action='DESELECT')
        for obj in parts:
            obj.select_set(True)
        result = bpy.ops.export_scene.gltf(
            filepath=str(ROOT / "result.glb"), export_format='GLB', use_selection=True,
            export_apply=True, export_yup=True, export_animations=bpy.context.scene.frame_end > 1)
        require("FINISHED" in result, "GLB 导出失败")
    return {"objects": len(parts), "frames": bpy.context.scene.frame_end, "format": fmt}


def main():
    scene = json.loads((ROOT / "scene.json").read_text(encoding="utf8"))
    parts = build(scene["objects"])
    if bpy.app.background:
        reply(export(parts, scene["format"]))
    else:
        import sys
        sys.path.insert(0, str(ROOT))
        import viewport
        viewport.start(parts, reply, export)


try:
    main()
except ValueError as error:
    reply({"error": str(error)[:200]})
except Exception as error:
    reply({"error": "创建美术资产失败 · " + type(error).__name__})
