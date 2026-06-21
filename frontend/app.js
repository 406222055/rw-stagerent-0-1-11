const state = {
  inventory: [],
  orders: [],
  dashboard: {},
  selectedOrders: new Set(),
};

const statusText = {
  reserved: "待出库",
  outbound: "已出库",
  returned: "待结算",
  settled: "已结算",
  canceled: "已取消",
};

const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

document.addEventListener("DOMContentLoaded", () => {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + 2);
  document.querySelector("[name=startDate]").valueAsDate = start;
  document.querySelector("[name=endDate]").valueAsDate = end;
  document.getElementById("refreshBtn").addEventListener("click", loadOverview);
  document.getElementById("statusFilter").addEventListener("change", () => {
    state.selectedOrders.clear();
    renderOrders();
    updateBatchControls();
  });
  document.getElementById("orderForm").addEventListener("submit", createOrder);
  document.getElementById("selectAllOrders").addEventListener("change", toggleSelectAll);
  document.getElementById("batchOutboundBtn").addEventListener("click", batchOutbound);
  loadOverview();
});

async function loadOverview() {
  const data = await request("/api/overview");
  state.inventory = data.inventory;
  state.orders = data.orders;
  state.dashboard = data.dashboard;
  renderMetrics();
  renderInventoryPicker();
  renderOrders();
}

function renderMetrics() {
  const metrics = [
    ["进行中订单", state.dashboard.activeOrders || 0],
    ["待结算订单", state.dashboard.toSettle || 0],
    ["应收金额", money.format(state.dashboard.monthlyDue || 0)],
    ["占用押金", money.format(state.dashboard.depositHeld || 0)],
  ];
  document.getElementById("metrics").innerHTML = metrics.map(([label, value]) => `
    <article class="metric"><span>${label}</span><strong>${value}</strong></article>
  `).join("");
}

function renderInventoryPicker() {
  document.getElementById("inventoryPicker").innerHTML = state.inventory.map(item => `
    <div class="equip-row">
      <div>
        <strong>${item.name}</strong>
        <small>可用 ${item.available}/${item.stock}，日租 ${money.format(item.dailyRate)}</small>
      </div>
      <input type="number" min="0" max="${item.available}" value="0" data-equipment="${item.id}" aria-label="${item.name} 数量">
    </div>
  `).join("");
}

function renderOrders() {
  const filter = document.getElementById("statusFilter").value;
  const orders = filter ? state.orders.filter(order => order.status === filter) : state.orders;
  document.getElementById("orders").innerHTML = orders.map(order => {
    const items = order.lines.map(line => {
      const equipment = state.inventory.find(item => item.id === line.equipmentId);
      return `<li>${equipment ? equipment.name : line.equipmentId} × ${line.quantity}</li>`;
    }).join("");
    const events = order.events.slice(-4).reverse().map(event => `<li>${event.action}：${event.note}</li>`).join("");
    const isSelected = state.selectedOrders.has(order.id);
    const canSelect = order.status === "reserved";
    return `
      <article class="order">
        <div class="order-head">
          <div class="order-select">
            ${canSelect ? `<input type="checkbox" data-order-id="${order.id}" ${isSelected ? "checked" : ""} onchange="toggleOrderSelection('${order.id}', this.checked)">` : ""}
            <div>
              <h3>${order.id} · ${order.clientName}</h3>
              <p>${order.eventName}｜${order.startDate} 至 ${order.endDate}</p>
            </div>
          </div>
          <span class="status">${statusText[order.status] || order.status}</span>
        </div>
        <div class="summary">
          <div><span>应收</span><strong>${money.format(order.payableAmount)}</strong></div>
          <div><span>押金</span><strong>${money.format(order.deposit)}</strong></div>
          <div><span>损耗</span><strong>${money.format(order.damageFee)}</strong></div>
          <div><span>退还</span><strong>${money.format(order.refundAmount)}</strong></div>
        </div>
        <ul class="items">${items}</ul>
        <ul class="events">${events}</ul>
        <div class="actions">${renderActions(order)}</div>
      </article>
    `;
  }).join("") || `<p>没有符合条件的订单。</p>`;
  updateBatchControls();
}

