// Stili della UI, iniettati nello shadow DOM (non toccano NiFi e NiFi non tocca loro).
// Palette ripresa da NiFi 1.x.

export const css = `
:host { all: initial; }
* { box-sizing: border-box; }
.sn {
  --teal: #004849; --slate: #728e9b; --bg: #f4f6f7; --line: #cfd3d7; --text: #262626;
  --muted: #6b7780; --danger: #ba554a; --warn-bg: #fff4d6; --warn: #8a6100; --ok: #1a7f4b;
  font: 13px/1.4 Roboto, "Segoe UI", Arial, sans-serif; color: var(--text);
}
.overlay {
  position: fixed; inset: 0; z-index: 2147483000; background: rgba(0, 32, 33, .45);
  display: flex; align-items: center; justify-content: center;
}
.hw-bg {
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; max-width: min(520px, 90vw);
  display: flex; align-items: center; gap: 8px; padding: 8px 10px; background: #fff; border-radius: 4px;
  border-left: 4px solid var(--teal); box-shadow: 0 4px 16px rgba(0,0,0,.3); font-size: 13px;
}
.hw-bg.ok { border-left-color: #2e7d32; }
.hw-bg.ko { border-left-color: #c62828; }
.hw-bg .grow { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dialog {
  width: min(1280px, 94vw); height: min(860px, 90vh); background: #fff; border-radius: 4px;
  box-shadow: 0 8px 32px rgba(0,0,0,.35); display: flex; flex-direction: column; overflow: hidden;
}
.dlg-head {
  display: flex; align-items: stretch; background: var(--teal); color: #fff; height: 48px; flex: none;
}
.dlg-title { display: flex; align-items: center; gap: 10px; padding: 0 18px; font-size: 16px; font-weight: 500; }
.dlg-title svg { width: 24px; height: 24px; }
.steps { display: flex; margin-left: 12px; }
.step {
  background: none; border: 0; color: #cfe3e4; padding: 0 18px; font: inherit; cursor: pointer;
  border-bottom: 3px solid transparent; display: flex; align-items: center; gap: 8px;
}
.step .n {
  width: 20px; height: 20px; border-radius: 50%; border: 1px solid currentColor; display: inline-flex;
  align-items: center; justify-content: center; font-size: 11px;
}
.step.on { color: #fff; border-bottom-color: #fff; }
.step:hover { color: #fff; }
.spacer { flex: 1; }
.badge { align-self: center; font-size: 11px; background: rgba(255,255,255,.15); padding: 2px 8px; border-radius: 10px; margin-right: 8px; }
.badge.exp { background: #b7791f; }
.close { background: none; border: 0; color: #fff; font-size: 22px; width: 48px; cursor: pointer; }
.close:hover { background: rgba(255,255,255,.12); }
.close.gear { font-size: 18px; width: 40px; }
.picker.settings { width: 520px; }
.file-sample { border: 1px dashed var(--line); border-radius: 4px; padding: 8px 10px; background: #f7f9fa; }
.settings-body { padding: 12px 16px; display: flex; flex-direction: column; gap: 10px; overflow: auto; }
.settings-body .field input[type=number] { width: 90px; }
.dlg-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }

/* ---- layout Structure: canvas + barra laterale */
.structure { flex: 1; min-height: 0; display: flex; }
.canvas-wrap { flex: 1; min-width: 0; position: relative; display: flex; }
.zoom-ctl {
  position: absolute; right: 14px; bottom: 12px; display: flex; background: #fff; border: 1px solid var(--line);
  border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,.12); overflow: hidden;
}
.zoom-ctl button { border: 0; background: #fff; color: var(--teal); font: inherit; min-width: 30px; height: 28px; cursor: pointer; border-left: 1px solid var(--line); }
.zoom-ctl button:first-child { border-left: 0; }
.zoom-ctl button:hover { background: #eef4f4; }
.zoom-ctl .pct { min-width: 52px; font-size: 12px; }
.canvas { flex: 1; overflow: auto; background: var(--bg); padding: 28px 32px 80px; position: relative; }
.canvas { cursor: grab; }
.canvas.panning { cursor: grabbing; user-select: none; }
.canvas.panning * { cursor: grabbing !important; }
.canvas-inner { position: relative; display: inline-flex; flex-direction: column; align-items: flex-start; min-width: 100%; }
.side { width: 380px; flex: none; border-left: 1px solid var(--line); overflow: auto; padding: 16px; background: #fff; }
.footer {
  flex: none; border-top: 1px solid var(--line); padding: 10px 16px; display: flex; align-items: center; gap: 12px;
  background: #fff; flex-wrap: wrap; row-gap: 8px;
}
/* Con molti pulsanti la barra va a capo invece di tagliare l'ultimo; il testo di un pulsante resta su una riga. */
.footer .btn { white-space: nowrap; }
.footer .align-tools { display: inline-flex; gap: 4px; }

/* ---- catena */
.chain { display: grid; grid-template-columns: max-content max-content; align-items: start; }
.c1 { grid-column: 1; justify-self: center; display: flex; flex-direction: column; align-items: center; }
.c1.fill { align-self: stretch; }
.stem { flex: 1; width: 2px; background: #8a989f; min-height: 0; }
.c2 { grid-column: 2; }
.wires { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.card {
  width: 260px; background: #fff; border: 1px solid #aab4ba; border-left: 5px solid var(--teal); border-radius: 3px;
  padding: 8px 10px; cursor: pointer; position: relative; box-shadow: 0 1px 2px rgba(0,0,0,.08);
}
.card:hover { border-color: var(--slate); border-left-color: var(--teal); }
.card.sel { outline: 2px solid #1e88e5; outline-offset: 1px; }
.card.funnel { width: auto; border-left-width: 1px; border-radius: 20px; padding: 6px 14px; }
.card .name { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.card .type { color: var(--muted); font-size: 11px; }
.card .warn-dot { position: absolute; top: 6px; right: 8px; color: var(--warn); font-weight: 700; }
.notes.below { position: static; margin-top: 6px; padding-top: 4px; border-top: 1px solid #e3e7ea; }
.notes {
  position: absolute; left: calc(100% + 10px); top: 0; display: flex; flex-direction: column; gap: 2px;
  font-size: 11px; color: var(--muted); white-space: nowrap;
}
.note b { font-weight: 500; color: var(--text); }
.group-box {
  border: 1px dashed var(--slate); border-radius: 6px; padding: 10px 150px 12px; margin-top: 6px; background: rgba(114,142,155,.06);
}
.group-label { font-size: 11px; color: var(--muted); text-align: center; margin-bottom: 4px; }
.card.group { border-left-color: var(--slate); background: #eef2f4; }
.link { display: flex; flex-direction: column; align-items: center; position: relative; height: 40px; }
.link .line { width: 2px; flex: 1; background: #8a989f; }
.link .lbl {
  position: absolute; left: calc(50% + 10px); top: 50%; transform: translateY(-50%); font-size: 11px; color: var(--muted);
  white-space: nowrap;
}
.link .ins {
  position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 20px; height: 20px; border-radius: 50%;
  border: 1px solid var(--slate); background: #fff; color: var(--teal); font-size: 14px; line-height: 16px; padding: 0;
  cursor: pointer; opacity: 0; transition: opacity .1s;
}
.link:hover .ins { opacity: 1; }
.plus {
  width: 64px; height: 34px; border: 2px dashed var(--slate); border-radius: 4px; background: #fff; color: var(--teal);
  font-size: 20px; cursor: pointer; line-height: 1;
}
.plus:hover { border-style: solid; background: #e9f1f2; }
.dots { color: var(--slate); letter-spacing: 2px; line-height: 1; margin-top: 4px; font-size: 16px; writing-mode: vertical-lr; }
.branches { display: flex; gap: 190px; padding: 52px 0 0 90px; }
.branch { display: flex; flex-direction: column; align-items: center; }
.branch-head.copy { background: #fff4d6; color: var(--warn); }
.note.own b { color: #b07d00; }
.branch-head {
  font-size: 11px; background: #e3ecef; color: var(--teal); padding: 2px 8px; border-radius: 10px; margin-bottom: 6px;
  white-space: nowrap;
}
.branch-head-wrap { position: relative; display: flex; flex-direction: column; align-items: center; }
.branch-head.pick { cursor: pointer; }
.branch-head.pick:hover { box-shadow: 0 0 0 1px var(--teal); }
.branch-head.none { background: #fdecea; color: var(--danger); }
.rel-menu {
  position: absolute; top: calc(100% - 2px); z-index: 5; background: #fff; border: 1px solid var(--line); border-radius: 4px;
  box-shadow: 0 4px 14px rgba(0,0,0,.15); padding: 8px 10px; min-width: 200px; font-size: 12px; white-space: nowrap; text-align: left;
}
.rel-menu .muted { margin-bottom: 6px; }
.rel-menu label.check { margin-bottom: 4px; }
.empty {
  max-width: 420px; text-align: center; color: var(--muted); margin: 40px auto 18px; font-size: 14px;
}
.empty b { color: var(--teal); }

/* ---- pannelli */
h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 18px 0 8px; font-weight: 500; }
h3:first-child { margin-top: 0; }
.field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
.field > span { font-size: 12px; color: var(--muted); }
input[type=text], select, textarea {
  font: inherit; border: 1px solid var(--line); border-radius: 3px; padding: 5px 7px; background: #fff; color: var(--text); width: 100%;
}
input[type=text]:focus, select:focus, textarea:focus { outline: none; border-color: var(--teal); box-shadow: 0 0 0 2px rgba(0,72,73,.15); }
label.check { display: flex; gap: 8px; align-items: center; margin-bottom: 10px; cursor: pointer; }
.btn {
  font: inherit; border: 1px solid var(--slate); background: #fff; color: var(--teal); border-radius: 3px; padding: 5px 12px; cursor: pointer;
}
.btn:hover:not(:disabled) { background: #e9f1f2; }
.btn.primary { background: var(--teal); border-color: var(--teal); color: #fff; }
.btn.primary:hover:not(:disabled) { background: #00393a; }
.btn.import { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; color: var(--teal); background: #e6f2f2; border-color: var(--teal); }
.btn.import:hover:not(:disabled) { background: var(--teal); color: #fff; }
.btn .btn-ico { flex: none; }
.btn.import.big { font-size: 14px; padding: 8px 18px; }
.btn.import.big .btn-ico { width: 20px; height: 20px; }
.empty-import { margin-top: 12px; text-align: center; }
.btn.danger { color: var(--danger); border-color: #d9a39d; }
.btn:disabled { opacity: .5; cursor: default; }
.btn.small { padding: 2px 8px; font-size: 12px; }
.row { display: flex; gap: 6px; align-items: center; }
.grow { flex: 1; min-width: 0; }
.rels { display: grid; grid-template-columns: auto 1fr; gap: 6px 8px; align-items: center; }
.rels .rel { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; }
.box { border: 1px solid var(--line); border-radius: 4px; padding: 10px; margin-bottom: 10px; }
.muted { color: var(--muted); font-size: 12px; }
.desc { color: var(--muted); font-size: 12px; margin-bottom: 10px; max-height: 6em; overflow: auto; }
.warnings { flex: 1; min-width: 0; font-size: 12px; color: var(--warn); max-height: 54px; overflow: auto; }
.warnings div::before { content: "⚠ "; }
.ok { color: var(--ok); }
.error { color: var(--danger); font-size: 12px; margin: 6px 0; white-space: pre-wrap; }
.banner { background: #e3f2ea; border-bottom: 1px solid #b7dcc6; padding: 10px 16px; display: flex; gap: 12px; align-items: center; }
.banner.exp { background: var(--warn-bg); border-color: #f0d68a; }
.progress { height: 4px; background: var(--line); border-radius: 2px; overflow: hidden; width: 160px; }
.progress > div { height: 100%; background: var(--teal); transition: width .15s; }
.placeholder { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; color: var(--muted); gap: 8px; padding: 40px; text-align: center; }
.placeholder h2 { color: var(--teal); font-weight: 500; margin: 0; }
.placeholder ul { text-align: left; max-width: 560px; }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0; }
code { background: #eef2f4; padding: 0 4px; border-radius: 2px; font-size: 12px; }

/* ---- selettore di tipo */
.picker-overlay { position: fixed; inset: 0; z-index: 2147483001; background: rgba(0,0,0,.2); display: flex; justify-content: center; align-items: flex-start; padding-top: 12vh; color: var(--text); font-weight: normal; text-transform: none; letter-spacing: normal; }
.picker { width: 620px; max-height: 70vh; background: #fff; border-radius: 4px; box-shadow: 0 8px 28px rgba(0,0,0,.35); display: flex; flex-direction: column; }
.picker header { padding: 12px; border-bottom: 1px solid var(--line); }
.picker header input { font-size: 15px; padding: 8px 10px; }
.picker ul { list-style: none; margin: 0; padding: 4px 0; overflow: auto; flex: 1; }
.picker li { padding: 6px 14px; cursor: pointer; display: flex; gap: 10px; align-items: baseline; }
.picker li.on { background: #e3ecef; }
.picker li .t { font-weight: 500; }
.picker li .b { color: var(--muted); font-size: 11px; }
.picker li.special .t { color: var(--teal); }
.picker footer { border-top: 1px solid var(--line); padding: 10px 14px; font-size: 12px; color: var(--muted); min-height: 52px; }

/* ---- regole, gestori, uscite in più */
.rule { border: 1px solid var(--line); border-radius: 4px; padding: 6px 8px; margin-bottom: 6px; }
.rule.open { border-color: var(--slate); }
.rule .link-btn { margin-top: 4px; }
.rule-none { font-size: 11px; margin-top: 4px; }
.rule-users { list-style: none; margin: 4px 0 0; padding: 0; max-height: 260px; overflow: auto; }
.rule-users li { padding: 2px 0; border-top: 1px solid #edf0f2; }
.rule-users label.check { margin: 0; font-size: 12px; }
.rule-users select { margin: 2px 0 4px 24px; width: calc(100% - 24px); font-size: 12px; }
.sink-row { display: flex; gap: 8px; align-items: center; border: 1px solid var(--line); border-radius: 4px; padding: 6px 10px; margin-bottom: 6px; cursor: pointer; font-size: 12px; }
.sink-row:hover { border-color: var(--slate); background: #f7f9fa; }
.sink-editor { border-color: var(--slate); }
.small-note { font-size: 11px; margin: 4px 0; }
.handler-map { display: block; margin: 6px 0 10px; }
.hm-head { font-size: 9px; fill: var(--muted); text-transform: uppercase; letter-spacing: .03em; }
.hm-proc { fill: #fff; stroke: #aab4ba; }
.hm-box { fill: #e6f0f0; stroke: var(--teal); }
.hm-text { font-size: 10px; fill: var(--text); }
.stage { border: 1px solid var(--line); border-left: 3px solid var(--teal); border-radius: 3px; padding: 8px; background: #fbfcfc; }
.stage-head { margin-bottom: 6px; }
.stage-n {
  width: 18px; height: 18px; border-radius: 50%; background: var(--teal); color: #fff; font-size: 11px;
  display: inline-flex; align-items: center; justify-content: center; flex: none;
}
.stage-arrow { text-align: center; color: var(--muted); font-size: 11px; padding: 3px 0; }
.stage .field { margin-bottom: 6px; }
.seg.grouping { display: flex; margin-bottom: 6px; }
.seg.grouping button { flex: 1; padding: 4px 6px; font-size: 12px; }
.seg button:disabled { color: #b5bec4; cursor: not-allowed; }
.groups { margin: 4px 0 8px; }
.row.wrap { flex-wrap: wrap; }
.group-chip { display: inline-flex; align-items: center; border: 1px solid var(--slate); border-radius: 12px; padding: 0 6px; background: #fff; }
.group-chip input { width: 64px; border: 0; padding: 2px; font-size: 12px; background: none; }
.group-users { list-style: none; margin: 6px 0 0; padding: 0; max-height: 220px; overflow: auto; }
.group-users li { padding: 2px 0; border-top: 1px solid #edf0f2; font-size: 12px; }
.group-users select { width: 90px; font-size: 12px; }
.stage-props { margin-top: 4px; }

.copies { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }

/* ---- stato rispetto a NiFi, ingressi multipli */
.nifi-dot, .new-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; vertical-align: middle; }
.card .nifi-dot, .card .new-dot { position: absolute; top: 7px; right: 22px; }
.card.funnel .nifi-dot, .card.funnel .new-dot { position: static; margin-right: 6px; }
.nifi-dot { background: var(--teal); }
.new-dot { background: #fff; border: 1.5px solid #e0a200; }
.scope { display: flex; gap: 150px; align-items: flex-start; }
.lane { display: flex; flex-direction: column; align-items: center; }
.lane-head { font-size: 11px; color: var(--muted); margin-bottom: 6px; }
.port-head { font-weight: 600; color: var(--slate); margin: 4px 0 8px; }
/* Ctrl+F in Structure e Life */
.find-bar {
  position: fixed; top: 64px; left: 50%; transform: translateX(-50%); width: min(560px, 90vw); z-index: 50;
  background: #fff; border: 1px solid var(--line); border-radius: 6px; box-shadow: 0 8px 28px rgba(0,0,0,.2); padding: 10px;
}
.find-bar .row { display: flex; gap: 8px; align-items: center; }
.find-bar input[type=text] { flex: 1; min-width: 0; font-size: 14px; padding: 7px 10px; }
.find-count { white-space: nowrap; font-size: 12px; }
.find-list { list-style: none; margin: 8px 0 0; padding: 0; max-height: 50vh; overflow: auto; }
.find-list li { display: flex; gap: 10px; align-items: baseline; padding: 5px 8px; border-radius: 3px; cursor: pointer; }
.find-list li.on { background: var(--teal); color: #fff; }
.find-list li.on .muted { color: #cfe3e4; }
.group-form h4 { margin: 18px 0 8px; font-size: 13px; color: var(--muted); }
.chg-tag { font-size: 11px; color: #b07b00; font-weight: 500; }
.add-lane {
  align-self: flex-start; border: 1px dashed var(--slate); background: #fff; color: var(--teal); border-radius: 4px;
  padding: 4px 10px; font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; opacity: .7;
}
.add-lane:hover { opacity: 1; border-style: solid; }
.box.linked { background: #f1f7f7; border-color: #b9d3d4; }
.small-msg { margin: 0; max-width: 320px; }

/* ---- anteprima della sincronizzazione */
.picker.preview { width: 720px; }
.picker.preview footer { display: flex; align-items: center; min-height: 0; }
.ops li { cursor: default; display: block; padding: 4px 14px; font-size: 12px; }
.ops .tag { display: inline-block; min-width: 64px; text-align: center; font-size: 11px; border-radius: 3px; padding: 0 6px; margin-right: 6px; }
.op.create .tag { background: #e3f2ea; color: var(--ok); }
.op.update .tag { background: #e3ecef; color: var(--teal); }
.op.delete .tag { background: #f8e3e0; color: var(--danger); }
.ops .blocker { color: var(--danger); font-weight: 500; }
.ops .note-line { color: var(--muted); }
.ops .warn-line { color: var(--warn); }

/* ---- Life */
.life { flex: 1; min-height: 0; display: flex; }
.life-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.life-head { display: flex; gap: 12px; align-items: center; padding: 12px 16px 6px; }
.life-title { text-align: center; }
.name-input { text-align: center; font-size: 16px !important; font-weight: 500; border-color: transparent !important; }
.name-input:hover { border-color: var(--line) !important; }
.life-desc { padding: 0 16px; margin-bottom: 4px; text-align: center; max-height: 4.3em; }
.tabs { display: flex; gap: 2px; padding: 0 16px; border-bottom: 1px solid var(--line); }
.tabs button {
  font: inherit; background: none; border: 0; border-bottom: 3px solid transparent; padding: 8px 14px; cursor: pointer; color: var(--muted);
}
.tabs button.on { color: var(--teal); border-bottom-color: var(--teal); font-weight: 500; }
.life-content { flex: 1; overflow: auto; padding: 16px 24px 40px; max-width: 900px; width: 100%; }
.life-side { width: 300px; flex: none; border-left: 1px solid var(--line); overflow: auto; padding: 16px; background: var(--bg); }
.minimap { width: 100%; max-height: 300px; background: #fff; border: 1px solid var(--line); border-radius: 4px; }
.minimap .pick { cursor: pointer; }
.minimap .pick:hover rect { stroke: #1e88e5; }
.proc-list { list-style: none; margin: 0; padding: 0; }
.proc-list li { display: flex; gap: 8px; align-items: center; padding: 5px 6px; border-radius: 3px; cursor: pointer; }
.proc-list li:hover { background: #e9f1f2; }
.proc-list li.on { background: var(--teal); color: #fff; }
.proc-list li.on .muted { color: #cfe3e4; }
.proc-list .n { font-size: 11px; width: 18px; text-align: right; opacity: .7; }
.proc-list .chg { width: 8px; height: 8px; border-radius: 50%; background: #e0a200; flex: none; }
.validation { background: var(--warn-bg); border: 1px solid #f0d68a; color: var(--warn); border-radius: 4px; padding: 8px 12px; margin-bottom: 12px; font-size: 12px; }
.validation ul { margin: 4px 0 0; padding-left: 18px; }
.prop { margin-bottom: 12px; }
.prop-name { font-size: 12px; font-weight: 500; margin-bottom: 3px; }
.prop-name .mod { color: #b07d00; font-weight: 400; }
.el-help { margin-top: 22px; border-top: 1px solid var(--line); padding-top: 4px; }
.el-help .el-note { margin: 6px 0; }
.ai-assist { margin-top: 22px; border-top: 1px solid var(--line); padding-top: 4px; }
.life-tools { margin-top: 22px; border-top: 1px solid var(--line); padding-top: 10px; }
.life-tools-bar { display: flex; align-items: center; gap: 8px; }
.life-tools-bar .btn.on { background: var(--teal); color: #fff; border-color: var(--teal); }
.el-help.embedded, .ai-assist.embedded { margin-top: 12px; border-top: 0; padding-top: 0; }
.ai-assist textarea, .ai-debug textarea { width: 100%; box-sizing: border-box; }
.ai-io { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.ai-assist .row, .ai-debug .row { margin-bottom: 10px; flex-wrap: wrap; }
.ai-debug { border: 1px solid var(--line); border-radius: 4px; padding: 2px 12px 4px; margin-bottom: 12px; background: #fafbfb; }
.ai-debug h3 { margin: 8px 0; }
.nifai { flex: 1; min-height: 0; display: flex; gap: 20px; padding: 16px; overflow: auto; }
.nifai-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.nifai-col > h3 { margin-top: 0; }
.nifai-col > * { flex-shrink: 0; }
.nifai-col .row { flex-wrap: wrap; margin-bottom: 8px; }
.nifai-sel { margin-bottom: 10px; }
.nifai-sel > p { margin: 0 0 6px; }
.nifai-sel .row { align-items: center; }
.nifai-sel-count { margin-left: auto; }
.nifai-pick { max-height: 260px; overflow: auto; border: 1px solid var(--line); border-radius: 4px; padding: 4px 6px; }
.nifai-request, .nifai-answer { width: 100%; box-sizing: border-box; margin-bottom: 8px; }
.nifai-request { min-height: 72px; }
.nifai-answer { min-height: 220px; font-size: 12px; }
.nifai-doc { max-height: 340px; overflow: auto; background: #f7f9fa; border: 1px solid var(--line); border-radius: 4px; padding: 8px 10px; font-size: 11px; margin: 0; white-space: pre; }
.nifai-size { margin: -4px 0 8px; }
.ai-send .row { flex-wrap: wrap; margin-bottom: 6px; }
.ai-note { margin: 2px 0 8px; }
.ai-wait { align-items: center; gap: 8px; }
.spinner { width: 14px; height: 14px; border: 2px solid var(--line); border-top-color: var(--teal); border-radius: 50%; animation: stranifi-spin 0.8s linear infinite; }
@keyframes stranifi-spin { to { transform: rotate(360deg); } }
.ai-reply { white-space: pre-wrap; background: #fff; border: 1px solid var(--line); border-radius: 4px; padding: 8px 10px; margin-bottom: 10px; max-height: 360px; overflow: auto; font-size: 12px; }
.ai-link h3, .settings-body h3 { margin: 8px 0 0; }
.ai-link { display: flex; flex-direction: column; gap: 8px; }
.ai-link .field input { width: 100%; box-sizing: border-box; }
.ai-test { font-size: 12px; }
.nifai-check ul { margin: 4px 0 0; padding-left: 18px; }
.nifai-changes li { margin: 2px 0; }
.el-cat { margin-top: 8px; }
.el-cat-head { cursor: pointer; user-select: none; font-weight: 500; color: var(--teal); padding: 3px 0; }
.el-fn { display: flex; gap: 6px; align-items: flex-start; padding: 6px 0 6px 14px; border-bottom: 1px solid #eef1f3; }
.el-fn code { font-size: 12px; }
.el-fn .el-ex { display: block; color: var(--slate); margin-top: 2px; word-break: break-all; }
.prop-name .req { color: var(--danger); margin-left: 2px; }
.prop-name .el { font-size: 9px; border: 1px solid var(--slate); color: var(--slate); border-radius: 2px; padding: 0 3px; margin-left: 6px; vertical-align: 1px; }
.prop-help { font-size: 11px; color: var(--muted); margin-top: 2px; }
h3.toggle { cursor: pointer; user-select: none; }
h3.toggle:hover { color: var(--teal); }
input[type=number], input[type=password] {
  font: inherit; border: 1px solid var(--line); border-radius: 3px; padding: 5px 7px; background: #fff; color: var(--text);
}
input[type=password] { width: 100%; }
textarea { resize: vertical; }
.mono, textarea.mono, input.mono { font-family: Consolas, "Roboto Mono", monospace; font-size: 12px; }
.dyn { margin-bottom: 12px; }
.dyn-head, .dyn-row { display: grid; grid-template-columns: 200px 1fr; gap: 8px; align-items: start; }
.dyn-head { font-size: 11px; color: var(--muted); margin-bottom: 4px; }
.dyn-row { margin-bottom: 6px; }
.preview-val { font-size: 11px; color: var(--ok); margin-top: 2px; font-family: Consolas, monospace; word-break: break-all; }
.seg { display: inline-flex; border: 1px solid var(--slate); border-radius: 3px; overflow: hidden; }
.seg button { font: inherit; border: 0; background: #fff; color: var(--teal); padding: 5px 12px; cursor: pointer; border-left: 1px solid var(--slate); }
.seg button:first-child { border-left: 0; }
.seg button.on { background: var(--teal); color: #fff; }
.days { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.days label { border: 1px solid var(--line); border-radius: 3px; padding: 3px 8px; cursor: pointer; user-select: none; }
.days label.on { background: #e3ecef; border-color: var(--teal); color: var(--teal); }
.days input { display: none; }
.sched-result { margin-top: 14px; padding: 10px 12px; border-radius: 4px; background: #e3f2ea; }
.sched-result.bad { background: #f8e3e0; color: var(--danger); }
.conds { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; }
.cond { display: grid; grid-template-columns: 80px 1fr 200px 1fr auto; gap: 6px; align-items: center; width: 100%; }
.cond .join { font-size: 12px; color: var(--muted); text-align: right; }
select.join { color: var(--teal); }
.box.route { background: #fafbfb; }
.tree { border: 1px solid var(--line); border-radius: 3px; max-height: 240px; overflow: auto; margin-bottom: 10px; }
.tree .leaf { padding: 2px 8px; cursor: pointer; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tree .leaf:hover { background: #e9f1f2; }
.tree .leaf.object code, .tree .leaf.array code { color: var(--muted); }
a.btn { text-decoration: none; display: inline-block; }
iframe.playground { width: 100%; height: 560px; border: 1px solid var(--line); border-radius: 4px; margin-top: 10px; }

/* ---- Boring stuff */
.boring { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.boring .tabs { padding-top: 6px; align-items: center; flex-wrap: wrap; }
.tabs .tab-sep { width: 1px; align-self: stretch; background: var(--line); margin: 6px 6px; }
.boring .tabs .reload { margin-left: 8px; }
.count { display: inline-block; min-width: 18px; padding: 0 5px; border-radius: 9px; background: #e3ecef; color: var(--teal); font-size: 11px; margin-left: 4px; }
.count.bad { background: #f8e3e0; color: var(--danger); }
.boring-content { flex: 1; overflow: auto; padding: 16px 24px 40px; }
.boring-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 28px; align-items: start; }
.slot-group { border: 1px solid var(--line); border-radius: 4px; padding: 8px 10px; margin-bottom: 10px; }
.slot-owner { font-weight: 500; margin-bottom: 6px; }
.slot { display: grid; grid-template-columns: 170px 1fr; gap: 8px; align-items: center; margin-bottom: 6px; }
.slot-name { font-size: 12px; }
.req { color: var(--danger); margin-left: 2px; }
select.missing { border-color: #e2a39b; background: #fff7f6; }
.btn.on { background: #e3ecef; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { font: inherit; font-size: 12px; border: 1px solid var(--line); background: #fff; border-radius: 12px; padding: 3px 10px; cursor: pointer; }
.chip.on { border-color: var(--teal); background: #e3ecef; color: var(--teal); }
.box.result { font-size: 12px; background: #f1f7f7; }
.warn-text { color: var(--warn); }
.hint { padding: 20px; border: 1px dashed var(--line); border-radius: 4px; }
.svc-editor .name-input.left { text-align: left; }
.svc-state { font-size: 12px; padding: 6px 10px; border-radius: 4px; margin: 8px 0; background: #eef2f4; }
.svc-state.enabled { background: #e3f2ea; color: var(--ok); }
.svc-state.new { background: #fff8e1; color: #8a6100; }
.svc-state.inherited { background: #eef0fb; color: #3b4a8a; }
.inherited-row { padding: 4px 0; border-bottom: 1px solid var(--line); }
.ctrl-list .row { padding: 6px 0; border-bottom: 1px solid var(--line); }
.var-row input.name { width: 12em; flex: none; }
.param { border: 1px solid var(--line); border-radius: 4px; padding: 8px; margin-bottom: 8px; display: flex; flex-direction: column; gap: 6px; }
.param .pname { font-size: 12px; }
.param .chg { width: 8px; height: 8px; border-radius: 50%; background: #e0a200; flex: none; }
.param .pdesc { font-size: 12px; }
.cands { max-height: 520px; overflow: auto; }
.cand { display: flex; gap: 8px; align-items: center; padding: 6px 4px; border-bottom: 1px solid #edf0f2; font-size: 12px; }
.qform { display: grid; grid-template-columns: 1fr 1fr; gap: 0 12px; }
.qform .field:nth-child(4), .qform .field:nth-child(5) { grid-column: 1 / -1; }
.prios { display: flex; flex-direction: column; gap: 2px; }
.prios label.check { margin: 0; font-size: 12px; }
.prios .ord { display: inline-block; width: 16px; height: 16px; border-radius: 50%; background: var(--teal); color: #fff; font-size: 10px; text-align: center; line-height: 16px; }
.queue { border: 1px solid var(--line); border-radius: 4px; padding: 6px 10px; margin-bottom: 6px; font-size: 12px; }
.queue > .row { cursor: pointer; }
.queue.open { border-color: var(--teal); }
.queue .qform { margin-top: 8px; }
.qsum { font-size: 11px; margin-top: 2px; }
.tag-own { font-size: 10px; background: #fff4d6; color: var(--warn); border-radius: 3px; padding: 0 5px; }

/* ---- Highway */
.hw { flex: 1; min-height: 0; display: flex; }
.param-grid { display: flex; flex-direction: column; gap: 4px; max-width: 640px; }
.param-grid input { width: 280px; }
.hw-side { width: 290px; flex: none; border-right: 1px solid var(--line); overflow: auto; padding: 12px; background: var(--bg); display: flex; flex-direction: column; gap: 8px; }
.hw-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.hw-split { width: 6px; flex: none; margin-left: -3px; margin-right: -3px; cursor: col-resize; z-index: 1; touch-action: none; }
.hw-split:hover, .hw-split:active { background: var(--teal); opacity: 0.35; }
.hw.suite { flex-direction: column; }
.hw.suite .hw-main { overflow: auto; padding: 14px 18px; }
.suite-foot { padding: 8px 18px; border-top: 1px solid var(--line); gap: 12px; }
.suite-table { width: 100%; border-collapse: collapse; }
.suite-table th, .suite-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
.suite-table tr.ok td:nth-child(4) { color: #2f7d32; }
.suite-table tr.ko td:nth-child(4), .suite-table tr.error td:nth-child(4) { color: #b3261e; }
.box.ok { border-color: #2f7d32; color: #2f7d32; }
.box.error { border-color: #b3261e; color: #b3261e; }
.list-head { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); cursor: default !important; background: none !important; padding-top: 8px !important; }
.verdict-dot { font-weight: 600; }
.verdict-dot.ok { color: #2f7d32; }
.verdict-dot.ko { color: #b3261e; }
.proc-list li.on .verdict-dot { color: #fff; }
.hw-props { padding: 4px 0; }
.jolt-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.jolt-out { background: #f7f9fa; border: 1px solid var(--line); border-radius: 4px; padding: 8px; margin: 4px 0 0; max-height: 320px; overflow: auto; white-space: pre-wrap; }
.jolt-try .ok { color: #2f7d32; font-weight: 500; }
.hw-main .tabs { padding-top: 6px; align-items: center; }
.hw-what { margin-left: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 360px; }
.hw-content { flex: 1; overflow: auto; padding: 16px 24px 40px; }
.hw-list li { align-items: flex-start; }
.hw-list li .muted { font-size: 11px; }
.run-dot { width: 8px; height: 8px; border-radius: 50%; background: #c3cbd0; flex: none; margin-top: 5px; }
.run-dot.running { background: var(--ok); }
.run-dot.disabled { background: transparent; border: 1px solid #c3cbd0; }
.hw-progress { max-width: 280px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.node-list { list-style: none; margin: 0; padding: 0; }
.node-list li { display: flex; align-items: center; gap: 6px; padding: 3px 4px; border-radius: 3px; }
.node-list li.off .nm { color: var(--muted); }
.node-list li.ex .nm { text-decoration: line-through; color: var(--muted); }
.node-list li.in { background: #e3ecef; }
.node-list .nm { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 12px; }
.role-btn { font: inherit; font-size: 10px; width: 22px; height: 20px; border: 1px solid var(--line); background: #fff; color: var(--slate); border-radius: 3px; cursor: pointer; padding: 0; }
.role-btn.on { background: var(--teal); border-color: var(--teal); color: #fff; }
.role-btn:disabled { opacity: .3; cursor: default; }
.graph-tools { margin-bottom: 10px; }
.graph { width: 100%; height: calc(100% - 44px); min-height: 380px; background: #fff; border: 1px solid var(--line); border-radius: 4px; }
.graph-wrap { height: 100%; }
.graph { cursor: grab; touch-action: none; user-select: none; }
.graph:active { cursor: grabbing; }
.graph-tools { display: flex; align-items: center; gap: 10px; }
.live { display: flex; flex-direction: column; gap: 10px; }
.proc-stats { margin: 12px 0; overflow-x: auto; }
.hw-report { margin: 10px 0; }
.proc-list li.multi { background: color-mix(in srgb, var(--teal) 14%, transparent); }
.life-multi { margin: 6px 0; }
.life-multi-hint { font-size: 11px; margin: -4px 0 4px; }
.repl-scope { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 12px; padding: 10px; margin: 8px 0; border: 1px solid var(--line); border-radius: 8px; }
.repl-scope-list { max-height: 200px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; margin-top: 4px; }
.repl-scope-list .check { margin: 0; gap: 6px; }
.repl-tree { margin: 0; }
.hw-foreign { flex: 1; min-height: 0; overflow: auto; padding: 4px 2px; }
.hw-foreign-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.hw-report .row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.hw-report-busy { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); }
.hw-report .error-text { color: var(--danger, #c0392b); }
.hw-report-list { list-style: none; margin: 6px 0 0; padding: 0; display: flex; flex-direction: column; gap: 4px; max-height: 220px; overflow-y: auto; }
.hw-report-list li { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border: 1px solid var(--line); border-radius: 6px; }
.hw-report-list li > span:first-child { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.proc-stats table { border-collapse: collapse; width: 100%; font-size: 12px; }
.proc-stats th { text-align: left; font-weight: 600; color: var(--muted); border-bottom: 1px solid var(--line); padding: 4px 8px; white-space: nowrap; }
.proc-stats td { border-bottom: 1px solid var(--line); padding: 5px 8px; vertical-align: top; }
.proc-stats tr.idle td { color: var(--muted); }
.proc-stats tr.bad td.ps-name { border-left: 3px solid var(--danger); }
.ps-name { max-width: 240px; }
.ps-name > div:first-child { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ps-slow { margin-left: 6px; font-size: 10px; font-weight: 600; color: #8a5a00; background: #fff3d6; border-radius: 3px; padding: 1px 5px; }
.ps-bar { height: 4px; background: #e3ecef; border-radius: 2px; margin: 3px 0; width: 80px; }
.ps-bar > div { height: 100%; background: var(--teal); border-radius: 2px; }
.ps-route { display: inline-block; margin: 0 4px 3px 0; padding: 1px 6px; border-radius: 3px; background: #e6f2f2; white-space: nowrap; }
.ps-route.bad { background: #fde7e4; color: var(--danger); }
.ps-err { color: var(--danger); font-weight: 600; margin-right: 6px; }
.ps-warn { color: #8a5a00; margin-right: 6px; }
.ps-ok { color: var(--ok); }
.ps-msg { color: var(--muted); max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live-head { display: flex; flex-wrap: wrap; gap: 6px 18px; align-items: baseline; font-size: 13px; }
.live-bar { height: 8px; background: #e3ecef; border-radius: 4px; overflow: hidden; }
.live-bar > div { height: 100%; background: var(--teal); transition: width .2s; }
.live-track { list-style: none; margin: 0; padding: 0; font-size: 12px; overflow: auto; }
.live-track li { display: flex; align-items: center; gap: 8px; padding: 3px 6px; border-left: 2px solid #d5dade; margin-left: 6px; }
.live-track li.here { background: #e6f2f2; border-left-color: var(--teal); font-weight: 600; }
.live-dot { width: 8px; height: 8px; border-radius: 50%; background: #d5dade; flex: none; margin-left: -11px; }
.live-track li.here .live-dot { background: var(--teal); box-shadow: 0 0 0 3px rgba(0,72,73,.2); }
.live-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.live-q { color: #8a5a00; }
.live-a { color: var(--ok); }
.live-left { min-width: 70px; text-align: right; }
.graph polyline { stroke-width: 6; }
.graph .e-in { stroke: var(--teal); }
.graph .e-out { stroke: #e0a200; stroke-dasharray: 18 10; }
.graph .e-off { stroke: #d5dade; }
.graph .n rect, .graph .n circle { fill: #fff; stroke: #aab4ba; stroke-width: 4; }
.graph .n.group rect { fill: #eef2f4; stroke-dasharray: 16 10; }
.graph .n.in rect, .graph .n.in circle { fill: #e3ecef; stroke: var(--teal); stroke-width: 6; }
.graph .n.start rect, .graph .n.start circle { stroke: var(--ok); stroke-width: 12; }
.graph .n.end rect, .graph .n.end circle { stroke: #00393a; stroke-width: 12; }
.graph .n.off { opacity: .55; }
.graph .n.ex { opacity: .45; }
.graph .n.pick { cursor: pointer; }
.graph .n.pick:hover rect, .graph .n.pick:hover circle { stroke: #1e88e5; }
.graph .strike { stroke: var(--danger); stroke-width: 8; }
.graph .t1 { font-size: 38px; fill: var(--text); }
.graph .t2 { font-size: 26px; fill: var(--muted); }
.graph .role { font-size: 30px; font-weight: 700; fill: var(--teal); }
.graph .n.ex .t1 { text-decoration: line-through; }
.sample { border: 1px solid var(--line); border-radius: 4px; padding: 10px; margin-bottom: 12px; display: flex; flex-direction: column; gap: 8px; max-width: 860px; }
.sample input[type=number] { width: 72px; }
.attr-grid { display: flex; flex-direction: column; gap: 4px; }
.attr-row { display: grid; grid-template-columns: 220px 1fr auto; gap: 6px; align-items: center; }
.hw-input input[type=number], .hw-expect input[type=number] { width: 80px; }
.exp-exits { display: flex; flex-direction: column; gap: 4px; max-width: 860px; }
.exp-exit { display: flex; gap: 6px; align-items: center; border-bottom: 1px solid #edf0f2; padding: 4px 0; font-size: 12px; }
.exp-attr { display: grid; grid-template-columns: 200px 140px 1fr 200px auto; gap: 6px; align-items: center; margin-bottom: 6px; max-width: 960px; }
.exp-content { border: 1px solid var(--line); border-radius: 4px; padding: 8px; margin-bottom: 8px; max-width: 860px; display: flex; flex-direction: column; gap: 6px; }
.exp-content select { width: auto; }
.verdict { padding: 10px 14px; border-radius: 4px; background: #eef2f4; margin-bottom: 10px; font-weight: 500; }
.verdict.good { background: #e3f2ea; color: var(--ok); }
.verdict.bad { background: #f8e3e0; color: var(--danger); }
.timing { padding: 10px 14px; border-radius: 4px; border-left: 4px solid var(--ok); background: #f4f8f5; margin-bottom: 10px; display: flex; flex-direction: column; gap: 4px; }
.timing.bad { border-left-color: var(--danger); background: #fbf2f0; }
.timing ul { margin: 2px 0 2px 18px; padding: 0; }
.timing-main { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.timing-clock { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.outcomes { list-style: none; margin: 0 0 12px; padding: 0; font-size: 12px; }
.outcomes li { padding: 2px 0; }
.outcomes .mk { display: inline-block; width: 16px; font-weight: 700; }
.outcomes .good .mk { color: var(--ok); }
.outcomes .bad { color: var(--danger); }
.outcomes .na .mk { color: var(--muted); }
.note-line { margin: 4px 0; }
.exit-block { border: 1px solid var(--line); border-radius: 4px; margin: 8px 0; }
.exit-head { padding: 8px 10px; cursor: pointer; }
.exit-block.empty-exit .exit-head { cursor: default; opacity: .7; }
.count.big { font-size: 13px; min-width: 26px; text-align: center; }
.ffs { padding: 0 10px 10px; display: flex; flex-direction: column; gap: 8px; }
.ff { border: 1px solid #e3e7ea; border-left: 4px solid var(--teal); border-radius: 3px; padding: 8px 10px; background: #fcfdfd; }
.ff-head { margin-bottom: 6px; }
table.attrs { border-collapse: collapse; font-size: 12px; margin-bottom: 4px; width: 100%; }
table.attrs th { text-align: left; font-weight: 500; padding: 1px 10px 1px 0; white-space: nowrap; width: 1%; vertical-align: top; }
table.attrs td { padding: 1px 0; word-break: break-all; }
table.attrs td.mk { width: 18px; font-weight: 700; color: var(--muted); }
table.attrs.hl { background: #fff8e1; border-radius: 3px; }
table.attrs.hl tr.good td.mk { color: var(--ok); }
table.attrs.hl tr.bad td.mk, table.attrs.hl tr.bad th { color: var(--danger); }
table.attrs tr.new td.mk, table.attrs tr.new th { color: var(--ok); }
table.attrs tr.changed td.mk, table.attrs tr.changed th { color: #b07d00; }
table.attrs.all { opacity: .85; }
.link-btn { font: inherit; font-size: 11px; border: 0; background: none; color: var(--teal); cursor: pointer; padding: 2px 0; }
pre.content { background: #f4f6f7; border: 1px solid #e3e7ea; border-radius: 3px; padding: 8px; font-size: 12px; max-height: 320px; overflow: auto; margin: 6px 0 0; white-space: pre-wrap; word-break: break-all; font-family: Consolas, "Roboto Mono", monospace; }

/* ---- visualizzatore dei contenuti ("View content") */
.viewer-overlay { position: fixed; inset: 0; z-index: 2147483000; background: #fff; display: flex; }
.viewer { flex: 1; min-width: 0; display: flex; flex-direction: column; background: #fff; }
.viewer-head { gap: 8px; align-items: center; padding-right: 10px; }
.viewer-title { padding-right: 0; min-width: 0; }
.viewer-file { font-weight: 400; opacity: .9; font-family: Consolas, "Roboto Mono", monospace; font-size: 13px; max-width: 34vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.viewer-sub { color: #cfe3e4; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.viewer-head .badge { margin-right: 0; white-space: nowrap; }
.viewer-nav { display: flex; align-items: center; gap: 2px; font-size: 12px; white-space: nowrap; }
.viewer-nav .close { width: 30px; height: 30px; font-size: 13px; }
.viewer-nav .close:disabled { opacity: .35; cursor: default; }
.viewer-native { background: transparent; color: #fff; border-color: rgba(255,255,255,.5); }
.viewer-native:hover:not(:disabled) { background: rgba(255,255,255,.12) !important; }
.viewer-tools { display: flex; align-items: center; gap: 6px; padding: 8px 12px; border-bottom: 1px solid var(--line); flex-wrap: wrap; background: #fafbfc; }
.viewer-tools .seg button { padding: 3px 10px; font-size: 12px; }
.viewer-tools .viewer-enc { width: auto; font-size: 12px; padding: 2px 4px; }
.viewer-tools label.check { margin: 0 0 0 4px; font-size: 12px; }
.viewer-body { flex: 1; min-height: 0; display: flex; }
.viewer-main { flex: 1; min-width: 0; display: flex; flex-direction: column; position: relative; }
.viewer-content { flex: 1; min-height: 0; display: flex; position: relative; }
.viewer-msg { margin: 40px auto; max-width: 640px; text-align: center; font-size: 13px; }
.viewer-status { display: flex; gap: 4px; align-items: center; border-top: 1px solid var(--line); padding: 4px 12px; font-size: 12px; color: var(--muted); min-height: 26px; background: #fafbfc; white-space: nowrap; overflow: hidden; }
.viewer-status .error { margin: 0; }
.viewer-status .st + .st::before { content: "·"; margin: 0 6px; color: var(--muted); }
.viewer-fab {
  position: fixed; right: 18px; bottom: 18px; z-index: 2147483000; font: 13px Roboto, "Segoe UI", Arial, sans-serif; background: #004849;
  color: #fff; border: 0; border-radius: 18px; padding: 8px 16px; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.3);
}
.viewer-fab:hover { background: #00393a; }

/* ricerca */
.viewer-search {
  position: absolute; top: 8px; right: 22px; z-index: 5; display: flex; align-items: center; gap: 3px; background: #fff;
  border: 1px solid var(--slate); border-radius: 4px; padding: 4px 6px; box-shadow: 0 2px 10px rgba(0,0,0,.18);
}
.viewer-search input[type=text] { width: 240px; padding: 3px 6px; }
.viewer-search .sbtn { font: 12px Consolas, monospace; min-width: 24px; height: 24px; border: 1px solid transparent; background: none; color: var(--text); border-radius: 3px; cursor: pointer; }
.viewer-search .sbtn:hover:not(:disabled) { background: #eef2f4; }
.viewer-search .sbtn.on { border-color: var(--teal); background: #e3ecef; color: var(--teal); }
.viewer-search .sbtn:disabled { opacity: .4; cursor: default; }
.viewer-search .scount { font-size: 12px; color: var(--muted); min-width: 86px; text-align: center; white-space: nowrap; }
.viewer-search .scount.none { color: var(--danger); }
.viewer-search label.check { margin: 0 4px; font-size: 12px; white-space: nowrap; }

/* testo */
.tv { flex: 1; overflow: auto; position: relative; font: 12.5px/18px Consolas, "Roboto Mono", "Courier New", monospace; outline: none; background: #fff; }
.tv-probe { position: absolute; visibility: hidden; white-space: pre; font: inherit; }
.tv-inner { position: relative; min-width: 100%; }
.tv-line { position: absolute; left: 0; right: 0; height: 18px; white-space: pre; display: flex; }
.tv-line.flash { background: #fff4d6; }
.tv-num {
  position: sticky; left: 0; flex: none; text-align: right; padding-right: 10px; color: #9aa6ad; background: #f4f6f7;
  border-right: 1px solid #e3e7ea; user-select: none; z-index: 1;
}
.tv-text { padding-left: 8px; tab-size: 4; }
.tv mark, .tb mark { background: #ffe98a; color: inherit; border-radius: 2px; }
.tv mark.cur { background: #ff9f43; outline: 1px solid #e07b12; }
.tv.all .tv-text { background: #cde3f7; }

/* tabella */
.tb-wrap { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.tb { flex: 1; overflow: auto; position: relative; font-size: 12px; }
.tb-inner { position: relative; }
.tb-head, .tb-row { display: flex; height: 24px; align-items: center; }
.tb-head { position: sticky; top: 0; z-index: 2; background: #e3ecef; font-weight: 500; color: var(--teal); border-bottom: 1px solid var(--line); }
.tb-row { position: absolute; left: 0; border-bottom: 1px solid #eef1f3; cursor: pointer; font-family: Consolas, "Roboto Mono", monospace; }
.tb-row:hover { background: #f4f8f9; }
.tb-row.hit { background: #fff8d6; }
.tb-row.cur { background: #ffe0b8; }
.tb-row.sel { outline: 2px solid #1e88e5; outline-offset: -2px; }
.tb-cell, .tb-num { flex: none; padding: 0 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; border-right: 1px solid #eef1f3; height: 100%; line-height: 24px; }
.tb-num { color: #9aa6ad; text-align: right; position: sticky; left: 0; background: #f4f6f7; z-index: 1; }
.tb-head .tb-num { background: #e3ecef; }
.tb-detail { flex: none; max-height: 40%; display: flex; flex-direction: column; border-top: 2px solid var(--line); padding: 6px 12px; background: #fafbfc; }
.tb-detail pre { flex: 1; overflow: auto; margin: 6px 0 0; font: 12px/1.45 Consolas, "Roboto Mono", monospace; white-space: pre-wrap; word-break: break-all; }

/* immagini e PDF */
.viewer-image { flex: 1; overflow: auto; display: flex; align-items: flex-start; justify-content: center; padding: 16px; cursor: zoom-in;
  background: repeating-conic-gradient(#eef1f3 0 25%, #fff 0 50%) 0 0 / 20px 20px; }
.viewer-image.fit { align-items: center; cursor: zoom-out; }
.viewer-image.fit img { max-width: 100%; max-height: 100%; object-fit: contain; }
.viewer-pdf { flex: 1; border: 0; }

/* attributi */
aside.attrs { width: 360px; flex: none; border-left: 1px solid var(--line); display: flex; flex-direction: column; background: #fff; min-height: 0; }
aside.attrs.wide { width: min(55vw, 900px); }
.attrs-head { padding: 8px 10px 4px; }
.attrs-tools { padding: 0 10px 8px; border-bottom: 1px solid var(--line); }
.attrs-tools input[type=text] { padding: 3px 6px; font-size: 12px; }
.attrs-note { padding: 4px 10px; }
.attrs-list { flex: 1; overflow: auto; padding: 4px 0 12px; }
.attr { padding: 5px 10px; border-bottom: 1px solid #eef1f3; }
.attr:hover { background: #f7f9fa; }
.attr-name { font: 11px Consolas, "Roboto Mono", monospace; color: var(--teal); cursor: copy; font-weight: 600; word-break: break-all; }
.attr-val { font: 12px/1.4 Consolas, "Roboto Mono", monospace; white-space: pre-wrap; word-break: break-all; cursor: copy; max-height: 12em; overflow: auto; }
.attr-prev { font: 11px Consolas, "Roboto Mono", monospace; color: var(--muted); text-decoration: line-through; white-space: pre-wrap; word-break: break-all; }
.attrs-info { padding: 8px 10px; }
.attrs-info dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 10px; margin: 6px 0 0; font-size: 12px; }
.attrs-info dt { color: var(--muted); }
.attrs-info dd { margin: 0; word-break: break-all; font-family: Consolas, "Roboto Mono", monospace; }

/* Processor e code (Structure) */
.picker.state-panel { width: 760px; max-height: 80vh; }
.picker.rename-panel { width: 620px; max-height: 85vh; }
.rename-body { overflow: auto; }
.rename-procs { list-style: none; margin: 6px 0; padding: 0; max-height: 160px; overflow: auto; border: 1px solid var(--line, #ddd); border-radius: 4px; }
.rename-procs li { padding: 2px 8px; }
.rename-preview { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; }
.rename-preview td, .rename-preview th { text-align: left; padding: 3px 6px; border-bottom: 1px solid var(--line, #eee); }
.rename-preview tr.bad td { color: var(--warn); }
.align-tools { display: inline-flex; gap: 4px; }
.copy-props { margin-top: 16px; border-top: 1px solid var(--line, #eee); padding-top: 8px; }
.copy-props .check { display: block; margin: 2px 0; font-size: 12px; }
.copy-nifi-list { list-style: none; margin: 6px 0; padding: 0; max-height: 220px; overflow: auto; font-size: 12px; }
.copy-nifi-list li { padding: 3px 6px; cursor: pointer; border-radius: 3px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.copy-nifi-list li:hover { background: #e6f2f2; }
.picker .copy-nifi-list { max-height: 45vh; margin-top: 8px; }
.svc-add { margin: 6px 0 10px; }
.svc-add .copy-nifi-list li { display: flex; gap: 8px; align-items: baseline; }
.svc-add > input, .svc-add .row + .row { margin-top: 6px; }
.svc-inline { margin: 6px 0 10px 12px; padding: 8px 10px; border-left: 3px solid var(--teal); background: #f7fafa; }
.copy-nifi-list li .b { color: var(--muted); font-size: 11px; margin-left: 8px; }
.state-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.state-tabs { display: flex; gap: 6px; margin-top: 10px; }
.state-filters { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
.state-filters input[type=text] { flex: 1; min-width: 0; width: auto; font-size: 14px; padding: 7px 10px; }
.state-filters select { width: auto; flex: none; max-width: 230px; }
.state-filters label.check { margin: 0; white-space: nowrap; }
label.check.state-all { margin: 8px 0 0; font-size: 12px; }
.state-list li { padding: 2px 14px; }
.state-list li label.check { margin: 0; width: 100%; }
.state-list .st { font-size: 11px; min-width: 104px; color: var(--muted); }
.state-list .st-running { color: #1f7a3a; }
.state-list .st-disabled { color: #a05a00; }
.state-list .st-done { color: #1f7a3a; }
.state-list .st-error { color: var(--warn); }
.state-ordered { display: flex; flex-direction: column; gap: 4px; margin-bottom: 6px; }
.state-ordered .state-list { max-height: 140px; overflow: auto; }
.state-list .qn { font-size: 12px; min-width: 44px; text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
.state-list .qn.full { color: var(--text); font-weight: 600; }
.state-list .warn-inline { color: var(--warn); font-size: 11px; }
.state-actions { border-top: 1px solid var(--line); padding: 10px 12px; }
.state-buttons { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
/* Process group compattati in Structure */
.card.group.collapsed { cursor: pointer; }
.card.group .grp-toggle { position: absolute; bottom: 4px; right: 6px; border: 0; background: none; color: var(--teal); cursor: pointer; font: inherit; font-size: 12px; padding: 2px 4px; }
.card.group .grp-toggle:hover { text-decoration: underline; }
.card.group .grp-sum { font-size: 11px; color: var(--muted); margin-top: 2px; }
/* Stato su NiFi sui box di Structure */
.run-st { display: inline-block; min-width: 14px; margin-right: 5px; font-size: 11px; text-align: center; }
.run-st.running { color: #1f7a3a; }
.run-st.stopped { color: #b3261e; }
.run-st.disabled { color: #8a6d3b; }
.run-st.invalid { color: var(--warn); }
.run-st.validating { color: var(--muted); }
/* Avvisi di Processor X */
.log-inline { flex: 1; min-width: 0; }
.log-inline .error { display: block; margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.btn.log-btn { white-space: nowrap; }
.btn.log-btn.has-warn { color: #8a5a00; border-color: #e0b85c; }
.btn.log-btn.has-err { color: var(--danger); border-color: #d9a39d; }
.log-btn .badge { display: inline-block; min-width: 18px; padding: 0 5px; margin-left: 6px; border-radius: 9px; background: var(--warn); color: #fff; font-size: 11px; line-height: 18px; text-align: center; }
.log-btn.has-err .badge { background: var(--danger); }
.picker.log-panel { width: 760px; max-height: 80vh; }
.log-list { list-style: none; margin: 0; padding: 8px 0; overflow: auto; }
.log-list li { padding: 8px 16px; border-bottom: 1px solid #eef1f3; font-size: 13px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; cursor: default; }
.log-list li.warn::before { content: "⚠ "; color: var(--warn); }
.log-list li.err { color: var(--danger); }
.log-list li.err::before { content: "✕ "; }
/* Processor disabilitati ridotti (Structure) e filtro di Autostrade */
.card.disabled-min { width: auto; min-width: 140px; max-width: 260px; padding: 3px 10px; border-left-color: #c3cbd0; background: #f4f6f7; color: var(--muted); font-size: 12px; }
.card.disabled-min .name { font-weight: normal; }
.zoom-ctl button.on { background: #e3ecef; }
.hw-search { display: flex; gap: 6px; }
.hw-search input { flex: 1; min-width: 0; }
.hw-search select { width: auto; flex: none; }
.ai-chat-link { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
.ai-chat-link input[type=text] { flex: 1; min-width: 0; width: auto; font-size: 12px; font-family: Consolas, "Roboto Mono", monospace; }
.ai-chat-link .muted { white-space: nowrap; }

/* ---- colli di bottiglia */
.bottle-bar { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; }
.bottle-item { background: #fff; border: 1px solid var(--line); border-left: 4px solid var(--slate); border-radius: 3px; padding: 8px 10px; margin-bottom: 8px; }
.bottle-item.high { border-left-color: var(--danger); }
.bottle-item.medium { border-left-color: var(--warn); }
.bottle-head { display: flex; gap: 8px; align-items: center; }
.bottle-rank { background: var(--teal); color: #fff; border-radius: 50%; width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; }
.bottle-sev { font-size: 11px; padding: 1px 6px; border-radius: 8px; background: var(--bg); }
.bottle-sev.high { background: #fdecea; color: var(--danger); }
.bottle-sev.medium { background: var(--warn-bg); color: var(--warn); }
.bottle-reasons, .bottle-tips { margin: 6px 0 0; padding-left: 18px; font-size: 12px; }
.bottle-tips { color: var(--ok); }

/* ---- Boring stuff: Cerca flowfile, Controllo, Cerca e sostituisci, Confronta */
a.link { color: var(--teal); cursor: pointer; text-decoration: underline; }
.ffs-bar { margin-bottom: 6px; }
.ffs-bar select { width: auto; max-width: 220px; }
.ffs-hits { display: flex; flex-direction: column; gap: 4px; }
.ffs-hit { display: flex; gap: 10px; align-items: center; font: inherit; text-align: left; background: #fff; border: 1px solid var(--line); border-radius: 3px; padding: 5px 8px; cursor: pointer; }
.ffs-hit:hover { background: #f1f7f7; }
.ffs-hit.on { border-color: var(--teal); background: #e3ecef; }
.ffs-path { margin-bottom: 8px; }
.ffs-life { list-style: none; margin: 0; padding: 0 0 0 14px; border-left: 2px solid var(--line); }
.ffs-step { position: relative; background: #fff; border: 1px solid var(--line); border-radius: 3px; padding: 6px 10px; margin: 0 0 8px; }
.ffs-step::before { content: ''; position: absolute; left: -21px; top: 11px; width: 10px; height: 10px; border-radius: 50%; background: var(--slate); border: 2px solid #fff; }
.ffs-step.create::before, .ffs-step.receive::before, .ffs-step.fetch::before { background: var(--ok); }
.ffs-step.drop::before, .ffs-step.expire::before { background: var(--danger); }
.ffs-step.content_modified::before { background: var(--warn); }
.ffs-head { display: flex; gap: 8px; align-items: center; }
.ffs-type { font-size: 11px; font-weight: 500; background: #e3ecef; color: var(--teal); border-radius: 3px; padding: 1px 6px; }
.chip-rel { font-size: 11px; border: 1px solid var(--line); border-radius: 8px; padding: 0 6px; }
.ffs-actions { margin-top: 4px; }
.ffs-details { margin-top: 4px; word-break: break-all; }
.ffs-attrs { margin-top: 6px; border-collapse: collapse; font-size: 12px; }
.ffs-attrs td { padding: 1px 8px 1px 0; vertical-align: top; word-break: break-all; }
.ffs-attrs .old { color: var(--muted); text-decoration: line-through; }
.ffs-attrs tr.added td:first-child { color: var(--ok); }
.ffs-attrs tr.removed td:first-child { color: var(--danger); }
.ffs-links { margin-top: 6px; }
.ffs-diff { margin: 6px 0 0; max-height: 360px; overflow: auto; background: #fafbfb; border: 1px solid var(--line); border-radius: 3px; padding: 4px 0; white-space: pre; }
.ffs-diff > div { padding: 0 8px; }
.ffs-diff .add { background: #e6f4ea; }
.ffs-diff .del { background: #fdecea; }
.ffs-diff .sep { color: var(--muted); background: #eef1f2; }
.ffs-diff .ln { display: inline-block; width: 40px; color: var(--muted); text-align: right; margin-right: 6px; user-select: none; }
.lint-bar { margin-bottom: 8px; }
.chip.sev-error.on { border-color: var(--danger); color: var(--danger); background: #fdecea; }
.chip.sev-warn.on { border-color: #e0b85c; color: var(--warn); background: var(--warn-bg); }
.lint-item { background: #fff; border: 1px solid var(--line); border-left: 4px solid var(--slate); border-radius: 3px; padding: 6px 10px; margin-bottom: 6px; font-size: 12px; }
.lint-item.error { border-left-color: var(--danger); }
.lint-item.warn { border-left-color: #e0b85c; }
.lint-hint { color: var(--ok); margin-top: 2px; }
.repl-form { max-width: 760px; }
.repl-form label.check { margin-bottom: 0; }
.repl-sum { margin: 8px 0; }
.repl-result { margin: 8px 0; }
.repl-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.repl-table th { text-align: left; font-weight: 500; color: var(--muted); border-bottom: 1px solid var(--line); padding: 4px 6px; }
.repl-table td { border-bottom: 1px solid #eef1f2; padding: 4px 6px; vertical-align: top; }
.repl-table tr.blocked td, .repl-table tr.off td { opacity: .6; }
.repl-val { word-break: break-all; }
.repl-val mark { background: #ffe58a; padding: 0; }
.repl-after { color: var(--ok); margin-top: 2px; }
.cmp-mode { margin-bottom: 10px; }
.cmp-sides { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }
.cmp-side textarea { margin-top: 6px; }
.cmp-side input[type=file] { margin-top: 4px; font-size: 12px; }
.cmp-bar { margin: 10px 0; }
.cmp-bar label.check { margin-bottom: 0; }
.cmp-saves { margin-bottom: 8px; }
.cmp-sum { margin: 8px 0; }
.cmp-badge { font-size: 12px; border-radius: 10px; padding: 1px 8px; }
.cmp-badge.add { background: #e6f4ea; color: var(--ok); }
.cmp-badge.del { background: #fdecea; color: var(--danger); }
.cmp-badge.chg { background: var(--warn-bg); color: var(--warn); }
.cmp-item { background: #fff; border: 1px solid var(--line); border-left: 4px solid var(--slate); border-radius: 3px; padding: 5px 10px; margin-bottom: 6px; font-size: 12px; }
.cmp-item.add { border-left-color: var(--ok); }
.cmp-item.del { border-left-color: var(--danger); }
.cmp-item.chg { border-left-color: #e0b85c; }
.cmp-fields, .cmp-params { border-collapse: collapse; font-size: 12px; margin-top: 4px; }
.cmp-fields td, .cmp-params td, .cmp-params th { padding: 2px 10px 2px 0; vertical-align: top; word-break: break-all; text-align: left; }
.cmp-params th { font-weight: 500; color: var(--muted); }
.cmp-fields .old { color: var(--danger); }
.cmp-params tr.only-a td:nth-child(3), .cmp-params tr.only-b td:nth-child(3) { color: var(--warn); }
.cmp-params tr.different td:nth-child(3) { color: var(--danger); }
.el-tester { border: 1px solid var(--line); border-radius: 4px; padding: 8px 10px; margin-bottom: 10px; background: #fafbfb; }
.el-tester > textarea { margin: 6px 0; }
.el-result { margin-top: 4px; }
.el-value { margin: 4px 0 0; padding: 6px 8px; background: #fff; border: 1px solid var(--line); border-radius: 3px; white-space: pre-wrap; word-break: break-all; max-height: 200px; overflow: auto; }

/* ---- Live Log */
.bg-stack { position: fixed; right: 16px; bottom: 16px; z-index: 2147483000; display: flex; flex-direction: column; gap: 8px; align-items: flex-end; }
.bg-stack .hw-bg { position: static; }
.ll-bg-err { color: #c62828; font-weight: 600; }
.ll-head-tools { display: flex; align-items: center; gap: 6px; margin-left: 8px; }
.ll-head-tools .btn { white-space: nowrap; }
.ll-scope { background: rgba(255,255,255,.15); color: #fff; border: 1px solid rgba(255,255,255,.35); border-radius: 3px; padding: 3px 6px; font: inherit; font-size: 12px; }
.ll-scope option { color: var(--text); background: #fff; }
.ll-body { padding: 10px 14px; gap: 8px; background: var(--bg); }
.ll-script-warn { display: flex; flex-direction: column; gap: 6px; padding: 6px 10px; }
.ll-script-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.ll-script-actions { display: flex; align-items: center; gap: 6px; }
.ll-script-list { display: flex; gap: 6px; flex-wrap: wrap; }
.ll-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: none; }
.ll-search { flex: 1; min-width: 200px; padding: 5px 8px; border: 1px solid var(--line); border-radius: 3px; font: inherit; background: #fff; }
.ll-err-pill { display: inline-flex; align-items: center; gap: 6px; border: 1px solid #f1b7b7; background: #fff5f5; border-radius: 12px; padding: 3px 9px; font-size: 11px; font-weight: 600; cursor: pointer; }
.ll-err-pill .err { color: #b71c1c; }
.ll-err-pill .wrn { color: var(--warn); }
.ll-toggle { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.ll-mult { background: #e8eef0; color: var(--teal); border-radius: 10px; padding: 0 6px; font-size: 11px; font-weight: 600; flex: none; }
.ll-pills { display: flex; gap: 4px; }
.ll-chip { display: inline-flex; align-items: center; gap: 6px; padding: 2px 8px; border-radius: 12px; background: #e6f0f0; border: 1px solid #b8d0d0; font-size: 12px; }
.ll-lineage { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
.ll-chip-x { border: 0; background: none; cursor: pointer; font-size: 14px; line-height: 1; padding: 0 2px; color: var(--muted); }
.ll-count { font-size: 12px; }
.ll-main { flex: 1; min-height: 0; display: flex; gap: 10px; }
.ll-stream { flex: 1; min-width: 0; overflow: auto; background: #fff; border: 1px solid var(--line); border-radius: 4px; position: relative; font-size: 12px; }
.ll-empty { padding: 28px; text-align: center; color: var(--muted); }
.ll-row { display: flex; align-items: baseline; gap: 8px; padding: 4px 8px; border-bottom: 1px solid #f0f2f4; cursor: pointer; }
.ll-row:hover { background: #f6f9fa; }
.ll-row.sel { background: #e8f2f3; }
.ll-row.bul-error { background: #fff5f5; }
.ll-row.bul-warn { background: #fffbef; }
.ll-time { color: var(--muted); flex: none; font-size: 11px; }
.ll-tag { flex: none; font-size: 10px; font-weight: 600; padding: 1px 6px; border-radius: 3px; background: #eef2f5; color: #445; text-transform: uppercase; }
.ll-tag.lvl-error { background: #fdecea; color: #b71c1c; }
.ll-tag.lvl-warn { background: var(--warn-bg); color: var(--warn); }
.ll-tag.lvl-info { background: #e6f4ea; color: #1b5e20; }
.ll-tag.evt-drop { background: #f3e5f5; color: #6a1b9a; }
.ll-tag.evt-create, .ll-tag.evt-receive { background: #e3f2fd; color: #0d47a1; }
.ll-comp { font-weight: 500; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: none; }
.ll-msg { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ll-uuid { border: 1px solid #cfd8dc; background: #f7f9fa; border-radius: 3px; padding: 0 5px; font-size: 11px; cursor: pointer; margin-right: 6px; color: var(--teal); }
.ll-uuid:hover { background: #e3eded; }
.ll-rel { color: var(--ok); font-weight: 500; }
.ll-jump-bottom { position: sticky; bottom: 8px; left: calc(100% - 120px); margin: 6px; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
.ll-detail { width: 380px; flex: none; background: #fff; border: 1px solid var(--line); border-radius: 4px; padding: 10px 12px; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.ll-detail-head { display: flex; align-items: center; gap: 8px; }
.ll-detail-actions, .ll-detail-content-btns, .ll-rel-uuids { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ll-detail-meta { font-size: 11px; color: var(--muted); display: flex; flex-direction: column; gap: 2px; background: #f7f9fa; padding: 6px 8px; border-radius: 3px; }
.ll-detail-section { display: flex; flex-direction: column; gap: 6px; }
.ll-detail-sub { display: flex; align-items: center; justify-content: space-between; font-weight: 500; font-size: 12px; }
.ll-pre { margin: 0; padding: 8px; background: #f7f9fa; border: 1px solid var(--line); border-radius: 3px; white-space: pre-wrap; word-break: break-word; max-height: 260px; overflow: auto; font-size: 12px; }
.ll-attr-table { width: 100%; border-collapse: collapse; font-size: 11px; }
.ll-attr-table th, .ll-attr-table td { text-align: left; padding: 3px 5px; border-bottom: 1px solid #eef1f2; vertical-align: top; word-break: break-all; }
.ll-attr-table th { color: var(--muted); font-weight: 500; }
.ll-progress-layout { flex: 1; min-width: 0; display: grid; grid-template-columns: 1.15fr 1fr; gap: 10px; min-height: 0; }
.ll-proc-box, .ll-bul-box { display: flex; flex-direction: column; min-height: 0; background: #fff; border: 1px solid var(--line); border-radius: 4px; overflow: hidden; }
.ll-bul-box .ll-stream { border: 0; border-radius: 0; }
.ll-stats { border-top: 2px solid var(--teal); max-height: 50%; overflow: auto; flex: none; }
.ll-stats .proc-stats { margin: 0; padding: 0 8px 8px; }
.ll-stats .proc-stats h3:empty { display: none; }
.ll-proc-table tr.hl td { background: #fff8e1; }
.ll-box-head { padding: 6px 10px; background: #f7f9fa; border-bottom: 1px solid var(--line); display: flex; align-items: center; gap: 6px; font-size: 12px; flex: none; }
.ll-proc-scroll { flex: 1; overflow: auto; }
.ll-proc-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.ll-proc-table th { text-align: left; font-weight: 500; color: var(--muted); border-bottom: 1px solid var(--line); padding: 5px 8px; position: sticky; top: 0; background: #fff; }
.ll-proc-table td { border-bottom: 1px solid #f0f2f4; padding: 5px 8px; vertical-align: middle; }
.ll-proc-table .num { text-align: right; white-space: nowrap; }
.ll-proc-table tr.busy { background: #f3faf6; }
.ll-proc-table tr.queued { background: #fffdf5; }
.ll-proc-name { font-weight: 500; }
.ll-proc-grp { font-size: 11px; }
.ll-run { font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 3px; background: #eef2f5; color: #445; text-transform: uppercase; }
.ll-run.running { background: #e6f4ea; color: var(--ok); }
.ll-run.invalid { background: #fdecea; color: #b71c1c; }
.ll-thr { margin-left: 4px; font-size: 10px; font-weight: 600; padding: 1px 5px; border-radius: 8px; background: var(--teal); color: #fff; }
.ll-proc-act { text-align: right; white-space: nowrap; }
`;
