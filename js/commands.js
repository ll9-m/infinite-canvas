/* commands.js — 工具命令注册表
   长条工具栏、圆盘工具栏与「设置 → 工具排序」共用这一份定义：
   - 图标 / 颜色 / 名称只有一处
   - 排序结果保存在 settings.toolbarOrder，两种工具栏都按它渲染

   kind:
     tool   —— 切换当前工具（data-tool）
     action —— 执行一次命令（data-action）
   props:
     pen    —— 该命令后附带画笔属性（笔型 / 颜色 / 粗细）
     shape  —— 该命令后附带形状类型
*/
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var commands = (App.commands = {});

  var LIST = [
    /* ① 选择（先选后画，符合大众习惯） */
    {
      id: 'select', section: 'select', label: '选择', kind: 'tool', tool: 'select',
      color: '#3B82F6', tip: '选择 (V)',
      icon: '<path d="M5 3l14 8-6 1.6-2.4 5.6z"></path>'
    },
    /* ② 画笔（带属性选项） */
    {
      id: 'pen', section: 'pen', label: '画笔', kind: 'tool', tool: 'pen',
      color: '#8B5CF6', tip: '画笔 (P)', props: 'pen',
      icon: '<path d="M4 20l4-1 10-10a2.1 2.1 0 0 0-3-3L5 16z"></path><path d="M13.5 6.5l4 4"></path>'
    },
    /* ③ 形状（带属性选项） */
    {
      id: 'shape', section: 'shape', label: '形状', kind: 'tool', tool: 'shape',
      color: '#10B981', tip: '形状 (S)', props: 'shape',
      icon: '<rect x="4" y="5" width="16" height="14" rx="2"></rect>'
    },
    /* ④ 插入类工具 */
    {
      id: 'text', section: 'tools', label: '文本', kind: 'tool', tool: 'text',
      color: '#0EA5E9', tip: '文本 (T)',
      icon: '<path d="M5 6V4h14v2M12 4v16M9 20h6"></path>'
    },
    {
      id: 'note', section: 'tools', label: '便签', kind: 'tool', tool: 'note',
      color: '#FACC15', tip: '便签 (N)',
      icon: '<path d="M4 4h16v11l-5 5H4z"></path><path d="M20 15h-5v5"></path>'
    },
    {
      id: 'connector', section: 'tools', label: '连线', kind: 'tool', tool: 'connector',
      color: '#FB923C', tip: '连线 (C)',
      icon: '<path d="M4 20L20 4"></path><path d="M20 4h-7M20 4v7"></path>'
    },
    {
      id: 'image', section: 'tools', label: '图片', kind: 'tool', tool: 'image',
      color: '#F472B6', tip: '图片 (I)',
      icon: '<rect x="3" y="5" width="18" height="14" rx="2"></rect><circle cx="8.5" cy="10" r="1.6"></circle><path d="M21 16l-5-5-4.5 4.5L9 13l-6 6"></path>'
    },
    {
      id: 'mindNode', section: 'tools', label: '思维导图', kind: 'tool', tool: 'mindNode',
      color: '#E11D48', tip: '思维导图节点 (M)',
      icon: '<path d="M6 3v18"></path><path d="M6 8h5M6 16h5"></path><rect x="11" y="4" width="9" height="7" rx="1.5"></rect><rect x="11" y="13" width="9" height="7" rx="1.5"></rect>'
    },
    /* ④ 编辑 */
    {
      id: 'undo', section: 'edit', label: '撤销', kind: 'action', action: 'undo',
      tip: '撤销 (Ctrl+Z)',
      icon: '<path d="M9 15L4 10l5-5"></path><path d="M4 10h11a4.5 4.5 0 0 1 0 9h-3"></path>'
    },
    {
      id: 'redo', section: 'edit', label: '重做', kind: 'action', action: 'redo',
      tip: '重做 (Ctrl+Shift+Z)',
      icon: '<path d="M15 15l5-5-5-5"></path><path d="M20 10H9a4.5 4.5 0 0 0 0 9h3"></path>'
    },
    /* ⑤ 层级 */
    {
      id: 'z-front', section: 'layer', label: '置于顶层', kind: 'action', action: 'z-front',
      icon: '<path d="M12 3l9 5-9 5-9-5z"></path>'
    },
    {
      id: 'z-back', section: 'layer', label: '置于底层', kind: 'action', action: 'z-back',
      icon: '<path d="M3 16l9 5 9-5"></path>'
    },
    {
      id: 'z-forward', section: 'layer', label: '上移一层', kind: 'action', action: 'z-forward',
      icon: '<path d="M12 19V5M12 5l-6 6M12 5l6 6"></path>'
    },
    {
      id: 'z-backward', section: 'layer', label: '下移一层', kind: 'action', action: 'z-backward',
      icon: '<path d="M12 5v14M12 19l-6-6M12 19l6-6"></path>'
    },
    /* ⑥ 视图 */
    {
      id: 'toggle-snap', section: 'view', label: '吸附对齐', kind: 'action', action: 'toggle-snap',
      toggle: true,
      icon: '<path d="M6 4v7a6 6 0 0 0 12 0V4h-4v7a2 2 0 0 1-4 0V4z"></path><path d="M6 8h4M14 8h4"></path>'
    },
    {
      id: 'toggle-grid', section: 'view', label: '显示网格', kind: 'action', action: 'toggle-grid',
      toggle: true,
      icon: '<rect x="3.5" y="3.5" width="17" height="17" rx="1.5"></rect><path d="M9.2 3.5v17M14.8 3.5v17M3.5 9.2h17M3.5 14.8h17"></path>'
    },
    {
      id: 'toggle-minimap', section: 'view', label: '小地图', kind: 'action', action: 'toggle-minimap',
      toggle: true, tip: '小地图 (Alt+0)',
      icon: '<path d="M9 4L3 6.5v13L9 17l6 3 6-2.5v-13L15 7z"></path><path d="M9 4v13M15 7v13"></path>'
    },
    {
      id: 'toggle-theme', section: 'view', label: '切换主题', kind: 'action', action: 'toggle-theme',
      icon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"></path>'
    },
    /* ⑦ 文件 */
    {
      id: 'new-doc', section: 'file', label: '新建草稿', kind: 'action', action: 'new-doc',
      icon: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"></path><path d="M14 3v5h5"></path><path d="M12 12v6M9 15h6"></path>'
    },
    {
      id: 'import-json', section: 'file', label: '导入草稿 JSON', kind: 'action', action: 'import-json',
      tip: '导入草稿 JSON（可多选）',
      icon: '<path d="M12 4v12m0 0 4-4m-4 4-4-4"></path><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"></path>'
    },
    {
      id: 'export-json', section: 'file', label: '导出草稿 JSON', kind: 'action', action: 'export-json',
      icon: '<path d="M12 16V4m0 0L8 8m4-4 4 4"></path><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"></path>'
    },
    {
      id: 'import-svg', section: 'file', label: '导入 SVG', kind: 'action', action: 'import-svg',
      tip: '导入 SVG（可多选）',
      icon: '<path d="M12 4v12m0 0 4-4m-4 4-4-4"></path><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"></path><path d="M9 9.5a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2z"></path>'
    },
    {
      id: 'export-svg', section: 'file', label: '导出当前页 SVG', kind: 'action', action: 'export-svg',
      icon: '<path d="M9 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"></path><path d="M14 3h7v7"></path><path d="M10 14l11-11"></path>'
    },
    {
      id: 'export-png', section: 'file', label: '导出当前页 PNG', kind: 'action', action: 'export-png',
      icon: '<rect x="3" y="4" width="18" height="16" rx="2"></rect><circle cx="8.5" cy="9.5" r="1.6"></circle><path d="M21 16l-5-5-4.5 4.5L9 13l-6 6"></path>'
    },
    {
      id: 'clear-page', section: 'file', label: '清空当前页', kind: 'action', action: 'clear-page',
      color: '#DC2626', danger: true,
      icon: '<path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v6M14 11v6"></path>'
    },
    /* ⑧ 设置 */
    {
      id: 'open-settings', section: 'settings', label: '设置', kind: 'action', action: 'open-settings',
      color: '#A78BFA',
      icon: '<circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82V9a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>'
    }
  ];

  var BY_ID = {};
  LIST.forEach(function (c) {
    BY_ID[c.id] = c;
  });

  var SECTION_LABEL = {
    select: '选择',
    pen: '画笔',
    shape: '形状',
    tools: '工具',
    edit: '编辑',
    layer: '层级',
    view: '视图',
    file: '文件',
    settings: '设置'
  };

  commands.list = function () {
    return LIST;
  };

  commands.byId = function (id) {
    return BY_ID[id] || null;
  };

  commands.sectionLabel = function (section) {
    return SECTION_LABEL[section] || section;
  };

  /* 默认顺序（同时是长条工具栏与圆盘工具栏的顺序） */
  commands.defaultOrder = function () {
    return LIST.map(function (c) {
      return c.id;
    });
  };

  /* 生成 SVG 图标；size 为像素尺寸 */
  commands.svg = function (cmd, size) {
    var s = size || 20;
    var idAttr = cmd.id === 'toggle-theme' ? ' id="theme-icon"' : '';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" width="' + s + '" height="' + s + '"' + idAttr + '>' +
      cmd.icon + '</svg>';
  };

  /* 按 id 取出命令（忽略未知 id，不做补齐） */
  commands.pick = function (ids) {
    var out = [];
    (Array.isArray(ids) ? ids : []).forEach(function (id) {
      if (typeof id !== 'string') return;
      var c = Object.prototype.hasOwnProperty.call(BY_ID, id) ? BY_ID[id] : null;
      if (c) out.push(c);
    });
    return out;
  };

  /* 按给定顺序返回命令对象列表（忽略未知 id，补齐缺失的命令） */
  commands.resolve = function (order) {
    var seen = {};
    var out = [];
    /* 非数组（如被写坏的设置值）一律按默认顺序处理，不能让工具栏重建抛错 */
    (Array.isArray(order) ? order : []).forEach(function (id) {
      if (typeof id !== 'string') return;
      var c = Object.prototype.hasOwnProperty.call(BY_ID, id) ? BY_ID[id] : null;
      if (!c || seen[id]) return;
      seen[id] = true;
      out.push(c);
    });
    LIST.forEach(function (c) {
      if (!seen[c.id]) out.push(c);
    });
    return out;
  };
})(window);
