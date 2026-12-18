// Built from src/ui.jsx and src/ui.css
window.__ModuleLoader__.load({
  id: "dsh-research-data",
  factory(require) {
    const React = require("react");
    const { useState: state, useEffect: effect, useRef: ref } = React;
    const css = ".rd-root{--fg:#162d34;--muted:#60757c;--bd:#dce5e6;--teal:#0a776a;--light:#e7f6f1;--pink:#b44c40;--amber:#986419;font:14px/1.5 \"Segoe UI\",\"Microsoft YaHei UI\",system-ui,sans-serif;color:var(--fg);background:#f4f7f7;flex:1;width:100%;height:100%;min-height:0;min-width:0;overflow:auto;container:rd/inline-size;color-scheme:light;isolation:isolate;text-align:left}\n.rd-root *{box-sizing:border-box}\n.rd-root .rd-frame{position:relative;max-width:1480px;min-height:100%;margin:0 auto;padding:24px clamp(14px,2.4cqw,36px);display:flex;flex-direction:column;gap:16px}\n.rd-root :is(h1,h2,p){margin:0;padding:0;letter-spacing:0;color:inherit}\n.rd-root h1{font-size:21px;font-weight:680;line-height:1.35}\n.rd-root h2{font-size:16px;line-height:1.5;font-weight:650;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:230px}\n.rd-root :is(header,.row,.between,.tools,.tabs,.chips){display:flex;align-items:center;gap:8px;min-width:0}\n.rd-root :is(header,.between,.tools){justify-content:space-between}\n.rd-root .brand{gap:12px}\n.rd-root .logo{background:var(--teal);border-radius:12px;display:grid;place-items:center;color:white;width:43px;height:43px}\n.rd-root .strap{font-size:10px;color:var(--muted);letter-spacing:1.1px;font-weight:600;margin-top:2px}\n.rd-root svg{display:inline-block;vertical-align:middle;flex:none}\n.rd-root :is(button,select,input){appearance:auto;color:var(--fg);font:inherit;font-size:13px;line-height:1.4;margin:0;background:white;padding:0 11px;height:35px;border:1px solid var(--bd);border-radius:8px;outline-offset:1px;min-width:0;text-align:left;letter-spacing:normal}\n.rd-root :is(select,input){width:100%;text-overflow:ellipsis}\n.rd-root :is(button,select){cursor:pointer}\n.rd-root button{display:inline-flex;flex:none;align-items:center;justify-content:center;gap:6px;font-weight:500;white-space:nowrap}\n.rd-root button:disabled{opacity:.48;cursor:default}\n.rd-root button:not(:disabled):hover,.rd-root tr:focus-visible{border-color:#97c1b6;background:#edf5f3}\n.rd-root :focus-visible{outline:2px solid #0c9480}\n.rd-root .accent{background:var(--teal);color:white;border-color:var(--teal)}\n.rd-root button.accent:not(:disabled):hover{background:#065b51;color:white}\n.rd-root .source{padding:9px 12px 9px 15px;background:#e9f0f0;border-radius:10px}\n.rd-root .source .small{flex-wrap:wrap;gap:7px 13px;font-size:13px;color:#415c62}\n.rd-root .small i{height:11px;width:1px;background:#bdcccc}\n.rd-root .small strong{font-weight:600;max-width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}\n.rd-root .sourceLabel{border:1px solid #c3ddd9;color:#13695e;background:#f8fffe;font-weight:600;border-radius:5px;padding:2px 7px;font-size:12px}\n.rd-root .source button,.rd-root .roster .between button,.rd-root .undo{font-size:12px;height:29px;padding:0 7px;border-color:transparent;background:transparent;color:#355c60}\n.rd-root .source button+button{background:#fff;border-color:var(--bd)}\n.rd-root .error,.rd-root .hint,.rd-root .alerts{padding:10px 12px;font-size:12px;line-height:1.65;background:#fff6e8;color:#865621;border-radius:7px;overflow-wrap:anywhere}\n.rd-root .error,.rd-root .alerts.miss{background:#fdf0ec;color:#973e33}\n.rd-root main{display:grid;grid-template-columns:minmax(0,1.55fr) minmax(335px,1fr);gap:16px;align-items:start;min-height:0;flex:1}\n.rd-root .box,.rd-root .dialog{background:white;border:1px solid var(--bd);border-radius:14px;box-shadow:0 2px 4px #15343803;min-width:0;overflow:hidden}\n.rd-root .box>.between{padding:14px 17px 12px;gap:6px}\n.rd-root .tools{padding:0 16px 14px;flex-wrap:wrap;gap:10px}\n.rd-root .tabs{gap:3px;flex-wrap:wrap}\n.rd-root .tabs button{font-size:12px;gap:5px;height:30px;padding:0 8px;background:transparent;border:1px solid transparent;border-radius:7px;color:var(--muted)}\n.rd-root .tabs button b{font-weight:650;font-size:13px}\n.rd-root .tabs button[aria-pressed=true],.rd-root .chips button[aria-pressed=true]{color:var(--teal);background:var(--light);border-color:#bde4d9}\n.rd-root .tabs .review b{color:var(--amber)}\n.rd-root .tabs .miss b{color:var(--pink)}\n.rd-root .tabs .pass b{color:var(--teal)}\n.rd-root .q{display:flex;align-items:center;gap:5px;width:120px;min-width:85px;border:1px solid var(--bd);padding:0 8px;border-radius:7px;color:var(--muted)}\n.rd-root .q input{padding:0;height:29px;background:none;border:none;font-size:12px}\n.rd-root .scroller{overflow:auto;max-height:max(360px,calc(100dvh - 324px))}\n.rd-root table{border-collapse:separate;border-spacing:0;width:100%;font-size:13px;text-align:left;white-space:nowrap}\n.rd-root :is(th,td){padding:10px 9px;border:0;text-align:center;vertical-align:middle}\n.rd-root th{position:sticky;top:0;background:#f6f9fa;color:#587077;z-index:1;font-size:12px;font-weight:550;border:solid #e6eded;border-width:1px 0}\n.rd-root td{height:47px;border-bottom:1px solid #eff2f3;color:var(--teal);font-variant-numeric:tabular-nums}\n.rd-root :is(th,td):first-child{text-align:left;padding-left:19px}\n.rd-root td:first-child{max-width:185px;overflow:hidden;text-overflow:ellipsis;font-weight:600;color:var(--fg)}\n.rd-root :is(th,td):nth-last-child(2){text-align:left}\n.rd-root td:last-child{padding-right:16px;color:#a6b6b9}\n.rd-root tbody tr{cursor:pointer;transition:background .15s}\n.rd-root tbody tr:hover{background:#f4faf9}\n.rd-root tr[aria-selected=true]{background:#ebf7f3}\n.rd-root tr[aria-selected=true] td:first-child{box-shadow:inset 3px 0 #118776;color:var(--teal)}\n.rd-root tr[aria-selected=true] td:last-child{color:var(--teal)}\n.rd-root .tag{border-radius:5px;padding:3px 7px;display:inline-flex;align-items:center;white-space:nowrap;gap:6px;font-size:12px;font-weight:500}\n.rd-root .tag:before{content:\"\";width:5px;height:5px;border-radius:50%;background:currentColor}\n.rd-root .tag.pass{color:#166d60;background:#e3f4ec}\n.rd-root .tag.review{color:var(--amber);background:#fff3db}\n.rd-root .tag.miss{color:var(--pink);background:#fcece9}\n.rd-root .multi{color:var(--amber);font-size:12px}\n.rd-root .dash{color:#9caaad}\n.rd-root footer,.rd-root .note{font-size:12px;line-height:1.6;color:var(--muted);overflow-wrap:anywhere}\n.rd-root footer{padding:13px 18px}\n.rd-root .empty{padding:45px 18px;text-align:center;color:var(--muted)}\n.rd-root .inspector>.between{border-bottom:1px solid #e7eded}\n.rd-root .inspector>.between button{height:27px;padding:0 6px}\n.rd-root .detailBody{display:grid;grid-template-columns:minmax(0,1fr);padding:14px 17px 16px;gap:12px}\n.rd-root .subhead select{height:30px;font-size:12px;max-width:64%}\n.rd-root .switch{font-size:12px;gap:7px;border:0;padding:0 2px;height:30px}\n.rd-root .switch i{width:28px;height:16px;border-radius:10px;background:#c7d4d7;position:relative}\n.rd-root .switch i:after{content:\"\";position:absolute;top:3px;left:3px;width:10px;height:10px;background:white;border-radius:100%}\n.rd-root .switch[aria-checked=true] i{background:var(--teal)}\n.rd-root .switch[aria-checked=true] i:after{left:15px}\n.rd-root .viewer{position:relative;display:grid;place-items:center;width:100%;height:clamp(202px,33vh,400px);background:black;overflow:hidden;border-radius:10px;color:#bfcccc;font-size:12px}\n.rd-root .viewer{container-type:size}\n.rd-root .viewer .slice{position:relative;width:min(100cqw,calc(100cqh * var(--ratio)));aspect-ratio:var(--ratio)}\n.rd-root .viewer img{position:absolute;inset:0;width:100%;height:100%;object-fit:fill;transform:scaleY(-1)}\n.rd-root .viewer .overlay{opacity:.66}\n.rd-root .v1,.rd-root .v2,.rd-root .v3{position:absolute;top:9px;left:12px;font:11px/1.4 monospace;background:#0005;border-radius:4px}\n.rd-root .v2{left:auto;right:12px;color:#4ad7bd}\n.rd-root .v3{top:auto;bottom:8px}\n.rd-root .slider{font-size:12px;color:#53686c}\n.rd-root .slider span{white-space:nowrap;font-variant-numeric:tabular-nums}\n.rd-root .slider input{background:transparent;height:17px;accent-color:var(--teal);padding:0;cursor:pointer}\n.rd-root .meta{display:grid;grid-template-columns:68px minmax(0,1fr);gap:6px;font-size:12px;color:var(--muted);border-top:1px solid #edf2f1;padding-top:11px}\n.rd-root .meta b{font-weight:500;color:#32494f;overflow-wrap:anywhere}\n.rd-root .assign label{font-size:12px;display:block;margin-bottom:7px}\n.rd-root .veil{position:absolute;inset:0;background:#152c3650;display:flex;align-items:flex-start;justify-content:center;z-index:30;padding:5vh 12px;min-height:100%}\n.rd-root .dialog{width:min(100%,540px);padding:21px 24px;box-shadow:0 20px 70px #0f2b332b;max-height:90vh;overflow:auto}\n.rd-root .dialog h2{font-size:18px}\n.rd-root .dialog label{display:block;font-weight:600;font-size:13px;margin:18px 0 7px}\n.rd-root .dialog .note{margin-top:8px}\n.rd-root .dialog .chips{flex-wrap:wrap;gap:5px}\n.rd-root .dialog .chips button{height:30px;padding:0 8px}\n.rd-root .dialog .foot{justify-content:flex-end;margin-top:19px}\n.rd-root .dialog .error{margin-top:10px}\n.rd-root .cols{display:grid;grid-template-columns:1fr 1fr;gap:12px}\n.rd-root .toast{position:fixed;left:50%;bottom:36px;transform:translateX(-50%);background:#193a3a;color:white;font-size:13px;border-radius:10px;padding:12px 20px;box-shadow:0 3px 12px #15222220;z-index:4}\n.rd-root button.mobile{display:none}\n@container rd (max-width: 900px){.rd-root main{grid-template-columns:minmax(0,1fr) 321px;gap:10px}.rd-root .rd-frame{padding:14px;gap:12px}.rd-root .detailBody{padding:12px}.rd-root .q{width:100%}.rd-root :is(th,td){padding-left:5px;padding-right:5px}.rd-root .inspector h2{max-width:120px}}\n@container rd (max-width: 740px){.rd-root main{display:block}.rd-root button.mobile{display:flex}.rd-root .right .roster,.rd-root .rd-frame:not(.right) .inspector{display:none}.rd-root .tools .q{flex:1}.rd-root header,.rd-root .source{flex-wrap:wrap}.rd-root .veil{padding:12px}.rd-root .dialog{padding:15px}.rd-root h1{font-size:18px}.rd-root .tabs button{padding:0 6px}.rd-root .source .small{gap:5px}.rd-root .rd-frame{padding:10px}.rd-root .scroller{max-height:none}.rd-root .inspector h2{max-width:160px}}\n";
    const demo = { source: "demo", title: "内置合成示例", required: ["T1", "T2"], maskFor: "T2", manifest: "expected.csv", sub: "" };
    const known = ["T1", "T2", "T1CE", "FLAIR", "DWI", "ADC", "CT", "PET"];
    const paths = {
      stack: "M3 7l9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4",
      folder: "M3 18V6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-8h18",
      upload: "M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 4v11m-4-4 4 4 4-4",
      reload: "M20 11a8 8 0 1 0-2 6M20 4v7h-7",
      check: "m5 12 4 4L19 6",
      warn: "M12 8v5m0 3v.3M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18",
      cross: "m6 6 12 12M6 18 18 6",
      search: "M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 1 0 0-13m5 11.5L21 21",
      back: "m15 6-6 6 6 6",
      next: "m9 6 6 6-6 6",
      copy: "M9 9h11v12H9zM15 6V3H4v12h2",
      settings: "M3 7h4m4 0h10M3 17h10m4 0h4M7 5h4v4H7zM13 15h4v4h-4z",
      list: "M5 5h14v15H5zm4 5h6m-6 5h6",
      down: "m6 9 6 6 6-6"
    };
    function Icon({ n = "stack", size = 16 }) {
      return /* @__PURE__ */ React.createElement("svg", { "aria-hidden": "true", width: size, height: size, fill: "none", viewBox: "0 0 24 24", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round" }, /* @__PURE__ */ React.createElement("path", { d: paths[n] }));
    }
    const caption = { ok: "可叠加", empty: "空标注", invalid: "读取异常", grid: "网格不符", ambiguous: "多候选", unmatched: "未配对" };
    const title = { missing_modality: "缺模态", missing_mask: "缺标注", grid_mismatch: "网格不符", empty_mask: "空标注", ambiguous_mask: "配对待定", absent_case: "整例未收", unmatched_mask: "未配对", multiple_images: "多套影像", multiple_masks: "多份标注", extra_case: "名单之外", unknown_modality: "模态待定", dicom_inventory: "仅清点" };
    const fmt = (e) => e?.message || "操作失败，请重试。";
    const short = (s) => s.split("/").pop();
    function group(r) {
      if (!r.issues.length) return "pass";
      return r.issues.some((x) => ["missing_modality", "missing_mask", "absent_case"].includes(x.code)) ? "miss" : "review";
    }
    const label = (r) => (title[r.issues[0]?.code] || (r.issues.length ? "需复核" : "未见异常")) + (r.issues.length > 1 ? " +" + (r.issues.length - 1) : "");
    function summaries(d) {
      return { all: d.cases.length, pass: d.cases.filter((c) => group(c) === "pass").length, miss: d.cases.filter((c) => group(c) === "miss").length, review: d.cases.filter((c) => group(c) === "review").length };
    }
    function csvCell(v) {
      let s = String(v ?? "");
      if (/^\s*[=+@-]/.test(s)) s = "'" + s;
      return '"' + s.replaceAll('"', '""') + '"';
    }
    function exportList(d, cfg, choices) {
      const lines = [["研究编号", "清点结果", "待办详情", "应收模态", "标注目标", "实收影像（相对路径）", "标注 → 影像", "标注检查", "人工指定对应", "批次提示"]];
      for (const row of d.cases) lines.push([
        row.id,
        label(row),
        row.issues.map((x) => x.message).join(" | "),
        cfg.required.join("、"),
        cfg.maskFor,
        row.images.map((m) => m.path).join(" | "),
        row.masks.map((m) => m.path + " → " + (m.image || "未指定")).join(" | "),
        row.masks.map((m) => caption[m.state]).join(" | "),
        row.masks.filter((m) => choices[m.path]).map((m) => m.path + " → " + choices[m.path]).join(" | "),
        d.warnings.join(" | ")
      ]);
      const blob = new Blob(["\uFEFF" + lines.map((l) => l.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
      const el = document.createElement("a");
      el.href = URL.createObjectURL(blob);
      el.download = "影像检查_" + (cfg.source === "demo" ? "合成示例_" : "") + (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) + ".csv";
      document.body.append(el);
      el.click();
      el.remove();
      setTimeout(() => URL.revokeObjectURL(el.href), 3e4);
    }
    function Options({ call, config, close, submit, busy, err }) {
      const [c, set] = state(config), [sources, update] = state({ items: [] }), [error, fail] = state("");
      const change = (x) => set((v) => ({ ...v, ...x }));
      effect(() => {
        call("sources").then(update).catch((e) => fail(fmt(e)));
      }, []);
      async function browse() {
        try {
          fail("");
          const dir = await call("pick");
          if (!dir) return;
          update((s) => ({ ...s, items: [...s.items, dir] }));
          set({ source: dir.id, title: dir.title, sub: "", required: [], maskFor: "", manifest: "" });
        } catch (e) {
          fail(fmt(e));
        }
      }
      function choose(e) {
        const id = e.target.value;
        if (id === "demo") return set(demo);
        set({ source: id, title: sources.items.find((x) => x.id === id)?.title, sub: "", required: [], maskFor: "", manifest: "" });
      }
      const isDemo = c.source === "demo";
      const mods = [.../* @__PURE__ */ new Set([...known, ...c.required])];
      return /* @__PURE__ */ React.createElement("div", { className: "veil", onKeyDown: (e) => e.key === "Escape" && !busy && close() }, /* @__PURE__ */ React.createElement("section", { role: "dialog", "aria-modal": "true", "aria-label": "设置检查", className: "dialog" }, /* @__PURE__ */ React.createElement("div", { className: "between" }, /* @__PURE__ */ React.createElement("h2", null, "选择数据与检查要求"), /* @__PURE__ */ React.createElement("button", { disabled: busy, onClick: close, "aria-label": "关闭设置" }, /* @__PURE__ */ React.createElement(Icon, { n: "cross" }))), /* @__PURE__ */ React.createElement("div", { className: "note" }, "在本机读取文件，不移动、重命名或修改原件。"), /* @__PURE__ */ React.createElement("label", { htmlFor: "rd-src" }, "数据来源"), /* @__PURE__ */ React.createElement("div", { className: "row" }, /* @__PURE__ */ React.createElement("select", { id: "rd-src", value: c.source, onChange: choose }, /* @__PURE__ */ React.createElement("option", { value: "demo" }, "内置合成示例"), sources.items.map((w) => /* @__PURE__ */ React.createElement("option", { key: w.id, value: w.id }, w.title, " · ", w.path)), !isDemo && !sources.items.some((w) => w.id === c.source) && /* @__PURE__ */ React.createElement("option", { value: c.source }, c.title)), sources.native && /* @__PURE__ */ React.createElement("button", { onClick: browse }, /* @__PURE__ */ React.createElement(Icon, { n: "folder" }), "选文件夹")), !isDemo ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("label", { htmlFor: "rd-sub" }, "工作区内的子目录（可选）"), /* @__PURE__ */ React.createElement("input", { id: "rd-sub", placeholder: "例如 影像/第一批，留空扫描所选目录", value: c.sub, onChange: (e) => change({ sub: e.target.value }) })) : /* @__PURE__ */ React.createElement("p", { className: "note" }, "示例含 8 组模拟 MR 和 9 个应收编号。要检查自己的资料，请选数据工作区或先在 DSH 添加工作区。"), /* @__PURE__ */ React.createElement("label", null, "必需的 NIfTI 序列"), /* @__PURE__ */ React.createElement("div", { className: "chips" }, mods.map((m) => /* @__PURE__ */ React.createElement("button", { key: m, "aria-pressed": c.required.includes(m), onClick: () => change({ required: c.required.includes(m) ? c.required.filter((x) => x !== m) : [...c.required, m], maskFor: m === c.maskFor ? "" : c.maskFor }) }, c.required.includes(m) && /* @__PURE__ */ React.createElement(Icon, { n: "check", size: 13 }), m))), /* @__PURE__ */ React.createElement("div", { className: "note" }, "可多选，留空只盘点。DICOM 仅清点序列头，不计入这些要求。"), /* @__PURE__ */ React.createElement("div", { className: "cols" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("label", { htmlFor: "rd-mask" }, "需要标注的序列"), /* @__PURE__ */ React.createElement("select", { id: "rd-mask", value: c.maskFor, onChange: (e) => change({ maskFor: e.target.value }) }, /* @__PURE__ */ React.createElement("option", { value: "" }, "不强制要求"), c.required.map((m) => /* @__PURE__ */ React.createElement("option", { value: m, key: m }, m, " · Mask")))), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("label", { htmlFor: "rd-name" }, "应收名单文件名（可选）"), /* @__PURE__ */ React.createElement("input", { id: "rd-name", value: c.manifest, onChange: (e) => change({ manifest: e.target.value }), placeholder: "例如 expected.csv" }))), /* @__PURE__ */ React.createElement("p", { className: "note" }, "名单放在数据目录第一层。支持 CSV / XLSX 首表，编号列名为 case_id 或研究编号。没有名单时无法发现整例缺失。"), (error || err) && /* @__PURE__ */ React.createElement("p", { className: "error", role: "alert" }, error || err), /* @__PURE__ */ React.createElement("div", { className: "row foot" }, /* @__PURE__ */ React.createElement("button", { onClick: close, disabled: busy }, "取消"), /* @__PURE__ */ React.createElement("button", { className: "accent", onClick: () => submit({ ...c, sub: c.sub.trim(), manifest: c.manifest.trim() }), disabled: busy }, busy ? "正在检查…" : "开始检查"))));
    }
    function Detail({ r, token, call, manual, assign, busy, move, total, at, focusTable }) {
      const images = r.images.filter((m2) => m2.format === "NIfTI");
      const [mi, setMi] = state(0), m = r.masks[mi];
      const [which, pick] = state(m?.image || images.find((i) => i.modality === "T2")?.path || images[0]?.path);
      const [visible, show] = state(true);
      const [frame, draw] = state(null), [ix, seek] = state(null), [err, fail] = state(""), [waiting, wait] = state(false);
      const base = images.find((a) => a.path === which);
      const mask = m?.state === "ok" && m.image === which ? m.path : "";
      const key = which + "|" + mask;
      effect(() => {
        if (!base) return;
        let active = true;
        fail("");
        wait(true);
        const timeout = setTimeout(() => call("preview", { token, image: which, mask, index: ix }).then((p) => {
          if (active) draw({ ...p, key });
        }).catch((e) => {
          if (active) fail(fmt(e));
        }).finally(() => {
          if (active) wait(false);
        }), ix === null ? 0 : 85);
        return () => {
          active = false;
          clearTimeout(timeout);
        };
      }, [key, ix, token]);
      const actual = frame?.key === key ? frame : null;
      const sel = ix ?? actual?.index ?? 0;
      const eligible = images.filter((i) => m?.eligible?.includes(i.path));
      const canAssign = m && ["unmatched", "ambiguous"].includes(m.state) && eligible.length > 0 && r.id !== "未分组";
      const [choice, choose] = state("");
      return /* @__PURE__ */ React.createElement("section", { className: "box inspector" }, /* @__PURE__ */ React.createElement("div", { className: "between" }, /* @__PURE__ */ React.createElement("div", { className: "row" }, /* @__PURE__ */ React.createElement("button", { className: "mobile", onClick: focusTable }, /* @__PURE__ */ React.createElement(Icon, { n: "back" }), "返回"), /* @__PURE__ */ React.createElement("h2", { title: r.id }, r.id), /* @__PURE__ */ React.createElement("span", { className: "tag " + group(r) }, label(r))), /* @__PURE__ */ React.createElement("div", { className: "row" }, /* @__PURE__ */ React.createElement("button", { "aria-label": "上一例", disabled: at < 1, onClick: () => move(-1) }, /* @__PURE__ */ React.createElement(Icon, { n: "back" })), /* @__PURE__ */ React.createElement("button", { "aria-label": "下一例", disabled: at + 1 >= total, onClick: () => move(1) }, /* @__PURE__ */ React.createElement(Icon, { n: "next" })))), /* @__PURE__ */ React.createElement("div", { className: "detailBody" }, r.issues.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "alerts " + group(r) }, r.issues.map((item, k) => /* @__PURE__ */ React.createElement("div", { key: k }, item.message))), r.masks.length > 1 && /* @__PURE__ */ React.createElement("select", { "aria-label": "选择标注", value: mi, onChange: (e) => {
        setMi(+e.target.value);
        pick(r.masks[+e.target.value].image || images[0]?.path);
        seek(null);
        choose("");
      } }, r.masks.map((a, i) => /* @__PURE__ */ React.createElement("option", { key: i, value: i }, a.path))), canAssign && /* @__PURE__ */ React.createElement("div", { className: "assign" }, /* @__PURE__ */ React.createElement("label", { htmlFor: "rd-choose" }, "指定标注对应的影像"), /* @__PURE__ */ React.createElement("div", { className: "row" }, /* @__PURE__ */ React.createElement("select", { id: "rd-choose", value: choice, onChange: (e) => {
        choose(e.target.value);
        if (e.target.value) {
          pick(e.target.value);
          seek(null);
        }
      } }, /* @__PURE__ */ React.createElement("option", { value: "" }, "请核对来源后选择"), eligible.map((i) => /* @__PURE__ */ React.createElement("option", { key: i.path, value: i.path }, i.path))), /* @__PURE__ */ React.createElement("button", { disabled: !choice || busy, className: "accent", onClick: () => assign(m.path, choice) }, "确认并复查"))), base ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "between subhead" }, /* @__PURE__ */ React.createElement("select", { "aria-label": "预览影像", value: which, onChange: (e) => {
        pick(e.target.value);
        seek(null);
      } }, images.map((a) => /* @__PURE__ */ React.createElement("option", { key: a.path, value: a.path }, short(a.path), " · ", a.modality || "未知"))), /* @__PURE__ */ React.createElement("button", { className: "switch", disabled: !mask, role: "switch", "aria-checked": !!mask && visible, onClick: () => show(!visible) }, /* @__PURE__ */ React.createElement("i", null), "标注叠加")), /* @__PURE__ */ React.createElement("div", { className: "viewer" }, err ? /* @__PURE__ */ React.createElement("div", { role: "alert" }, err) : actual ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "slice", style: { "--ratio": base.shape[0] * base.spacing[0] / (base.shape[1] * base.spacing[1]) } }, /* @__PURE__ */ React.createElement("img", { alt: r.id + " 切片", src: "data:image/png;base64," + actual.png }), actual.overlay && visible && /* @__PURE__ */ React.createElement("img", { alt: "标注叠加层", className: "overlay", src: "data:image/png;base64," + actual.overlay })), /* @__PURE__ */ React.createElement("span", { className: "v1" }, base.modality || "NIfTI", " · Z ", actual.index + 1), /* @__PURE__ */ React.createElement("span", { className: "v2" }, mask && visible ? "● Mask" : "")) : /* @__PURE__ */ React.createElement("span", null, "正在读取切片…"), waiting && actual && /* @__PURE__ */ React.createElement("span", { className: "v3" }, "读取中")), /* @__PURE__ */ React.createElement("div", { className: "row slider" }, /* @__PURE__ */ React.createElement("span", null, "切片"), /* @__PURE__ */ React.createElement("input", { "aria-label": "切片", type: "range", disabled: !actual || !!err, min: "1", max: actual?.depth ?? 1, value: sel + 1, onChange: (e) => seek(+e.target.value - 1) }), /* @__PURE__ */ React.createElement("span", null, actual ? sel + 1 + " / " + actual.depth : "—")), /* @__PURE__ */ React.createElement("div", { className: "meta" }, /* @__PURE__ */ React.createElement("div", null, "影像"), /* @__PURE__ */ React.createElement("b", null, which), /* @__PURE__ */ React.createElement("div", null, "体素矩阵"), /* @__PURE__ */ React.createElement("b", null, base.shape.join(" × ") || "读取失败"), /* @__PURE__ */ React.createElement("div", null, "间距"), /* @__PURE__ */ React.createElement("b", null, base.spacing.length ? base.spacing.map((n) => Number(n.toFixed(3))).join(" × ") + " " + (base.unit === "unknown" ? "单位未注明" : base.unit) : "—"), /* @__PURE__ */ React.createElement("div", null, "标注"), /* @__PURE__ */ React.createElement("b", null, m?.path || "未检测到"), m && /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", null, "对应关系"), /* @__PURE__ */ React.createElement("b", null, m.image || "待确认", " ", manual[m.path] ? "（人工指定）" : m.image ? "（候选）" : ""), /* @__PURE__ */ React.createElement("div", null, "标注检查"), /* @__PURE__ */ React.createElement("b", null, caption[m.state], m.labels?.length ? " · 标签 " + m.labels.slice(0, 8).join("、") : ""))), m && manual[m.path] && /* @__PURE__ */ React.createElement("button", { className: "undo", onClick: () => assign(m.path, ""), disabled: busy }, "撤销人工指定"), /* @__PURE__ */ React.createElement("p", { className: "note" }, "按文件原始体素轴预览。可叠加只表示网格相容，仍需核对部位、时间点和标注含义。")) : /* @__PURE__ */ React.createElement("p", { className: "empty" }, r.absent ? "名单内尚未收到对应资料" : "此组没有可预览的 NIfTI 影像"), r.images.filter((i) => i.format === "DICOM").map((i, k) => /* @__PURE__ */ React.createElement("p", { key: k, className: "note" }, "DICOM · ", i.modality, " · ", i.fileCount, " 个文件 · ", i.path)), !base && r.masks.map((m2) => /* @__PURE__ */ React.createElement("p", { key: m2.path, className: "note" }, m2.path, " · ", caption[m2.state]))));
    }
    function Page({ call }) {
      const [cfg, setConfig] = state(demo), [data, save] = state(null), [manual, record] = state({});
      const [busy, spin] = state(false), [error, fail] = state(""), [dialog, open] = state(false), [notice, notify] = state("");
      const [filter, filterBy] = state("all"), [query, search] = state(""), [selected, focus] = state(""), [onRight, go] = state(false);
      const last = ref(0), life = ref(null);
      const toast = (msg) => {
        notify(msg);
        clearTimeout(life.current);
        life.current = setTimeout(() => notify(""), 3500);
      };
      async function run(config, choices = {}, keep = false) {
        const n = ++last.current;
        spin(true);
        fail("");
        try {
          const d = await call("scan", { ...config, choices });
          if (n !== last.current) return;
          save(d);
          setConfig(config);
          record(choices);
          open(false);
          filterBy("all");
          search("");
          if (!keep) {
            focus(d.cases[0]?.id || "");
            go(false);
          } else toast("已重新检查，结果仅在本次页面保留");
        } catch (e) {
          if (n === last.current) fail(fmt(e));
        } finally {
          if (n === last.current) spin(false);
        }
      }
      effect(() => {
        run(demo);
        return () => {
          last.current++;
          clearTimeout(life.current);
        };
      }, []);
      const assign = (mask, image) => {
        const next = { ...manual };
        if (image) next[mask] = image;
        else delete next[mask];
        run(cfg, next, true);
      };
      const select = (k) => {
        focus(k);
        go(true);
      };
      const counts = data ? summaries(data) : {};
      const rows = (data?.cases || []).filter((r) => (filter === "all" || group(r) === filter) && r.id.toLowerCase().includes(query.trim().toLowerCase()));
      const at = Math.max(0, rows.findIndex((r) => r.id === selected));
      const current = rows[at];
      const pickFilter = (k) => {
        filterBy(k);
        focus("");
        go(false);
      };
      async function copy() {
        const info = (cfg.source === "demo" ? "合成示例 · " : "") + "共 " + counts.all + " 组，未见异常 " + counts.pass + "，缺项 " + counts.miss + "，待复核 " + counts.review + "。";
        const issues = data.cases.filter((c) => c.issues.length).map((c) => c.id + "　" + c.issues.map((x) => x.message).join(" "));
        try {
          await navigator.clipboard.writeText([info, ...issues, ...data.warnings].join("\n"));
          toast("问题清单已复制，分享前请核对编号与路径。");
        } catch {
          toast("无法使用剪贴板，请导出 CSV 查看。");
        }
      }
      const hdr = ["all", "pass", "miss", "review"];
      const text = ["全部", "未见异常", "有缺项", "待复核"];
      return /* @__PURE__ */ React.createElement("div", { className: "rd-root" }, /* @__PURE__ */ React.createElement("style", null, css), /* @__PURE__ */ React.createElement("div", { className: "rd-frame " + (onRight ? "right" : "") }, /* @__PURE__ */ React.createElement("header", null, /* @__PURE__ */ React.createElement("div", { className: "row brand" }, /* @__PURE__ */ React.createElement("span", { className: "logo" }, /* @__PURE__ */ React.createElement(Icon, { size: 23 })), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("h1", null, "影像数据检查"), /* @__PURE__ */ React.createElement("div", { className: "strap" }, "RESEARCH AGENT　/　DATA"))), /* @__PURE__ */ React.createElement("div", { className: "row buttons" }, /* @__PURE__ */ React.createElement("button", { onClick: () => {
        fail("");
        open(true);
      }, disabled: busy }, /* @__PURE__ */ React.createElement(Icon, { n: "folder" }), "选择数据"), /* @__PURE__ */ React.createElement("button", { className: "accent", onClick: () => exportList(data, cfg, manual), disabled: busy || !data?.cases.length }, /* @__PURE__ */ React.createElement(Icon, { n: "upload" }), "导出清单"))), /* @__PURE__ */ React.createElement("div", { className: "source between" }, /* @__PURE__ */ React.createElement("div", { className: "row small" }, /* @__PURE__ */ React.createElement("span", { className: "sourceLabel" }, cfg.source === "demo" ? "合成示例" : "本地只读"), cfg.source !== "demo" && /* @__PURE__ */ React.createElement("strong", { title: cfg.title }, cfg.title, cfg.sub ? "/" + cfg.sub : ""), /* @__PURE__ */ React.createElement("span", null, data?.fileCount ?? "—", " 个文件"), /* @__PURE__ */ React.createElement("i", null), /* @__PURE__ */ React.createElement("span", null, data?.expectedCount != null ? "应收 " + data.expectedCount + " 例" : "无应收名单"), /* @__PURE__ */ React.createElement("i", null), /* @__PURE__ */ React.createElement("span", null, cfg.required.join(" + ") || "只读盘点", cfg.maskFor ? " · " + cfg.maskFor + " 标注" : "")), /* @__PURE__ */ React.createElement("div", { className: "row" }, /* @__PURE__ */ React.createElement("button", { title: "重新扫描当前目录，保留本页人工选择", disabled: busy, onClick: () => run(cfg, manual, true), "aria-label": "重新扫描" }, /* @__PURE__ */ React.createElement(Icon, { n: "reload" })), /* @__PURE__ */ React.createElement("button", { disabled: busy, onClick: () => {
        fail("");
        open(true);
      } }, /* @__PURE__ */ React.createElement(Icon, { n: "settings" }), "检查要求"))), error && !dialog && /* @__PURE__ */ React.createElement("div", { role: "alert", className: "error" }, error), data?.warnings?.length > 0 && /* @__PURE__ */ React.createElement("div", { className: "hint" }, data.warnings.join(" ")), data && /* @__PURE__ */ React.createElement("main", null, /* @__PURE__ */ React.createElement("section", { className: "box roster" }, /* @__PURE__ */ React.createElement("div", { className: "between" }, /* @__PURE__ */ React.createElement("h2", null, "病例清单"), /* @__PURE__ */ React.createElement("button", { disabled: !data.cases.length, onClick: copy, title: "复制全部问题，含编号及相对路径" }, /* @__PURE__ */ React.createElement(Icon, { n: "copy", size: 14 }), "复制问题")), /* @__PURE__ */ React.createElement("div", { className: "tools" }, /* @__PURE__ */ React.createElement("div", { className: "tabs" }, hdr.map((k, i) => /* @__PURE__ */ React.createElement("button", { key: k, className: k, "aria-pressed": filter === k, onClick: () => pickFilter(k) }, text[i], " ", /* @__PURE__ */ React.createElement("b", null, counts[k])))), /* @__PURE__ */ React.createElement("div", { className: "q" }, /* @__PURE__ */ React.createElement(Icon, { n: "search" }), /* @__PURE__ */ React.createElement("input", { placeholder: "查编号", type: "search", value: query, onChange: (e) => {
        search(e.target.value);
        focus("");
        go(false);
      } }))), /* @__PURE__ */ React.createElement("div", { className: "scroller" }, /* @__PURE__ */ React.createElement("table", null, /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("th", null, "研究编号"), cfg.required.length ? cfg.required.map((m) => /* @__PURE__ */ React.createElement("th", { key: m }, m)) : /* @__PURE__ */ React.createElement("th", null, "影像"), /* @__PURE__ */ React.createElement("th", null, "Mask"), /* @__PURE__ */ React.createElement("th", null, "检查结果"), /* @__PURE__ */ React.createElement("th", null))), /* @__PURE__ */ React.createElement("tbody", null, rows.map((r) => /* @__PURE__ */ React.createElement("tr", { key: r.id, tabIndex: 0, "aria-selected": r === current, onClick: () => select(r.id), onKeyDown: (e) => {
        if (e.key === "Enter") select(r.id);
      } }, /* @__PURE__ */ React.createElement("td", { title: r.id }, r.id), cfg.required.length ? cfg.required.map((m) => {
        const imgs = r.images.filter((i) => i.format === "NIfTI" && i.modality === m);
        return /* @__PURE__ */ React.createElement("td", { key: m, title: imgs.map((i) => i.path).join(" , ") || "未检出" }, !imgs.length ? /* @__PURE__ */ React.createElement("span", { className: "dash" }, "—") : imgs.some((i) => !i.shape.length) ? /* @__PURE__ */ React.createElement("span", { className: "multi" }, /* @__PURE__ */ React.createElement(Icon, { n: "warn" })) : imgs.length > 1 ? /* @__PURE__ */ React.createElement("span", { className: "multi" }, imgs.length, " 套") : /* @__PURE__ */ React.createElement(Icon, { n: "check" }));
      }) : /* @__PURE__ */ React.createElement("td", null, r.images.length), /* @__PURE__ */ React.createElement("td", null, !r.masks.length ? /* @__PURE__ */ React.createElement("span", { className: "dash" }, "—") : r.masks.some((m) => m.state !== "ok") ? /* @__PURE__ */ React.createElement("span", { className: "multi" }, /* @__PURE__ */ React.createElement(Icon, { n: "warn" })) : /* @__PURE__ */ React.createElement(Icon, { n: "check" })), /* @__PURE__ */ React.createElement("td", null, /* @__PURE__ */ React.createElement("span", { className: "tag " + group(r) }, label(r))), /* @__PURE__ */ React.createElement("td", null, /* @__PURE__ */ React.createElement(Icon, { n: "next", size: 13 })))))), !rows.length && /* @__PURE__ */ React.createElement("p", { className: "empty" }, "没有符合条件的记录")), /* @__PURE__ */ React.createElement("footer", null, "显示 ", rows.length, " / ", data.cases.length, " 组　·　按目录与文件名推断，需人工核对")), current ? /* @__PURE__ */ React.createElement(Detail, { key: data.token + current.id, r: current, token: data.token, call, manual, busy, assign, move: (step) => select(rows[at + step].id), at, total: rows.length, focusTable: () => go(false) }) : /* @__PURE__ */ React.createElement("div", { className: "box empty" }, "选择病例查看原图与标注")), busy && !dialog && /* @__PURE__ */ React.createElement("div", { className: "toast", role: "status" }, "正在整理并核对文件…"), notice && !busy && /* @__PURE__ */ React.createElement("div", { className: "toast", role: "status" }, notice), dialog && /* @__PURE__ */ React.createElement(Options, { config: cfg, busy, err: error, call, close: () => {
        open(false);
        fail("");
      }, submit: (c) => run(c) })));
    }
    return {
      inject: ["slots", "connection"],
      apply(ctx) {
        const call = async (method, payload = {}) => {
          const res = await ctx.connection.rpc.call("/research-data", method, payload);
          if (!res?.ok) throw new Error(res?.error?.message || "无法连接影像检查服务");
          return res.value;
        };
        const id = "research-data";
        ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: id }, () => /* @__PURE__ */ React.createElement(Page, { call })));
        ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({ name: "sidebar.panellist", id, order: 28, label: () => "影像数据检查" }, () => /* @__PURE__ */ React.createElement(Icon, { size: 18 })));
      }
    };
  }
});
