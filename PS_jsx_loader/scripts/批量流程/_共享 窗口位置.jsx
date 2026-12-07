/* ==========================================================================
 * _共享 窗口位置.jsx
 * --------------------------------------------------------------------------
 * ★ 这是【给其它脚本调用的共享文件，不要直接双击运行】。
 *   批量流程里的 ps 00 / ps 00_single / ps 01~07 会在弹窗之前自动加载它。
 *   （它不是流水线步骤，所以不在 ps 00 的 batchScripts 列表里。）
 *
 * 目的：把脚本弹的窗口（选项面板 / 进度条）放到【指定的那块屏幕】上，
 *       并且把【外层运行器】和【批处理子步骤】的窗口分上下两层，互相不遮。
 *
 * --------------------------------------------------------------------------
 * ★★ 本文件【不做任何探测】（按用户要求，之前那套 vbs/PowerShell 探测已删掉）★★
 *   由 CEP 启动器在每次运行前取得 Photoshop 所在屏幕的工作区。
 *   缺少屏幕信息时用 Photoshop 默认窗口位置。
 *
 * 窗口分两层（解决"00single 的进度条被子步骤的进度条盖住"）：
 *     · 外层运行器（ps 00 / ps 00_single）—— 调用时带 isRunner=true -> 放【上 1/3】
 *     · 批处理里的子步骤（$.global.PSJSX_BATCH === true）  -> 放【下 1/3】
 *     · 其它（单独跑某个步骤）                            -> 放【上 1/3】
 *   这样 ps 00_single 的进度条在上、当前那个步骤的进度条在下，两个都看得见。
 *
 * 用法（在 w.show() 之前调用；失败无所谓，包在 try 里）：
 *     try { placeWindowOnHostScreen(w); } catch (e) {}          // 普通窗口
 *     try { placeWindowOnHostScreen(w, true); } catch (e) {}    // 外层运行器的窗口
 *
 * 已知限制：ScriptUI 内建的 alert() / confirm() 是系统对话框，位置改不了，
 *           所以本助手只能管 new Window(...) 出来的窗口。
 * ========================================================================== */

// 启动器每次运行传入 Photoshop 主窗口所在屏幕的工作区。
function PSJSX_targetScreen() {
    var screen = $.global.PSJSX_RUN_SCREEN;
    return screen && screen.w > 200 && screen.h > 200 ? screen : null;
}

/* ---------------- 对外：把窗口放到那块屏幕上 ----------------
 * 横向居中；纵向按"层"决定（见文件顶部说明）：
 *   外层运行器 / 单独跑某步 -> 上 1/3；批处理里的子步骤 -> 下 1/3
 * 拿不到屏幕信息就返回 false（窗口按系统默认位置显示，不影响功能）。 */
function PSJSX_placeWindow(w, isRunner, isStandalone) {
    try {
        if (!w) return false;
        var s = PSJSX_targetScreen();
        if (!s) return false;

        /* 估一下窗口大小：show() 之前 ScriptUI 一般已经算好了布局 */
        var ww = 0, hh = 0;
        try { var b = w.bounds; if (b && b.length === 4) { ww = b[2] - b[0]; hh = b[3] - b[1]; } } catch (eB) {}
        try { var ps = w.preferredSize; if (ps && (!ww || ww < 50)) { ww = ps.width; hh = ps.height; } } catch (eP) {}
        if (!ww || ww < 80) ww = 420;
        if (!hh || hh < 60) hh = 280;
        if (ww > s.w) ww = s.w;
        if (hh > s.h) hh = s.h;

        /* 是不是"批处理里的子步骤"？ */
        var inBatch = false;
        try { inBatch = ($.global.PSJSX_BATCH === true); } catch (eN) {}

        var x = s.l + Math.round((s.w - ww) / 2);
        var y;
        if (isStandalone === true) {
            /* ★ 独立工具（不在批量流程里）：靠【右】偏上。
               批量流程的进度条都是【横向居中】的，靠右放就不会盖住它们。
               第三层：上 1/3 = 运行器，下 1/3 = 子步骤，右侧 = 独立工具。 */
            x = s.l + s.w - ww - 24;
            y = s.t + 24;
        } else if (inBatch && isRunner !== true) {
            y = s.t + Math.round((s.h - hh) * 2 / 3);      /* ★ 下层：批处理子步骤 */
        } else {
            y = s.t + Math.round((s.h - hh) / 3);          /* 上层：外层运行器 / 单独跑 */
        }
        if (x < s.l) x = s.l;
        if (y < s.t) y = s.t;

        try { w.location = [x, y]; } catch (eL) { return false; }
        return true;
    } catch (e) { return false; }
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
