"""Initialize AE's native Layer Styles submenu without selecting a style command."""
import ctypes as c
from ctypes import wintypes as w
from pathlib import Path
import sys
import time

u = c.WinDLL("user32")
u.GetMenu.restype = u.GetSubMenu.restype = c.c_void_p
u.SendMessageW.restype = c.c_ssize_t
enum_proc = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)


def windows():
    result = []
    u.EnumWindows(enum_proc(lambda h, _: result.append(h) or True), 0)
    return result


def label(h, i):
    text = c.create_unicode_buffer(256)
    u.GetMenuStringW(w.HMENU(h), i, text, len(text), 1024)
    return text.value


def pid(h):
    value = w.DWORD()
    u.GetWindowThreadProcessId(w.HWND(h), c.byref(value))
    return value.value


def prepare():
    candidates = []
    for h in windows():
        title = c.create_unicode_buffer(512)
        u.GetWindowTextW(w.HWND(h), title, 512)
        if title.value.startswith("Adobe After Effects") and u.GetMenu(w.HWND(h)):
            candidates.append(h)
    if len(candidates) != 1:
        raise RuntimeError("AE window ambiguous")
    h = w.HWND(candidates[0])
    top = u.GetMenu(h)
    for i in range(u.GetMenuItemCount(w.HMENU(top))):
        name = label(top, i)
        if name.replace("&", "") == "Layer" or "图层" in name or "圖層" in name:
            break
    else:
        raise RuntimeError("Layer menu missing")
    key = name.partition("&")[2][:1].lower() or "l"
    def popups():
        found = []
        for hwnd in windows():
            cls = c.create_unicode_buffer(32)
            u.GetClassNameW(w.HWND(hwnd), cls, 32)
            if cls.value == "#32768" and pid(hwnd) == pid(candidates[0]) and u.IsWindowVisible(w.HWND(hwnd)):
                found.append(w.HWND(hwnd))
        return found
    if popups():
        raise RuntimeError("another menu is open")
    time.sleep(.5)
    u.SetForegroundWindow(h)
    u.PostMessageW(h, 0x112, 0xf100, ord(key))
    try:
        for attempt in range(50):
            time.sleep(.05)
            if attempt == 20:
                u.PostMessageW(h, 0x112, 0xf100, ord(key))
            menus = popups()
            if menus:
                break
        if len(menus) != 1:
            raise RuntimeError("Layer menu did not open")
        win = menus[0]
        menu = u.SendMessageW(win, 0x1e1, 0, 0)
        for j in range(u.GetMenuItemCount(w.HMENU(menu))):
            name = label(menu, j).replace("&", "")
            if name in ("Layer Styles", "图层样式", "圖層樣式"):
                break
        else:
            raise RuntimeError("Layer Styles missing")
        sub = u.GetSubMenu(w.HMENU(menu), j)
        rect = w.RECT()
        if not sub or not u.GetMenuItemRect(None, w.HMENU(menu), j, c.byref(rect)):
            raise RuntimeError("submenu unavailable")
        point = w.POINT((rect.left + rect.right)//2, (rect.top + rect.bottom)//2)
        u.ScreenToClient(win, c.byref(point))
        xy = (point.y << 16) | (point.x & 65535)
        for msg, state in [(0x200, 0), (0x201, 1), (0x202, 0)]:
            u.PostMessageW(win, msg, state, xy)
        time.sleep(.4)
        if u.GetMenuItemCount(w.HMENU(sub)) < 1:
            raise RuntimeError("submenu was not populated")
    finally:
        u.PostMessageW(h, 0x1f, 0, 0)


if __name__ == "__main__":
    if sys.argv[-1] == "--launch":
        import subprocess
        subprocess.Popen([sys.executable, __file__, sys.argv[1]],
                         creationflags=subprocess.DETACHED_PROCESS, close_fds=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        sys.exit(0)
    status = Path(sys.argv[1])
    try:
        prepare()
        result = "OK"
    except Exception as error:
        result = str(error)
    status.write_text(result, encoding="utf-8")