function renderActions(order) {
  const actions = [];
  if (order.status === "reserved") {
    actions.push(`<button class="secondary" onclick="outbound('${order.id}')">确认出库</button>`);
    actions.push(`<button class="danger" onclick="cancelOrder('${order.id}')">取消订单</button>`);
  }
  if (order.status === "outbound") {
    actions.push(`<button class="secondary" onclick="returnOrder('${order.id}')">登记归还</button>`);
    actions.push(`<button class="danger" onclick="cancelOrder('${order.id}')">取消并回滚库存</button>`);
  }
  if (order.status === "returned") {
    actions.push(`<button class="primary" onclick="settleOrder('${order.id}')">完成结算</button>`);
  }
  return actions.join("");
}

async function createOrder(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const lines = [...document.querySelectorAll("[data-equipment]")]
    .map(input => ({ equipmentId: input.dataset.equipment, quantity: Number(input.value) }))
    .filter(line => line.quantity > 0);
  await request("/api/orders", {
    method: "POST",
    body: JSON.stringify({
      clientName: form.get("clientName"),
      eventName: form.get("eventName"),
      startDate: form.get("startDate"),
      endDate: form.get("endDate"),
      deposit: Number(form.get("deposit")),
      transportFee: Number(form.get("transportFee")),
      setupFee: Number(form.get("setupFee")),
      discount: Number(form.get("discount")),
      lines,
    }),
  });
  toast("订单已创建，刷新后仍会保留。");
  event.currentTarget.reset();
  loadOverview();
}

async function outbound(id) {
  await request(`/api/orders/${id}/outbound`, { method: "POST" });
  toast("已出库，库存已扣减。");
  loadOverview();
}

async function returnOrder(id) {
  const order = state.orders.find(item => item.id === id);
  const damaged = [];
  for (const line of order.lines) {
    const equipment = state.inventory.find(item => item.id === line.equipmentId);
    const value = prompt(`${equipment ? equipment.name : line.equipmentId} 损坏数量，订单数量 ${line.quantity}`, "0");
    const quantity = Number(value || 0);
    if (quantity > 0) damaged.push({ equipmentId: line.equipmentId, quantity });
  }
  const actualReturn = prompt("实际归还日期，晚于结束日期会产生逾期费", new Date().toISOString().slice(0, 10));
  await request(`/api/orders/${id}/return`, {
    method: "POST",
    body: JSON.stringify({ damagedItems: damaged, actualReturn, note: "前端登记归还" }),
  });
  toast("归还已登记，库存已恢复并重算损耗/逾期。");
  loadOverview();
}

async function settleOrder(id) {
  const note = prompt("结算备注", "财务确认应收和押金退还");
  await request(`/api/orders/${id}/settle`, { method: "POST", body: JSON.stringify({ note }) });
  toast("订单已结算。");
  loadOverview();
}

async function cancelOrder(id) {
  const fee = Number(prompt("取消费，不能超过押金", "300") || 0);
  const reason = prompt("取消原因", "客户调整活动计划");
  await request(`/api/orders/${id}/cancel`, { method: "POST", body: JSON.stringify({ fee, reason }) });
  toast("订单已取消，已出库订单会恢复库存。");
  loadOverview();
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    toast(data.error || "请求失败");
    throw new Error(data.error || "request failed");
  }
  return data;
}

function toast(message) {
  const box = document.getElementById("toast");
  box.textContent = message;
  box.hidden = false;
  clearTimeout(window.toastTimer);
  window.toastTimer = setTimeout(() => {
    box.hidden = true;
  }, 2600);
}

function toggleOrderSelection(orderId, checked) {
  if (checked) {
    state.selectedOrders.add(orderId);
  } else {
    state.selectedOrders.delete(orderId);
  }
  updateBatchControls();
}

function toggleSelectAll() {
  const selectAll = document.getElementById("selectAllOrders").checked;
  const filter = document.getElementById("statusFilter").value;
  const orders = filter ? state.orders.filter(order => order.status === filter) : state.orders;
  const reservedOrders = orders.filter(order => order.status === "reserved");

  if (selectAll) {
    reservedOrders.forEach(order => state.selectedOrders.add(order.id));
  } else {
    state.selectedOrders.clear();
  }
  renderOrders();
}

