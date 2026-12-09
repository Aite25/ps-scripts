// ScriptUI 窗口使用启动器传入的工作区及 Photoshop 主窗口中心。
function PSJSX_targetScreen() {
    var screen = $.global.PSJSX_RUN_SCREEN;
    return screen && screen.w > 200 && screen.h > 200 ? screen : null;
}

function PSJSX_placeWindow(w, isRunner) {
    var s = PSJSX_targetScreen();
    var outer = w.type === "palette" && isRunner === true;
    var inner = w.type === "palette" && !outer && $.global.PSJSX_BATCH === true;
    if (!s) {
        w.center();
        var screens = $.screens;
        var point = w.frameBounds;
        for (var i = 0; i < screens.length; i++) {
            var m = screens[i];
            var x = (point.left + point.right) / 2, y = (point.top + point.bottom) / 2;
            if (x >= m.left && x < m.right && y >= m.top && y < m.bottom) {
                s = {l:m.left, t:m.top, w:m.right-m.left, h:m.bottom-m.top};
                break;
            }
        }
        if (!s) return true;
    }
    function clamp(value, low, high) {
        return Math.max(low, Math.min(high, Math.round(value)));
    }
    function position() {
        var b = w.frameBounds, width = b.right-b.left, height = b.bottom-b.top;
        if (width <= 0 || height <= 0) return;
        var cx = isFinite(s.cx) ? s.cx : s.l+s.w/2;
        var cy = isFinite(s.cy) ? s.cy : s.t+s.h/2;
        var top = cy-height/2;
        if (outer || inner) {
            var split = clamp(cy, s.t+s.h/3, s.t+2*s.h/3);
            top = outer ? split-10-height : split+10;
        }
        // location uses the client origin; frameBounds includes the title bar.
        var client = w.location || [b.left, b.top];
        w.location = [clamp(cx-width/2, s.l, s.l+s.w-width) + client[0] - b.left,
                           clamp(top, s.t, s.t+s.h-height) + client[1] - b.top];
    }
    w.layout.layout(true);
    position();
    var previousShow = w.onShow;
    w.onShow = function () {
        if (previousShow) previousShow.call(this);
        position();
    };
    return true;
}
/* ---------------- 方便排查：一句话说明当前会放到哪 ---------------- */
function PSJSX_screenInfo() {
    var s = PSJSX_targetScreen();
    if (!s) return "未取得 Photoshop 所在屏幕，使用默认窗口位置。";
    return "Photoshop 所在屏幕的工作区：" + [s.l, s.t, s.w, s.h].join(", ");

}

/* 让其它脚本能通过 $.global 找到（$.evalFile 之后本文件的顶层函数就在全局） */
try { $.global.PSJSX_placeWindow = PSJSX_placeWindow; } catch (eG1) {}
try { $.global.PSJSX_targetScreen = PSJSX_targetScreen; } catch (eG2) {}
try { $.global.PSJSX_screenInfo = PSJSX_screenInfo; } catch (eG3) {}

PSJSX_placeWindow.centersHostV2 = true;
