"""Computer Use in a newly started Blender window. No OS input or desktop capture."""
import json
import math
from pathlib import Path

import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d

ROOT = Path(__file__).resolve().parent
KEYS = {"front": "NUMPAD_1", "top": "NUMPAD_7", "right": "NUMPAD_3",
        "perspective": "NUMPAD_5", "frameAll": "HOME", "frameSelected": "NUMPAD_PERIOD",
        "selectAll": "A", "deselect": "A"}
DIGITS = dict(zip("0123456789.-", "ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE PERIOD MINUS".split()))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def events(win, area, region, request):
    action = request["action"]
    center = (region.x + region.width // 2, region.y + region.height // 2)

    def point(x, y):
        require(type(x) is int and type(y) is int, "需要视口像素坐标")
        x, y = area.x + x, area.y + area.height - 1 - y
        require(region.x + 16 <= x < region.x + region.width - 16 and
                region.y + 16 <= y < region.y + region.height - 16, "坐标超出可用视口")
        return x, y

    def send(key, value, pos, **kwargs):
        win.event_simulate(type=key, value=value, x=pos[0], y=pos[1], **kwargs)

    def press(key, pos=center, **kwargs):
        send(key, "PRESS", pos, **kwargs)
        kwargs.pop("unicode", None)
        send(key, "RELEASE", pos, **kwargs)

    if action == "key":
        key = request.get("key")
        if key in KEYS:
            send("MOUSEMOVE", "NOTHING", center)
            press(KEYS[key], alt=key == "deselect")
        else:
            axis, amount = request.get("axis"), request.get("amount")
            require(key in ("G","R","S") and axis in ("X","Y","Z") and
                    type(amount) in (int, float) and -360 <= amount <= 360, "需要有效的按键、轴与数值")
            require(any(o.select_get() for o in win.scene.objects), "请先选中物体")
            send("MOUSEMOVE", "NOTHING", center)
            press(key)
            press(axis)
            for c in f"{amount:.4f}".rstrip("0").rstrip("."):
                press(DIGITS[c], unicode=c)
            press("RET")
    elif action == "scroll":
        steps = request.get("steps")
        require(type(steps) is int and 1 <= abs(steps) <= 8, "滚轮步数须为 ±1 到 ±8")
        send("MOUSEMOVE", "NOTHING", center)
        for _ in range(abs(steps)):
            send("WHEELUPMOUSE" if steps > 0 else "WHEELDOWNMOUSE", "PRESS", center)
    elif action == "click":
        pos = point(request.get("x"), request.get("y"))
        send("MOUSEMOVE", "NOTHING", pos)
        press("LEFTMOUSE", pos)
    elif action == "drag":
        pos = point(request.get("x"), request.get("y"))
        end = point(request.get("toX"), request.get("toY"))
        send("MOUSEMOVE", "NOTHING", pos)
        send("MIDDLEMOUSE", "PRESS", pos)
        for i in range(1, 9):
            send("MOUSEMOVE", "NOTHING", tuple(round(a+(b-a)*i/8) for a,b in zip(pos,end)))
        send("MIDDLEMOUSE", "RELEASE", end)
    else:
        raise ValueError("不支持的视口操作")


def capture(area, region, parts):
    space = area.spaces.active
    (ROOT / "viewport.png").unlink(missing_ok=True)
    result = bpy.ops.screen.screenshot_area(filepath=str(ROOT / "viewport.png"), check_existing=False)
    require("FINISHED" in result, "视口截图失败")
    objects = []
    for obj in parts:
        center = location_3d_to_region_2d(region, space.region_3d, obj.matrix_world.translation)
        pixel = None
        if center is not None:
            pixel = [round(center[0] + region.x - area.x),
                     round(area.height - 1 - (center[1] + region.y - area.y))]
        objects.append({"name":obj.name, "center":pixel, "selected":obj.select_get(),
                        "position":[round(v, 4) for v in obj.location],
                        "rotation":[round(math.degrees(v), 4) for v in obj.rotation_euler],
                        "size":[round(v, 4) for v in obj.scale]})
    view = space.region_3d
    return {"width":area.width, "height":area.height, "objects":objects,
            "distance":round(view.view_distance,4),
            "view":[round(v,4) for v in view.view_rotation]}


def start(parts, reply, export):
    prefs = bpy.context.preferences
    prefs.view.show_splash = False
    prefs.view.smooth_view = 0
    prefs.filepaths.use_auto_save_temporary_files = False
    prefs.use_preferences_save = False
    win = bpy.context.window
    area = next(a for a in win.screen.areas if a.type == "VIEW_3D")
    region = next(r for r in area.regions if r.type == "WINDOW")
    scene = win.scene
    space = area.spaces.active
    space.shading.color_type = 'MATERIAL'
    space.show_gizmo = False
    space.show_region_toolbar = False
    space.show_region_ui = False
    space.overlay.show_cursor = False
    first = True
    redraw = False
    layout = None

    def tick():
        nonlocal first, redraw, layout
        path = ROOT / "action.json"
        if not (first or redraw or path.is_file()):
            return .08
        try:
            request = {}
            if not (first or redraw):
                request = json.loads(path.read_text(encoding="utf8"))
                path.unlink()
                require(request.keys() <= {"action", "frame", "key", "axis", "amount",
                                           "x", "y", "toX", "toY", "steps", "format"}, "不支持的视口参数")
            require(not bpy.data.filepath and len(bpy.context.window_manager.windows) == 1 and
                    win.scene == scene and area.type == "VIEW_3D" and area.spaces.active == space and
                    space.shading.type == 'SOLID' and space.shading.color_type == 'MATERIAL' and
                    len(scene.objects) == len(parts) and all(o.name in scene.objects for o in parts),
                    "Blender 窗口或场景已改变，请重新创建草稿")
            with bpy.context.temp_override(window=win, area=area, region=region):
                require(bpy.context.mode == 'OBJECT', "请返回物体模式")
                current = (area.x, area.y, area.width, area.height)
                if first:
                    first = False
                    bpy.ops.view3d.view_all(center=False)
                elif redraw or request.get("action") == "screenshot":
                    redraw = False
                    layout = current
                    reply(capture(area, region, parts))
                    return .08
                elif request.get("action") == "export":
                    reply(export(parts, request["format"]))
                    return .08
                else:
                    require(current == layout, "视口已调整，请重新截图")
                    events(win, area, region, request)
                area.tag_redraw()
                redraw = True
                return .35
        except ValueError as error:
            reply({"error": str(error)[:200]})
        except Exception as error:
            reply({"error": "视口操作失败 · " + type(error).__name__})
        first = redraw = False
        return .08

    bpy.app.timers.register(tick, first_interval=.55)
