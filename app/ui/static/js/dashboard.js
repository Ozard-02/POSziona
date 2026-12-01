/* Dashboard / Reports screen JavaScript */
document.addEventListener('DOMContentLoaded', function() {
    const db = getActiveDb();
    document.querySelectorAll('[data-active-party]').forEach(function(el) {
        el.textContent = db;
    });

    const reportType = document.getElementById('report-type');
    const reportDate = document.getElementById('report-date');
    const generateBtn = document.getElementById('generate-report');
    const backBtn = document.getElementById('back-to-pos');
    const printBtn = document.getElementById('print-receipt-btn');
    const printModal = document.getElementById('print-receipt-modal');
    const printReceiptContent = document.getElementById('print-receipt-content');
    const printNowBtn = document.getElementById('print-now-btn');
    const closePrintModalBtn = document.getElementById('close-print-modal');

    const revenueEl = document.getElementById('report-revenue');
    const ordersEl = document.getElementById('report-orders');
    const discountsEl = document.getElementById('report-discounts');
    const reportSummary = document.getElementById('report-summary');
    const reportTables = document.getElementById('report-tables');
    const cashCloseBtn = document.getElementById('cash-close-btn');
    const zReportBtn = document.getElementById('z-report-btn');
    const printTitle = document.getElementById('print-summary-title');
    const tillBody = document.querySelector('#till-table tbody');
    const noTill = document.getElementById('no-till-counts');
    const tillWrap = tillBody ? tillBody.closest('.table-wrap') : null;
    const recentBody = document.querySelector('#recent-orders-table tbody');
    const noRecent = document.getElementById('no-recent-orders');
    const recentWrap = document.getElementById('recent-orders-wrap');

    // Set default date to today — the LOCAL calendar day, like the
    // server's ?date= filter (toISOString() is UTC: right after midnight
    // it would still show yesterday).
    const today = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const todayStr = `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`;
    reportDate.value = todayStr;

    let currentReportData = null;
    let lastCashCount = null;

    // --- Load settings ---
    async function loadSettings() {
        try {
            AppState.settings = await fetchJSON(`${API_BASE}/settings/?db=${db}`);
        } catch (e) {
            console.error('Failed to load settings:', e);
            AppState.settings = {};
        }
        initAutoLogout(AppState.settings.auto_logout_minutes);
        translatePage();
    }

    function translatePage() {
        // Generic: every static [data-i18n] label (buttons, headers, options).
        document.querySelectorAll('[data-i18n]').forEach(function(el) {
            el.textContent = t(el.dataset.i18n);
        });
    }

    // === Back to POS ===
    if (backBtn) {
        backBtn.addEventListener('click', function() {
            window.location.href = '/pos';
        });
    }

    // === Generate Report ===
    if (generateBtn) {
        generateBtn.addEventListener('click', function() {
            generateReport();
        });
    }

    // === Open tabs (guest tabs charged during the party) ===
    // Settling records the payment and turns the order into a real sale:
    // before this, a tab could never be closed and its money never showed
    // up in the till or in the payment report.
    const tabsBody = document.querySelector('#tabs-table tbody');
    const noTabs = document.getElementById('no-open-tabs');
    const tabsWrap = tabsBody ? tabsBody.closest('.table-wrap') : null;

    async function loadOpenTabs() {
        if (!tabsBody) return;
        try {
            const tabs = await fetchJSON(`${API_BASE}/orders/tabs?db=${db}`);
            tabsBody.innerHTML = '';
            if (noTabs) noTabs.classList.toggle('hidden', tabs.length > 0);
            if (tabsWrap) tabsWrap.classList.toggle('hidden', tabs.length === 0);
            tabs.forEach(function(tab) {
                const tr = document.createElement('tr');
                const guest = document.createElement('td');
                guest.textContent = tab.guest_name || ('#' + tab.id);
                const when = document.createElement('td');
                when.textContent = (tab.timestamp || '').slice(0, 16).replace('T', ' ');
                const op = document.createElement('td');
                op.textContent = tab.operator_name || '';
                const total = document.createElement('td');
                total.className = 'num';
                total.textContent = formatCurrency(tab.total);

                const action = document.createElement('td');
                const method = document.createElement('select');
                ['cash', 'card', 'wallet'].forEach(function(m) {
                    const opt = document.createElement('option');
                    opt.value = m;
                    opt.textContent = t(m);
                    method.appendChild(opt);
                });
                const btn = document.createElement('button');
                btn.className = 'btn-sm btn-primary';
                btn.textContent = t('settle');
                btn.addEventListener('click', function() {
                    settleTab(tab, method.value);
                });
                action.appendChild(method);
                action.appendChild(btn);

                [guest, when, op, total, action].forEach(function(td) {
                    tr.appendChild(td);
                });
                tabsBody.appendChild(tr);
            });
        } catch (e) {
            console.error('Open tabs load failed:', e);
        }
    }

    async function settleTab(tab, method) {
        const body = {payment_method: method};
        if (method === 'cash') {
            // Same prompt pattern as the till count: exact amount by
            // default, change is computed and shown.
            const raw = await promptDialog(
                t('settle'),
                t('tendered') + ' (' + formatCurrency(tab.total) + ')',
                String(tab.total),
                {type: 'number', inputmode: 'decimal'});
            if (raw === null) return;
            body.tendered = raw;
        }
        try {
            const res = await fetchJSON(`${API_BASE}/orders/${tab.id}/settle?db=${db}`, {
                method: 'POST',
                body: JSON.stringify(body)
            });
            let msg = t('tab_settled') + ': ' + formatCurrency(res.total);
            if (res.change_due !== null && res.change_due !== undefined) {
                msg += ' · ' + t('change') + ' ' + formatCurrency(res.change_due);
            }
            showSuccess(msg);
            loadOpenTabs();
        } catch (e) {
            showError(e.message || e);
        }
    }

    // === Till counts (cash close) ===
    async function loadTillHistory() {
        if (!tillBody) return;
        try {
            const rows = await fetchJSON(`${API_BASE}/orders/cash-counts?db=${db}`);
            tillBody.innerHTML = '';
            if (noTill) noTill.classList.toggle('hidden', rows.length > 0);
            if (tillWrap) tillWrap.classList.toggle('hidden', rows.length === 0);
            rows.forEach(function(r) {
                const tr = document.createElement('tr');
                const diff = Number(r.difference) || 0;
                tr.innerHTML = `<td></td><td></td><td></td><td></td>`;
                tr.children[0].textContent = (r.timestamp || '').slice(0, 16).replace('T', ' ');
                tr.children[1].className = 'num';
                tr.children[1].textContent = formatCurrency(r.expected_cash);
                tr.children[2].className = 'num';
                tr.children[2].textContent = formatCurrency(r.counted_cash);
                tr.children[3].textContent = (diff > 0 ? '+' : '') + formatCurrency(diff);
                if (diff !== 0) {
                    tr.children[3].className = 'num ' + (diff > 0 ? 'amount-positive' : 'amount-negative');
                } else {
                    tr.children[3].className = 'num';
                }
                tillBody.appendChild(tr);
            });
        } catch (e) {
            console.error('Till history load failed:', e);
        }
    }

    if (cashCloseBtn) {
        cashCloseBtn.addEventListener('click', async function() {
            try {
                const st = await fetchJSON(`${API_BASE}/orders/cash-counts/expected?db=${db}`);
                const expected = Number(st.expected_cash) || 0;
                const raw = await promptDialog(
                    t('cash_close'),
                    t('counted_cash') + ' (' + t('expected_cash') + ' ' +
                    formatCurrency(expected) + ')',
                    String(expected),
                    {type: 'number', inputmode: 'decimal'});
                if (raw === null) return;
                const row = await fetchJSON(`${API_BASE}/orders/cash-counts?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({ counted: raw })
                });
                lastCashCount = row;
                const diff = Number(row.difference) || 0;
                showSuccess(t('difference') + ': ' +
                    (diff > 0 ? '+' : '') + formatCurrency(diff));
                loadTillHistory();
            } catch (e) {
                showError(e.message || e);
            }
        });
    }

    // === Print receipt modal ===
    if (printBtn) {
        printBtn.addEventListener('click', function() {
            if (currentReportData) {
                if (printTitle) printTitle.textContent = t('print_summary');
                printReceiptContent.textContent = buildReportReceipt(currentReportData);
                printModal.classList.remove('hidden');
            }
        });
    }

    if (closePrintModalBtn) {
        closePrintModalBtn.addEventListener('click', function() {
            printModal.classList.add('hidden');
        });
    }

    function browserPrintText(content) {
        const printWindow = window.open('', '_blank');
        printWindow.document.write(
            '<pre>' + content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>'
        );
        printWindow.document.title = 'Posziona - Report';
        printWindow.focus();
        printWindow.print();
        printWindow.close();
    }

    if (printNowBtn) {
        printNowBtn.addEventListener('click', function() {
            const content = printReceiptContent.textContent;
            const path = (AppState.settings && AppState.settings.printer_path) || '';
            const station = (typeof getStation === 'function') ? getStation() : '';
            if (!path && !station) {
                browserPrintText(content);
                return;
            }
            fetchJSON(`${API_BASE}/printer/print?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({text: content, station: station})
            }).catch(function(e) {
                showError(t('printer_failed') + ': ' + (e.message || e));
                browserPrintText(content);
            });
        });
    }

    async function generateReport() {
        const type = reportType.value;
        const date = reportDate.value;

        try {
            // Fetch summary
            const summaryUrl = type === 'day'
                ? `${API_BASE}/orders/report/summary?db=${db}&date=${date}`
                : `${API_BASE}/orders/report/summary?db=${db}`;
            const summary = await fetchJSON(summaryUrl);

            // Fetch items sold
            const itemsUrl = type === 'day'
                ? `${API_BASE}/orders/report/items?db=${db}&date=${date}`
                : `${API_BASE}/orders/report/items?db=${db}`;
            const items = await fetchJSON(itemsUrl);

            currentReportData = {
                type: type,
                date: date,
                summary: summary,
                items: items
            };

            renderReport(currentReportData);
        } catch (e) {
            // Sales reports are admin-only; operators still use this page
            // to close the till, so explain instead of raising an error.
            if (e.status === 403) {
                currentReportData = null;
                reportSummary.textContent = t('reports_admin_only');
                reportTables.innerHTML = '';
                return;
            }
            console.error('Report generation failed:', e);
            showError(t('report_failed') + ': ' + (e.message || e));
        }
    }

    function renderReport(data) {
        // The three figures live in the stat cards above; the summary line
        // only names the period, so the same numbers are not printed twice.
        revenueEl.textContent = formatCurrency(data.summary.total_revenue || 0);
        ordersEl.textContent = data.summary.total_orders || 0;
        discountsEl.textContent = formatCurrency(data.summary.total_discounts || 0);

        // Render period label
        const periodLabel = data.type === 'day' ? t('today') + ' (' + data.date + ')' : t('whole_party');
        reportSummary.innerHTML = `
            <p class="report-period">${t('summary')} · ${periodLabel}</p>
        `;

        // Render items table
        let html = '<h3>' + t('items_sold') + '</h3>';
        if (data.items.length > 0) {
            html += '<div class="table-wrap"><table class="data-table"><thead><tr><th>' + t('product_col') + '</th><th class="num">' + t('qty_col') + '</th><th class="num">' + t('unit_price_col') + '</th><th class="num">' + t('amount_col') + '</th></tr></thead><tbody>';
            data.items.forEach(item => {
                html += '<tr><td>' + escapeHtml(item.product_name) + '</td><td class="num">' + item.total_quantity + '</td><td class="num">' + formatCurrency(item.current_price || 0) + '</td><td class="num">' + formatCurrency(item.total_amount) + '</td></tr>';
            });
            html += '</tbody></table></div>';
        } else {
            html += '<p class="muted-text">' + t('no_sales_data') + '</p>';
        }

        reportTables.innerHTML = html;
    }

    function buildReportReceipt(data) {
        var lines = [];
        var separator = '=================================';
        lines.push(separator);
        lines.push('        POSZIONA - SUMMARY REPORT    ');
        lines.push(separator);

        var period = data.type === 'day' ? t('report_date_label') + ': ' + data.date : t('period_label') + ': ' + t('whole_party');
        lines.push(period);
        lines.push('');
        lines.push('--- ' + t('summary') + ' ---');
        lines.push(t('revenue') + ' ' + formatCurrency(data.summary.total_revenue || 0));
        lines.push(t('orders') + '  ' + (data.summary.total_orders || 0));
        lines.push(t('discounts') + ' ' + formatCurrency(data.summary.total_discounts || 0));
        lines.push('');
        lines.push('--- ' + t('items_sold') + ' ---');
        if (data.items.length > 0) {
            data.items.forEach(function(item) {
                var qty = item.total_quantity;
                var total = item.total_amount;
                lines.push('  ' + item.product_name +
                           ' x' + qty +
                           ' @ ' + formatCurrency(item.current_price || 0) +
                           ' = ' + formatCurrency(total));
            });
        } else {
            lines.push('  (' + t('no_sales_data') + ')');
        }
        lines.push('');
        lines.push(separator);
        lines.push('  ' + t('thank_you') + '    ');
        lines.push(separator);
        return lines.join('\n');
    }


    // === Recent orders (void with a reason) ===
    function formatOrderTime(ts) {
        const d = new Date(String(ts).replace(' ', 'T') + 'Z');
        return isNaN(d.getTime()) ? ts : d.toLocaleString();
    }

    async function refundOrder(order) {
        const reason = await promptDialog(t('refund_order'), t('refund_reason'), '',
            {help: t('refund_reason_help')});
        if (reason === null) return;
        try {
            await fetchJSON(`${API_BASE}/orders/${order.id}/refund?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({reason: reason})
            });
            showSuccess(t('refund_done'));
            loadRecentOrders();
            generateReport();
        } catch (e) {
            showError(apiErrorMessage(e, t('refund_failed')));
        }
    }

    async function voidOrder(order) {
        const reason = await promptDialog(t('void_order'), t('void_reason'), '',
            {help: t('void_reason_help')});
        if (reason === null) return;
        try {
            await fetchJSON(`${API_BASE}/orders/${order.id}?db=${db}`, {
                method: 'DELETE',
                body: JSON.stringify({reason: reason})
            });
            showSuccess(t('void_done'));
            loadRecentOrders();
            generateReport();
        } catch (e) {
            showError(apiErrorMessage(e, t('void_failed')));
        }
    }

    async function loadRecentOrders() {
        if (!recentBody) return;
        try {
            const rows = await fetchJSON(`${API_BASE}/orders/recent?db=${db}&limit=20`);
            recentBody.innerHTML = '';
            if (noRecent) noRecent.classList.toggle('hidden', rows.length > 0);
            if (recentWrap) recentWrap.classList.toggle('hidden', rows.length === 0);
            rows.forEach(function(order) {
                const tr = document.createElement('tr');
                const when = document.createElement('td');
                when.textContent = formatOrderTime(order.timestamp);
                const op = document.createElement('td');
                op.textContent = order.operator_name || '—';
                const method = document.createElement('td');
                method.textContent = t(order.payment_method) || order.payment_method;
                const guest = document.createElement('td');
                guest.textContent = order.guest_name || '—';
                const total = document.createElement('td');
                total.className = 'num';
                total.textContent = formatCurrency(order.total);
                const status = document.createElement('td');
                if (order.status === 'refunded') {
                    const badge = document.createElement('span');
                    badge.className = 'refund-badge';
                    badge.textContent = t('refunded');
                    status.appendChild(badge);
                } else {
                    status.textContent = t('completed');
                }
                const action = document.createElement('td');
                if (order.status !== 'refunded') {
                    const refundBtn = document.createElement('button');
                    refundBtn.type = 'button';
                    refundBtn.className = 'btn-secondary btn-sm';
                    refundBtn.textContent = t('refund');
                    refundBtn.addEventListener('click', function() { refundOrder(order); });
                    action.appendChild(refundBtn);
                    const btn = document.createElement('button');
                    btn.type = 'button';
                    btn.className = 'btn-ghost-danger btn-sm';
                    btn.textContent = t('void');
                    btn.addEventListener('click', function() { voidOrder(order); });
                    action.appendChild(btn);
                }
                [when, op, method, guest, total, status, action].forEach(function(td) {
                    tr.appendChild(td);
                });
                recentBody.appendChild(tr);
            });
        } catch (e) {
            // 403 for an operator: the table stays hidden rather than
            // showing a scary error on a screen they may legitimately open.
            if (e.status !== 403) showError(e.message || t('activity_failed'));
        }
    }


    // === Z report (end of day: sales + payment split + cash close) ===
    function buildZReport(data, cash) {
        const sep = '=================================';
        const lines = [sep, '        POSZIONA - ' + t('z_report'), sep];
        const period = data.type === 'day'
            ? t('report_date_label') + ': ' + data.date
            : t('period_label') + ': ' + t('whole_party');
        lines.push(period, '');
        lines.push('--- ' + t('summary') + ' ---');
        lines.push(t('revenue') + ' ' + formatCurrency(data.summary.total_revenue || 0));
        lines.push(t('orders') + '  ' + (data.summary.total_orders || 0));
        lines.push(t('discounts') + ' ' + formatCurrency(data.summary.total_discounts || 0));
        lines.push('');
        lines.push('--- ' + t('payment') + ' ---');
        (data.summary.payments || []).forEach(function(p) {
            lines.push('  ' + t(p.method) + '  ' + formatCurrency(p.total) + '  (' + p.count + ')');
        });
        if (!(data.summary.payments || []).length) lines.push('  (' + t('no_sales_data') + ')');
        lines.push('');
        lines.push('--- ' + t('items_sold') + ' ---');
        if (data.items.length > 0) {
            data.items.forEach(function(item) {
                lines.push('  ' + item.product_name + ' x' + item.total_quantity +
                           ' = ' + formatCurrency(item.total_amount));
            });
        } else {
            lines.push('  (' + t('no_sales_data') + ')');
        }
        if (cash) {
            lines.push('');
            lines.push('--- ' + t('cash_close') + ' ---');
            lines.push(t('expected_cash') + ' ' + formatCurrency(cash.expected_cash || 0));
            lines.push(t('counted_cash') + ' ' + formatCurrency(cash.counted_cash || 0));
            lines.push(t('difference') + ' ' + formatCurrency(cash.difference || 0));
        }
        lines.push('', sep);
        return lines.join('\n');
    }

    async function showZReport() {
        try {
            if (!currentReportData) await generateReport();
            if (!currentReportData) return;
            let cash = lastCashCount;
            if (!cash) {
                const rows = await fetchJSON(`${API_BASE}/orders/cash-counts?db=${db}&limit=1`);
                cash = (rows || [])[0] || null;
            }
            if (printTitle) printTitle.textContent = t('z_report');
            printReceiptContent.textContent = buildZReport(currentReportData, cash);
            printModal.classList.remove('hidden');
        } catch (e) {
            showError(e.message || t('report_failed'));
        }
    }

    if (zReportBtn) zReportBtn.addEventListener('click', showZReport);

    // --- Init ---
    loadSettings();
    generateReport();
    loadOpenTabs();
    loadTillHistory();
    loadRecentOrders();
});
