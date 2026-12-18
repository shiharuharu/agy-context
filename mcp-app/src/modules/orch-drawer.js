/**
 * @fileoverview Slide-over native <dialog> drawers for Task Detail (Markdown plan/walkthrough,
 * structured comments, 3 one-click follow-up suggestions),
 * product.yaml Product Tree management, and Archive drawer.
 */

export function createOrchDrawer(ctx) {
  const { $, esc, fmtCompact, fmtRelative, callTool, showToast, renderEmptyState, withButtonLoading, closeTopLayerDialog, supportsTopLayerExit } = ctx;

  let activeTaskId = '';
  let activeDrawerTab = 'plan'; // plan | walkthrough | comments
  let isEditingPlan = false;
  let confirmDeleteTaskId = '';
  let pendingRejectTaskId = '';
  let productMode = 'tree'; // tree | yaml
  let productState = null;
  let productLoading = false;
  let collapsedProductNodes = new Set();
  let productTreeInitWs = '';
  let productParentTarget = '';
  let archiveSearch = '';
  let wired = false;
  const normWs = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const canMutateProduct = () => Boolean(
    !productLoading && productState && normWs(productState.workspaceRoot) === normWs(ctx.getWorkspaceRoot())
  );

  const COMMENT_KIND_LABELS = {
    plan: 'Plan',
    walkthrough: 'Walkthrough',
    question: 'Question',
    permission: 'Permission',
    note: 'Note',
    system: 'System'
  };

  function renderMarkdownSafe(mdText) {
    const raw = String(mdText || '').trim();
    if (!raw) return '<div class="text-xs text-muted">暂无内容</div>';

    const codeBlocks = [];
    let src = raw.replace(/\r\n/g, '\n').replace(/```([\w-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre class="md-pre mono"><code>${esc(code.trimEnd())}</code></pre>`);
      return `__MD_CODE_${idx}__`;
    });

    const lines = src.split('\n');
    const html = [];
    let inList = false;

    const closeList = () => {
      if (inList) {
        html.push('</ul>');
        inList = false;
      }
    };

    const inlineFormat = (s) => {
      let out = esc(s);
      out = out.replace(/`([^`]+)`/g, '<code class="md-inline-code mono">$1</code>');
      out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" class="md-link">$1</a>');
      return out;
    };

    for (const line of lines) {
      const trimmed = line.trim();
      const codeMatch = trimmed.match(/^__MD_CODE_(\d+)__$/);
      if (codeMatch) {
        closeList();
        html.push(codeBlocks[Number(codeMatch[1])] || '');
        continue;
      }
      if (!trimmed) {
        closeList();
        continue;
      }
      const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (hMatch) {
        closeList();
        const lvl = hMatch[1].length + 2;
        html.push(`<h${lvl} class="md-h">${inlineFormat(hMatch[2])}</h${lvl}>`);
        continue;
      }
      if (trimmed.startsWith('> ')) {
        closeList();
        html.push(`<blockquote class="md-quote">${inlineFormat(trimmed.slice(2))}</blockquote>`);
        continue;
      }
      const liMatch = trimmed.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
      if (liMatch) {
        if (!inList) {
          html.push('<ul class="md-list">');
          inList = true;
        }
        html.push(`<li>${inlineFormat(liMatch[1])}</li>`);
        continue;
      }
      closeList();
      html.push(`<p class="md-p">${inlineFormat(trimmed)}</p>`);
    }
    closeList();
    return `<div class="md-body">${html.join('')}</div>`;
  }

  function setupDialogDismiss(dialog) {
    if (!dialog) return;
    dialog.addEventListener('cancel', (event) => {
      if (!supportsTopLayerExit()) {
        event.preventDefault();
        closeTopLayerDialog(dialog);
      }
    });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let downOutside = false;
      const isOutside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => { downOutside = isOutside(e); });
      dialog.addEventListener('pointerup', (e) => {
        if (downOutside && isOutside(e)) closeTopLayerDialog(dialog);
      });
    }
  }

  function wireEventsOnce() {
    if (wired) return;
    wired = true;

    const taskDlg = $('orch-task-drawer');
    const prodDlg = $('orch-product-drawer');
    const archDlg = $('orch-archive-drawer');
    const createDlg = $('orch-create-dialog');
    const rejectDlg = $('orch-reject-dialog');

    setupDialogDismiss(taskDlg);
    setupDialogDismiss(prodDlg);
    setupDialogDismiss(archDlg);
    setupDialogDismiss(createDlg);
    setupDialogDismiss(rejectDlg);

    // Task Drawer delegation
    if (taskDlg) {
      taskDlg.addEventListener('click', async (e) => {
        if (e.target.closest('[data-dr-close]')) {
          closeTopLayerDialog(taskDlg);
          return;
        }
        const tabBtn = e.target.closest('[data-dr-tab]');
        if (tabBtn) {
          activeDrawerTab = tabBtn.dataset.drTab;
          for (const t of taskDlg.querySelectorAll('[data-dr-tab]')) {
            t.setAttribute('aria-selected', String(t === tabBtn));
          }
          if (ctx.getLastDetailTask()) updateTaskDrawerTabPanel(ctx.getLastDetailTask());
          return;
        }
        if (e.target.closest('[data-dr-edit-plan]')) {
          isEditingPlan = !isEditingPlan;
          if (ctx.getLastDetailTask()) updateTaskDrawerTabPanel(ctx.getLastDetailTask());
          return;
        }
        const depChip = e.target.closest('[data-dr-jump-task]');
        if (depChip) {
          openTaskDrawer(depChip.dataset.drJumpTask);
          return;
        }
        const followupBtn = e.target.closest('[data-dr-followup-idx]');
        if (followupBtn) {
          const idx = Number(followupBtn.dataset.drFollowupIdx);
          try {
            const res = await callTool('app_orch_mutate_task', {
              workspaceRoot: ctx.getWorkspaceRoot(),
              action: 'create_from_followup',
              taskId: activeTaskId,
              followupIndex: idx
            });
            if (res.board) ctx.applyBoardPayload(res.board);
            showToast(`已创建后续任务 ${res.task?.id || ''}`, 'ok');
          } catch (err) {
            showToast(`创建后续任务失败: ${err.message}`, 'error');
          }
          return;
        }
        if (e.target.closest('[data-dr-delete]')) {
          if (confirmDeleteTaskId !== activeTaskId) {
            confirmDeleteTaskId = activeTaskId;
            if (ctx.getLastDetailTask()) renderTaskDrawer(ctx.getLastDetailTask());
            return;
          }
          try {
            const res = await callTool('app_orch_mutate_task', {
              workspaceRoot: ctx.getWorkspaceRoot(),
              action: 'delete',
              taskId: activeTaskId
            });
            confirmDeleteTaskId = '';
            productState = null;
            if (res.board) ctx.applyBoardPayload(res.board);
            closeTopLayerDialog(taskDlg);
            showToast('已删除任务', 'ok');
          } catch (err) {
            showToast(`删除失败: ${err.message}`, 'error');
          }
          return;
        }
      });

      taskDlg.addEventListener('change', async (e) => {
        const statusSel = e.target.closest('#orch-dr-status-sel');
        if (statusSel && activeTaskId) {
          try {
            await ctx.onMoveTask(activeTaskId, statusSel.value);
            await openTaskDrawer(activeTaskId, { keepOpen: true });
          } catch (err) {
            showToast(err.message, 'error');
            await openTaskDrawer(activeTaskId, { keepOpen: true });
          }
        }
      });

      taskDlg.addEventListener('submit', async (e) => {
        if (e.target.id === 'orch-dr-edit-form') {
          e.preventDefault();
          const f = e.target;
          const submitBtn = f.querySelector('button[type="submit"]');
          await withButtonLoading(submitBtn, '保存中...', async () => {
            try {
              const res = await callTool('app_orch_mutate_task', {
                workspaceRoot: ctx.getWorkspaceRoot(),
                action: 'update',
                taskId: activeTaskId,
                title: f.title.value,
                priority: f.priority.value,
                size: f.size.value,
                modelHint: f.modelHint.value,
                dependsOn: f.dependsOn.value.split(',').map(s => s.trim()).filter(Boolean),
                scope: f.scope.value.split(',').map(s => s.trim()).filter(Boolean),
                verificationCmd: f.verificationCmd.value,
                acceptanceCriteria: f.acceptanceCriteria.value,
                planMd: f.planMd.value
              });
              isEditingPlan = false;
              if (res.board) ctx.applyBoardPayload(res.board);
              renderTaskDrawer(res.task);
              showToast('任务详情已更新', 'ok');
            } catch (err) {
              showToast(`保存失败: ${err.message}`, 'error');
            }
          });
          return;
        }
        if (e.target.id === 'orch-dr-comment-form') {
          e.preventDefault();
          const f = e.target;
          const body = f.body.value.trim();
          if (!body) return;
          const submitBtn = f.querySelector('button[type="submit"]');
          await withButtonLoading(submitBtn, '发送中...', async () => {
            try {
              const res = await callTool('app_orch_mutate_task', {
                workspaceRoot: ctx.getWorkspaceRoot(),
                action: 'add_comment',
                taskId: activeTaskId,
                kind: f.kind.value,
                author: 'user',
                body
              });
              if (res.board) ctx.applyBoardPayload(res.board);
              renderTaskDrawer(res.task);
              showToast('评论已发布', 'ok');
            } catch (err) {
              showToast(`发布失败: ${err.message}`, 'error');
            }
          });
        }
      });
    }

    // Product Drawer delegation
    if (prodDlg) {
      prodDlg.addEventListener('click', async (e) => {
        if (e.target.closest('[data-pd-close]')) {
          closeTopLayerDialog(prodDlg);
          return;
        }
        const modeBtn = e.target.closest('[data-pd-mode]');
        if (modeBtn) {
          productMode = modeBtn.dataset.pdMode;
          renderProductDrawer();
          return;
        }
        const toggleBtn = e.target.closest('[data-pd-toggle]');
        if (toggleBtn) {
          const id = toggleBtn.dataset.pdToggle;
          if (collapsedProductNodes.has(id)) collapsedProductNodes.delete(id);
          else collapsedProductNodes.add(id);
          renderProductDrawer();
          return;
        }
        if (e.target.closest('[data-pd-toggle-all]')) {
          const allExp = collectExpandableIds(productState?.tree?.features || []);
          const allOpen = allExp.length > 0 && allExp.every(id => !collapsedProductNodes.has(id));
          if (allOpen) {
            collapsedProductNodes = new Set(allExp);
          } else {
            collapsedProductNodes.clear();
          }
          renderProductDrawer();
          return;
        }
        const addChildBtn = e.target.closest('[data-pd-add-child]');
        if (addChildBtn) {
          productParentTarget = addChildBtn.dataset.pdAddChild;
          const parentSel = $('orch-pd-parent-select');
          if (parentSel) parentSel.value = productParentTarget;
          const nameInp = $('orch-pd-add-name');
          if (nameInp) {
            nameInp.focus();
            nameInp.scrollIntoView({ block: 'nearest' });
          }
          return;
        }
        const spawnBtn = e.target.closest('[data-pd-spawn]');
        if (spawnBtn) {
          if (!canMutateProduct()) return;
          await withButtonLoading(spawnBtn, '拆建中...', async () => {
            try {
              const res = await callTool('app_orch_product_tree', {
                workspaceRoot: ctx.getWorkspaceRoot(),
                action: 'spawn_epic',
                featureId: spawnBtn.dataset.pdSpawn
              });
              productState = res.product;
              if (res.board) ctx.applyBoardPayload(res.board);
              renderProductDrawer();
              showToast(res.alreadyLinked ? `已关联 ${res.epicId}` : `已生成 Epic ${res.epicId}`, 'ok');
            } catch (err) {
              showToast(`生成 Epic 失败: ${err.message}`, 'error');
            }
          });
          return;
        }
        const cycleBtn = e.target.closest('[data-pd-cycle-status]');
        if (cycleBtn && canMutateProduct()) {
          const id = cycleBtn.dataset.pdCycleStatus;
          const order = ['planned', 'in_progress', 'done'];
          const mutateNode = (nodes) => {
            for (const n of nodes) {
              if (n.id === id) {
                n.status = order[(order.indexOf(n.status) + 1) % order.length];
                return true;
              }
              if (mutateNode(n.children || [])) return true;
            }
            return false;
          };
          mutateNode(productState.tree.features);
          await saveCurrentProductTree();
          return;
        }
        const delBtn = e.target.closest('[data-pd-del]');
        if (delBtn && canMutateProduct()) {
          const id = delBtn.dataset.pdDel;
          const prune = (nodes) => nodes.filter(n => {
            if (n.id === id) return false;
            n.children = prune(n.children || []);
            return true;
          });
          productState.tree.features = prune(productState.tree.features);
          await saveCurrentProductTree();
        }
      });

      prodDlg.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (e.target.id === 'orch-pd-add-form' && canMutateProduct()) {
          const name = e.target.name.value.trim();
          const desc = e.target.description.value.trim();
          const parentId = String(e.target.parentId?.value || '').trim();
          if (!name) return;
          const newNode = {
            id: `feat-${Date.now().toString(36).slice(-4)}-${Math.random().toString(36).slice(2, 4)}`,
            name,
            status: 'planned',
            epic_id: '',
            description: desc,
            children: []
          };
          if (parentId) {
            const insertChild = (nodes) => {
              for (const n of nodes) {
                if (n.id === parentId) {
                  if (!Array.isArray(n.children)) n.children = [];
                  n.children.push(newNode);
                  collapsedProductNodes.delete(parentId);
                  return true;
                }
                if (insertChild(n.children || [])) return true;
              }
              return false;
            };
            if (!insertChild(productState.tree.features)) {
              productState.tree.features.push(newNode);
            }
          } else {
            productState.tree.features.push(newNode);
          }
          productParentTarget = '';
          await saveCurrentProductTree();
          return;
        }
        if (e.target.id === 'orch-pd-yaml-form' && canMutateProduct()) {
          const submitBtn = e.target.querySelector('button[type="submit"]');
          await withButtonLoading(submitBtn, '保存中...', async () => {
            try {
              const res = await callTool('app_orch_product_tree', {
                workspaceRoot: ctx.getWorkspaceRoot(),
                action: 'save',
                rawYaml: e.target.rawYaml.value
              });
              productState = res;
              renderProductDrawer();
              showToast('product.yaml 已保存', 'ok');
            } catch (err) {
              showToast(`保存 YAML 失败: ${err.message}`, 'error');
            }
          });
        }
      });
    }

    // Archive Drawer delegation
    if (archDlg) {
      archDlg.addEventListener('click', async (e) => {
        if (e.target.closest('[data-ar-close]')) {
          closeTopLayerDialog(archDlg);
          return;
        }
        const restoreBtn = e.target.closest('[data-ar-restore]');
        if (restoreBtn) {
          try {
            const res = await callTool('app_orch_mutate_task', {
              workspaceRoot: ctx.getWorkspaceRoot(),
              action: 'move',
              taskId: restoreBtn.dataset.arRestore,
              status: 'todo'
            });
            productState = null;
            if (res.board) ctx.applyBoardPayload(res.board);
            renderArchiveDrawer();
            showToast('任务已恢复至待执行', 'ok');
          } catch (err) {
            showToast(`恢复失败: ${err.message}`, 'error');
          }
          return;
        }
        const delBtn = e.target.closest('[data-ar-delete]');
        if (delBtn) {
          try {
            const res = await callTool('app_orch_mutate_task', {
              workspaceRoot: ctx.getWorkspaceRoot(),
              action: 'delete',
              taskId: delBtn.dataset.arDelete
            });
            productState = null;
            if (res.board) ctx.applyBoardPayload(res.board);
            renderArchiveDrawer();
            showToast('已彻底删除任务', 'ok');
          } catch (err) {
            showToast(`删除失败: ${err.message}`, 'error');
          }
        }
      });
      archDlg.addEventListener('input', (e) => {
        if (e.target.id === 'orch-ar-search') {
          archiveSearch = e.target.value || '';
          renderArchiveListOnly();
        }
      });
    }

    // Create Task Modal
    if (createDlg) {
      $('orch-cr-close')?.addEventListener('click', () => closeTopLayerDialog(createDlg));
      $('orch-cr-cancel')?.addEventListener('click', () => closeTopLayerDialog(createDlg));
      $('orch-create-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const submitBtn = $('orch-cr-submit');
        await withButtonLoading(submitBtn, '创建中...', async () => {
          try {
            const res = await callTool('app_orch_mutate_task', {
              workspaceRoot: ctx.getWorkspaceRoot(),
              action: 'create',
              title: $('orch-cr-title-input').value.trim(),
              taskType: $('orch-cr-type').value,
              priority: $('orch-cr-prio').value,
              size: $('orch-cr-size').value,
              parentId: $('orch-cr-parent').value,
              dependsOn: $('orch-cr-deps').value.split(',').map(s => s.trim()).filter(Boolean),
              scope: $('orch-cr-scope').value.split(',').map(s => s.trim()).filter(Boolean),
              modelHint: $('orch-cr-model').value.trim(),
              verificationCmd: $('orch-cr-ver').value.trim(),
              description: $('orch-cr-desc').value.trim(),
              planMd: $('orch-cr-desc').value.trim()
            });
            if (res.board) ctx.applyBoardPayload(res.board);
            e.target.reset();
            closeTopLayerDialog(createDlg);
            showToast(`已创建任务 ${res.task?.id || ''}`, 'ok');
          } catch (err) {
            showToast(`创建失败: ${err.message}`, 'error');
          }
        });
      });
    }

    // Reject Task Reason Modal
    if (rejectDlg) {
      $('orch-rj-close')?.addEventListener('click', () => closeTopLayerDialog(rejectDlg));
      $('orch-rj-cancel')?.addEventListener('click', () => closeTopLayerDialog(rejectDlg));
      $('orch-reject-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = pendingRejectTaskId;
        if (!id) return;
        const reason = String($('orch-rj-reason')?.value || '').trim();
        const submitBtn = $('orch-rj-submit');
        await withButtonLoading(submitBtn, '退回中...', async () => {
          try {
            const res = await callTool('app_orch_mutate_task', {
              workspaceRoot: ctx.getWorkspaceRoot(),
              action: 'reject',
              taskId: id,
              reason
            });
            if (res.board) ctx.applyBoardPayload(res.board);
            closeTopLayerDialog(rejectDlg);
            if ($('orch-task-drawer')?.open && ctx.getLastDetailTask()?.id === id) {
              openTaskDrawer(id, { keepOpen: true });
            }
            showToast(`已退回 ${id} 至待执行`, 'info');
          } catch (err) {
            showToast(`退回失败: ${err.message}`, 'error');
          }
        });
      });
    }
  }

  async function saveCurrentProductTree() {
    try {
      const res = await callTool('app_orch_product_tree', {
        workspaceRoot: ctx.getWorkspaceRoot(),
        action: 'save',
        tree: productState.tree
      });
      productState = res;
      renderProductDrawer();
      showToast('已同步到 product.yaml', 'ok');
    } catch (err) {
      showToast(`保存失败: ${err.message}`, 'error');
    }
  }

  function buildTaskDrawerTabBody(merged) {
    if (activeDrawerTab === 'plan') {
      return isEditingPlan
        ? `
          <form id="orch-dr-edit-form" class="stack gap-3">
            <div class="stack gap-1">
              <label class="field-label" for="orch-ed-title">标题</label>
              <input id="orch-ed-title" name="title" class="input" value="${esc(merged.title)}" required />
            </div>
            <div class="orch-form-grid-3">
              <div class="stack gap-1">
                <label class="field-label" for="orch-ed-prio">优先级</label>
                <select id="orch-ed-prio" name="priority" class="orch-select">
                  ${['P0', 'P1', 'P2', 'P3'].map(p => `<option value="${p}"${merged.priority === p ? ' selected' : ''}>${p}</option>`).join('')}
                </select>
              </div>
              <div class="stack gap-1">
                <label class="field-label" for="orch-ed-size">规模</label>
                <select id="orch-ed-size" name="size" class="orch-select">
                  ${['small', 'medium', 'large'].map(s => `<option value="${s}"${merged.size === s ? ' selected' : ''}>${s}</option>`).join('')}
                </select>
              </div>
              <div class="stack gap-1">
                <label class="field-label" for="orch-ed-model">推荐模型</label>
                <input id="orch-ed-model" name="modelHint" class="input mono" value="${esc(merged.modelHint || '')}" />
              </div>
            </div>
            <div class="orch-form-grid-2">
              <div class="stack gap-1">
                <label class="field-label" for="orch-ed-deps">前置依赖 ID</label>
                <input id="orch-ed-deps" name="dependsOn" class="input mono" value="${esc((merged.dependsOn || []).join(', '))}" />
              </div>
              <div class="stack gap-1">
                <label class="field-label" for="orch-ed-scope">Scope 路径前缀</label>
                <input id="orch-ed-scope" name="scope" class="input mono" value="${esc((merged.scope || []).join(', '))}" />
              </div>
            </div>
            <div class="stack gap-1">
              <label class="field-label" for="orch-ed-ver">验证命令 (verification_cmd)</label>
              <input id="orch-ed-ver" name="verificationCmd" class="input mono" value="${esc(merged.verificationCmd || '')}" />
            </div>
            <div class="stack gap-1">
              <label class="field-label" for="orch-ed-ac">验收标准</label>
              <input id="orch-ed-ac" name="acceptanceCriteria" class="input" value="${esc(merged.acceptanceCriteria || '')}" />
            </div>
            <div class="stack gap-1">
              <label class="field-label" for="orch-ed-plan">实施计划 (Markdown)</label>
              <textarea id="orch-ed-plan" name="planMd" class="orch-textarea mono" rows="7">${esc(merged.planMd || merged.description || '')}</textarea>
            </div>
            <div class="row gap-2 justify-end">
              <button type="button" class="btn btn-outline btn-sm" data-slot="button" data-variant="outline" data-size="sm" data-dr-edit-plan="1">取消</button>
              <button type="submit" class="btn btn-primary btn-sm" data-slot="button" data-variant="default" data-size="sm">保存变更</button>
            </div>
          </form>
        `
        : `
          <div class="stack gap-3">
            <div class="row-between">
              <span class="text-xs font-semibold text-muted">计划与验证规格</span>
              <button type="button" class="btn btn-outline btn-xs" data-dr-edit-plan="1">编辑任务</button>
            </div>
            <div class="card-subtle stack gap-2 text-xs">
              <div><span class="text-muted">验证命令：</span><code class="mono">${esc(merged.verificationCmd || '未设置')}</code></div>
              <div><span class="text-muted">验收标准：</span><span>${esc(merged.acceptanceCriteria || '未设置')}</span></div>
              <div><span class="text-muted">Scope：</span><span class="mono">${esc((merged.scope || []).join(', ') || '未限定')}</span></div>
              <div><span class="text-muted">隔离模式：</span><span class="mono">${esc(merged.worktreeBranch || 'branch')}</span></div>
            </div>
            <div class="orch-md-panel">${renderMarkdownSafe(merged.planMd || merged.description)}</div>
          </div>
        `;
    }
    if (activeDrawerTab === 'walkthrough') {
      const followups = Array.isArray(merged.followups) ? merged.followups.slice(0, 3) : [];
      return `
        <div class="stack gap-3">
          <div class="orch-md-panel">${renderMarkdownSafe(merged.walkthroughMd || '')}</div>
          ${followups.length > 0 ? `
            <div class="stack gap-2">
              <div class="text-xs font-semibold text-muted">后续建议 · 一键建卡</div>
              <div class="orch-followup-list">
                ${followups.map((f, i) => `
                  <button type="button" class="orch-followup-btn" data-dr-followup-idx="${i}">
                    <span class="row-between gap-2">
                      <span class="row gap-1 min-w-0">
                        <svg class="icon icon-xs shrink-0 text-muted" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
                        <span class="font-medium text-xs truncate">${esc(f.title || `后续建议 ${i + 1}`)}</span>
                      </span>
                      <span class="badge badge-secondary shrink-0" data-slot="badge">${esc(f.priority || 'P2')}</span>
                    </span>
                    ${f.description ? `<span class="text-2xs text-muted truncate">${esc(f.description)}</span>` : ''}
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}
        </div>
      `;
    }
    const comments = merged.comments || [];
    return `
      <div class="stack gap-3">
        <div class="orch-comments-list">
          ${comments.length > 0 ? comments.map(c => `
            <div class="orch-comment-item">
              <div class="row-between gap-2 text-2xs">
                <div class="row gap-2">
                  <span class="badge badge-secondary">${esc(COMMENT_KIND_LABELS[c.kind] || c.kind)}</span>
                  <span class="font-semibold">${esc(c.author)}</span>
                </div>
                <span class="mono text-muted">${esc(fmtRelative(c.createdAt))}</span>
              </div>
              <div class="orch-comment-body">${renderMarkdownSafe(c.body)}</div>
            </div>
          `).join('') : renderEmptyState('暂无协作评论', '', '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', { compact: true })}
        </div>

        <form id="orch-dr-comment-form" class="stack gap-2">
          <div class="row gap-2">
            <select name="kind" class="orch-select orch-select-sm orch-comment-kind" aria-label="评论类型">
              <option value="note">Note</option>
              <option value="question">Question</option>
              <option value="permission">Permission</option>
              <option value="plan">Plan</option>
            </select>
          </div>
          <textarea name="body" class="orch-textarea" rows="3" placeholder="输入评审意见、提问或授权说明..."></textarea>
          <div class="row justify-end gap-2">
            <button type="submit" class="btn btn-primary btn-xs">发送评论</button>
          </div>
        </form>
      </div>
    `;
  }

  function updateTaskDrawerTabPanel(task) {
    const panel = $('orch-dr-tab-panel');
    if (panel && task) {
      panel.innerHTML = buildTaskDrawerTabBody(task);
    }
  }

  function renderTaskDrawer(task) {
    if (!task) return;
    const boardTask = (ctx.getBoard()?.tasks || []).find(t => t.id === task.id);
    const merged = boardTask ? { ...task, telemetry: boardTask.telemetry, zombieAlert: boardTask.zombieAlert, zombieReason: boardTask.zombieReason, depStatus: boardTask.depStatus } : task;
    ctx.setLastDetailTask(merged);

    const sheet = $('orch-dr-sheet');
    if (!sheet) return;
    const tel = merged.telemetry;
    const mode = ctx.getBoard()?.mode || 'supervised';

    const zombieBanner = merged.zombieAlert
      ? `
        <div class="alert alert-warn">
          <div class="alert-body">
            <svg class="icon alert-icon" viewBox="0 0 24 24"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>
            <div class="min-w-0">
              <div class="alert-title">会话已中断</div>
              <div class="alert-desc">${esc(merged.zombieReason)}</div>
            </div>
          </div>
          <div class="alert-actions">
            ${merged.subagentId ? `<button type="button" class="btn btn-outline btn-xs" data-jump-conv="${esc(merged.subagentId)}" data-jump-title="${esc(merged.title)}">跳转会话</button>` : ''}
            <button type="button" class="btn btn-primary btn-xs" data-orch-requeue="${esc(merged.id)}">重新派发</button>
          </div>
        </div>
      `
      : '';

    const reviewBanner = merged.status === 'review'
      ? `
        <div class="alert orch-alert-review">
          <div class="alert-body">
            <svg class="icon alert-icon" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/></svg>
            <div class="min-w-0">
              <div class="alert-title">${mode === 'supervised' ? '监督模式 · 等待人工批准' : '待查收'}</div>
              ${merged.lockedScope ? `<div class="alert-desc">已锁定文件作用域：${esc((merged.scope || []).join(', ') || '全局')}</div>` : ''}
            </div>
          </div>
          <div class="alert-actions">
            <button type="button" class="btn btn-outline btn-xs" data-orch-reject="${esc(merged.id)}">退回重做</button>
            <button type="button" class="btn btn-primary btn-xs" data-orch-approve="${esc(merged.id)}">批准通过</button>
          </div>
        </div>
      `
      : '';

    const telDotCls = tel?.isRunning || merged.status === 'in_progress'
      ? 'orch-dot-running pulse'
      : (merged.zombieAlert || merged.status === 'review' ? 'orch-dot-review' : (merged.status === 'done' ? 'orch-dot-done' : 'orch-dot-todo'));

    const telCard = tel && merged.subagentId
      ? `
        <div class="card-subtle stack gap-2">
          <div class="row-between gap-2">
            <div class="row gap-2 min-w-0">
              <span class="dot ${telDotCls}"></span>
              <span class="text-xs font-semibold truncate">${esc(merged.subagentRole || 'Subagent')} · ${esc(merged.subagentId.slice(0, 8))}</span>
              ${tel.estimatedCostFormatted ? `<span class="badge badge-secondary mono shrink-0">${esc(tel.estimatedCostFormatted)}</span>` : ''}
            </div>
            <div class="row gap-1 shrink-0">
              <button type="button" class="btn btn-outline btn-xs" data-jump-conv="${esc(merged.subagentId)}" data-jump-title="${esc(merged.title)}">跳转会话</button>
              <button type="button" class="btn btn-ghost btn-xs" data-open-session="${esc(merged.subagentId)}">上下文诊断</button>
            </div>
          </div>
          ${tel.focus ? `<div class="text-xs text-muted">${esc(tel.focus)}</div>` : ''}
          <div class="row-wrap gap-3 mono text-2xs text-muted">
            ${tel.currentModel ? `<span>模型 ${esc(tel.currentModel)}</span>` : ''}
            ${tel.latestContextTokens > 0 ? `<span>上下文 ${fmtCompact(tel.latestContextTokens)}</span>` : ''}
            <span>${tel.stepCount || 0} steps</span>
            ${tel.stepsTotal > 0 ? `<span>步骤 ${tel.stepsDone}/${tel.stepsTotal}</span>` : ''}
          </div>
        </div>
      `
      : '';

    const depsHtml = (merged.dependencies || []).map(d =>
      `<button type="button" class="orch-dep-chip mono" data-dr-jump-task="${esc(d.id)}" data-tip="${esc(`${d.id} (${d.status})`)}"><svg class="icon icon-xs" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 7-7 7 7"/><path d="M12 19V5"/></svg><span>${esc(d.id)} (${esc(d.status)})</span></button>`
    ).join('');
    const childrenHtml = (merged.children || []).map(c =>
      `<button type="button" class="orch-dep-chip mono" data-dr-jump-task="${esc(c.id)}" data-tip="${esc(`${c.id} · ${c.title} (${c.status})`)}"><svg class="icon icon-xs" viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 10 20 15 15 20"/><path d="M4 4v7a4 4 0 0 0 4 4h12"/></svg><span>${esc(c.id)} · ${esc(c.title)} (${esc(c.status)})</span></button>`
    ).join('');

    const statusDotMap = {
      todo: 'orch-dot-todo',
      in_progress: 'orch-dot-running pulse',
      review: 'orch-dot-review',
      done: 'orch-dot-done',
      archived: 'orch-dot-todo'
    };
    const statusDotCls = statusDotMap[merged.status] || 'orch-dot-todo';

    sheet.innerHTML = `
      <div class="orch-drawer-head">
        <div class="row-between gap-2">
          <div class="row-wrap gap-2 min-w-0">
            <span class="orch-id-chip mono">${esc(merged.id)}</span>
            <span class="badge badge-secondary">${esc(merged.taskType)}</span>
            <span class="orch-prio-pill prio-${esc(merged.priority)} mono">${esc(merged.priority)}</span>
            <span class="row gap-1 shrink-0">
              <span class="dot ${statusDotCls}" aria-hidden="true"></span>
              <select id="orch-dr-status-sel" class="orch-select orch-select-sm" aria-label="切换任务状态">
                <option value="todo"${merged.status === 'todo' ? ' selected' : ''}>待执行 (To Do)</option>
                <option value="in_progress"${merged.status === 'in_progress' ? ' selected' : ''}>执行中 (Running)</option>
                <option value="review"${merged.status === 'review' ? ' selected' : ''}>待查收 (Review)</option>
                <option value="done"${merged.status === 'done' ? ' selected' : ''}>已完成 (Done)</option>
                <option value="archived"${merged.status === 'archived' ? ' selected' : ''}>已归档 (Archived)</option>
              </select>
            </span>
          </div>
          <div class="row gap-1 shrink-0">
            <button type="button" class="btn btn-xs ${confirmDeleteTaskId === merged.id ? 'btn-destructive-solid' : 'btn-destructive'}" data-dr-delete="1">${confirmDeleteTaskId === merged.id ? '确认删除' : '删除'}</button>
            <button type="button" class="btn btn-ghost btn-icon-sm" data-dr-close="1" autofocus aria-label="关闭抽屉">
              <svg class="icon" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
            </button>
          </div>
        </div>
        <h2 id="orch-dr-title" class="orch-drawer-title">${esc(merged.title)}</h2>
        ${depsHtml || childrenHtml ? `<div class="row-wrap gap-1 min-w-0">${depsHtml}${childrenHtml}</div>` : ''}
      </div>

      <div class="orch-drawer-body">
        ${zombieBanner}
        ${reviewBanner}
        ${telCard}
        <div class="tabs-list" role="tablist">
          <button type="button" role="tab" class="tabs-trigger" data-dr-tab="plan" aria-selected="${activeDrawerTab === 'plan'}">计划与验收</button>
          <button type="button" role="tab" class="tabs-trigger" data-dr-tab="walkthrough" aria-selected="${activeDrawerTab === 'walkthrough'}">Walkthrough</button>
          <button type="button" role="tab" class="tabs-trigger" data-dr-tab="comments" aria-selected="${activeDrawerTab === 'comments'}">评论 (${(merged.comments || []).length})</button>
        </div>
        <div id="orch-dr-tab-panel">${buildTaskDrawerTabBody(merged)}</div>
      </div>
    `;
  }

  async function openTaskDrawer(taskId, { keepOpen = false } = {}) {
    wireEventsOnce();
    if (!taskId) return;
    activeTaskId = taskId;
    isEditingPlan = false;
    confirmDeleteTaskId = '';
    const dlg = $('orch-task-drawer');
    if (!keepOpen && dlg && !dlg.open) dlg.showModal();
    const sheet = $('orch-dr-sheet');
    if (sheet && !keepOpen) {
      sheet.innerHTML = '<div class="orch-drawer-head"><h2 id="orch-dr-title" class="orch-drawer-title">加载任务详情...</h2></div>';
    }
    try {
      const res = await callTool('app_orch_mutate_task', {
        workspaceRoot: ctx.getWorkspaceRoot(),
        action: 'get_detail',
        taskId
      });
      renderTaskDrawer(res.task);
    } catch (err) {
      showToast(`读取任务详情失败: ${err.message}`, 'error');
    }
  }

  const PRODUCT_STATUS_LABELS = {
    done: '已上线',
    in_progress: '进行中',
    planned: '规划中'
  };

  function collectExpandableIds(nodes, out = []) {
    for (const n of (nodes || [])) {
      if (Array.isArray(n.children) && n.children.length > 0) {
        out.push(n.id);
        collectExpandableIds(n.children, out);
      }
    }
    return out;
  }

  function initDefaultProductCollapse(nodes, wsKey) {
    if (productTreeInitWs === wsKey) return;
    productTreeInitWs = wsKey;
    collapsedProductNodes = new Set();
    const walk = (list, depth) => {
      for (const n of (list || [])) {
        if (Array.isArray(n.children) && n.children.length > 0) {
          // Keep top-level roots (depth 0) expanded and collapse nested sub-modules (depth >= 1) by default
          if (depth >= 1) collapsedProductNodes.add(n.id);
          walk(n.children, depth + 1);
        }
      }
    };
    walk(nodes, 0);
  }

  function buildProductParentOptions(nodes, depth = 0, out = []) {
    const indent = '\u00A0\u00A0'.repeat(depth);
    for (const n of (nodes || [])) {
      out.push(`<option value="${esc(n.id)}">${indent}${depth > 0 ? '└ ' : ''}${esc(n.name)}</option>`);
      if (Array.isArray(n.children) && n.children.length > 0) {
        buildProductParentOptions(n.children, depth + 1, out);
      }
    }
    return out;
  }

  function renderProductNodes(nodes, depth = 0) {
    if (!nodes || nodes.length === 0) return '';
    const listClass = depth === 0 ? 'orch-tree-list orch-tree-root' : 'orch-tree-list orch-tree-branch';
    const roleAttr = depth === 0 ? 'role="tree" aria-label="产品功能树"' : 'role="group"';
    const items = nodes.map(n => {
      const hasChildren = Array.isArray(n.children) && n.children.length > 0;
      const isCollapsed = hasChildren && collapsedProductNodes.has(n.id);
      const statusText = PRODUCT_STATUS_LABELS[n.status] || n.status;
      const badgeCls = n.status === 'done' ? 'orch-badge-done' : (n.status === 'in_progress' ? 'orch-badge-running' : 'badge-secondary');
      return `
        <li class="orch-tree-item depth-${Math.min(depth, 3)}${hasChildren ? ' has-children' : ' is-leaf'}${isCollapsed ? ' is-collapsed' : ''}" role="treeitem" ${hasChildren ? `aria-expanded="${!isCollapsed}"` : ''}>
          <div class="orch-tree-row">
            <div class="orch-tree-main min-w-0">
              ${hasChildren
                ? `<button type="button" class="orch-tree-toggle" data-pd-toggle="${esc(n.id)}" aria-expanded="${!isCollapsed}" aria-label="${isCollapsed ? '展开' : '收起'} ${esc(n.name)}" data-tip="${isCollapsed ? '展开子节点' : '收起子节点'}">
                     <svg class="icon orch-tree-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
                   </button>`
                : `<span class="orch-tree-leaf-dot" aria-hidden="true"></span>`
              }
              <button type="button" class="badge ${badgeCls} shrink-0" data-pd-cycle-status="${esc(n.id)}" aria-label="切换 ${esc(n.name)} 状态（当前 ${esc(statusText)}）" data-tip="点击切换状态">${esc(statusText)}</button>
              ${hasChildren
                ? `<button type="button" class="orch-tree-label-btn truncate" data-pd-toggle="${esc(n.id)}" data-tip="${isCollapsed ? '点击展开子节点' : '点击收起子节点'}">${esc(n.name)}</button>`
                : `<span class="orch-tree-label truncate"${String(n.name || '').length > 24 ? ` data-tip="${esc(n.name)}"` : ''}>${esc(n.name)}</span>`
              }
              ${hasChildren ? `<span class="orch-tree-count mono shrink-0" data-tip="包含 ${n.children.length} 个子特性">${n.children.length}</span>` : ''}
              ${n.epic_id ? `<span class="orch-id-chip mono shrink-0">${esc(n.epic_id)}</span>` : ''}
              ${n.linkedProgress ? `<span class="mono text-2xs text-muted shrink-0">${n.linkedProgress.done}/${n.linkedProgress.total}</span>` : ''}
            </div>
            <div class="orch-tree-actions shrink-0">
              <button type="button" class="btn btn-ghost btn-xs orch-tree-act-subtle" data-slot="button" data-variant="ghost" data-size="xs" data-pd-add-child="${esc(n.id)}" aria-label="在 ${esc(n.name)} 下添加子特性" data-tip="在此节点下添加子特性">
                <svg class="icon" data-icon="inline-start" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
                <span>子项</span>
              </button>
              ${!n.epic_id ? `<button type="button" class="btn btn-outline btn-xs" data-pd-spawn="${esc(n.id)}" aria-label="为 ${esc(n.name)} 拆建 Epic" data-tip="生成看板 Epic 任务">拆建 Epic</button>` : ''}
              <button type="button" class="btn btn-ghost btn-xs orch-tree-act-subtle" data-pd-del="${esc(n.id)}" aria-label="移除 ${esc(n.name)}">移除</button>
            </div>
          </div>
          ${n.description ? `<div class="orch-tree-desc">${esc(n.description)}</div>` : ''}
          ${hasChildren ? `<div class="orch-tree-subtree"${isCollapsed ? ' hidden' : ''}>${renderProductNodes(n.children, depth + 1)}</div>` : ''}
        </li>
      `;
    }).join('');
    return `<ul class="${listClass}" ${roleAttr}>${items}</ul>`;
  }

  function renderProductDrawer() {
    const sheet = $('orch-pd-sheet');
    if (!sheet || !productState) return;
    const tree = productState.tree || { product: '', vision: '', features: [] };
    initDefaultProductCollapse(tree.features, normWs(productState.workspaceRoot));
    const expandableIds = collectExpandableIds(tree.features);
    const allExpanded = expandableIds.length > 0 && expandableIds.every(id => !collapsedProductNodes.has(id));
    const stats = productState.stats || { total: 0, planned: 0, in_progress: 0, done: 0 };
    const parentOpts = buildProductParentOptions(tree.features).join('');

    sheet.innerHTML = `
      <div class="orch-drawer-head">
        <div class="row-between gap-2">
          <div class="row gap-2">
            <h2 id="orch-pd-title" class="orch-drawer-title">产品树 · product.yaml</h2>
            <span class="badge badge-secondary">${stats.total || 0} 特性</span>
          </div>
          <div class="row gap-2">
            <div class="tabs-list" role="tablist">
              <button type="button" class="tabs-trigger" data-pd-mode="tree" aria-selected="${productMode === 'tree'}">树形视图</button>
              <button type="button" class="tabs-trigger" data-pd-mode="yaml" aria-selected="${productMode === 'yaml'}">YAML 源码</button>
            </div>
            <button type="button" class="btn btn-ghost btn-icon-sm" data-pd-close="1" autofocus aria-label="关闭">
              <svg class="icon" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
            </button>
          </div>
        </div>
        <div class="mono text-2xs text-muted truncate">${esc(productState.yamlPath || '')}</div>
      </div>

      <div class="orch-drawer-body">
        ${productMode === 'tree'
          ? `
            <div class="stack gap-3">
              <div class="card-subtle stack gap-1">
                <div class="font-semibold text-sm">${esc(tree.product || '当前项目')}</div>
                ${tree.vision ? `<div class="text-xs text-muted">${esc(tree.vision)}</div>` : ''}
              </div>
              <form id="orch-pd-add-form" class="stack gap-2">
                <div class="orch-pd-add-row">
                  <select id="orch-pd-parent-select" name="parentId" class="orch-select" aria-label="所属父节点">
                    <option value="">作为一级主节点</option>
                    ${parentOpts}
                  </select>
                  <input id="orch-pd-add-name" name="name" class="input" placeholder="新增特性名称..." required />
                </div>
                <div class="orch-pd-add-row-submit">
                  <input name="description" class="input" placeholder="简要说明 (可选)" />
                  <button type="submit" class="btn btn-primary shrink-0" data-slot="button" data-variant="default">添加特性</button>
                </div>
              </form>
              ${(tree.features || []).length > 0 ? `
                <div class="row-between gap-2 orch-tree-toolbar">
                  <div class="row gap-2 text-2xs text-muted mono">
                    <span>已上线 ${stats.done || 0}</span>
                    <span>·</span>
                    <span>进行中 ${stats.in_progress || 0}</span>
                    <span>·</span>
                    <span>规划中 ${stats.planned || 0}</span>
                  </div>
                  ${expandableIds.length > 0 ? `
                    <button type="button" class="btn btn-outline btn-xs" data-pd-toggle-all="1" aria-expanded="${allExpanded}">
                      ${allExpanded ? '全部收起' : '全部展开'}
                    </button>
                  ` : ''}
                </div>
              ` : ''}
              <div class="orch-tree-wrap">
                ${(tree.features || []).length > 0
                  ? renderProductNodes(tree.features)
                  : renderEmptyState('暂无特性节点', '', '<path d="M3 3h6v6H3z"/><path d="M15 3h6v6h-6z"/><path d="M15 15h6v6h-6z"/><path d="M6 9v9h9"/><path d="M9 6h6"/>', { compact: true })}
              </div>
            </div>
          `
          : `
            <form id="orch-pd-yaml-form" class="stack gap-3">
              <textarea name="rawYaml" class="orch-textarea mono" rows="18">${esc(productState.rawYaml || '')}</textarea>
              <div class="row justify-end">
                <button type="submit" class="btn btn-primary btn-sm">保存 YAML</button>
              </div>
            </form>
          `}
      </div>
    `;
    const parentSel = $('orch-pd-parent-select');
    if (parentSel && productParentTarget) parentSel.value = productParentTarget;
  }

  async function openProductDrawer() {
    wireEventsOnce();
    const dlg = $('orch-product-drawer');
    const sheet = $('orch-pd-sheet');
    const curWs = ctx.getWorkspaceRoot();
    if (productState && normWs(productState.workspaceRoot) !== normWs(curWs)) {
      productState = null;
    }
    productLoading = true;
    if (sheet && !productState) {
      sheet.innerHTML = '<div class="orch-drawer-head"><div class="row-between"><h2 id="orch-pd-title" class="orch-drawer-title">加载产品树...</h2><button type="button" class="btn btn-ghost btn-icon-sm" data-pd-close="1" autofocus aria-label="关闭"><svg class="icon" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></div></div><div class="orch-drawer-body"><span data-slot="skeleton" class="skeleton skel-line"></span><span data-slot="skeleton" class="skeleton skel-line skel-line-md"></span></div>';
    }
    if (dlg && !dlg.open) dlg.showModal();
    try {
      productState = await callTool('app_orch_product_tree', {
        workspaceRoot: curWs,
        action: 'get'
      });
      renderProductDrawer();
    } catch (err) {
      productState = null;
      if (sheet) {
        sheet.innerHTML = `<div class="orch-drawer-head"><div class="row-between"><h2 id="orch-pd-title" class="orch-drawer-title">产品树加载失败</h2><button type="button" class="btn btn-ghost btn-icon-sm" data-pd-close="1" autofocus aria-label="关闭"><svg class="icon" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button></div></div><div class="orch-drawer-body"><div class="alert alert-crit"><div class="alert-body"><div class="alert-title">无法读取 .agents/product.yaml</div><div class="alert-desc">${esc(err.message)}</div></div></div></div>`;
      }
      showToast(`读取产品树失败: ${err.message}`, 'error');
    } finally {
      productLoading = false;
    }
  }

  function renderArchiveListOnly() {
    const listEl = $('orch-ar-list');
    const titleEl = $('orch-ar-title');
    const archived = ctx.getBoard()?.archivedTasks || [];
    if (titleEl) titleEl.textContent = `归档抽屉 (${archived.length})`;
    if (!listEl) return;
    const q = archiveSearch.trim().toLowerCase();
    const list = q
      ? archived.filter(t => `${t.id} ${t.title} ${t.parentId}`.toLowerCase().includes(q))
      : archived;
    listEl.innerHTML = list.length > 0 ? list.map(t => `
      <div class="card-subtle row-between gap-2">
        <div class="min-w-0">
          <div class="row gap-2">
            <span class="orch-id-chip mono">${esc(t.id)}</span>
            <span class="font-medium text-sm truncate">${esc(t.title)}</span>
            ${t.autoArchivedByAge ? '<span class="badge badge-secondary">完成 >5d</span>' : ''}
          </div>
          <div class="mono text-2xs text-muted">${esc(fmtRelative(t.completedAt || t.updatedAt))}</div>
        </div>
        <div class="row gap-1 shrink-0">
          <button type="button" class="btn btn-outline btn-xs" data-ar-restore="${esc(t.id)}">恢复</button>
          <button type="button" class="btn btn-destructive btn-xs" data-ar-delete="${esc(t.id)}">删除</button>
        </div>
      </div>
    `).join('') : renderEmptyState('暂无归档任务', '', '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>', { compact: true });
  }

  function renderArchiveDrawer() {
    const sheet = $('orch-ar-sheet');
    if (!sheet) return;
    const archived = ctx.getBoard()?.archivedTasks || [];
    sheet.innerHTML = `
      <div class="orch-drawer-head">
        <div class="row-between gap-2">
          <h2 id="orch-ar-title" class="orch-drawer-title">归档抽屉 (${archived.length})</h2>
          <button type="button" class="btn btn-ghost btn-icon-sm" data-ar-close="1" autofocus aria-label="关闭">
            <svg class="icon" viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
        <div class="input-group" data-slot="input-group">
          <span class="input-group-addon" data-slot="input-group-addon" aria-hidden="true">
            <svg class="icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </span>
          <input id="orch-ar-search" type="search" class="input-group-input" data-slot="input-group-control" placeholder="搜索已归档或完成超过 5 天的任务..." aria-label="搜索归档任务" value="${esc(archiveSearch)}" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="search" />
          <button type="button" class="input-group-clear" data-input-clear="orch-ar-search" aria-label="清除搜索内容">
            <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
      </div>
      <div class="orch-drawer-body">
        <div id="orch-ar-list" class="stack gap-2"></div>
      </div>
    `;
    renderArchiveListOnly();
  }

  async function openArchiveDrawer() {
    wireEventsOnce();
    const dlg = $('orch-archive-drawer');
    renderArchiveDrawer();
    if (dlg && !dlg.open) dlg.showModal();
    await ctx.refreshBoard(true, { includeArchived: true });
    renderArchiveListOnly();
  }

  function openCreateDialog() {
    wireEventsOnce();
    const form = $('orch-create-form');
    if (form) form.reset();
    const epics = (ctx.getBoard()?.tasks || []).filter(t => t.taskType === 'epic');
    const parentSel = $('orch-cr-parent');
    if (parentSel) {
      parentSel.innerHTML = '<option value="">无父任务 (独立/Epic)</option>' +
        epics.map(e => `<option value="${esc(e.id)}">${esc(e.id)} · ${esc(e.title)}</option>`).join('');
    }
    $('orch-create-dialog')?.showModal();
    requestAnimationFrame(() => $('orch-cr-title-input')?.focus());
  }

  function openRejectDialog(taskId, taskTitle = '') {
    wireEventsOnce();
    if (!taskId) return;
    pendingRejectTaskId = taskId;
    const form = $('orch-reject-form');
    if (form) form.reset();
    const titleEl = $('orch-rj-title');
    if (titleEl) titleEl.textContent = `退回任务 ${taskId}`;
    const metaEl = $('orch-rj-task-meta');
    if (metaEl) {
      metaEl.textContent = taskTitle || '';
      metaEl.hidden = !taskTitle;
    }
    const dlg = $('orch-reject-dialog');
    if (dlg && !dlg.open) dlg.showModal();
    requestAnimationFrame(() => $('orch-rj-reason')?.focus());
  }

  function resetWorkspaceState() {
    productState = null;
    productLoading = false;
  }

  return {
    openTaskDrawer,
    openProductDrawer,
    openArchiveDrawer,
    openCreateDialog,
    openRejectDialog,
    resetWorkspaceState
  };
}
