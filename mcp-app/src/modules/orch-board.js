/**
 * @fileoverview 4-Column Orchestration Kanban Board with HTML5 Drag & Drop,
 * keyboard accessibility, multi-dimensional filters, and keyed local DOM diffing.
 */

export function createOrchBoard(ctx) {
  const { $, esc, fmtCompact, fmtRelative, showToast, renderEmptyState } = ctx;
  const CARD_SIGS = new Map(); // taskId -> sig
  const expandedDoneEpics = new Set();
  let lastBoard = null;
  let lastFilters = null;
  let lastBoardMetaSig = '';
  let draggingTaskId = '';
  let wired = false;

  const STATUS_COLS = ['todo', 'in_progress', 'review', 'done'];
  const TYPE_LABELS = {
    epic: 'Epic',
    feature: '功能',
    ui_design: 'UI 设计',
    ui_impl: 'UI 实现',
    bugfix: '修复',
    refactor: '重构',
    test: '测试',
    migration: '迁移'
  };

  function buildCardSignature(t, mode) {
    const tel = t.telemetry || {};
    const dep = t.depStatus || {};
    const cs = t.childSummary || {};
    return [
      t.id,
      t.status,
      t.title,
      t.taskType,
      t.priority,
      t.size,
      t.parentId,
      t.modelHint,
      (t.scope || []).join(','),
      t.lockedScope ? 1 : 0,
      t.hasVerification ? 1 : 0,
      t.commentCount || 0,
      t.subagentId || '',
      t.zombieAlert ? 1 : 0,
      dep.doneDeps || 0,
      dep.totalDeps || 0,
      cs.done || 0,
      cs.total || 0,
      tel.isRunning ? 1 : 0,
      tel.stepsDone || 0,
      tel.stepsTotal || 0,
      tel.focus || '',
      tel.latestActivity || '',
      tel.currentModel || '',
      tel.latestContextTokens || 0,
      tel.estimatedCostFormatted || '',
      expandedDoneEpics.has(t.id) ? 1 : 0,
      (t._doneChildren || []).map(c => `${c.id}:${c.title}:${c.telemetry?.estimatedCostFormatted || ''}:${c.updatedAt || 0}`).join(','),
      mode
    ].join('|');
  }

  function filterTasks(tasks, filters) {
    const q = String(filters.query || '').trim().toLowerCase();
    const kind = filters.kind || 'all';
    const prio = filters.priority || '';
    const model = filters.model || '';

    return (tasks || []).filter(t => {
      if (kind === 'epics' && t.taskType !== 'epic') return false;
      if (kind === 'atomic' && t.taskType === 'epic') return false;
      if (prio && t.priority !== prio) return false;
      const effModel = t.telemetry?.currentModel || t.modelHint || '';
      if (model && effModel !== model) return false;
      if (q) {
        const hay = `${t.id} ${t.title} ${t.description} ${t.parentId} ${(t.scope || []).join(' ')} ${effModel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderCardHtml(t, mode) {
    const tel = t.telemetry || null;
    const dep = t.depStatus || { totalDeps: 0, doneDeps: 0, isBlocked: false, blockedBy: [] };
    const isEpic = t.taskType === 'epic';
    const isRunning = t.status === 'in_progress';
    const isReview = t.status === 'review';
    const typeLabel = TYPE_LABELS[t.taskType] || t.taskType;
    const modelName = tel?.currentModel || t.modelHint || '';
    const scopeList = Array.isArray(t.scope) ? t.scope : [];

    // Status & alert pills
    const headBadges = [];
    const doneChildren = Array.isArray(t._doneChildren) ? t._doneChildren : [];
    let effectiveCostLabel = tel?.estimatedCostFormatted || '';
    if (!effectiveCostLabel && doneChildren.length > 0) {
      let sumCost = 0;
      for (const c of doneChildren) {
        const raw = String(c.telemetry?.estimatedCostFormatted || '').replace(/[^0-9.]/g, '');
        const v = Number(raw);
        if (Number.isFinite(v) && v > 0) sumCost += v;
      }
      if (sumCost > 0) effectiveCostLabel = `$${sumCost.toFixed(2)}`;
    }
    if (effectiveCostLabel) {
      headBadges.push(`<span class="badge badge-secondary mono task-cost-badge">${esc(effectiveCostLabel)}</span>`);
    }
    if (t.zombieAlert) {
      headBadges.push(`<span class="badge orch-badge-review" data-slot="badge" data-tip="${esc(t.zombieReason || '会话已中断')}">会话已中断</span>`);
    } else if (isReview && t.lockedScope && mode === 'supervised') {
      headBadges.push(`<span class="badge orch-badge-review" data-slot="badge" data-tip="监督模式待审批期间锁定对应 scope 文件写入">待审锁定</span>`);
    } else if (t.status === 'todo' && dep.isBlocked) {
      headBadges.push(`<span class="badge badge-warn" data-slot="badge" data-tip="等待前置依赖: ${esc(dep.blockedBy.join(', '))}">等待依赖 ${dep.doneDeps}/${dep.totalDeps}</span>`);
    } else if (t.status === 'todo' && !t.hasVerification && !isEpic) {
      headBadges.push(`<span class="badge badge-crit" data-slot="badge" data-tip="缺少 verification_cmd 或验收标准">缺验证门禁</span>`);
    }

    // Scope tags
    const scopeHtml = scopeList.length > 0
      ? `<div class="orch-scope-row mono">${scopeList.slice(0, 2).map(s => `<span class="orch-scope-chip" data-tip="${esc(s)}">${esc(s)}</span>`).join('')}${scopeList.length > 2 ? `<span class="orch-scope-more">+${scopeList.length - 2}</span>` : ''}</div>`
      : '';

    // Reconciled live telemetry block
    let telHtml = '';
    if (tel && t.subagentId) {
      const pct = tel.progressPercent ?? 0;
      const metaItems = [];
      if (modelName) metaItems.push(esc(modelName));
      if (tel.latestContextTokens > 0) metaItems.push(`${fmtCompact(tel.latestContextTokens)} ctx`);
      if (tel.stepCount > 0) metaItems.push(`${tel.stepCount} steps`);
      const focusLine = tel.focus || tel.latestActivity;
      const telDotCls = tel.isRunning || isRunning
        ? 'orch-dot-running pulse'
        : (t.zombieAlert || isReview ? 'orch-dot-review' : (t.status === 'done' ? 'orch-dot-done' : 'orch-dot-todo'));
      telHtml = `
        <div class="orch-tel-box">
          ${focusLine ? `<div class="orch-tel-focus"><span class="dot ${telDotCls}"></span><span class="truncate">${esc(focusLine)}</span></div>` : ''}
          ${tel.stepsTotal > 0 ? `
            <div class="stack gap-1">
              <div class="row-between text-2xs text-muted mono">
                <span>执行步骤</span>
                <span>${tel.stepsDone}/${tel.stepsTotal} · ${pct}%</span>
              </div>
              <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
            </div>
          ` : ''}
          ${metaItems.length > 0 ? `<div class="orch-tel-meta mono">${metaItems.join(' · ')}</div>` : ''}
        </div>
      `;
    }

    // Epic children summary bar
    let epicHtml = '';
    if (isEpic && t.childSummary && t.childSummary.total > 0) {
      const cs = t.childSummary;
      const pct = Math.round((cs.done / cs.total) * 100);
      epicHtml = `
        <div class="orch-epic-bar">
          <div class="row-between text-2xs text-muted mono">
            <span>子任务进度</span>
            <span>${cs.done}/${cs.total}${cs.review > 0 ? ` · ${cs.review} 待审` : ''}</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%;"></div></div>
        </div>
      `;
    }

    // Collapsed subtasks accordion inside completed Epic cards (Plan A)
    let doneChildrenHtml = '';
    if (doneChildren.length > 0) {
      const isExpanded = expandedDoneEpics.has(t.id);
      doneChildrenHtml = `
        <div class="orch-done-children">
          <button type="button" class="orch-done-children-toggle" data-orch-toggle-children="${esc(t.id)}" aria-expanded="${isExpanded}">
            <svg class="icon icon-xs orch-done-chev${isExpanded ? ' is-open' : ''}" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
            <span>${isExpanded ? `收起 ${doneChildren.length} 个子任务` : `展开 ${doneChildren.length} 个子任务`}</span>
          </button>
          ${isExpanded ? `
            <div class="orch-done-children-list">
              ${doneChildren.map(c => `
                <button type="button" class="orch-done-child-row" data-orch-open="${esc(c.id)}">
                  <span class="dot orch-dot-done" aria-hidden="true"></span>
                  <span class="orch-done-child-id mono">${esc(c.id)}</span>
                  <span class="orch-done-child-title truncate">${esc(c.title)}</span>
                  ${c.telemetry?.estimatedCostFormatted ? `<span class="orch-done-child-cost mono">${esc(c.telemetry.estimatedCostFormatted)}</span>` : ''}
                </button>
              `).join('')}
            </div>
          ` : ''}
        </div>
      `;
    }

    // Action buttons
    const leftActions = [];
    if (t.subagentId) {
      leftActions.push(`<button type="button" class="btn btn-outline btn-xs" data-jump-conv="${esc(t.subagentId)}" data-jump-title="${esc(t.title)}">跳转会话</button>`);
      leftActions.push(`<button type="button" class="btn btn-ghost btn-xs" data-open-session="${esc(t.subagentId)}">诊断</button>`);
    }
    if (t.zombieAlert) {
      leftActions.push(`<button type="button" class="btn btn-outline btn-xs" data-orch-requeue="${esc(t.id)}">重新派发</button>`);
    }
    if (isReview) {
      leftActions.push(`<button type="button" class="btn btn-primary btn-xs" data-orch-approve="${esc(t.id)}">批准通过</button>`);
      leftActions.push(`<button type="button" class="btn btn-ghost btn-xs" data-orch-reject="${esc(t.id)}">退回</button>`);
    }

    const metaParts = [];
    if (t.parentId) {
      metaParts.push(`<span class="orch-meta-item"><svg class="icon icon-xs" viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg>${esc(t.parentId)}</span>`);
    }
    if (modelName && !tel) metaParts.push(`<span>${esc(modelName)}</span>`);
    if (t.size === 'large' || t.taskType === 'migration') metaParts.push('<span>串行</span>');
    if (t.commentCount > 0) metaParts.push(`<span>${t.commentCount} 评论</span>`);

    return `
      <div class="orch-card-top">
        <div class="row-wrap gap-1 min-w-0">
          <span class="orch-id-chip mono">${esc(t.id)}</span>
          <span class="badge badge-secondary">${esc(typeLabel)}</span>
          <span class="orch-prio-pill prio-${esc(t.priority)} mono">${esc(t.priority)}</span>
        </div>
        <div class="task-head-badges">${headBadges.join('')}</div>
      </div>
      <button type="button" class="orch-card-title" data-orch-open="${esc(t.id)}">${esc(t.title)}</button>
      ${metaParts.length > 0 ? `<div class="orch-card-meta mono">${metaParts.join('<span class="meta-sep">·</span>')}</div>` : ''}
      ${scopeHtml}
      ${epicHtml}
      ${telHtml}
      ${doneChildrenHtml}
      <div class="orch-card-foot">
        <div class="row-wrap gap-1">${leftActions.join('')}</div>
        <div class="row gap-1 ml-auto">
          <select class="orch-mini-move" data-orch-quick-move="${esc(t.id)}" aria-label="移动任务 ${esc(t.id)} 状态">
            <option value="todo"${t.status === 'todo' ? ' selected' : ''}>To Do</option>
            <option value="in_progress"${t.status === 'in_progress' ? ' selected' : ''}>Running</option>
            <option value="review"${t.status === 'review' ? ' selected' : ''}>Review</option>
            <option value="done"${t.status === 'done' ? ' selected' : ''}>Done</option>
          </select>
          <span class="text-2xs text-muted mono">${esc(fmtRelative(t.updatedAt))}</span>
        </div>
      </div>
    `;
  }

  function createOrUpdateCardElement(existingEl, task, mode) {
    const sig = buildCardSignature(task, mode);
    if (existingEl && existingEl.dataset.sig === sig) {
      return existingEl;
    }
    const el = existingEl || document.createElement('article');
    el.className = `orch-card${task.taskType === 'epic' ? ' is-epic' : ''}${task.zombieAlert ? ' is-zombie' : ''}${task.status === 'todo' && task.depStatus?.isBlocked ? ' is-blocked' : ''}`;
    el.dataset.taskId = task.id;
    el.dataset.sig = sig;
    el.draggable = true;
    el.innerHTML = renderCardHtml(task, mode);
    CARD_SIGS.set(task.id, sig);
    return el;
  }

  function reconcileColumn(colEl, tasks, mode, emptyMsg, iconPath) {
    if (!colEl) return;
    if (tasks.length === 0) {
      if (colEl.dataset.emptyMsg !== emptyMsg || !colEl.querySelector(':scope > .empty')) {
        colEl.dataset.emptyMsg = emptyMsg;
        colEl.innerHTML = renderEmptyState(emptyMsg, '', iconPath, { compact: true });
      }
      return;
    }
    delete colEl.dataset.emptyMsg;

    // Clear empty placeholder if present
    const emptyBox = colEl.querySelector(':scope > .empty');
    if (emptyBox) emptyBox.remove();

    const existingMap = new Map();
    for (const child of colEl.querySelectorAll(':scope > .orch-card[data-task-id]')) {
      existingMap.set(child.dataset.taskId, child);
    }

    const desiredIds = new Set(tasks.map(t => t.id));
    for (const [id, node] of existingMap.entries()) {
      if (!desiredIds.has(id)) {
        node.remove();
        existingMap.delete(id);
      }
    }

    let cursor = colEl.firstElementChild;
    for (const task of tasks) {
      const existing = existingMap.get(task.id) || null;
      const cardEl = createOrUpdateCardElement(existing, task, mode);
      if (cardEl !== cursor) {
        if (typeof colEl.moveBefore === 'function' && cardEl.parentNode === colEl) {
          colEl.moveBefore(cardEl, cursor);
        } else {
          colEl.insertBefore(cardEl, cursor);
        }
      } else {
        cursor = cursor.nextElementSibling;
      }
    }
  }

  function wireEventsOnce() {
    if (wired) return;
    wired = true;

    const grid = $('orch-kanban-grid');
    if (!grid) return;

    grid.addEventListener('dragstart', (e) => {
      const card = e.target.closest('.orch-card[data-task-id]');
      if (!card) return;
      draggingTaskId = card.dataset.taskId;
      card.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggingTaskId);
      }
    });

    grid.addEventListener('dragend', () => {
      draggingTaskId = '';
      for (const c of grid.querySelectorAll('.orch-card.is-dragging')) c.classList.remove('is-dragging');
      for (const z of grid.querySelectorAll('.orch-col-list.is-drop-target')) z.classList.remove('is-drop-target');
    });

    grid.addEventListener('dragover', (e) => {
      const colList = e.target.closest('.orch-col-list[data-drop-status]');
      if (!colList) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      for (const z of grid.querySelectorAll('.orch-col-list.is-drop-target')) {
        if (z !== colList) z.classList.remove('is-drop-target');
      }
      colList.classList.add('is-drop-target');
    });

    grid.addEventListener('dragleave', (e) => {
      const colList = e.target.closest('.orch-col-list[data-drop-status]');
      if (colList && !colList.contains(e.relatedTarget)) {
        colList.classList.remove('is-drop-target');
      }
    });

    grid.addEventListener('drop', (e) => {
      const colList = e.target.closest('.orch-col-list[data-drop-status]');
      if (!colList) return;
      e.preventDefault();
      colList.classList.remove('is-drop-target');
      const id = (e.dataTransfer?.getData('text/plain') || draggingTaskId || '').trim();
      const targetStatus = colList.dataset.dropStatus;
      if (!id || !targetStatus) return;
      ctx.onMoveTask(id, targetStatus).catch((err) => showToast(err.message, 'error'));
    });

    grid.addEventListener('change', (e) => {
      const sel = e.target.closest('select[data-orch-quick-move]');
      if (!sel) return;
      const id = sel.dataset.orchQuickMove;
      const targetStatus = sel.value;
      ctx.onMoveTask(id, targetStatus).catch((err) => {
        showToast(err.message, 'error');
        ctx.refreshBoard(true);
      });
    });

    grid.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-orch-toggle-children]');
      if (!toggleBtn) return;
      e.stopPropagation();
      const epicId = toggleBtn.dataset.orchToggleChildren;
      if (!epicId) return;
      if (expandedDoneEpics.has(epicId)) expandedDoneEpics.delete(epicId);
      else expandedDoneEpics.add(epicId);
      if (lastBoard) render(lastBoard, lastFilters || {});
    });
  }

  function render(board, filters) {
    wireEventsOnce();
    if (!board) return;
    lastBoard = board;
    lastFilters = filters || {};
    const mode = board.mode || 'supervised';
    const tasks = board.tasks || [];

    // Populate model filter choices dynamically without resetting selection
    const modelSel = $('orch-model-filter');
    if (modelSel) {
      const models = Array.from(new Set(
        tasks.map(t => t.telemetry?.currentModel || t.modelHint).filter(Boolean)
      )).sort();
      const prevVal = modelSel.value;
      const sig = models.join(',');
      if (modelSel.dataset.modelsSig !== sig) {
        modelSel.dataset.modelsSig = sig;
        modelSel.innerHTML = '<option value="">全部模型</option>' +
          models.map(m => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
        modelSel.value = models.includes(prevVal) ? prevVal : '';
      }
    }

    const filtered = filterTasks(tasks, filters);

    const byCol = { todo: [], in_progress: [], review: [], done: [] };
    for (const t of filtered) {
      if (byCol[t.status]) byCol[t.status].push(t);
    }

    const EMPTY_HINTS = {
      todo: '暂无待执行任务',
      in_progress: '暂无执行中任务',
      review: '暂无待查收任务',
      done: '暂无已完成任务'
    };

    const EMPTY_ICONS = {
      todo: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
      in_progress: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
      review: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/>',
      done: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>'
    };

    // Group completed subtasks under their completed Epic card in the Done column
    const doneRaw = byCol.done;
    const doneEpicIds = new Set(doneRaw.filter(t => t.taskType === 'epic').map(t => t.id));
    const doneChildrenByEpic = new Map();
    const doneTopLevel = [];
    for (const t of doneRaw) {
      if (t.taskType !== 'epic' && t.parentId && doneEpicIds.has(t.parentId)) {
        if (!doneChildrenByEpic.has(t.parentId)) doneChildrenByEpic.set(t.parentId, []);
        doneChildrenByEpic.get(t.parentId).push(t);
      } else {
        doneTopLevel.push(t);
      }
    }
    const doneDisplay = doneTopLevel.map(t => {
      const children = doneChildrenByEpic.get(t.id);
      return children && children.length > 0 ? { ...t, _doneChildren: children } : t;
    });

    for (const st of STATUS_COLS) {
      const countEl = $(`orch-count-${st}`);
      if (countEl) countEl.textContent = String(byCol[st].length);
      const colEl = $(`orch-col-${st}`);
      const list = st === 'done' ? doneDisplay : byCol[st];
      reconcileColumn(colEl, list, mode, EMPTY_HINTS[st], EMPTY_ICONS[st]);
    }

    // Update top filter stats strip
    const statsEl = $('orch-board-stats');
    if (statsEl) {
      const c = board.counts || {};
      const statsSig = `${c.todo}:${c.blocked}:${c.in_progress}:${c.review}:${c.done}:${board.zombieCount || 0}:${mode}`;
      if (statsSig !== lastBoardMetaSig) {
        lastBoardMetaSig = statsSig;
        statsEl.innerHTML = [
          `<span>待执行 ${c.todo || 0}</span>`,
          c.blocked > 0 ? `<span class="text-warn">阻塞 ${c.blocked}</span>` : '',
          c.in_progress > 0 ? `<span class="orch-text-running">执行中 ${c.in_progress}</span>` : '<span>执行中 0</span>',
          c.review > 0 ? `<span class="orch-text-review">待查收 ${c.review}</span>` : '<span>待查收 0</span>',
          board.zombieCount > 0 ? `<span class="text-crit">异常 ${board.zombieCount}</span>` : ''
        ].filter(Boolean).join('<span class="meta-sep">·</span>');
      }
    }
  }

  return { render };
}
