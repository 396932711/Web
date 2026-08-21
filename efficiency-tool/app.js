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
   * 模块一：文件管理（Markdown 编辑 & 查看）
   * ============================================================ */
  const Files = {
    data: [],
    currentId: null,
    mode: 'split',
    saveTimer: null,

    init() {
      this.data = store.get('devhub_files', []);
      if (this.data.length === 0) {
        this.data = [{ id: uid(), name: '欢迎.md', content: '# 欢迎使用 DevHub\n\n这是一个为程序员打造的轻量效率工具，包含：\n\n- 📄 **文件管理**：Markdown 编辑与实时预览\n- ✅ **事务管理**：待办清单与优先级\n- 🔔 **事件提醒**：定时喝水、走动、提交任务\n\n> 点击左上角「新建文件」开始记录吧！\n\n```js\nconsole.log("Hello, DevHub!");\n```', createdAt: Date.now() }];
        store.set('devhub_files', this.data);
      }
      this.bind();
      this.renderList();
      this.select(this.data[0]?.id);
    },

    bind() {
      $('#newFileBtn').addEventListener('click', () => this.create());
      $('#exportBtn').addEventListener('click', () => this.exportCurrent());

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
          if (f) { f.name = nameInput.value || '未命名.md'; this.renderList(); }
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

    renderList() {
      const list = $('#fileList');
      list.innerHTML = '';
      if (this.data.length === 0) {
        list.innerHTML = '<div class="empty-state">暂无文件<br>点击「新建文件」创建</div>';
        return;
      }
      this.data.forEach((f) => {
        const item = document.createElement('div');
        item.className = 'file-item' + (f.id === this.currentId ? ' active' : '');
        item.innerHTML = `
          <span class="file-emoji">📘</span>
          <span class="file-title">${escapeHtml(f.name || '未命名')}</span>
          <button class="file-del" title="删除">✕</button>`;
        item.addEventListener('click', (e) => {
          if (e.target.classList.contains('file-del')) {
            e.stopPropagation();
            this.delete(f.id);
          } else {
            this.select(f.id);
          }
        });
        list.appendChild(item);
      });
    },

    find(id) { return this.data.find((f) => f.id === id); },

    select(id) {
      this.save();
      this.currentId = id;
      const f = this.find(id);
      if (!f) {
        $('#mdEditor').value = '';
        $('#fileNameInput').value = '';
        this.renderPreview();
        this.updateWordCount();
        return;
      }
      $('#mdEditor').value = f.content || '';
      $('#fileNameInput').value = f.name || '';
      this.renderPreview();
      this.updateWordCount();
      $('#saveStatus').textContent = '已保存';
      $('#saveStatus').classList.add('saved');
      this.renderList();
    },

    updateCurrent(content) {
      const f = this.find(this.currentId);
      if (f) f.content = content;
    },

    renderPreview() {
      const content = $('#mdEditor').value;
      try {
        const html = window.marked
          ? marked.parse(content, { breaks: true, gfm: true })
          : escapeHtml(content);
        $('#mdPreview').innerHTML = html;
        if (window.hljs) {
          $$('#mdPreview pre code').forEach((b) => hljs.highlightElement(b));
        }
      } catch (err) {
        $('#mdPreview').innerHTML = `<p style="color:var(--danger)">渲染失败：${escapeHtml(err.message)}</p>`;
      }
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

    save() {
      const f = this.find(this.currentId);
      if (f) {
        f.content = $('#mdEditor').value;
        f.name = $('#fileNameInput').value || '未命名.md';
        f.updatedAt = Date.now();
      }
      store.set('devhub_files', this.data);
      $('#saveStatus').textContent = '已保存';
      $('#saveStatus').classList.add('saved');
    },

    create() {
      const f = { id: uid(), name: '新文件.md', content: '# 新文件\n\n', createdAt: Date.now() };
      this.data.unshift(f);
      store.set('devhub_files', this.data);
      this.renderList();
      this.select(f.id);
      $('#fileNameInput').focus();
      $('#fileNameInput').select();
      toast({ title: '已创建新文件', type: 'success', icon: '📄' });
    },

    delete(id) {
      if (!confirm('确定删除这个文件吗？此操作不可撤销。')) return;
      this.data = this.data.filter((f) => f.id !== id);
      store.set('devhub_files', this.data);
      if (this.currentId === id) {
        this.currentId = null;
        this.select(this.data[0]?.id);
      }
      this.renderList();
      toast({ title: '文件已删除', type: 'danger', icon: '🗑️' });
    },

    exportCurrent() {
      const f = this.find(this.currentId);
      if (!f) return toast({ title: '没有可导出的文件', type: 'warning' });
      const blob = new Blob([f.content || ''], { type: 'text/markdown' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name || 'export.md';
      a.click();
      URL.revokeObjectURL(url);
      toast({ title: '导出成功', message: a.download, type: 'success', icon: '💾' });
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
