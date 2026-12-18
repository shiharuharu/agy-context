/**
 * @fileoverview Pure SVG Directed Acyclic Graph (DAG) dependency visualizer.
 * Renders tasks in topological layers with cubic Bezier dependency edges,
 * critical path highlighting, upstream/downstream focus on click, and pan/zoom.
 */

export function createOrchDag(ctx) {
  const { $, esc, renderEmptyState } = ctx;
  let focusedNodeId = '';
  let selectedEpicId = '';
  let panZoom = { scale: 1, tx: 0, ty: 0 };
  let lastRenderSig = '';
  let wired = false;
  let lastTasks = [];

  const STATUS_COLOR = {
    todo: 'var(--orch-status-todo)',
    in_progress: 'var(--orch-status-running)',
    review: 'var(--orch-status-review)',
    done: 'var(--orch-status-done)'
  };
  const STATUS_LABEL = {
    todo: 'To Do',
    in_progress: 'Running',
    review: 'Review',
    done: 'Done'
  };

  function collectChain(tasks, focusId) {
    if (!focusId) return null;
    const byId = new Map(tasks.map(t => [t.id, t]));
    if (!byId.has(focusId)) return null;

    const ancestors = new Set();
    const descendants = new Set();
    const childrenMap = new Map(tasks.map(t => [t.id, []]));
    for (const t of tasks) {
      for (const d of (t.dependsOn || [])) {
        if (childrenMap.has(d)) childrenMap.get(d).push(t.id);
      }
    }

    const qUp = [focusId];
    while (qUp.length > 0) {
      const cur = qUp.shift();
      for (const dep of (byId.get(cur)?.dependsOn || [])) {
        if (byId.has(dep) && !ancestors.has(dep)) {
          ancestors.add(dep);
          qUp.push(dep);
        }
      }
    }

    const qDown = [focusId];
    while (qDown.length > 0) {
      const cur = qDown.shift();
      for (const ch of (childrenMap.get(cur) || [])) {
        if (!descendants.has(ch)) {
          descendants.add(ch);
          qDown.push(ch);
        }
      }
    }

    const highlighted = new Set([focusId, ...ancestors, ...descendants]);
    return { focusId, ancestors, descendants, highlighted };
  }

  function getFilteredTasks(allTasks) {
    return selectedEpicId
      ? allTasks.filter(t => t.parentId === selectedEpicId || (t.id === selectedEpicId && t.taskType !== 'epic'))
      : allTasks.filter(t => t.taskType !== 'epic');
  }

  function buildRenderSig(allTasks, filtered) {
    return `${selectedEpicId}|${focusedNodeId}|${allTasks.length > 0 ? 1 : 0}|${filtered.map(t => `${t.id}:${t.title}:${t.status}:${t.dagLayer}:${t.isCriticalPath ? 1 : 0}:${(t.dependsOn || []).join(',')}`).join(';')}`;
  }

  function updateFocusClasses(tasks) {
    const svg = $('orch-dag-svg');
    const clearBtn = $('dag-clear-focus');
    if (clearBtn) clearBtn.hidden = !focusedNodeId;
    if (!svg || svg.hidden || !svg.querySelector('#dag-viewport')) {
      return false;
    }

    const allTasks = tasks || lastTasks || [];
    const filtered = getFilteredTasks(allTasks);
    const chain = collectChain(filtered, focusedNodeId);

    for (const nodeEl of svg.querySelectorAll('.dag-node[data-node-id]')) {
      const id = nodeEl.dataset.nodeId;
      const isLit = chain ? chain.highlighted.has(id) : false;
      const isFocus = chain ? chain.focusId === id : false;
      const isDim = chain ? !isLit : false;
      nodeEl.classList.toggle('is-focused', isFocus);
      nodeEl.classList.toggle('is-highlighted', isLit);
      nodeEl.classList.toggle('is-dimmed', isDim);
    }

    for (const edgeEl of svg.querySelectorAll('.dag-edge[data-from][data-to]')) {
      const from = edgeEl.dataset.from;
      const to = edgeEl.dataset.to;
      const isCrit = edgeEl.dataset.crit === '1';
      const isLit = chain ? (chain.highlighted.has(from) && chain.highlighted.has(to)) : false;
      const isDim = chain ? !isLit : false;
      edgeEl.classList.toggle('is-highlighted', isLit);
      edgeEl.classList.toggle('is-dimmed', isDim);
      edgeEl.setAttribute('marker-end', `url(#${isLit || isCrit ? 'dag-arrow-lit' : 'dag-arrow'})`);
    }

    lastRenderSig = buildRenderSig(allTasks, filtered);
    return true;
  }

  function applyTransform() {
    const g = $('dag-viewport');
    if (g) {
      g.setAttribute('transform', `translate(${panZoom.tx.toFixed(1)}, ${panZoom.ty.toFixed(1)}) scale(${panZoom.scale.toFixed(3)})`);
    }
  }

  function truncateVisual(str, maxWidthUnits = 26) {
    let width = 0;
    let out = '';
    for (const ch of String(str || '')) {
      const w = ch.charCodeAt(0) > 255 ? 2 : 1;
      if (width + w > maxWidthUnits - 2) {
        return `${out}…`;
      }
      width += w;
      out += ch;
    }
    return out;
  }

  function wireEventsOnce() {
    if (wired) return;
    wired = true;

    const svg = $('orch-dag-svg');
    const stage = $('orch-dag-stage');
    const emptyEl = $('orch-dag-empty');
    const epicSel = $('dag-epic-select');
    const fitBtn = $('dag-fit-btn');
    const clearBtn = $('dag-clear-focus');

    if (epicSel) {
      epicSel.addEventListener('change', () => {
        selectedEpicId = epicSel.value || '';
        focusedNodeId = '';
        panZoom = { scale: 1, tx: 0, ty: 0 };
        render({ tasks: lastTasks, force: true });
      });
    }

    if (fitBtn) {
      fitBtn.addEventListener('click', () => {
        panZoom = { scale: 1, tx: 0, ty: 0 };
        applyTransform();
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        if (!focusedNodeId) return;
        focusedNodeId = '';
        if (!updateFocusClasses(lastTasks)) {
          render({ tasks: lastTasks, force: true });
        }
      });
    }

    if (svg) {
      svg.addEventListener('click', (e) => {
        const nodeEl = e.target.closest('.dag-node[data-node-id]');
        if (!nodeEl) {
          if (focusedNodeId) {
            focusedNodeId = '';
            if (!updateFocusClasses(lastTasks)) {
              render({ tasks: lastTasks, force: true });
            }
          }
          return;
        }
        const id = nodeEl.dataset.nodeId;
        focusedNodeId = focusedNodeId === id ? '' : id;
        if (!updateFocusClasses(lastTasks)) {
          render({ tasks: lastTasks, force: true });
        }
      });

      svg.addEventListener('dblclick', (e) => {
        const nodeEl = e.target.closest('.dag-node[data-node-id]');
        if (nodeEl) {
          ctx.onOpenTask(nodeEl.dataset.nodeId);
        }
      });
    }

    if (stage && svg) {
      let panning = false;
      let startX = 0;
      let startY = 0;
      let startTx = 0;
      let startTy = 0;

      stage.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.dag-node')) return;
        panning = true;
        startX = e.clientX;
        startY = e.clientY;
        startTx = panZoom.tx;
        startTy = panZoom.ty;
        stage.classList.add('is-panning');
      });

      window.addEventListener('pointermove', (e) => {
        if (!panning) return;
        panZoom.tx = startTx + (e.clientX - startX);
        panZoom.ty = startTy + (e.clientY - startY);
        applyTransform();
      });

      window.addEventListener('pointerup', () => {
        if (!panning) return;
        panning = false;
        stage.classList.remove('is-panning');
      });

      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.91;
        const nextScale = Math.max(0.45, Math.min(2.2, panZoom.scale * factor));
        panZoom.scale = nextScale;
        applyTransform();
      }, { passive: false });
    }

    if (emptyEl) {
      emptyEl.addEventListener('click', (e) => {
        if (e.target.closest('[data-dag-action="create"]')) ctx.onOpenCreate?.();
        else if (e.target.closest('[data-dag-action="board"]')) ctx.onGoBoard?.();
      });
    }
  }

  function render(board) {
    wireEventsOnce();
    const allTasks = board?.tasks || [];
    lastTasks = allTasks;

    const epicSel = $('dag-epic-select');
    if (epicSel) {
      const epics = allTasks.filter(t => t.taskType === 'epic');
      const sig = epics.map(e => `${e.id}:${e.title}`).join('|');
      if (epicSel.dataset.sig !== sig) {
        epicSel.dataset.sig = sig;
        epicSel.innerHTML = '<option value="">全部任务拓扑</option>' +
          epics.map(e => `<option value="${esc(e.id)}">${esc(e.id)} · ${esc(e.title)}</option>`).join('');
        epicSel.value = epics.some(e => e.id === selectedEpicId) ? selectedEpicId : '';
      }
    }

    const filtered = getFilteredTasks(allTasks);

    const sig = buildRenderSig(allTasks, filtered);
    if (!board?.force && sig === lastRenderSig) return;
    lastRenderSig = sig;

    const svg = $('orch-dag-svg');
    const emptyEl = $('orch-dag-empty');
    const statsEl = $('dag-stats-badge');
    const clearBtn = $('dag-clear-focus');
    if (clearBtn) clearBtn.hidden = !focusedNodeId;

    if (filtered.length === 0) {
      if (statsEl) statsEl.textContent = '0 节点 · 0 边';
      svg.hidden = true;
      svg.innerHTML = '';
      if (emptyEl) {
        emptyEl.hidden = false;
        const hasEpicsOnly = allTasks.length > 0;
        const actionHtml = `
          <button type="button" class="btn btn-outline btn-xs" data-slot="button" data-variant="outline" data-size="xs" data-dag-action="board">切换至编排看板</button>
          <button type="button" class="btn btn-primary btn-xs" data-slot="button" data-variant="default" data-size="xs" data-dag-action="create">
            <svg class="icon" data-icon="inline-start" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
            <span>新建任务</span>
          </button>
        `;
        emptyEl.innerHTML = renderEmptyState(
          hasEpicsOnly ? '暂无原子任务节点' : '暂无依赖拓扑',
          '',
          '<circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M8.5 7.5 15.5 16.5"/>',
          { compact: true, actionHtml }
        );
      }
      return;
    }

    if (emptyEl) {
      emptyEl.hidden = true;
      emptyEl.innerHTML = '';
    }
    svg.hidden = false;

    const byId = new Map(filtered.map(t => [t.id, t]));
    const layers = new Map();
    for (const t of filtered) {
      const l = Number(t.dagLayer) || 0;
      if (!layers.has(l)) layers.set(l, []);
      layers.get(l).push(t);
    }

    const sortedLayers = Array.from(layers.keys()).sort((a, b) => a - b);
    const nodeW = 210;
    const nodeH = 66;
    const gapX = 76;
    const gapY = 22;
    const padX = 32;
    const padY = 28;

    const positions = new Map();
    let maxRows = 1;
    sortedLayers.forEach((layerIdx, colIdx) => {
      const colTasks = layers.get(layerIdx);
      maxRows = Math.max(maxRows, colTasks.length);
      colTasks.forEach((t, rowIdx) => {
        positions.set(t.id, {
          x: padX + colIdx * (nodeW + gapX),
          y: padY + rowIdx * (nodeH + gapY)
        });
      });
    });

    const edges = [];
    for (const t of filtered) {
      for (const depId of (t.dependsOn || [])) {
        if (byId.has(depId)) {
          edges.push({ from: depId, to: t.id });
        }
      }
    }

    if (statsEl) {
      statsEl.textContent = `${filtered.length} 节点 · ${edges.length} 边`;
    }

    const totalW = Math.max(760, padX * 2 + sortedLayers.length * nodeW + Math.max(0, sortedLayers.length - 1) * gapX);
    const totalH = Math.max(380, padY * 2 + maxRows * nodeH + Math.max(0, maxRows - 1) * gapY);
    const chain = collectChain(filtered, focusedNodeId);

    const edgesHtml = edges.map(edge => {
      const p1 = positions.get(edge.from);
      const p2 = positions.get(edge.to);
      const x1 = p1.x + nodeW;
      const y1 = p1.y + nodeH / 2;
      const x2 = p2.x;
      const y2 = p2.y + nodeH / 2;
      const dx = Math.max(36, Math.abs(x2 - x1) * 0.5);
      const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

      const fromTask = byId.get(edge.from);
      const toTask = byId.get(edge.to);
      const isCrit = Boolean(fromTask?.isCriticalPath && toTask?.isCriticalPath);
      const isLit = chain ? (chain.highlighted.has(edge.from) && chain.highlighted.has(edge.to)) : false;
      const isDim = chain ? !isLit : false;
      const cls = `dag-edge${isCrit ? ' is-critical' : ''}${isLit ? ' is-highlighted' : ''}${isDim ? ' is-dimmed' : ''}`;
      return `<path class="${cls}" data-from="${esc(edge.from)}" data-to="${esc(edge.to)}" data-crit="${isCrit ? '1' : '0'}" d="${d}" marker-end="url(#${isLit || isCrit ? 'dag-arrow-lit' : 'dag-arrow'})" />`;
    }).join('');

    const nodesHtml = filtered.map(t => {
      const pos = positions.get(t.id);
      const isLit = chain ? chain.highlighted.has(t.id) : false;
      const isFocus = chain ? chain.focusId === t.id : false;
      const isDim = chain ? !isLit : false;
      const dotColor = t.zombieAlert ? 'var(--orch-status-review)' : (STATUS_COLOR[t.status] || STATUS_COLOR.todo);
      const cls = `dag-node${t.isCriticalPath ? ' is-critical' : ''}${isFocus ? ' is-focused' : ''}${isLit ? ' is-highlighted' : ''}${isDim ? ' is-dimmed' : ''}`;
      const shortTitle = truncateVisual(t.title, 24);
      const subText = t.zombieAlert
        ? '会话已中断'
        : (t.depStatus?.isBlocked ? `阻塞 ${t.depStatus.doneDeps}/${t.depStatus.totalDeps}` : (STATUS_LABEL[t.status] || t.status));
      return `
        <g class="${cls}" data-node-id="${esc(t.id)}" transform="translate(${pos.x}, ${pos.y})">
          <rect class="dag-node-rect" width="${nodeW}" height="${nodeH}" rx="8" ry="8" />
          <g clip-path="url(#dag-node-clip)">
            <circle cx="14" cy="18" r="4" fill="${dotColor}" />
            <text class="dag-node-id mono" x="24" y="21">${esc(t.id)} · ${esc(t.priority)}</text>
            <text class="dag-node-title" x="12" y="40">${esc(shortTitle)}</text>
            <text class="dag-node-sub mono" x="12" y="55">${esc(subText)}${t.modelHint ? ` · ${esc(t.modelHint.slice(0, 14))}` : ''}</text>
          </g>
        </g>
      `;
    }).join('');

    svg.setAttribute('viewBox', `0 0 ${totalW} ${totalH}`);
    svg.innerHTML = `
      <defs>
        <clipPath id="dag-node-clip">
          <rect x="0" y="0" width="${nodeW - 8}" height="${nodeH}" rx="8" ry="8" />
        </clipPath>
        <marker id="dag-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--muted-foreground)" opacity="0.7" />
        </marker>
        <marker id="dag-arrow-lit" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--foreground)" />
        </marker>
      </defs>
      <g id="dag-viewport" transform="translate(${panZoom.tx.toFixed(1)}, ${panZoom.ty.toFixed(1)}) scale(${panZoom.scale.toFixed(3)})">
        <g class="dag-edges">${edgesHtml}</g>
        <g class="dag-nodes">${nodesHtml}</g>
      </g>
    `;
  }

  return { render };
}
