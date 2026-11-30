// ===========================================================================
// ae_lib 图层样式 —— 用脚本给 AE 图层加「图层样式」（Layer Styles）
// ---------------------------------------------------------------------------
// 【干什么】
//   把 Layer > Layer Styles 菜单里那 9 种样式用脚本加上去，并把参数设成
//   你要的值：
//     投影 dropShadow、内阴影 innerShadow、外发光 outerGlow、内发光 innerGlow、
//     斜面和浮雕 bevelEmboss、光泽 chromeFX、
//     颜色叠加 solidFill（= PS 的“颜色叠加/颜色填充”）、
//     渐变叠加 gradientFill、描边 frameFX。
//   另外附一个 blur()：AE 的图层样式里【没有】模糊，需要模糊时它是真的加一个
//   Gaussian Blur 效果（写在后面，别去找 style）。
//
// 【怎么用】（被别的脚本 $.evalFile 加载，不直接双击跑）
//     AELayerStyles.apply(layer, "dropShadow", { size: 20, distance: 8, color: "#000000" });
//     AELayerStyles.apply(layer, "solidFill",  { color: "#FF3B30", opacity: 100 });
//     AELayerStyles.apply(layer, "bevelEmboss",{ size: 10, depth: 150, soften: 2 });
//     AELayerStyles.blur(layer, 8);              // 真·高斯模糊（不是样式）
//     AELayerStyles.applyPreset(layer, "常用三件套");
//     AELayerStyles.list(layer);                 // 读回：哪些样式开着
//
// 【三条实测结论（AE 24.6 上验证过，别凭记忆改）】
//   ① 样式组在 layer.property("ADBE Layer Styles") 里，第 1 项是
//      "ADBE Blend Options Group"，第 2~11 项才是 9 种样式；
//      每个样式组的 matchName 是 "dropShadow/enabled" 这种（带 /enabled），
//      它的参数是 "dropShadow/blur"、"bevelEmboss/strengthRatio" 这种。
//   ② 一个样式都没开的时候，组的 canSetEnabled = false，
//      直接 .enabled = true 会失败（“Can not set enabled ... canSetEnabled is false”）。
//      这时只能用 app.executeCommand(9000..9008)：
//        9000 投影 / 9001 内阴影 / 9002 外发光 / 9003 内发光 / 9004 斜面和浮雕
//        9005 光泽 / 9006 颜色叠加 / 9007 渐变叠加 / 9008 描边
//      命令要求：该合成是【当前激活合成】、目标图层是【当前选中】。
//      但只要开过任意一个样式，canSetEnabled 就一直是 true，之后
//      .enabled = true / false 都能直接用 —— 所以第二次以后不再依赖菜单。
//   ③ ★ executeCommand 会把该样式的参数全部【重置成默认值】（实测：投影的
//      size 设成 30 之后再跑一次 9000，size 变回 5）。所以顺序必须是
//      「先确保样式开着 → 再设参数」，而且已经开着时【绝不能再跑命令】。
//
// 【已知限制（写清楚，别假装能做到）】
//   · 样式只能加在「合成里的图层」上；纯素材（footage）没有图层样式。
//   · app.executeCommand 走的是菜单，跑的时候合成必须在前台；
//     脚本会自己 openInViewer + 选中，跑完把原来的选中状态还回去。
//   · 颜色是 [r, g, b, a]，每个 0~1（不是 0~255）。
//   · 合成时间线正在被用户拖拽/播放时偶发命令不生效，所以带 3 次重试。
// ===========================================================================