function updateBatchControls() {
  const filter = document.getElementById("statusFilter").value;
  const orders = filter ? state.orders.filter(order => order.status === filter) : state.orders;
  const reservedOrders = orders.filter(order => order.status === "reserved");

  const selectAllEl = document.getElementById("selectAllOrders");
  const batchBtn = document.getElementById("batchOutboundBtn");
  const selectedCountEl = document.getElementById("selectedCount");

  const hasReserved = reservedOrders.length > 0;
  selectAllEl.disabled = !hasReserved;
  selectAllEl.checked = hasReserved && reservedOrders.every(order => state.selectedOrders.has(order.id));
  selectAllEl.indeterminate = !selectAllEl.checked && state.selectedOrders.size > 0;

  const selectedCount = state.selectedOrders.size;
  selectedCountEl.textContent = `（已选 ${selectedCount}）`;
  batchBtn.disabled = selectedCount === 0;
}

async function batchOutbound() {
  const orderIds = Array.from(state.selectedOrders);
  if (orderIds.length === 0) {
    toast("请先选择要出库的订单");
    return;
  }

  if (!confirm(`确定要批量出库选中的 ${orderIds.length} 个订单吗？`)) {
    return;
  }

  const batchBtn = document.getElementById("batchOutboundBtn");
  batchBtn.disabled = true;
  batchBtn.textContent = "处理中...";

  try {
    const result = await request("/api/batch-orders/outbound", {
      method: "POST",
      body: JSON.stringify({ orderIds }),
    });
    await processBatchResult(result);
  } catch (error) {
    toast("批量出库请求失败：" + error.message);
  } finally {
    batchBtn.disabled = false;
    batchBtn.innerHTML = `批量出库 <span id="selectedCount">（已选 ${state.selectedOrders.size}）</span>`;
  }
}

async function processBatchResult(result) {
  state.selectedOrders.clear();

  if (result.success > 0) {
    await loadOverview();
  } else {
    renderOrders();
  }

  showBatchResult(result);

  if (result.success > 0) {
    toast(`批量出库完成：成功 ${result.success} 个，失败 ${result.failed} 个`);
  } else {
    toast(`批量出库全部失败，共 ${result.failed} 个`);
  }

  if (result.success > 0 && result.failed > 0) {
    setTimeout(() => {
      toast(`注意：部分订单出库成功，失败的订单请查看详情后重试`);
    }, 3000);
  }
}

function showBatchResult(result) {
  const modal = document.getElementById("batchResultModal");
  const summaryEl = document.getElementById("batchResultSummary");
  const listEl = document.getElementById("batchResultList");

  summaryEl.innerHTML = `
    <div class="summary-item total">
      <span class="count">${result.total}</span>
      <span class="label">总计</span>
    </div>
    <div class="summary-item success">
      <span class="count">${result.success}</span>
      <span class="label">成功</span>
    </div>
    <div class="summary-item failed">
      <span class="count">${result.failed}</span>
      <span class="label">失败</span>
    </div>
  `;

  listEl.innerHTML = result.results.map(r => {
    const order = state.orders.find(o => o.id === r.orderId);
    const orderDesc = order ? `${order.id} · ${order.clientName} - ${order.eventName}` : r.orderId;
    const currentStatus = r.currentStatus || (order ? statusText[order.status] : "");
    return `
      <div class="result-item ${r.success ? "success" : "failed"}">
        <div class="order-info">
          <div class="order-id">${orderDesc}</div>
          ${r.success
            ? `<div class="success-detail"><span class="status-transition">待出库</span> → <span class="status-new">${currentStatus}</span></div>`
            : `<div class="fail-status">当前状态：<span class="status-current-fail">${currentStatus}</span></div>`
          }
          ${r.failReason ? `<div class="fail-reason">失败原因：${r.failReason}</div>` : ""}
        </div>
        <span class="status-badge ${r.success ? "success" : "failed"}">${r.message}</span>
      </div>
    `;
  }).join("");

  modal.hidden = false;
}

function closeBatchResult() {
  document.getElementById("batchResultModal").hidden = true;
}

window.toggleOrderSelection = toggleOrderSelection;
window.closeBatchResult = closeBatchResult;
