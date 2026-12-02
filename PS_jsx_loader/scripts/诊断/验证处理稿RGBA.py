"""用当前 Photoshop 逐张验证已处理 PSD。用法：python 本脚本.py 原稿文件夹 结果文件夹"""
import argparse
import csv
import json
import os
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from PIL import Image


# 两边均由 Photoshop 自己合成。差值层在透明背景上的基准通常含有颜色。
JS = r"""
(function(job) {
    var old = app.documents.length ? app.activeDocument : null, mode = app.displayDialogs;
    var folder = Folder(job.temp);
    function exportPixels(doc, name) {
        var t = doc.duplicate("RGBA核验", true);
        try {
            var o = new PNGSaveOptions();
            o.compression = 1;
            t.saveAs(File(folder + "/" + name + ".png"), o, true);
        } finally { t.close(SaveOptions.DONOTSAVECHANGES); }
    }
    function onCopy(path, action) {
        var file = File(path), src = null, own = false, copy = null;
        for (var i = 0; i < app.documents.length; i++) {
            try { if (app.documents[i].fullName.fsName === file.fsName) src = app.documents[i]; }
            catch (ignored) {}
        }
        if (src && !src.saved) throw Error("请先保存或关闭当前有改动的文档：" + path);
        if (!src) { src = app.open(file); own = true; }
        try {
            app.activeDocument = src;
            copy = src.duplicate("分层验证");
            action(copy);
        } finally {
            if (copy) copy.close(SaveOptions.DONOTSAVECHANGES);
            if (own) src.close(SaveOptions.DONOTSAVECHANGES);
        }
    }
    try {
        app.displayDialogs = DialogModes.NO;
        for (var i = 0; i < job.files.length; i++) {
            var prefix = "" + i + "_";
            onCopy(job.files[i][0], function(doc) {
                exportPixels(doc, prefix + "ref");
                var layer = createStepCompare(doc, "__验证基准");
                layer.visible = true;
                exportPixels(doc, prefix + "on");
            });
            onCopy(job.files[i][1], function(doc) {
                // 先验证保存时的实际显示状态。
                exportPixels(doc, prefix + "saved");
                var layers = {};
                function walk(g) {
                    for (var j = 0; j < g.layers.length; j++) {
                        var l = g.layers[j], m = /^__对比 0([1-7])-/.exec(l.name);
                        if (m) {
                            if (layers[m[1]] || l.visible || l.blendMode !== BlendMode.DIFFERENCE)
                                throw Error("意外的对比层状态：" + l.name);
                            layers[m[1]] = l;
                        } else if (l.typename === "LayerSet") walk(l);
                    }
                }
                walk(doc);
                for (var n = 1; n <= 7; n++) {
                    var l = layers[n];
                    if (!l) throw Error("缺少 PS0" + n + " 对比层：" + job.files[i][1]);
                    l.visible = true;
                    exportPixels(doc, prefix + n);
                    l.visible = false;
                }
            });
        }
    } finally { app.displayDialogs = mode; if (old) app.activeDocument = old; }
})(JOBS);
"""


def compare(ref, candidate):
    with Image.open(candidate) as image:
        rgb = np.asarray(image.convert("RGBA"), dtype=np.int16)
    if rgb.shape != ref.shape:
        raise ValueError(f"画布尺寸不一致 {candidate}")
    delta = np.abs(rgb - ref)
    delta[:, :, :3] *= ((ref[:, :, 3:] != 0) | (rgb[:, :, 3:] != 0))
    y, x = np.nonzero(delta.max(axis=2))
    bounds = "" if not len(x) else f"{x.min()},{y.min()}–{x.max()},{y.max()}"
    return len(x), int(delta.max()), bounds


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("result", type=Path)
    args = parser.parse_args()
    files = [(p.resolve(), (args.result / (p.stem + "_已处理.psd")).resolve())
             for p in sorted(args.source.glob("*.psd"))]
    if not files:
        parser.error("未找到输入 PSD")
    for _, path in files:
        if not path.is_file():
            parser.error(f"缺少结果 {path}")
    helper = Path(__file__).resolve().parents[1] / "批量流程" / "_共享 对比层.jsxinc"
    rows = []
    with tempfile.TemporaryDirectory(prefix="PS_RGBA_") as tmp:
        work = Path(tmp)
        job = {"temp": work.as_posix(), "files": [[x.as_posix(), y.as_posix()] for x, y in files]}
        script = work / "validate.jsx"
        script.write_text(helper.read_text(encoding="utf-8-sig") + "\n" +
                          JS.replace("JOBS", json.dumps(job)), encoding="utf-8-sig")
        command = "$ErrorActionPreference='Stop'; $p=New-Object -ComObject Photoshop.Application; $p.DoJavaScriptFile($env:PS_RGBA_VERIFY)"
        subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command],
                       env={**os.environ, "PS_RGBA_VERIFY": str(script)}, check=True)
        for i, (src, _) in enumerate(files):
            for reference, tests in [("ref", ["saved"]), ("on", list(range(1, 8)))]:
                with Image.open(work / f"{i}_{reference}.png") as image:
                    ref = np.asarray(image.convert("RGBA"), dtype=np.int16)
                for key in tests:
                    count, maximum, bounds = compare(ref, work / f"{i}_{key}.png")
                    rows.append((src.stem, "保存画面" if key == "saved" else f"点亮 PS0{key}",
                                 count, maximum, bounds))
    report = args.result / "签名像素核验.csv"
    with report.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(["原稿", "检查", "差异像素", "RGBA最大差值", "差异范围（含边界）"])
        writer.writerows(rows)
    print(report)
    return int(any(r[2] for r in rows))


if __name__ == "__main__":
    raise SystemExit(main())