var AELayerStyles = (function () {

    /* ---------------------------------------------------------------------
     * 9 种样式：key（脚本里用的名字） / id（菜单命令） / label（中文）
     * ------------------------------------------------------------------ */
    var STYLES = [
        { key: "dropShadow",   id: 9000, label: "投影" },
        { key: "innerShadow",  id: 9001, label: "内阴影" },
        { key: "outerGlow",    id: 9002, label: "外发光" },
        { key: "innerGlow",    id: 9003, label: "内发光" },
        { key: "bevelEmboss",  id: 9004, label: "斜面和浮雕" },
        { key: "chromeFX",     id: 9005, label: "光泽" },
        { key: "solidFill",    id: 9006, label: "颜色叠加" },
        { key: "gradientFill", id: 9007, label: "渐变叠加" },
        { key: "frameFX",      id: 9008, label: "描边" }
    ];

    var STYLE_BY_KEY = {};
    for (var si = 0; si < STYLES.length; si++) STYLE_BY_KEY[STYLES[si].key] = STYLES[si];

    /* ---------------------------------------------------------------------
     * 每个样式「好用的参数名」-> 引擎里的参数名（matchName 的后半截）
     * 只列常用项；没列的也可以直接写引擎名，apply() 会原样透传。
     * ------------------------------------------------------------------ */
    var PARAM_ALIAS = {
        dropShadow: {
            size: "blur", distance: "distance", spread: "chokeMatte",
            angle: "localLightingAngle", opacity: "opacity",
            color: "color", noise: "noise", blend: "mode2"
        },
        innerShadow: {
            size: "blur", distance: "distance", spread: "chokeMatte",
            angle: "localLightingAngle", opacity: "opacity",
            color: "color", noise: "noise", blend: "mode2"
        },
        outerGlow: {
            size: "blur", spread: "chokeMatte", opacity: "opacity",
            color: "color", noise: "noise", jitter: "shadingNoise", blend: "mode2"
        },
        innerGlow: {
            size: "blur", spread: "chokeMatte", opacity: "opacity",
            color: "color", noise: "noise", jitter: "shadingNoise", blend: "mode2"
        },
        bevelEmboss: {
            style: "bevelStyle", technique: "bevelTechnique", depth: "strengthRatio",
            direction: "bevelDirection", size: "blur", soften: "softness",
            angle: "localLightingAngle", altitude: "localLightingAltitude",
            highlightOpacity: "highlightOpacity", highlightColor: "highlightColor",
            shadowOpacity: "shadowOpacity", shadowColor: "shadowColor"
        },
        chromeFX: {
            size: "blur", distance: "distance", angle: "localLightingAngle",
            opacity: "opacity", color: "color", blend: "mode2"
        },
        solidFill: { color: "color", opacity: "opacity", blend: "mode2" },
        gradientFill: { opacity: "opacity", angle: "angle", blend: "mode2" },
        frameFX: {
            color: "color", size: "size", opacity: "opacity",
            position: "style", blend: "mode2"
        }
    };

    /* 颜色类参数：要把 "#RRGGBB" 转成 [r,g,b,a] */
    var COLOR_SUFFIX = { color: 1, highlightColor: 1, shadowColor: 1 };

    /* ---------------------------------------------------------------------
     * 预设：日常最常用的几套（数值是按“1080p 里一眼能看见”调的）
     * ------------------------------------------------------------------ */
    var PRESETS = {
        "常用三件套": [
            { key: "dropShadow",  params: { size: 22, distance: 8, angle: 120, opacity: 55, color: "#000000" } },
            { key: "solidFill",   params: { color: "#FF3B30", opacity: 100 } },
            { key: "bevelEmboss", params: { size: 12, depth: 150, soften: 2, angle: 120, altitude: 30 } }
        ],
        "只要投影": [
            { key: "dropShadow", params: { size: 22, distance: 8, angle: 120, opacity: 55, color: "#000000" } }
        ],
        "只要颜色叠加": [
            { key: "solidFill", params: { color: "#FF3B30", opacity: 100 } }
        ],
        "只要斜面和浮雕": [
            { key: "bevelEmboss", params: { size: 12, depth: 150, soften: 2, angle: 120, altitude: 30 } }
        ],
        "发光加描边": [
            { key: "outerGlow", params: { size: 18, opacity: 70, color: "#FFD60A" } },
            { key: "frameFX",   params: { size: 3, opacity: 100, color: "#FFFFFF", position: 1 } }
        ]
    };

    /* =====================================================================
     * 基础工具
     * ================================================================== */

    function isNumber(v) {
        return (typeof v === "number") && (v === v);   // NaN 也算不合法
    }

    function round2(n) {
        try { return Math.round(n * 100) / 100; } catch (e) { return n; }
    }

    /* [r,g,b,a]（0~1）-> "#RRGGBB" */
    function colorToHex(c) {
        if (!c || typeof c.length === "undefined") return "" + c;
        function h(v) {
            var n = Math.round(Math.max(0, Math.min(1, v)) * 255);
            return (n < 16 ? "0" : "") + n.toString(16).toUpperCase();
        }
        return "#" + h(c[0]) + h(c[1]) + h(c[2]);
    }

    /* "#RRGGBB" / [r,g,b] / [r,g,b,a] -> [r,g,b,a]（0~1） */
    function toColor(v, alpha) {
        if (v instanceof Array) {
            if (v.length >= 4) return [v[0], v[1], v[2], v[3]];
            if (v.length === 3) return [v[0], v[1], v[2], (alpha === undefined ? 1 : alpha)];
            return v;
        }
        var s = ("" + v).replace(/^\s+|\s+$/g, "");
        if (s.charAt(0) === "#") s = s.substring(1);
        if (s.length === 3) s = s.charAt(0) + s.charAt(0) + s.charAt(1) + s.charAt(1) + s.charAt(2) + s.charAt(2);
        if (s.length !== 6) return null;
        var r = parseInt(s.substring(0, 2), 16);
        var g = parseInt(s.substring(2, 4), 16);
        var b = parseInt(s.substring(4, 6), 16);
        if (isNaN(r) || isNaN(g) || isNaN(b)) return null;
        return [r / 255, g / 255, b / 255, (alpha === undefined ? 1 : alpha)];
    }

    /* =====================================================================
     * 找节点
     * ================================================================== */

    /* 图层上的 "Layer Styles" 组；不是合成图层就返回 null */
    function stylesGroup(layer) {
        try { return layer.property("ADBE Layer Styles"); } catch (e) { return null; }
    }

    /* 某一个样式组（matchName 形如 "dropShadow/enabled"） */
    function styleGroup(layer, key) {
        var ls = stylesGroup(layer);
        if (!ls) return null;
        for (var i = 1; i <= ls.numProperties; i++) {
            var p = null;
            try { p = ls.property(i); } catch (e) { continue; }
            if (!p) continue;
            var mn = "";
            try { mn = "" + p.matchName; } catch (e2) { continue; }
            if (mn === key + "/enabled") return p;
        }
        return null;
    }

    /* 样式组里的一个参数（matchName 形如 "dropShadow/blur"） */
    function styleParam(grp, key, suffix) {
        if (!grp) return null;
        for (var i = 1; i <= grp.numProperties; i++) {
            var p = null;
            try { p = grp.property(i); } catch (e) { continue; }
            if (!p) continue;
            var mn = "";
            try { mn = "" + p.matchName; } catch (e2) { continue; }
            if (mn === key + "/" + suffix) return p;
        }
        return null;
    }

    /* =====================================================================
     * 选中状态：命令型样式只作用于「当前选中」，所以临时独占选中，跑完还回去
     * ================================================================== */

    function selectOnly(comp, layer) {
        var saved = [];
        for (var i = 1; i <= comp.numLayers; i++) {
            var l = null;
            try { l = comp.layer(i); } catch (e) { continue; }
            if (!l) continue;
            if (l.selected) saved.push(l);
            try { l.selected = false; } catch (e2) {}
        }
        try { layer.selected = true; } catch (e3) {}
        return saved;
    }

    function restoreSelection(comp, saved) {
        for (var i = 1; i <= comp.numLayers; i++) {
            try { comp.layer(i).selected = false; } catch (e) {}
        }
        for (var j = 0; j < saved.length; j++) {
            try { saved[j].selected = true; } catch (e2) {}
        }
    }

    /* =====================================================================
     * 打开样式：先属性、再命令；都不行就报错
     * ================================================================== */

    function enableStyle(layer, def, grp) {
        if (grp.enabled === true) return { ok: true, via: "已开启" };

        /* ① 已经有别的样式开着 -> canSetEnabled=true，直接翻开关 */
        if (grp.canSetEnabled === true) {
            try { grp.enabled = true; } catch (e1) {}
            if (grp.enabled === true) return { ok: true, via: "属性" };
        }

        /* ② 一个样式都没有 -> 只能走菜单命令 */
        var comp = null;
        try { comp = layer.containingComp; } catch (e2) { comp = null; }
        var saved = null;
        if (comp) {
            if (app.project.activeItem !== comp) {
                try { comp.openInViewer(); } catch (e3) {}
                try { $.sleep(250); } catch (e4) {}
            }
            saved = selectOnly(comp, layer);
        }

        var ok = false;
        for (var t = 0; t < 3; t++) {
            try { app.executeCommand(def.id); } catch (e5) {}
            if (grp.enabled === true) { ok = true; break; }
            try { $.sleep(180); } catch (e6) {}
        }

        if (comp && saved) restoreSelection(comp, saved);

        if (ok) return { ok: true, via: "菜单命令" };
        return {
            ok: false,
            error: "打不开「" + def.label + "」：命令 " + def.id +
                   " 执行了但样式没开。检查合成是否在前台、图层是否在合成里。"
        };
    }

    /* =====================================================================
     * 设参数
     * ================================================================== */

    function setOneParam(grp, key, name, value, out) {
        var alias = PARAM_ALIAS[key] || {};
        var suffix = alias[name] ? alias[name] : name;     // 没别名就当作引擎名
        var prop = styleParam(grp, key, suffix);
        if (!prop) {
            out.errors.push("「" + (STYLE_BY_KEY[key] ? STYLE_BY_KEY[key].label : key) +
                            "」没有参数 " + name + "（" + key + "/" + suffix + "）");
            return false;
        }

        var v = value;
        if (COLOR_SUFFIX[suffix] === 1 || suffix === "color" || suffix === "highlightColor" || suffix === "shadowColor") {
            v = toColor(value);
            if (v === null) { out.errors.push("颜色写错了：" + value + "（要 #RRGGBB 或 [r,g,b]）"); return false; }
        } else if (typeof value === "string" && isNumber(parseFloat(value))) {
            v = parseFloat(value);                          // "12" -> 12
        }

        try {
            prop.setValue(v);
        } catch (e) {
            out.errors.push("设置 " + name + " 失败：" + e);
            return false;
        }

        var back = null;
        try { back = prop.value; } catch (e2) { back = null; }
        if (COLOR_SUFFIX[suffix] === 1 || suffix === "color") {
            out.applied.push(name + "=" + (back === null ? "?" : colorToHex(back)));
        } else {
            out.applied.push(name + "=" + (back === null ? "?" : ("" + round2(back))));
        }
        return true;
    }

    /* =====================================================================
     * 对外：读 / 加 / 删
     * ================================================================== */

    /* 读回：{ dropShadow:true, solidFill:false, ... } */
    function list(layer) {
        var out = {};
        for (var i = 0; i < STYLES.length; i++) {
            var g = styleGroup(layer, STYLES[i].key);
            out[STYLES[i].key] = (g && g.enabled === true) ? true : false;
        }
        return out;
    }

    /* 加一个样式（已经开着就只改参数，不会重置） */
    function apply(layer, key, params) {
        var res = { key: key, label: key, ok: false, via: "", applied: [], errors: [] };
        var def = STYLE_BY_KEY[key];
        if (!def) { res.errors.push("不认识的样式：" + key); return res; }
        res.label = def.label;

        if (!layer) { res.errors.push("没有给图层"); return res; }

        var grp = styleGroup(layer, key);
        if (!grp) {
            res.errors.push("图层「" + safeName(layer) + "」上没有 " + key + " 组（不是合成图层？）");
            return res;
        }

        var en = enableStyle(layer, def, grp);
        res.via = en.via;
        if (!en.ok) { res.errors.push(en.error); return res; }

        if (params) {
            for (var name in params) {
                if (!params.hasOwnProperty(name)) continue;
                setOneParam(grp, key, name, params[name], res);
            }
        }
        res.ok = true;
        return res;
    }

    /* 一次加一组：[{key:"dropShadow", params:{...}}, ...] */
    function applyItems(layer, items) {
        var out = [];
        for (var i = 0; i < items.length; i++) {
            out.push(apply(layer, items[i].key, items[i].params));
        }
        return out;
    }

    /* 关掉一个样式（= 在时间线里把那个样式的眼睛点掉） */
    function remove(layer, key) {
        var res = { key: key, ok: false, errors: [] };
        var grp = styleGroup(layer, key);
        if (!grp) { res.errors.push("没有这个样式组：" + key); return res; }
        if (grp.enabled !== true) { res.ok = true; res.via = "本来就没开"; return res; }
        try { grp.enabled = false; } catch (e) { res.errors.push("关闭失败：" + e); return res; }
        res.ok = (grp.enabled !== true);
        if (!res.ok) res.errors.push("关了但读回来还是开着的");
        return res;
    }

    function removeAll(layer) {
        var out = [];
        for (var i = 0; i < STYLES.length; i++) out.push(remove(layer, STYLES[i].key));
        return out;
    }

    /* =====================================================================
     * 真·高斯模糊（图层样式里没有模糊，这是效果，不是样式）
     * ================================================================== */

    var BLUR_MATCH = "ADBE Gaussian Blur 2";

    function findEffect(layer, matchName) {
        var fx = null;
        try { fx = layer.Effects; } catch (e) { return null; }
        if (!fx) return null;
        for (var i = 1; i <= fx.numProperties; i++) {
            var p = null;
            try { p = fx.property(i); } catch (e2) { continue; }
            if (!p) continue;
            var mn = "";
            try { mn = "" + p.matchName; } catch (e3) { continue; }
            if (mn === matchName) return p;
        }
        return null;
    }

    function blur(layer, amount) {
        var res = { key: "blur", label: "高斯模糊", ok: false, applied: [], errors: [] };
        if (!layer) { res.errors.push("没有给图层"); return res; }
        var fx = findEffect(layer, BLUR_MATCH);
        if (!fx) {
            try { fx = layer.Effects.addProperty(BLUR_MATCH); }
            catch (e) { res.errors.push("加高斯模糊失败：" + e); return res; }
        }
        var prop = null;
        for (var i = 1; i <= fx.numProperties; i++) {
            var p = fx.property(i);
            if (("" + p.matchName) === BLUR_MATCH + "-0001") { prop = p; break; }
        }
        if (!prop) { res.errors.push("找不到模糊半径参数"); return res; }
        try { prop.setValue(amount); }
        catch (e2) { res.errors.push("设模糊半径失败：" + e2); return res; }
        var back = prop.value;
        res.applied.push("模糊=" + round2(back));
        res.ok = true;
        return res;
    }

    /* 有没有高斯模糊 */
    function hasBlur(layer) {
        return findEffect(layer, BLUR_MATCH) !== null;
    }

    /* =====================================================================
     * 预设 / 批量
     * ================================================================== */

    function applyPreset(layer, presetName) {
        var items = PRESETS[presetName];
        if (!items) return [{ key: "?", ok: false, errors: ["没有预设：" + presetName] }];
        return applyItems(layer, items);
    }

    function safeName(layer) {
        try { return "" + layer.name; } catch (e) {
            try { return "" + layer.source.name; } catch (e2) { return "(未命名)"; }
        }
    }

    /* 对一串图层跑同一套 items，返回 { ok:bool, lines:[], results:[{layer, items}] } */
    function applyToLayers(layers, items) {
        var out = { ok: true, lines: [], results: [] };
        if (!layers || !layers.length) {
            out.ok = false;
            out.lines.push("没有选中任何图层。");
            return out;
        }
        for (var i = 0; i < layers.length; i++) {
            var layer = layers[i];
            var res = applyItems(layer, items);
            out.results.push({ layer: layer, items: res });
            var line = "【" + safeName(layer) + "】";
            out.lines.push(line);
            for (var j = 0; j < res.length; j++) {
                var r = res[j];
                if (r.ok) {
                    out.lines.push("  ✔ " + r.label + "（" + r.via + "）" +
                                   (r.applied.length ? "  " + r.applied.join("  ") : ""));
                } else {
                    out.ok = false;
                    out.lines.push("  ✘ " + r.label + "：" + r.errors.join(" / "));
                }
            }
        }
        return out;
    }

    /* 一行摘要，写报告用 */
    function stateLine(layer) {
        var st = list(layer);
        var on = [];
        for (var i = 0; i < STYLES.length; i++) {
            if (st[STYLES[i].key]) on.push(STYLES[i].label);
        }
        var s = "【" + safeName(layer) + "】";
        s += on.length ? on.join("、") : "（没有开任何图层样式）";
        if (hasBlur(layer)) s += " + 高斯模糊";
        return s;
    }

    /* ===================================================================== */

    return {
        STYLES: STYLES,
        PRESETS: PRESETS,
        list: list,
        apply: apply,
        applyItems: applyItems,
        applyPreset: applyPreset,
        applyToLayers: applyToLayers,
        remove: remove,
        removeAll: removeAll,
        blur: blur,
        hasBlur: hasBlur,
        stateLine: stateLine,
        colorToHex: colorToHex,
        toColor: toColor
    };
})();

/* ---------------------------------------------------------------------------
 * ★ 必须显式挂到 $.global 上（踩过：AE 里 evalFile 是在【调用者的作用域】里跑的，
 *   库里的 var 只会活成"加载它的那个函数"的局部变量。别的函数再引用
 *   AELayerStyles 时，ExtendScript 会抛一句完全看不懂的
 *   "Object of type Error found where a Number, Array, or Property is needed"，
 *   而且连 try/catch 都抓不住 —— 因为是编译期解析不到这个名字。）
 * ------------------------------------------------------------------------- */
try { $.global.AELayerStyles = AELayerStyles; } catch (eGlobal) {}
