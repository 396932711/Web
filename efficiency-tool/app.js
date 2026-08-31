/* ============================================================
 * DevHub · 程序员个人效率工具
 * 功能：文件管理（Markdown）/ 事务管理 / 事件提醒
 * 数据持久化：localStorage
 * ============================================================ */

(function () {
  'use strict';

  /* ---------- 工具函数 ---------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const fmtTime = (ts) => {
    const d = new Date(ts);
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
  };
  const fmtDuration = (ms) => {
    const m = Math.ceil(ms / 60000);
    if (m >= 60) return `${Math.floor(m / 60)}h${m % 60}m`;
    return `${m}m`;
  };
  const escapeHtml = (s = '') =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // 安全访问 Notification API（部分环境无此全局对象）
  const hasNotify = () => typeof Notification !== 'undefined';
  const notifyGranted = () => hasNotify() && Notification.permission === 'granted';

  const store = {
    get(key, def) {
      try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : def; }
      catch { return def; }
    },
    set(key, val) { localStorage.setItem(key, JSON.stringify(val)); },
  };

  /* ---------- Toast 通知 ---------- */
  function toast({ title, message = '', type = 'info', icon = 'ℹ️', duration = 4000 }) {
    const container = $('#toastContainer');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<div class="t-icon">${icon}</div><div class="t-body"><div class="t-title">${escapeHtml(title)}</div>${message ? `<div class="t-msg">${escapeHtml(message)}</div>` : ''}</div>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.animation = 'slideIn 0.25s ease reverse';
      setTimeout(() => el.remove(), 250);
    }, duration);
  }

  /* ============================================================
   * 视图切换
   * ============================================================ */
  function bindNav() {
    $$('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('.nav-item').forEach((b) => b.classList.remove('active'));
        $$('.view').forEach((v) => v.classList.remove('active'));
        btn.classList.add('active');
        $(`#view-${btn.dataset.view}`).classList.add('active');
      });
    });
  }

  /* ============================================================
   * 模块一：文件管理（Markdown 编辑 & 查看 + 文件夹分层）
   * ============================================================ */
  const Files = {
    data: [],            // 所有节点（文件 + 文件夹）
    currentId: null,     // 当前打开的文件 id
    openFolders: {},     // 文件夹展开状态：{ folderId: true }
    mode: 'split',
    saveTimer: null,

    init() {
      this.data = store.get('devhub_files', []);
      // 数据迁移：旧节点没有 parentId/type 字段
      this.data.forEach((n) => {
        if (n.type === undefined) { n.type = 'file'; n.parentId = n.parentId || null; }
        if (n.type === 'folder' && n.expanded === undefined) n.expanded = true;
      });
      if (this.data.length === 0) {
        const fid = uid();
        this.data = [
          { id: fid, type: 'folder', name: '笔记', parentId: null, expanded: true, createdAt: Date.now() },
          {
            id: uid(), type: 'file', name: '欢迎.md', parentId: fid,
            content: '# 欢迎使用 DevHub\n\n这是一个为程序员打造的轻量效率工具，包含：\n\n- 📄 **文件管理**：支持文件夹分层 + Markdown 编辑与实时预览\n- ✅ **事务管理**：待办清单与优先级\n- 🔔 **事件提醒**：定时喝水、走动、提交任务\n\n> 点击右上角「新建文件」或「新建文件夹」开始吧！\n\n```js\nconsole.log("Hello, DevHub!");\n```',
            createdAt: Date.now(),
          },
        ];
        store.set('devhub_files', this.data);
      }
      this.bind();
      this.renderList();
      // 默认选中第一个文件
      const firstFile = this.data.find((n) => n.type === 'file');
      if (firstFile) this.select(firstFile.id);
    },

    bind() {
      $('#newFileBtn').addEventListener('click', () => this.create('file'));
      $('#newFolderBtn').addEventListener('click', () => this.create('folder'));
      $('#exportBtn').addEventListener('click', () => this.exportCurrent());
      $('#importFileBtn').addEventListener('click', () => $('#fileInput').click());
      $('#importFolderBtn').addEventListener('click', () => $('#folderInput').click());
      $('#fileInput').addEventListener('change', (e) => this.importFiles(e.target.files));
      $('#folderInput').addEventListener('change', (e) => this.importFolder(e.target.files));

      const editor = $('#mdEditor');
      const nameInput = $('#fileNameInput');

      editor.addEventListener('input', () => {
        this.updateCurrent(editor.value);
        this.renderPreview();
        this.updateWordCount();
        this.scheduleSave();
      });

      nameInput.addEventListener('input', () => {
        if (this.currentId) {
          const f = this.find(this.currentId);
          if (f) { f.name = nameInput.value || '未命名'; this.renderList(); }
        }
      });
      nameInput.addEventListener('blur', () => this.save());

      $$('.mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.mode = btn.dataset.mode;
          $$('.mode-btn').forEach((b) => b.classList.toggle('active', b === btn));
          this.applyMode();
        });
      });

      // 移动当前文件到其它文件夹
      $('#moveToSelect').addEventListener('change', (e) => this.moveCurrent(e.target.value));

      // 插入图片：图片会与当前 md 绑定存到 assets，并在编辑器插入引用
      $('#insertImageBtn').addEventListener('click', () => $('#imageInput').click());
      $('#imageInput').addEventListener('change', (e) => this.insertImages(e.target.files));

      // 快捷键：Ctrl/Cmd + S 保存
      document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') {
          if ($('#view-files').classList.contains('active')) {
            e.preventDefault(); this.save();
          }
        }
      });
    },

    applyMode() {
      const body = $('#editorBody');
      body.classList.remove('mode-edit', 'mode-preview');
      if (this.mode === 'edit') body.classList.add('mode-edit');
      if (this.mode === 'preview') body.classList.add('mode-preview');
    },

    /* ---------- 数据查询 ---------- */
    find(id) { return this.data.find((n) => n.id === id); },
    childrenOf(parentId) {
      return this.data
        .filter((n) => n.parentId === parentId)
        .sort((a, b) => {
          // 文件夹在前，再按名称
          if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
          return (a.name || '').localeCompare(b.name || '', 'zh');
        });
    },
    isFolderOpen(id) {
      const f = this.find(id);
      if (f && f.expanded !== undefined) return f.expanded;
      return !!this.openFolders[id];
    },
    setFolderOpen(id, open) {
      const f = this.find(id);
      if (f && f.type === 'folder') f.expanded = open;
      this.openFolders[id] = open;
    },
    getPath(id) {
      const path = [];
      let cur = this.find(id);
      while (cur) {
        path.unshift(cur);
        cur = cur.parentId ? this.find(cur.parentId) : null;
      }
      return path;
    },

    /* ---------- 渲染列表（树形） ---------- */
    renderList() {
      const list = $('#fileList');
      list.innerHTML = '';
      const roots = this.childrenOf(null);
      if (this.data.length === 0) {
        list.innerHTML = '<div class="empty-state">暂无文件<br>点击「新建文件」或「新建文件夹」</div>';
      } else if (roots.length === 0) {
        list.innerHTML = '<div class="empty-state">根目录为空</div>';
      } else {
        roots.forEach((n) => this.renderNode(n, list, 0));
      }
      this.renderBreadcrumb();
      this.renderMoveSelect();
    },

    renderNode(node, container, depth) {
      const item = document.createElement('div');
      const isFolder = node.type === 'folder';
      item.className = 'file-item'
        + (node.id === this.currentId ? ' active' : '')
        + (isFolder ? ' is-folder' : '')
        + (isFolder && this.isFolderOpen(node.id) ? ' open' : '');
      item.style.paddingLeft = (16 + depth * 16) + 'px';
      const emoji = isFolder
        ? (this.isFolderOpen(node.id) ? '📂' : '📁')
        : '📘';
      const toggle = isFolder
        ? `<span class="file-toggle">${this.isFolderOpen(node.id) ? '▼' : '▶'}</span>`
        : `<span class="file-toggle"></span>`;
      item.innerHTML = `
        ${toggle}
        <span class="file-emoji">${emoji}</span>
        <span class="file-title">${escapeHtml(node.name || '未命名')}</span>
        <button class="file-del" title="删除">✕</button>`;
      item.addEventListener('click', (e) => {
        if (e.target.classList.contains('file-del')) {
          e.stopPropagation();
          this.delete(node.id);
        } else if (isFolder) {
          this.setFolderOpen(node.id, !this.isFolderOpen(node.id));
          this.persist();
          this.renderList();
        } else {
          this.select(node.id);
        }
      });
      container.appendChild(item);
      // 递归渲染展开的子节点
      if (isFolder && this.isFolderOpen(node.id)) {
        this.childrenOf(node.id).forEach((c) => this.renderNode(c, container, depth + 1));
      }
    },

    /* ---------- 面包屑 ---------- */
    renderBreadcrumb() {
      const bc = $('#fileBreadcrumb');
      bc.innerHTML = '';
      // 根目录
      const root = document.createElement('button');
      root.className = 'crumb' + (this.currentId ? '' : ' current');
      root.textContent = '🏠 全部文件';
      root.addEventListener('click', () => { this.currentId = null; this.clearEditor(); this.renderList(); });
      bc.appendChild(root);

      if (!this.currentId) return;
      const path = this.getPath(this.currentId);
      path.forEach((node, i) => {
        const sep = document.createElement('span');
        sep.className = 'crumb-sep';
        sep.textContent = '/';
        bc.appendChild(sep);
        const c = document.createElement('button');
        c.className = 'crumb' + (i === path.length - 1 ? ' current' : '');
        c.textContent = node.name || '未命名';
        c.addEventListener('click', () => {
          if (node.type === 'folder') {
            this.setFolderOpen(node.id, true);
            this.persist();
          }
          this.select(node.type === 'file' ? node.id : null);
        });
        bc.appendChild(c);
      });
    },

    /* ---------- 「移动到」下拉 ---------- */
    renderMoveSelect() {
      const sel = $('#moveToSelect');
      const prev = sel.value;
      sel.innerHTML = '<option value="">移动到...</option>';
      // 根目录选项
      const rootOpt = document.createElement('option');
      rootOpt.value = '__root__';
      rootOpt.textContent = '🏠 根目录';
      sel.appendChild(rootOpt);
      // 递归添加文件夹（排除当前文件自身及其后代文件夹，避免循环）
      const excludeIds = new Set();
      if (this.currentId) {
        excludeIds.add(this.currentId);
        const collectDescendants = (pid) => {
          this.data.filter((n) => n.parentId === pid).forEach((n) => {
            excludeIds.add(n.id);
            if (n.type === 'folder') collectDescendants(n.id);
          });
        };
        collectDescendants(this.currentId);
      }
      const addFolderOption = (folder, depth) => {
        if (excludeIds.has(folder.id)) return;
        const opt = document.createElement('option');
        opt.value = folder.id;
        opt.textContent = '　'.repeat(depth) + '📁 ' + (folder.name || '未命名');
        sel.appendChild(opt);
        this.childrenOf(folder.id)
          .filter((n) => n.type === 'folder')
          .forEach((c) => addFolderOption(c, depth + 1));
      };
      this.childrenOf(null)
        .filter((n) => n.type === 'folder')
        .forEach((f) => addFolderOption(f, 0));
      sel.value = prev;
    },

    /* ---------- 选择文件 ---------- */
    select(id) {
      this.save();
      this.currentId = id;
      const f = id ? this.find(id) : null;
      if (!f || f.type !== 'file') {
        this.clearEditor();
        this.renderList();
        return;
      }
      $('#mdEditor').value = f.content || '';
      $('#fileNameInput').value = f.name || '';
      $('#moveToSelect').value = f.parentId || '__root__';
      this.renderPreview();
      this.updateWordCount();
      this.updateAssetsCount();
      $('#saveStatus').textContent = '已保存';
      $('#saveStatus').classList.add('saved');
      this.renderList();
    },

    clearEditor() {
      $('#mdEditor').value = '';
      $('#fileNameInput').value = '';
      $('#moveToSelect').value = '';
      this.renderPreview();
      this.updateWordCount();
      this.updateAssetsCount();
    },

    updateCurrent(content) {
      const f = this.find(this.currentId);
      if (f) f.content = content;
    },

    renderPreview() {
      const content = $('#mdEditor').value;
      // 渲染前先把 ![](assets/xxx) 的引用替换为对应的 base64 dataUrl
      const f = this.find(this.currentId);
      const assets = (f && f.type === 'file' && f.assets) ? f.assets : [];
      const processed = this.replaceAssetRefs(content, assets);
      try {
        const html = window.marked
          ? marked.parse(processed, { breaks: true, gfm: true })
          : escapeHtml(processed);
        $('#mdPreview').innerHTML = html;
        if (window.hljs) {
          $$('#mdPreview pre code').forEach((b) => {
            // mermaid 代码块不走 highlight
            if (b.classList.contains('language-mermaid')) return;
            hljs.highlightElement(b);
          });
        }
        // 渲染 mermaid 图表：把 <pre><code class="language-mermaid"> 转为 <div class="mermaid">
        if (window.mermaid) {
          $$('#mdPreview pre code.language-mermaid').forEach((code) => {
            const pre = code.parentElement;
            if (!pre) return;
            const div = document.createElement('div');
            div.className = 'mermaid';
            div.textContent = code.textContent;
            pre.replaceWith(div);
          });
          try {
            mermaid.run({ nodes: $$('#mdPreview .mermaid') });
          } catch (e) { /* 静默 */ }
        }
      } catch (err) {
        $('#mdPreview').innerHTML = `<p style="color:var(--danger)">渲染失败：${escapeHtml(err.message)}</p>`;
      }
    },

    // 把 markdown 中的 ![](assets/xxx) 和 ![](xxx) 形式的本地资源引用替换为 dataUrl
    replaceAssetRefs(content, assets) {
      if (!assets || assets.length === 0) return content;
      const map = {};
      assets.forEach((a) => { map[a.name] = a.dataUrl; });
      return content.replace(/!\[([^\]]*)\]\((assets\/)?([^)]+)\)/g, (m, alt, _p, name) => {
        // 跳过 http/https/data 等绝对 URL
        if (/^(https?:|data:|blob:|#)/i.test(name)) return m;
        const clean = name.split('/').pop();
        if (map[clean]) return `![${alt}](${map[clean]})`;
        return m;
      });
    },

    /* ---------- 图片资源管理 ---------- */
    // 每个文件的图片都挂在 file.assets 数组上：[{name, dataUrl, size, addedAt}]
    async insertImages(fileList) {
      const files = [...fileList].filter((f) => f && f.type && f.type.startsWith('image/'));
      if (files.length === 0) {
        this.resetInput('#imageInput');
        return toast({ title: '请选择有效的图片文件', type: 'warning' });
      }
      if (!this.currentId) {
        this.resetInput('#imageInput');
        return toast({ title: '请先选择一个 md 文件', type: 'warning' });
      }
      const f = this.find(this.currentId);
      if (!f || f.type !== 'file') {
        this.resetInput('#imageInput');
        return toast({ title: '请先选择一个 md 文件', type: 'warning' });
      }
      if (!f.assets) f.assets = [];
      // 处理重名：若已存在同名图片，自动加序号
      const editor = $('#mdEditor');
      let insertText = '';
      for (const img of files) {
        const dataUrl = await this.readImageAsDataUrl(img);
        if (!dataUrl) continue;
        let name = img.name;
        // 避免重名
        let finalName = name, n = 1;
        const exists = () => f.assets.some((a) => a.name === finalName);
        while (exists()) {
          const dot = name.lastIndexOf('.');
          finalName = dot > 0 ? `${name.slice(0, dot)}_${n}${name.slice(dot)}` : `${name}_${n}`;
          n++;
        }
        f.assets.push({ name: finalName, dataUrl, size: img.size, addedAt: Date.now() });
        // 在编辑器光标处插入引用
        insertText += `\n![${finalName.replace(/\.[^.]+$/, '')}](assets/${finalName})\n`;
      }
      // 插入到光标位置
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = editor.value.slice(0, start) + insertText + editor.value.slice(end);
      editor.selectionStart = editor.selectionEnd = start + insertText.length;
      this.updateCurrent(editor.value);
      this.persist();
      this.renderPreview();
      this.updateWordCount();
      this.updateAssetsCount();
      this.resetInput('#imageInput');
      toast({
        title: `已插入 ${files.length} 张图片`,
        message: '图片已与该 md 绑定保存',
        type: 'success', icon: '🖼️',
      });
    },

    readImageAsDataUrl(file) {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result || '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
      });
    },

    updateAssetsCount() {
      const el = $('#assetsCount');
      const f = this.find(this.currentId);
      const n = (f && f.type === 'file' && f.assets) ? f.assets.length : 0;
      el.textContent = n > 0 ? `🖼️ ${n} 张` : '';
      el.classList.toggle('has', n > 0);
    },

    updateWordCount() {
      const text = $('#mdEditor').value;
      $('#wordCount').textContent = `字数：${text.length}`;
    },

    scheduleSave() {
      clearTimeout(this.saveTimer);
      $('#saveStatus').textContent = '编辑中...';
      $('#saveStatus').classList.remove('saved');
      this.saveTimer = setTimeout(() => this.save(), 800);
    },

    persist() { store.set('devhub_files', this.data); },

    save() {
      const f = this.find(this.currentId);
      if (f && f.type === 'file') {
        f.content = $('#mdEditor').value;
        f.name = $('#fileNameInput').value || '未命名.md';
        f.updatedAt = Date.now();
      }
      this.persist();
      $('#saveStatus').textContent = '已保存';
      $('#saveStatus').classList.add('saved');
    },

    /* ---------- 新建 ---------- */
    create(type) {
      // 新节点放在当前打开文件所在文件夹下，否则放根目录
      let parentId = null;
      if (this.currentId) {
        const cur = this.find(this.currentId);
        if (cur) parentId = cur.type === 'folder' ? cur.id : cur.parentId;
      }
      const name = type === 'folder' ? '新文件夹' : '新文件.md';
      const node = {
        id: uid(),
        type,
        name,
        parentId,
        createdAt: Date.now(),
      };
      if (type === 'file') node.content = '# 新文件\n\n';
      if (type === 'folder') node.expanded = true;
      this.data.push(node);
      // 自动展开父文件夹
      if (parentId) this.setFolderOpen(parentId, true);
      this.persist();
      this.renderList();
      if (type === 'file') {
        this.select(node.id);
        $('#fileNameInput').focus();
        $('#fileNameInput').select();
        toast({ title: '已创建新文件', type: 'success', icon: '📄' });
      } else {
        toast({ title: '已创建新文件夹', type: 'success', icon: '📁' });
        // 进入重命名：通过 prompt 简化交互
        const newName = prompt('文件夹名称：', name);
        if (newName && newName.trim()) {
          node.name = newName.trim();
          this.persist();
          this.renderList();
        }
      }
    },

    /* ---------- 移动文件 ---------- */
    moveCurrent(targetValue) {
      if (!this.currentId) return;
      const f = this.find(this.currentId);
      if (!f || f.type !== 'file') return;
      const newParentId = targetValue === '__root__' ? null : targetValue;
      if (f.parentId === newParentId) return;
      f.parentId = newParentId;
      if (newParentId) this.setFolderOpen(newParentId, true);
      this.persist();
      this.renderList();
      toast({ title: '已移动文件', type: 'success', icon: '📂' });
    },

    /* ---------- 删除（含递归） ---------- */
    delete(id) {
      const node = this.find(id);
      if (!node) return;
      const isFolder = node.type === 'folder';
      let msg = `确定删除${isFolder ? '文件夹' : '文件'}「${node.name}」吗？`;
      if (isFolder) {
        const childCount = this.countDescendants(id);
        if (childCount > 0) msg += `\n此文件夹下有 ${childCount} 个内容，将一并删除！`;
      }
      msg += '\n此操作不可撤销。';
      if (!confirm(msg)) return;

      // 收集要删除的 id
      const toDelete = new Set([id]);
      const collect = (pid) => {
        this.data.filter((n) => n.parentId === pid).forEach((n) => {
          toDelete.add(n.id);
          if (n.type === 'folder') collect(n.id);
        });
      };
      collect(id);
      this.data = this.data.filter((n) => !toDelete.has(n.id));
      this.persist();
      if (this.currentId && toDelete.has(this.currentId)) {
        this.currentId = null;
        const nextFile = this.data.find((n) => n.type === 'file');
        this.select(nextFile ? nextFile.id : null);
      } else {
        this.renderList();
      }
      toast({ title: `${isFolder ? '文件夹' : '文件'}已删除`, type: 'danger', icon: '🗑️' });
    },

    countDescendants(id) {
      let count = 0;
      const walk = (pid) => {
        this.data.filter((n) => n.parentId === pid).forEach((n) => {
          count++;
          if (n.type === 'folder') walk(n.id);
        });
      };
      walk(id);
      return count;
    },

    exportCurrent() {
      const f = this.find(this.currentId);
      if (!f || f.type !== 'file') return toast({ title: '没有可导出的文件', type: 'warning' });
      // 导出时把 assets/xxx 引用替换为 base64，让导出的 md 自带图片
      const exported = this.replaceAssetRefs(f.content || '', f.assets || []);
      const blob = new Blob([exported], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name || 'export.md';
      a.click();
      URL.revokeObjectURL(url);
      const hasImg = (f.assets || []).length > 0;
      toast({
        title: '导出成功',
        message: hasImg ? `${a.download}（含 ${(f.assets || []).length} 张图片）` : a.download,
        type: 'success', icon: '💾',
      });
    },

    /* ---------- 导入：单/多文件 ---------- */
    async importFiles(fileList) {
      const files = [...fileList].filter((f) => f && /\.(md|markdown|txt)$/i.test(f.name));
      if (files.length === 0) {
        this.resetInput('#fileInput');
        return toast({ title: '未选择有效的 .md/.markdown/.txt 文件', type: 'warning' });
      }
      // 放入当前所在文件夹下，否则根目录
      let parentId = this.currentParentFolder();
      let firstId = null;
      for (const f of files) {
        const text = await this.readFile(f);
        const node = {
          id: uid(), type: 'file', name: f.name, parentId,
          content: text, createdAt: Date.now(),
        };
        this.data.push(node);
        if (!firstId) firstId = node.id;
      }
      if (parentId) this.setFolderOpen(parentId, true);
      this.persist();
      this.renderList();
      if (firstId) this.select(firstId);
      this.resetInput('#fileInput');
      toast({ title: `已导入 ${files.length} 个文件`, type: 'success', icon: '📥' });
    },

    /* ---------- 导入：整个文件夹（按层级） ---------- */
    async importFolder(fileList) {
      const all = [...fileList];
      if (all.length === 0) {
        this.resetInput('#folderInput');
        return toast({ title: '未选择文件夹', type: 'warning' });
      }
      // 仅保留 markdown / 文本类文件
      const mdFiles = all.filter((f) => /\.(md|markdown|txt)$/i.test(f.name));
      if (mdFiles.length === 0) {
        this.resetInput('#folderInput');
        return toast({ title: '该文件夹下没有 .md/.markdown/.txt 文件', type: 'warning' });
      }
      // 以选中文件夹的顶层目录名作为根文件夹
      const rootName = this.guessFolderName(all[0]);
      const rootFolder = {
        id: uid(), type: 'folder', name: rootName || '导入的文件夹',
        parentId: this.currentParentFolder(), expanded: true, createdAt: Date.now(),
      };
      this.data.push(rootFolder);
      // 文件夹路径 -> id 的映射缓存
      const folderMap = { '': rootFolder.id };
      let firstId = null;

      for (const f of mdFiles) {
        const relPath = this.relativePath(f, rootName);
        // 按层级逐级创建文件夹
        const parts = relPath.split('/').filter(Boolean);
        // parts 最后一项是文件名，前面的部分是子文件夹层级
        let parentId = rootFolder.id;
        for (let i = 0; i < parts.length - 1; i++) {
          const seg = parts.slice(0, i + 1).join('/');
          if (!folderMap[seg]) {
            const folder = {
              id: uid(), type: 'folder', name: parts[i],
              parentId, expanded: true, createdAt: Date.now(),
            };
            this.data.push(folder);
            folderMap[seg] = folder.id;
          }
          parentId = folderMap[seg];
        }
        const text = await this.readFile(f);
        const node = {
          id: uid(), type: 'file', name: parts[parts.length - 1],
          parentId, content: text, createdAt: Date.now(),
        };
        this.data.push(node);
        if (!firstId) firstId = node.id;
      }
      this.setFolderOpen(rootFolder.id, true);
      this.persist();
      this.renderList();
      if (firstId) this.select(firstId);
      this.resetInput('#folderInput');
      toast({
        title: `已导入文件夹「${rootName}」`,
        message: `共 ${mdFiles.length} 个 markdown 文件`,
        type: 'success', icon: '📂',
      });
    },

    readFile(file) {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result || '');
        reader.onerror = () => resolve('');
        reader.readAsText(file, 'utf-8');
      });
    },
    resetInput(sel) {
      const el = $(sel);
      if (el) el.value = '';
    },
    // 当前选中文件/文件夹所属父文件夹 id（用于新建/导入的默认位置）
    currentParentFolder() {
      if (!this.currentId) return null;
      const cur = this.find(this.currentId);
      if (!cur) return null;
      return cur.type === 'folder' ? cur.id : cur.parentId;
    },
    // 从 webkitdirectory 第一个文件的 webkitRelativePath 推断顶层文件夹名
    guessFolderName(file) {
      const p = file.webkitRelativePath || '';
      const top = p.split('/')[0];
      return top && top !== file.name ? top : '导入的文件夹';
    },
    // 相对路径，去掉顶层文件夹名
    relativePath(file, rootName) {
      const p = file.webkitRelativePath || file.name;
      if (rootName && p.startsWith(rootName + '/')) return p.slice(rootName.length + 1);
      return p;
    },
  };

  /* ============================================================
   * 模块二：事务管理（待办）
   * ============================================================ */
  const Tasks = {
    data: [],
    filter: 'all',

    init() {
      this.data = store.get('devhub_tasks', []);
      this.bind();
      this.render();
      // 每分钟刷新一次（用于截止日期的高亮）
      setInterval(() => this.render(), 60000);
    },

    bind() {
      $('#addTaskBtn').addEventListener('click', () => this.add());
      $('#taskInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') this.add();
      });
      $('#taskFilter').addEventListener('change', (e) => {
        this.filter = e.target.value; this.render();
      });
    },

    add() {
      const input = $('#taskInput');
      const title = input.value.trim();
      if (!title) return toast({ title: '请输入任务内容', type: 'warning' });
      const task = {
        id: uid(),
        title,
        priority: $('#taskPriority').value,
        due: $('#taskDue').value || null,
        done: false,
        createdAt: Date.now(),
      };
      this.data.unshift(task);
      store.set('devhub_tasks', this.data);
      input.value = '';
      $('#taskDue').value = '';
      this.render();
      toast({ title: '已添加任务', type: 'success', icon: '✅' });
    },

    toggle(id) {
      const t = this.data.find((x) => x.id === id);
      if (!t) return;
      t.done = !t.done;
      if (t.done) t.completedAt = Date.now();
      store.set('devhub_tasks', this.data);
      this.render();
    },

    remove(id) {
      this.data = this.data.filter((x) => x.id !== id);
      store.set('devhub_tasks', this.data);
      this.render();
    },

    getFiltered() {
      switch (this.filter) {
        case 'pending': return this.data.filter((t) => !t.done);
        case 'done': return this.data.filter((t) => t.done);
        case 'high': return this.data.filter((t) => t.priority === 'high' && !t.done);
        default: return this.data;
      }
    },

    render() {
      const list = $('#taskList');
      const filtered = this.getFiltered();
      list.innerHTML = '';
      if (filtered.length === 0) {
        list.innerHTML = '<div class="empty-state">暂无任务 🎉<br>在上方输入框添加一条待办吧</div>';
      } else {
        filtered.forEach((t) => list.appendChild(this.itemEl(t)));
      }
      this.renderStats();
    },

    itemEl(t) {
      const li = document.createElement('li');
      li.className = 'task-item' + (t.done ? ' done' : '');
      const priorityLabel = { high: '🔴 高', medium: '🟡 中', low: '🟢 低' }[t.priority];
      let dueHtml = '';
      if (t.due) {
        const dueDate = new Date(t.due + 'T23:59:59');
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const overdue = !t.done && dueDate < new Date();
        dueHtml = `<span class="due ${overdue ? 'overdue' : ''}">⏰ ${t.due}${overdue ? ' (已逾期)' : ''}</span>`;
      }
      li.innerHTML = `
        <div class="task-check"></div>
        <div class="task-main">
          <div class="task-title">${escapeHtml(t.title)}</div>
          <div class="task-meta">
            <span class="priority-tag ${t.priority}">${priorityLabel}</span>
            ${dueHtml}
            <span>📅 ${new Date(t.createdAt).toLocaleDateString()}</span>
          </div>
        </div>
        <button class="task-del" title="删除">✕</button>`;
      li.querySelector('.task-check').addEventListener('click', () => this.toggle(t.id));
      li.querySelector('.task-del').addEventListener('click', () => this.remove(t.id));
      return li;
    },

    renderStats() {
      const total = this.data.length;
      const done = this.data.filter((t) => t.done).length;
      const pending = total - done;
      const overdue = this.data.filter((t) => !t.done && t.due && new Date(t.due + 'T23:59:59') < new Date()).length;
      $('#taskStats').innerHTML = `
        <div class="task-stat">共 <strong>${total}</strong></div>
        <div class="task-stat">待办 <strong>${pending}</strong></div>
        <div class="task-stat">完成 <strong>${done}</strong></div>
        ${overdue ? `<div class="task-stat" style="color:var(--danger)">逾期 <strong>${overdue}</strong></div>` : ''}`;
    },
  };

  /* ============================================================
   * 模块三：事件提醒
   * ============================================================ */
  const Reminders = {
    data: [],
    presets: [
      { icon: '💧', name: '喝水', message: '该喝杯水啦！保持水分摄入对身体很重要。', interval: 45 },
      { icon: '🚶', name: '走动一下', message: '久坐伤身，起来走走活动一下吧！', interval: 60 },
      { icon: '🎯', name: '提交任务', message: '记得检查并提交今天完成的任务！', interval: 120 },
      { icon: '👁️', name: '护眼休息', message: '看看远处，让眼睛休息 20 秒。', interval: 30 },
      { icon: '☕', name: '咖啡时间', message: '来杯咖啡放松一下吧。', interval: 180 },
      { icon: '💪', name: '拉伸运动', message: '做几组拉伸运动缓解疲劳。', interval: 90 },
    ],
    tickTimer: null,

    init() {
      this.data = store.get('devhub_reminders', []);
      this.bind();
      this.renderPresets();
      this.render();
      this.startTick();
      this.updateNotifyStatus();
      // 每秒更新倒计时显示
      setInterval(() => this.render(), 1000);
    },

    bind() {
      $('#enableNotifyBtn').addEventListener('click', () => this.enableNotify());
      $('#addReminderBtn').addEventListener('click', () => this.openModal());
      $('#reminderCancel').addEventListener('click', () => this.closeModal());
      $('#reminderConfirm').addEventListener('click', () => this.saveFromModal());
      $('#reminderModal').addEventListener('click', (e) => {
        if (e.target.id === 'reminderModal') this.closeModal();
      });
    },

    updateNotifyStatus() {
      const el = $('#notifyStatus');
      const enabled = notifyGranted();
      el.classList.toggle('on', enabled);
      el.querySelector('.text').textContent = enabled ? '通知已开启' : '通知未开启';
    },

    async enableNotify() {
      if (!hasNotify()) {
        return toast({ title: '当前浏览器不支持桌面通知', message: '提醒将通过页面弹窗展示', type: 'warning' });
      }
      if (Notification.permission === 'granted') {
        this.updateNotifyStatus();
        return toast({ title: '通知已开启', type: 'success', icon: '🔔' });
      }
      const perm = await Notification.requestPermission();
      this.updateNotifyStatus();
      if (perm === 'granted') toast({ title: '通知已开启', type: 'success', icon: '🔔' });
      else toast({ title: '已拒绝通知权限', message: '提醒将通过页面弹窗展示', type: 'warning' });
    },

    renderPresets() {
      const grid = $('#presetGrid');
      grid.innerHTML = '';
      this.presets.forEach((p) => {
        const active = this.data.find((r) => r.name === p.name && r.preset && !r.paused);
        const card = document.createElement('div');
        card.className = 'preset-card' + (active ? ' active' : '');
        card.innerHTML = `
          <span class="preset-icon">${p.icon}</span>
          <div class="preset-name">${p.name}</div>
          <div class="preset-meta">每 ${p.interval} 分钟${active ? ' · 进行中' : ''}</div>`;
        card.addEventListener('click', () => {
          if (active) {
            this.toggle(active.id);
          } else {
            this.add({
              icon: p.icon, name: p.name, message: p.message,
              interval: p.interval, preset: true,
            });
          }
        });
        grid.appendChild(card);
      });
    },

    openModal(preset) {
      $('#reminderModalTitle').textContent = '新建提醒';
      $('#reminderName').value = preset?.name || '';
      $('#reminderInterval').value = preset?.interval || 30;
      $('#reminderMessage').value = preset?.message || '';
      $('#reminderIcon').value = preset?.icon || '🔔';
      $('#reminderModal').classList.add('show');
    },
    closeModal() { $('#reminderModal').classList.remove('show'); },

    saveFromModal() {
      const name = $('#reminderName').value.trim();
      const interval = parseInt($('#reminderInterval').value, 10);
      if (!name) return toast({ title: '请输入提醒名称', type: 'warning' });
      if (!interval || interval < 1) return toast({ title: '间隔需大于 0', type: 'warning' });
      this.add({
        name,
        interval,
        message: $('#reminderMessage').value.trim() || '时间到啦！',
        icon: $('#reminderIcon').value.trim() || '🔔',
        preset: false,
      });
      this.closeModal();
    },

    add(r) {
      const reminder = {
        id: uid(),
        name: r.name,
        message: r.message,
        icon: r.icon,
        interval: r.interval,
        preset: r.preset,
        paused: false,
        lastFired: Date.now(),
        nextFire: Date.now() + r.interval * 60000,
      };
      this.data.push(reminder);
      store.set('devhub_reminders', this.data);
      this.renderPresets();
      this.render();
      toast({ title: `已开启提醒：${r.name}`, message: `每 ${r.interval} 分钟`, type: 'success', icon: r.icon });
    },

    toggle(id) {
      const r = this.data.find((x) => x.id === id);
      if (!r) return;
      r.paused = !r.paused;
      if (!r.paused) {
        r.lastFired = Date.now();
        r.nextFire = Date.now() + r.interval * 60000;
      }
      store.set('devhub_reminders', this.data);
      this.renderPresets();
      this.render();
    },

    remove(id) {
      this.data = this.data.filter((x) => x.id !== id);
      store.set('devhub_reminders', this.data);
      this.renderPresets();
      this.render();
    },

    fire(r) {
      const title = `${r.icon} ${r.name}`;
      const body = r.message;
      // 浏览器原生通知（若可用且已授权）
      if (notifyGranted()) {
        try {
          const n = new Notification(title, {
            body,
            tag: r.id,
            requireInteraction: false,
          });
          n.onclick = () => { window.focus(); n.close(); };
        } catch (e) { /* 忽略 */ }
      }
      // 同时显示页面 Toast + 播放提示音
      toast({ title, message: body, type: 'warning', icon: r.icon, duration: 8000 });
      this.beep();
      r.lastFired = Date.now();
      r.nextFire = Date.now() + r.interval * 60000;
    },

    beep() {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = 880;
        osc.type = 'sine';
        gain.gain.setValueAtTime(0.0001, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
        osc.start();
        osc.stop(ctx.currentTime + 0.42);
      } catch (e) { /* 静默失败 */ }
    },

    startTick() {
      if (this.tickTimer) clearInterval(this.tickTimer);
      this.tickTimer = setInterval(() => this.tick(), 1000);
      this.tick();
    },

    tick() {
      const now = Date.now();
      let changed = false;
      this.data.forEach((r) => {
        if (!r.paused && now >= r.nextFire) {
          this.fire(r);
          changed = true;
        }
      });
      if (changed) store.set('devhub_reminders', this.data);
    },

    render() {
      const list = $('#reminderList');
      const active = this.data;
      list.innerHTML = '';
      if (active.length === 0) {
        list.innerHTML = '<div class="empty-state">暂无提醒<br>点击上方「快捷提醒」或「新建提醒」</div>';
        return;
      }
      const now = Date.now();
      active.forEach((r) => {
        const remaining = r.paused ? null : Math.max(0, r.nextFire - now);
        const li = document.createElement('li');
        li.className = 'reminder-item' + (r.paused ? ' paused' : '');
        li.innerHTML = `
          <span class="r-icon">${r.icon}</span>
          <div class="r-info">
            <div class="r-name">${escapeHtml(r.name)}</div>
            <div class="r-meta">每 ${r.interval} 分钟 · ${r.paused ? '已暂停' : '进行中'}</div>
          </div>
          <span class="r-countdown">${r.paused ? '—' : (remaining != null ? fmtDuration(remaining) : '')}</span>
          <button class="r-toggle">${r.paused ? '▶ 继续' : '⏸ 暂停'}</button>
          <button class="r-del">删除</button>`;
        li.querySelector('.r-toggle').addEventListener('click', () => this.toggle(r.id));
        li.querySelector('.r-del').addEventListener('click', () => this.remove(r.id));
        list.appendChild(li);
      });
    },
  };

  /* ============================================================
   * 启动
   * ============================================================ */
  document.addEventListener('DOMContentLoaded', () => {
    // 配置 marked
    if (window.marked) {
      marked.setOptions({ breaks: true, gfm: true });
    }
    // 初始化 mermaid
    if (window.mermaid) {
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: 'dark',
          securityLevel: 'loose',
          fontFamily: 'sans-serif',
        });
      } catch (e) { /* 静默 */ }
    }
    bindNav();
    Files.init();
    Tasks.init();
    Reminders.init();
    // 首次提示开启通知
    if (!hasNotify()) {
      toast({ title: '当前浏览器不支持桌面通知', message: '提醒将仅通过页面弹窗展示', type: 'warning', icon: '⚠️', duration: 6000 });
    } else if (Notification.permission === 'default') {
      setTimeout(() => toast({
        title: '建议开启通知权限',
        message: '前往「事件提醒」点击「开启浏览器通知」',
        type: 'info', icon: '🔔', duration: 6000,
      }), 1500);
    }
  });
})();
