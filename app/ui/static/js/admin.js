/* Admin panel JavaScript */
document.addEventListener('DOMContentLoaded', function() {
    const db = getActiveDb();
    document.querySelectorAll('[data-active-party]').forEach(function(el) {
        el.textContent = db;
    });

    // Factory-PIN enforcement: logins with 0000/1234 land here with a flag
    // that raises a persistent banner pointing at the Operators section.
    try {
        if (sessionStorage.getItem('mustChangePin') === '1') {
            sessionStorage.removeItem('mustChangePin');
            showBanner(t('change_factory_pin'));
        }
    } catch (e) {}
    
    // DOM elements
    const sections = document.querySelectorAll('.admin-section');
    const navLinks = document.querySelectorAll('.admin-nav a');
    const logoutBtn = document.getElementById('logout-admin');
    
    // === Navigation ===
    navLinks.forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            const target = this.dataset.section;

            navLinks.forEach(l => {
                l.classList.remove('active');
                l.removeAttribute('aria-current');
            });
            this.classList.add('active');
            this.setAttribute('aria-current', 'page');
            
            // Hide all sections
            sections.forEach(s => s.classList.remove('active'));
            
            // Show target section
            document.getElementById(`admin-${target}`).classList.add('active');
            
            // Load section data
            switch(target) {
                case 'dashboard': loadDashboard(); break;
                case 'products': loadProducts(); break;
                case 'parties': loadParties(); break;
                case 'operators': loadOperators(); break;
                case 'settings': loadSettings(); break;
                case 'tags': loadTags(); break;
                case 'sections': loadSections(); break;
                case 'connect': loadConnect(); break;
                case 'audit': loadAudit(); break;
                case 'backups': loadBackups(); break;
            }
        });
    });
    
    logoutBtn.addEventListener('click', function() {
        fetchJSON(`${API_BASE}/auth/logout?db=${db}`, { method: 'POST' })
            .then(() => { window.location.href = '/'; })
            .catch(() => { window.location.href = '/'; });
    });
    
    const backBtn = document.getElementById('back-to-pos');
    if (backBtn) {
        backBtn.addEventListener('click', function() {
            window.location.href = '/pos';
        });
    }
    
    // === Dashboard ===
    async function loadDashboard() {
        try {
            const summary = await fetchJSON(`${API_BASE}/orders/report/summary?db=${db}`);
            document.getElementById('stat-revenue').textContent = formatCurrency(summary.total_revenue);
            document.getElementById('stat-orders').textContent = summary.total_orders;
            
            const items = await fetchJSON(`${API_BASE}/orders/report/items?db=${db}`);
            const tbody = document.querySelector('#items-sold-table tbody');
            const itemsWrap = document.querySelector('#items-sold-table').closest('.table-wrap');
            const noItems = document.getElementById('no-items-sold');
            tbody.innerHTML = '';
            if (noItems) noItems.classList.toggle('hidden', items.length > 0);
            if (itemsWrap) itemsWrap.classList.toggle('hidden', items.length === 0);
            items.forEach(item => {
                const row = tbody.insertRow();
                row.dataset.productId = item.product_id;
                row.insertCell(0).textContent = item.product_name;
                const qtyCell = row.insertCell(1);
                qtyCell.className = 'num';
                qtyCell.textContent = item.total_quantity;
                const amountCell = row.insertCell(2);
                amountCell.className = 'num';
                amountCell.textContent = formatCurrency(item.total_amount);
                const priceCell = row.insertCell(3);
                priceCell.className = 'num';
                priceCell.textContent = formatCurrency(item.current_price);
                const stock = item.stock_count === null ? t('unlimited') : String(item.stock_count);
                const stockCell = row.insertCell(4);
                stockCell.className = 'num';
                stockCell.textContent = stock;
                const availCell = row.insertCell(5);
                availCell.textContent = item.is_active ? t('yes') : t('no');
                availCell.classList.add(item.is_active ? 'status-active' : 'status-inactive');
            });

            // Right-click context menu on dashboard item rows
            tbody.addEventListener('contextmenu', function(e) {
                e.preventDefault();
                const row = e.target.closest('tr');
                if (!row) return;
                const productId = row.dataset.productId;
                showItemContextMenu(e.pageX, e.pageY, productId, row);
            });

            // Wire up export recap button
            const exportBtn = document.getElementById('export-recap-btn-dashboard');
            if (exportBtn) {
                exportBtn.onclick = () => exportRecapCsv();
            }
        } catch (e) {
            console.error('Dashboard load failed:', e);
        }
    }

    async function exportRecapCsv() {
        try {
            const response = await fetch(`${API_BASE}/orders/report/export-csv?db=${db}`, {
                method: 'GET',
            });
            if (!response.ok) {
                throw new Error('Export failed');
            }
            const csvText = await response.text();
            const blob = new Blob([csvText], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'party-recap.csv';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (e) {
            showError(t('export_failed') + ': ' + (e.message || e));
        }
    }

    function showItemContextMenu(pageX, pageY, productId, row) {
        // Remove any existing context menu
        const existing = document.getElementById('item-context-menu');
        if (existing) existing.remove();

        const menu = document.createElement('div');
        menu.id = 'item-context-menu';
        menu.className = 'admin-context-menu';
        menu.style.left = pageX + 'px';
        menu.style.top = pageY + 'px';

        const makeItem = (label, onclick) => {
            const item = document.createElement('div');
            item.textContent = label;
            item.className = 'context-menu-item';
                        item.onclick = () => { menu.remove(); onclick(); };
            return item;
        };

        menu.appendChild(makeItem('Edit Price', () => editItemPrice(productId, row)));
        menu.appendChild(makeItem('Set Available', () => setItemAvailability(productId, true, row)));
        menu.appendChild(makeItem('Set Unavailable', () => setItemAvailability(productId, false, row)));

        document.body.appendChild(menu);

        const closeMenu = () => { menu.remove(); document.removeEventListener('click', closeMenu); };
        setTimeout(() => document.addEventListener('click', closeMenu), 0);
    }

    async function editItemPrice(productId, row) {
        const currentPriceCell = row.cells[3];
        const currentPrice = parseFloat(currentPriceCell.textContent.replace(/[€$]/, ''));
        const newPriceStr = await promptDialog(t('edit_price'), t('enter_new_price'),
            String(currentPrice), {type: 'number', inputmode: 'decimal', help: t('invalid_price')});
        if (newPriceStr === null) return;
        const newPrice = parseFloat(newPriceStr);
        if (isNaN(newPrice) || newPrice < 0) {
            showError(t('invalid_price'));
            return;
        }
        try {
            await fetchJSON(`${API_BASE}/products/products/${productId}?db=${db}`, {
                method: 'PUT',
                body: JSON.stringify({ price: newPrice })
            });
            currentPriceCell.textContent = formatCurrency(newPrice);
        } catch (e) {
            showError(t('price_update_failed') + ': ' + (e.message || e));
        }
    }

    async function setItemAvailability(productId, available, row) {
        try {
            await fetchJSON(`${API_BASE}/products/products/${productId}?db=${db}`, {
                method: 'PUT',
                body: JSON.stringify({ is_active: available ? 1 : 0 })
            });
            const availCell = row.cells[5];
            availCell.textContent = available ? t('yes') : t('no');
            availCell.className = available ? 'status-active' : 'status-inactive';
        } catch (e) {
            showError(t('availability_update_failed') + ': ' + (e.message || e));
        }
    }
    
    // === Products ===
    let allTags = [];
    let allSections = [];
    let selectedProductIds = [];

    async function loadProducts() {
        try {
            // Build filter query params
            const params = new URLSearchParams();
            const search = document.getElementById('product-search').value.trim();
            if (search) params.set('search', search);

            const sectionId = document.getElementById('filter-section').value;
            if (sectionId) params.set('section_id', sectionId);

            const subsectionId = document.getElementById('filter-subsection').value;
            if (subsectionId) params.set('subsection_id', subsectionId);

            const tagId = document.getElementById('filter-tag').value;
            if (tagId) params.set('tag_ids', tagId);

            const isActive = document.getElementById('filter-active').value;
            if (isActive) params.set('is_active', isActive);

            let products;
            if (params.toString()) {
                products = await fetchJSON(`${API_BASE}/products/search?db=${db}&${params.toString()}`);
            } else {
                products = await fetchJSON(`${API_BASE}/products/all?db=${db}`);
            }

            const tbody = document.querySelector('#products-table tbody');
            tbody.innerHTML = '';
            selectedProductIds = [];

            products.forEach(p => {
                const row = tbody.insertRow();
                row.dataset.productId = p.id;

                // Checkbox cell
                const checkboxCell = row.insertCell(0);
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.className = 'product-checkbox';
                cb.value = p.id;
                cb.addEventListener('change', updateBulkEditBar);
                checkboxCell.appendChild(cb);

                row.insertCell(1).textContent = p.name;
                const priceCell = row.insertCell(2);
                priceCell.className = 'num';
                priceCell.textContent = formatCurrency(p.price);
                row.insertCell(3).textContent = `${p.section_name} > ${p.subsection_name}`;

                // Tags cell
                const tagsCell = row.insertCell(4);
                if (p.tags && p.tags.length > 0) {
                    const tagsHtml = p.tags.map(tag =>
                        `<span class="tag-badge" style="background-color: ${escapeHtml(tag.color || '#136f55')};color: ${readableTextColor(tag.color || '#136f55')}">${escapeHtml(tag.name)}</span>`
                    ).join('');
                    tagsCell.innerHTML = tagsHtml;
                } else {
                    tagsCell.textContent = t('no_tags');
                    tagsCell.classList.add('muted-text');
                }

                const stockCell = row.insertCell(5);
                stockCell.className = 'num';
                stockCell.textContent = p.stock_count === null ? t('unlimited') : p.stock_count;
                const statusCell = row.insertCell(6);
                statusCell.textContent = p.is_active ? t('active') : t('inactive');
                statusCell.classList.add(p.is_active ? 'status-active' : 'status-inactive');

                const actionsCell = row.insertCell(7);
                const actionsDiv = document.createElement('div');
                actionsDiv.className = 'product-actions';
                actionsCell.appendChild(actionsDiv);
                
                const editBtn = document.createElement('button');
                editBtn.textContent = t('edit');
                editBtn.className = 'btn-secondary btn-sm';
                editBtn.type = 'button';
                editBtn.onclick = () => editProduct(p);
                actionsDiv.appendChild(editBtn);

                const delBtn = document.createElement('button');
                delBtn.textContent = t('delete');
                delBtn.className = 'btn-ghost-danger btn-sm';
                delBtn.type = 'button';
                delBtn.onclick = () => deleteProduct(p.id, p.name);
                actionsDiv.appendChild(delBtn);
            });

            // Reset select-all checkbox
            const selectAll = document.getElementById('select-all-products');
            if (selectAll) selectAll.checked = false;
        } catch (e) {
            console.error('Products load failed:', e);
        }
    }

    async function editProduct(product) {
        // Get sections and subsections for the dropdown
        const sections = await fetchJSON(`${API_BASE}/products/?db=${db}`);

        // Build section > subsection options
        let sectionOptions = '<option value="">' + t('select_section_option') + '</option>';
        let subsectionOptions = '<option value="">' + t('select_subsection_option') + '</option>';

        sections.forEach(section => {
            sectionOptions += `<option value="${section.id}" ${section.id == product.section_id ? 'selected' : ''}>${escapeHtml(section.name)}</option>`;
        });

        // Get subsections for the product's section
        if (product.section_id) {
            const matchingSection = sections.find(s => s.id == product.section_id);
            if (matchingSection && matchingSection.subsections) {
                matchingSection.subsections.forEach(sub => {
                    subsectionOptions += `<option value="${sub.id}" ${sub.id == product.subsection_id ? 'selected' : ''}>${escapeHtml(sub.name)}</option>`;
                });
            }
        }

        const html = `
            <div class="form-group">
                <label>${t('name_label')}:</label>
                <input type="text" id="edit-product-name" value="${escapeHtml(product.name)}">
            </div>
            <div class="form-group">
                <label>${t('price_label')}:</label>
                <input type="number" id="edit-product-price" value="${product.price}" step="0.01">
            </div>
            <div class="form-group">
                <label>${t('section_label')}:</label>
                <select id="edit-product-section">${sectionOptions}</select>
            </div>
            <div class="form-group">
                <label>${t('subsection_label')}:</label>
                <select id="edit-product-subsection">${subsectionOptions}</select>
            </div>
            <div class="form-group">
                <label>${t('sku_label')}:</label>
                <input type="text" id="edit-product-sku" value="${escapeHtml(product.sku || '')}">
            </div>
            <div class="form-group">
                <label>${t('stock_label')}:</label>
                <input type="number" id="edit-product-stock" value="${product.stock_count === null ? '' : product.stock_count}">
            </div>
            <div class="form-group">
                <label class="checkbox-label">
                    <input type="checkbox" id="edit-product-active" value="1" ${product.is_active ? 'checked' : ''}>
                    Active (visible on POS)
                </label>
            </div>
        `;

        // Use onConfirm to collect form values BEFORE the dialog overlay is
        // removed from the DOM (showDialog destroys the overlay before
        // resolving, so reading values via getElementById afterwards returns null).
        let formData = null;
        const onConfirm = function() {
            formData = {
                name: document.getElementById('edit-product-name').value,
                price: parseFloat(document.getElementById('edit-product-price').value),
                sectionId: document.getElementById('edit-product-section').value,
                subsectionId: document.getElementById('edit-product-subsection').value,
                sku: document.getElementById('edit-product-sku').value || null,
                stock: document.getElementById('edit-product-stock').value ? parseInt(document.getElementById('edit-product-stock').value) : null,
                isActive: document.getElementById('edit-product-active').checked ? 1 : 0
            };
            if (!formData.name || isNaN(formData.price)) {
                showError(t('name_price_required'));
                return false;
            }
        };

        const confirmed = await showDialog(t('edit_product'), html, t('save'), onConfirm);
        if (!confirmed || !formData) return;

        try {
            const sectionId = formData.sectionId;
            const subsectionId = formData.subsectionId;
            await fetchJSON(`${API_BASE}/products/products/${product.id}?db=${db}`, {
                method: 'PUT',
                body: JSON.stringify({
                    name: formData.name,
                    price: formData.price,
                    section_id: sectionId ? parseInt(sectionId) : null,
                    subsection_id: subsectionId ? parseInt(subsectionId) : null,
                    sku: formData.sku,
                    stock: formData.stock,
                    is_active: formData.isActive
                })
            });
            loadProducts();
        } catch (e) {
            showError(t('product_update_failed') + ': ' + (e.message || e));
        }
    }

    async function deleteProduct(productId, productName) {
        const ok = await confirmDialog(t('delete_product'),
            productName + ' — ' + t('delete_product_confirm'), t('delete'), true);
        if (!ok) return;
        try {
            await fetchJSON(`${API_BASE}/products/products/${productId}?db=${db}`, { method: 'DELETE' });
            loadProducts();
        } catch(e) {
            showError(t('product_delete_failed') + ': ' + (e.message || e));
        }
    }

    // === CSV Import ===
    // Parse CSV text into 2D array of rows (handles quoted fields)
    function parseCsv(text) {
        const rows = [];
        let current = [];
        let field = '';
        let inQuotes = false;
        for (let i = 0; i < text.length; i++) {
            const char = text[i];
            const next = text[i + 1];
            if (inQuotes) {
                if (char === '"') {
                    if (next === '"') {
                        field += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    field += char;
                }
            } else {
                if (char === '"') {
                    inQuotes = true;
                } else if (char === ',') {
                    current.push(field);
                    field = '';
                } else if (char === '\n') {
                    current.push(field);
                    rows.push(current);
                    current = [];
                    field = '';
                } else if (char === '\r') {
                    // Handle \r\n — skip \r, \n handles the line break
                    continue;
                } else {
                    field += char;
                }
            }
        }
        // Don't forget the last field/row
        current.push(field);
        if (current.length > 1 || current[0] !== '') {
            rows.push(current);
        }
        return { lines: rows };
    }

    async function importCsv() {
        const csvText = await showCsvImportDialog();
        if (csvText === null) return; // Cancelled

        // Parse CSV into JSON rows (handles quoted fields with embedded commas/newlines)
        const result = parseCsv(csvText);
        if (result.lines.length < 2) {
            showError(t('csv_header_required'));
            return;
        }

        const headers = result.lines[0].map(h => h.trim().toLowerCase());
        // Validate required columns
        const requiredCols = ['section', 'name', 'price'];
        const missingCols = requiredCols.filter(c => !headers.includes(c));
        if (missingCols.length > 0) {
            showError(t('csv_missing_columns') + ': ' + missingCols.join(', ') +
                  '\n\n' + t('csv_expected_columns'));
            return;
        }
        // Warn about unrecognized columns
        const knownCols = ['section', 'subsection', 'name', 'price', 'sku', 'stock_count', 'tags'];
        const unknownCols = headers.filter(h => !knownCols.includes(h));
        if (unknownCols.length > 0) {
            console.warn('Unknown CSV columns ignored:', unknownCols.join(', '));
        }

        const rows = [];
        const errors = [];
        for (let i = 1; i < result.lines.length; i++) {
            const values = result.lines[i].map(v => v.trim());
            if (values.length !== headers.length) {
                errors.push('Row ' + (i + 1) + ': expected ' + headers.length +
                            ' columns, got ' + values.length);
                continue;
            }
            const row = {};
            headers.forEach((h, idx) => {
                row[h] = values[idx];
            });
            // Validate price is numeric
            if (row.price && isNaN(parseFloat(row.price))) {
                errors.push('Row ' + (i + 1) + ': price "' + row.price + '" is not a valid number');
                continue;
            }
            // Validate stock_count if present
            if (row.stock_count !== undefined && row.stock_count !== '' &&
                isNaN(parseInt(row.stock_count))) {
                errors.push('Row ' + (i + 1) + ': stock_count "' + row.stock_count + '" is not a valid number');
                continue;
            }
            rows.push(row);
        }

        if (errors.length > 0) {
            const message = errors.slice(0, 10).join(' · ') +
                (errors.length > 10 ? ' · … ' + (errors.length - 10) : '') +
                ' — ' + t('import_errors_confirm');
            const ok = await confirmDialog(t('import_errors'), message, t('confirm'));
            if (!ok) return;
        }

        if (rows.length === 0) {
            showError(t('csv_no_valid_rows'));
            return;
        }

        try {
            const result = await fetchJSON(`${API_BASE}/products/import-csv?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ rows: rows })
            });
            showSuccess(result.message);
            loadProducts();
        } catch(e) {
            showError(t('import_failed') + ': ' + (e.message || e));
        }
    }

    function showCsvImportDialog() {
        const html = `
            <p class="muted-text">
                ${t('csv_import_help')}
                ${t('csv_expected_columns')}
            </p>
            <input type="file" id="csv-file-input" accept=".csv,.txt" class="form-control" style="margin-bottom: 10px;">
            <p class="muted-text" style="font-size: 11px;">${t('csv_or_paste')}</p>
            <textarea id="csv-input" class="form-control textarea-import"></textarea>
        `;
        // Read file/textarea value in onConfirm callback (runs before overlay is removed)
        let csvText = null;
        const onConfirm = async function() {
            // Check if a file was selected
            const fileInput = document.getElementById('csv-file-input');
            if (fileInput && fileInput.files && fileInput.files.length > 0) {
                csvText = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = e => resolve(e.target.result);
                    reader.onerror = reject;
                    reader.readAsText(fileInput.files[0]);
                });
            } else {
                // Fall back to pasted text
                csvText = document.getElementById('csv-input').value.trim();
            }
            if (!csvText) {
                showError(t('csv_select_file'));
                return false; // Don't close the dialog
            }
        };
        return new Promise((resolve) => {
            showDialog(t('csv_import'), html, t('import'), onConfirm).then(confirmed => {
                if (confirmed && csvText !== null) {
                    resolve(csvText);
                } else {
                    resolve(null);
                }
            });
        });
    }

    // === CSV Export ===
    async function exportCsv() {
        try {
            const data = await fetchJSON(`${API_BASE}/products/export?db=${db}`);
            const csv = data.csv;
            const filename = data.filename;

            // Build a data URL for the CSV
            const dataUrl = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);

            // Try the anchor download approach (works in browsers)
            // In pywebview GTK, this may trigger the browser's download/save dialog
            const a = document.createElement('a');
            a.href = dataUrl;
            a.download = filename;
            a.style.display = 'none';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);

            // Clean up
            setTimeout(() => {
                URL.revokeObjectURL(dataUrl);
            }, 5000);
        } catch(e) {
            showError(t('export_failed') + ': ' + (e.message || e));
        }
    }

    // === Parties ===
    let selectedParty = null;

    async function loadParties() {
        try {
            const parties = await fetchJSON(`${API_BASE}/parties/?db=${db}`);
            const tbody = document.querySelector('#parties-table tbody');
            tbody.innerHTML = '';
            selectedParty = null;

            parties.forEach(p => {
                const row = tbody.insertRow();
                row.dataset.partyName = p.name;

                const nameCell = row.insertCell(0);
                nameCell.textContent = p.name;

                const dateCell = row.insertCell(1);
                dateCell.textContent = p.modified || '';

                const actionsCell = row.insertCell(2);
                const actionsDiv = document.createElement('div');
                actionsDiv.className = 'product-actions';

                // Duplicate button
                const dupBtn = document.createElement('button');
                dupBtn.textContent = t('duplicate');
                dupBtn.className = 'btn-secondary btn-sm';
                dupBtn.type = 'button';
                dupBtn.onclick = () => duplicateParty(p.name);
                actionsDiv.appendChild(dupBtn);

                // Delete button
                const delBtn = document.createElement('button');
                delBtn.textContent = t('delete');
                delBtn.className = 'btn-ghost-danger btn-sm';
                delBtn.type = 'button';
                delBtn.onclick = () => deleteParty(p.name);
                actionsDiv.appendChild(delBtn);

                // Row click to select
                row.addEventListener('click', () => {
                    selectedParty = p.name;
                    // Highlight selected row
                    document.querySelectorAll('#parties-table tbody tr').forEach(r => r.classList.remove('selected-party'));
                    row.classList.add('selected-party');
                });

                actionsCell.appendChild(actionsDiv);
            });

            // Wire up section-level buttons
            const sectionDupBtn = document.getElementById('duplicate-party-btn');
            if (sectionDupBtn) {
                sectionDupBtn.onclick = () => {
                    if (!selectedParty) {
                        showError(t('select_party_duplicate'));
                        return;
                    }
                    duplicateParty(selectedParty);
                };
            }

            const exportBtn = document.getElementById('export-recap-btn-party');
            if (exportBtn) {
                exportBtn.onclick = () => exportPartyRecapCsv(selectedParty);
            }
        } catch (e) {
            console.error('Parties load failed:', e);
        }
    }

    async function duplicateParty(partyName) {
        // Fetch the original party's settings to pre-fill dates
        let origStartDate = '';
        let origEndDate = '';
        try {
            const settings = await fetchJSON(`${API_BASE}/parties/${encodeURIComponent(partyName)}/settings?db=${db}`);
            origStartDate = settings.start_date || '';
            origEndDate = settings.end_date || '';
        } catch(e) {
            // If we can't fetch settings, just use empty dates
            console.warn('Could not fetch party settings for dates:', e);
        }

        // Guess a default new name: append " (copy)" if not already a copy
        let defaultName = partyName;
        if (!defaultName.match(/\(copy\)/i)) {
            defaultName = partyName + ' (copy)';
        }

        const html = `
            <div class="form-group">
                <label>${t('new_party_name_label')}:</label>
                <input type="text" id="dup-party-name" class="form-control" value="${defaultName}">
            </div>
            <div class="form-group">
                <label>${t('start_date_label')}:</label>
                <input type="date" id="dup-party-start-date" class="form-control" value="${origStartDate}">
            </div>
            <div class="form-group">
                <label>${t('end_date_optional_label')}:</label>
                <input type="date" id="dup-party-end-date" class="form-control" value="${origEndDate}">
            </div>
        `;

        // Read form values in onConfirm callback (runs before overlay is removed)
        let formData = null;

        const onConfirm = function() {
            formData = {
                name: document.getElementById('dup-party-name').value.trim(),
                startDate: document.getElementById('dup-party-start-date').value,
                endDate: document.getElementById('dup-party-end-date').value
            };
            if (!formData.name) {
                showError(t('party_name_required'));
                return false;
            }
        };

        const confirmed = await showDialog(t('duplicate') + ' ' + t('group_party'), html, t('duplicate'), onConfirm);
        if (!confirmed || !formData) return;

        try {
            await fetchJSON(`${API_BASE}/parties/${encodeURIComponent(partyName)}/duplicate?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    name: formData.name,
                    start_date: formData.startDate || null,
                    end_date: formData.endDate || null
                })
            });
            loadParties();
        } catch (e) {
            showError(t('duplicate_party_failed') + ': ' + (e.message || e));
        }
    }

    async function exportPartyRecapCsv(partyName) {
        if (!partyName) {
            showError(t('select_party_export'));
            return;
        }
        try {
            const response = await fetch(`${API_BASE}/parties/${encodeURIComponent(partyName)}/recap?db=${db}`, {
                method: 'GET',
            });
            if (!response.ok) {
                throw new Error('Export failed');
            }
            const csvText = await response.text();
            const blob = new Blob([csvText], { type: 'text/csv' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${partyName}-recap.csv`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (e) {
            showError(t('export_failed') + ': ' + (e.message || e));
        }
    }
    
    async function deleteParty(partyName) {
        const ok = await confirmDialog(t('delete_party'),
            partyName + ' — ' + t('delete_party_confirm'), t('delete'), true);
        if (!ok) return;
        try {
            await fetch(`${API_BASE}/parties/${partyName}?db=${db}`, { method: 'DELETE' });
            loadParties();
        } catch (e) {
            showError(t('delete_party_failed'));
        }
    }
    
    // === Operators ===
    async function loadOperators() {
        try {
            const operators = await fetchJSON(`${API_BASE}/auth/operators?db=${db}`);
            const tbody = document.querySelector('#operators-table tbody');
            tbody.innerHTML = '';
            
            operators.forEach(op => {
                const row = tbody.insertRow();
                row.insertCell(0).textContent = op.name;
                row.insertCell(1).textContent = op.role === 'admin' ? 'Admin' : 'Operator';
                row.insertCell(2).textContent = '****';
                const actionsCell = row.insertCell(3);
                const resetBtn = document.createElement('button');
                resetBtn.textContent = t('reset_pin');
                resetBtn.className = 'btn-secondary btn-sm';
                resetBtn.type = 'button';
                resetBtn.onclick = () => resetOperatorPin(op.id);
                actionsCell.appendChild(resetBtn);
            });
        } catch (e) {
            console.error('Operators load failed:', e);
        }
    }
    
    async function resetOperatorPin(operatorId) {
        const newPin = await promptDialog(t('reset_pin'), t('new_pin'), '',
            {inputmode: 'numeric', maxlength: 4, help: t('pin_help')});
        if (newPin === null) return;
        if (!/^\d{4}$/.test(newPin)) {
            showError(t('pin_help'));
            return;
        }
        
        try {
            await fetchJSON(`${API_BASE}/auth/operators/${operatorId}/reset-pin?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ pin: newPin })
            });
            loadOperators();
        } catch (e) {
            showError(apiErrorMessage(e, t('reset_pin_failed')));
        }
    }
    

    async function loadDiagnostics() {
        const box = document.getElementById('diagnostics-box');
        if (!box) return;
        try {
            const d = await fetchJSON(`${API_BASE}/parties/diagnostics`);
            const row = (label, value) =>
                `<div class="diagnostic-row"><span>${label}</span><strong>${value}</strong></div>`;
            box.innerHTML =
                row(t('version_label'), escapeHtml(d.version)) +
                row(t('data_dir_label'), '<code>' + escapeHtml(d.data_dir) + '</code>') +
                row(t('disk_free_label'), d.disk_free_mb + ' MB') +
                row(t('parties_count'), d.parties) +
                row(t('snapshots_count'), d.snapshots) +
                row(t('screens_label'), d.connected_screens) +
                row(t('db_writable_label'), d.db_writable ? t('yes') : t('no'));
        } catch (e) {
            box.textContent = e.message || t('activity_failed');
        }
    }

    const diagnosticsRefresh = document.getElementById('diagnostics-refresh-btn');
    if (diagnosticsRefresh) diagnosticsRefresh.addEventListener('click', loadDiagnostics);

    // === Settings ===
    let partySwitchWired = false;
    async function loadSettings() {
        try {
            // Active party switcher (outside the settings form: it is
            // client state, not a party setting).
            const partySelect = document.getElementById('active-party-select');
            if (partySelect) {
                await loadPartyOptions(partySelect, db).catch(function() {});
                if (!partySwitchWired) {
                    partySwitchWired = true;
                    partySelect.addEventListener('change', function() {
                        if (partySelect.value && partySelect.value !== db) {
                            switchActiveParty(partySelect.value, db);
                        }
                    });
                }
            }
            const settings = await fetchJSON(`${API_BASE}/settings/?db=${db}`);
            const form = document.getElementById('settings-form');
            // Populate form fields
            for (const [key, value] of Object.entries(settings)) {
                const input = form.querySelector(`[name="${key}"]`);
                if (input) {
                    if (input.type === 'checkbox') {
                        // Checkboxes: value is '1' or '0'
                        input.checked = value == '1' || value === true;
                    } else if (input.type === 'select-one') {
                        // Find and select the option with matching value
                        const option = Array.from(input.options).find(o => o.value === value);
                        if (option) option.selected = true;
                    } else {
                        input.value = value;
                    }
                }
            }
            loadDiagnostics();
        } catch (e) {
            console.error('Settings load failed:', e);
        }
    }
    
    // === Tags Management ===
    async function loadTags() {
        try {
            // Load all tags
            const tags = await fetchJSON(`${API_BASE}/products/tags?db=${db}`);
            const tagList = document.getElementById('tag-list');
            tagList.innerHTML = '';

            tags.forEach(tag => {
                const div = document.createElement('div');
                div.className = 'tag-item';
                div.dataset.tagId = tag.id;
                div.innerHTML = `
                    <div class="tag-color-preview" style="background-color: ${escapeHtml(tag.color || '#3498db')};"></div>
                    <span class="tag-name">${escapeHtml(tag.name)}</span>
                    <span class="tag-bg-info">
                        bg: ${escapeHtml(tag.bg_color || 'none')} | text: ${escapeHtml(tag.text_color || 'default')}
                    </span>
                    <div class="tag-actions">
                        <button class="btn-secondary btn-sm" type="button" onclick="editTag(${tag.id})">${t('edit')}</button>
                        <button class="btn-ghost-danger btn-sm" type="button" onclick="deleteTag(${tag.id})">${t('delete')}</button>
                    </div>
                `;
                tagList.appendChild(div);
            });

            // Load products for assignment dropdown
            const sections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
            const productSelect = document.getElementById('product-select');
            productSelect.innerHTML = '<option value="">' + t('select_product_option') + '</option>';

            // Flatten all products from all sections/subsections
            for (const section of sections) {
                for (const sub of (section.subsections || [])) {
                    const products = await fetch(`${API_BASE}/products/${sub.id}/products?db=${db}`)
                        .then(r => r.json());
                    products.forEach(p => {
                        const opt = document.createElement('option');
                        opt.value = p.id;
                        opt.textContent = `${p.name} (${section.name} > ${sub.name})`;
                        productSelect.appendChild(opt);
                    });
                }
            }

            // Load tag select options
            const tagSelect = document.getElementById('tag-select');
            tagSelect.innerHTML = '<option value="">' + t('select_tag_option') + '</option>';
            tags.forEach(tag => {
                const opt = document.createElement('option');
                opt.value = tag.id;
                opt.textContent = tag.name;
                tagSelect.appendChild(opt);
            });

            // Setup product-select change handler
            productSelect.onchange = function() {
                const productId = this.value;
                if (productId) {
                    loadProductTags(productId);
                } else {
                    document.getElementById('product-tags-display').innerHTML = '';
                }
            };
        } catch (e) {
            console.error('Tags load failed:', e);
        }
    }

    async function loadProductTags(productId) {
        try {
            const productTags = await fetchJSON(`${API_BASE}/products/${productId}/tags?db=${db}`);
            const display = document.getElementById('product-tags-display');
            display.innerHTML = '<h3>' + t('current_tags') + '</h3>';
            if (productTags.length === 0) {
                display.innerHTML += '<p class="muted-text">' + t('no_tags_assigned') + '</p>';
            } else {
                productTags.forEach(tag => {
                    const span = document.createElement('span');
                    span.className = 'tag-badge';
                    span.style.backgroundColor = tag.color || '#136f55';
                    span.style.color = readableTextColor(tag.color || '#136f55');
                    span.textContent = tag.name;
                    const removeBtn = document.createElement('button');
                    removeBtn.type = 'button';
                    removeBtn.textContent = '×';
                    removeBtn.className = 'tag-remove';
                    removeBtn.setAttribute('aria-label', t('delete'));
                    removeBtn.onclick = () => removeProductTag(productId, tag.id);
                    span.appendChild(removeBtn);
                    display.appendChild(span);
                });
            }
        } catch (e) {
            console.error('Failed to load product tags:', e);
        }
    }

    window.editTag = async function(tagId) {
        const tag = await fetchJSON(`${API_BASE}/products/tags/${tagId}?db=${db}`);
        if (!tag) return;

        const html = `
            <div class="form-group">
                <label for="tag-name">${escapeHtml(t('tag_name'))}</label>
                <input id="tag-name" class="form-control" value="${escapeHtml(tag.name)}">
            </div>
            <div class="form-group">
                <label for="tag-color">${escapeHtml(t('tag_badge'))}</label>
                <input id="tag-color" class="form-control" value="${escapeHtml(tag.color || '#3498db')}">
                <p class="form-help-text">${escapeHtml(t('tag_color_help'))}</p>
            </div>
            <div class="form-group">
                <label for="tag-bg">${escapeHtml(t('tag_background'))}</label>
                <input id="tag-bg" class="form-control" value="${escapeHtml(tag.bg_color || '')}">
                <p class="form-help-text">${escapeHtml(t('tag_bg_help'))}</p>
            </div>
            <div class="form-group">
                <label for="tag-text">${escapeHtml(t('tag_text'))}</label>
                <input id="tag-text" class="form-control" value="${escapeHtml(tag.text_color || '')}">
                <p class="form-help-text">${escapeHtml(t('tag_text_help'))}</p>
            </div>`;
        let values = null;
        const ok = await showDialog(t('edit_tag'), html, t('save'), function() {
            const name = document.getElementById('tag-name').value.trim();
            if (!name) {
                document.getElementById('tag-name').focus();
                return false;
            }
            values = {
                name: name,
                color: document.getElementById('tag-color').value.trim(),
                bg_color: document.getElementById('tag-bg').value.trim() || null,
                text_color: document.getElementById('tag-text').value.trim() || null
            };
            return true;
        });
        if (!ok || !values) return;

        await fetchJSON(`${API_BASE}/products/tags/${tagId}?db=${db}`, {
            method: 'PUT',
            body: JSON.stringify(values)
        });
        loadTags();
    };

    window.deleteTag = async function(tagId) {
        const ok = await confirmDialog(t('delete_tag'), t('delete_tag_confirm'),
            t('delete'), true);
        if (!ok) return;
        await fetchJSON(`${API_BASE}/products/tags/${tagId}?db=${db}`, { method: 'DELETE' });
        loadTags();
    };

    window.removeProductTag = async function(productId, tagId) {
        await fetchJSON(`${API_BASE}/products/${productId}/tags/${tagId}?db=${db}`, { method: 'DELETE' });
        loadProductTags(productId);
    };

    // === Event Handlers ===
    document.getElementById('add-product-btn').addEventListener('click', function() {
        addProductDialog();
    });

    async function addProductDialog() {
        // Fetch existing sections for the dropdown
        const sections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
        let sectionOptions = '<option value="">' + t('select_section_option') + '</option>';
        sectionOptions += '<option value="__new_section__">' + t('create_new_section_option') + '</option>';
        sections.forEach(section => {
            sectionOptions += `<option value="${section.id}">${escapeHtml(section.name)}</option>`;
        });
        
        let subsectionOptions = '<option value="">' + t('select_subsection_option') + '</option>';
        subsectionOptions += '<option value="__new_subsection__">' + t('create_new_subsection_option') + '</option>';
        
        const html = `
            <div class="form-group">
                <label>${t('name_label')}:</label>
                <input type="text" id="new-product-name" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('price_label')}:</label>
                <input type="number" id="new-product-price" step="0.01" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('section_label')}:</label>
                <select id="new-product-section" class="form-control">${sectionOptions}</select>
            </div>
            <div id="new-section-row" class="form-group hidden">
                <label>${t('new_section_label')}:</label>
                <input type="text" id="new-section-name" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('subsection_label')}:</label>
                <select id="new-product-subsection" class="form-control">${subsectionOptions}</select>
            </div>
            <div id="new-subsection-row" class="form-group hidden">
                <label>${t('new_subsection_label')}:</label>
                <input type="text" id="new-subsection-name" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('sku_label')}:</label>
                <input type="text" id="new-product-sku" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('stock_label')}:</label>
                <input type="number" id="new-product-stock" class="form-control">
            </div>
        `;

        // Read form values in onConfirm callback (runs before overlay is removed)
        let formData = null;
        
        const onConfirm = function() {
            const sectionSelect = document.getElementById('new-product-section');
            const subsectionSelect = document.getElementById('new-product-subsection');
            
            formData = {
                sectionId: sectionSelect.value,
                subsectionId: subsectionSelect.value,
                newSectionName: document.getElementById('new-section-name').value.trim(),
                newSubsectionName: document.getElementById('new-subsection-name').value.trim(),
                name: document.getElementById('new-product-name').value.trim(),
                price: parseFloat(document.getElementById('new-product-price').value),
                sku: document.getElementById('new-product-sku').value || null,
                stock: document.getElementById('new-product-stock').value ? parseInt(document.getElementById('new-product-stock').value) : null
            };
            
            if (!formData.name || isNaN(formData.price)) {
                showError(t('name_price_required'));
                return false; // Don't close the dialog
            }
        };
        
        // Create dialog and get the promise
        const dialogPromise = showDialog(t('add_new_product'), html, t('create'), onConfirm);
        
        // Attach handlers to dropdown elements (they exist in DOM now)
        const sectionSelectEl = document.getElementById('new-product-section');
        if (sectionSelectEl) {
            sectionSelectEl.onchange = async function() {
                const newSectionRow = document.getElementById('new-section-row');
                const newSectionInput = document.getElementById('new-section-name');
                if (this.value === '__new_section__') {
                    newSectionRow.classList.remove('hidden');
                    newSectionInput.required = true;
                } else {
                    newSectionRow.classList.add('hidden');
                    newSectionInput.required = false;
                    await updateSubsectionDropdown(this.value, document.getElementById('new-product-subsection').value);
                }
            };
        }
        
        const subsectionSelectEl = document.getElementById('new-product-subsection');
        if (subsectionSelectEl) {
            subsectionSelectEl.onchange = function() {
                const newSubsectionRow = document.getElementById('new-subsection-row');
                const newSubsectionInput = document.getElementById('new-subsection-name');
                if (this.value === '__new_subsection__') {
                    newSubsectionRow.classList.remove('hidden');
                    newSubsectionInput.required = true;
                } else {
                    newSubsectionRow.classList.add('hidden');
                    newSubsectionInput.required = false;
                }
            };
        }
        
        // Wait for user to confirm/cancel
        const confirmed = await dialogPromise;
        
        if (!confirmed || !formData) return;
        
        try {
            let sectionId = formData.sectionId;
            let subsectionId = formData.subsectionId;

            // Create new section if requested
            if (formData.sectionId === '__new_section__') {
                if (!formData.newSectionName) {
                    showError(t('section_name_required'));
                    return;
                }
                await fetchJSON(`${API_BASE}/products/sections?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({ name: formData.newSectionName })
                });
                const updatedSections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
                const newSection = updatedSections.find(s => s.name === formData.newSectionName);
                if (!newSection) {
                    showError(t('create_section_failed'));
                    return;
                }
                sectionId = newSection.id;
            }

            // Create new subsection if requested
            if (formData.subsectionId === '__new_subsection__') {
                if (!formData.newSubsectionName) {
                    showError(t('subsection_name_required'));
                    return;
                }
                const sid = parseInt(sectionId);
                if (!sid) {
                    showError(t('select_section_first'));
                    return;
                }
                await fetchJSON(`${API_BASE}/products/subsections?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({ section_id: sid, name: formData.newSubsectionName })
                });
                const updatedSections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
                const matchingSection = updatedSections.find(s => s.id == sid);
                const newSub = matchingSection ? matchingSection.subsections.find(s => s.name === formData.newSubsectionName) : null;
                if (!newSub) {
                    showError(t('create_subsection_failed'));
                    return;
                }
                subsectionId = newSub.id;
            }

            if (!sectionId || !subsectionId || formData.sectionId === '' || formData.subsectionId === '') {
                showError(t('section_subsection_required'));
                return;
            }

            await fetchJSON(`${API_BASE}/products/products?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    name: formData.name,
                    price: formData.price,
                    section_id: parseInt(sectionId),
                    subsection_id: parseInt(subsectionId),
                    sku: formData.sku,
                    stock: formData.stock
                })
            });
            loadProducts();
        } catch(e) {
            showError(t('create_product_failed') + ': ' + (e.message || e));
        }
    }


    // Helper: update subsection dropdown based on selected section
    async function updateSubsectionDropdown(sectionId, currentSubId) {
        const subSelect = document.getElementById('new-product-subsection');
        if (!subSelect) return;

        if (!sectionId) {
            subSelect.innerHTML = '<option value="">' + t('select_subsection_option') + '</option>';
            return;
        }

        const sections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
        const section = sections.find(s => s.id == sectionId);
        let options = '<option value="">' + t('select_subsection_option') + '</option>';
        options += '<option value="__new_subsection__">' + t('create_new_subsection_option') + '</option>';
        if (section && section.subsections) {
            section.subsections.forEach(sub => {
                const selected = sub.id == currentSubId ? ' selected' : '';
                options += `<option value="${sub.id}"${selected}>${escapeHtml(sub.name)}</option>`;
            });
        }
        subSelect.innerHTML = options;
    }

    document.getElementById('create-party-btn').addEventListener('click', async function() {
        const templates = await fetchJSON(`${API_BASE}/parties/templates?db=${db}`);
        
        // Build template options — always include the "no template" option
        let templateOptions = '<option value="__empty__">' + t('no_template_option') + '</option>';
        if (templates && templates.length > 0) {
            templates.forEach(t => {
                templateOptions += `<option value="${t.id}">${escapeHtml(t.name)}</option>`;
            });
        }
        
        const html = `
            <div class="form-group">
                <label>${t('party_name_label')}:</label>
                <input type="text" id="new-party-name" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('template_optional_label')}:</label>
                <select id="new-party-template" class="form-control">${templateOptions}</select>
            </div>
            <div class="form-group">
                <label>${t('start_date_label')}:</label>
                <input type="date" id="new-party-start-date" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('end_date_optional_label')}:</label>
                <input type="date" id="new-party-end-date" class="form-control">
            </div>
        `;

        // Read form values in onConfirm callback (runs before overlay is removed)
        let formData = null;

        const onConfirm = function() {
            formData = {
                name: document.getElementById('new-party-name').value.trim(),
                templateValue: document.getElementById('new-party-template').value,
                startDate: document.getElementById('new-party-start-date').value,
                endDate: document.getElementById('new-party-end-date').value
            };

            if (!formData.name) {
                showError(t('party_name_required'));
                return false; // Don't close the dialog
            }
        };

        const confirmed = await showDialog(t('create_new_party'), html, t('create'), onConfirm);
        if (!confirmed || !formData) return;

        try {
            if (formData.templateValue === '__empty__') {
                await fetchJSON(`${API_BASE}/parties/create-empty?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({
                        name: formData.name,
                        start_date: formData.startDate,
                        end_date: formData.endDate || null
                    })
                });
            } else {
                await fetchJSON(`${API_BASE}/parties/?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({
                        name: formData.name,
                        template_id: parseInt(formData.templateValue),
                        start_date: formData.startDate,
                        end_date: formData.endDate || null
                    })
                });
            }
            loadParties();
        } catch(e) {
            showError(t('create_party_failed') + ': ' + (e.message || e));
        }
    });

    // Wire up CSV import/export buttons
    document.getElementById('import-csv-btn').addEventListener('click', importCsv);
    document.getElementById('export-csv-btn').addEventListener('click', exportCsv);

    // Wire up CSV template download link
    const templateLink = document.getElementById('download-csv-template-btn');
    if (templateLink) {
        const templateCsv = 'section,subsection,name,price,sku,stock_count,tags\n"Drinks","Soft Drinks","Coca Cola",1.50,CC123,100,"Popular,Beverage"\n"Food","Snacks","Potato Chips",2.00,PC456,50,"Popular"\n';
        templateLink.href = 'data:text/csv;charset=utf-8,' + encodeURIComponent(templateCsv);
    }
    
    document.getElementById('add-operator-btn').addEventListener('click', async () => {
        const html = `
            <div class="form-group">
                <label for="operator-name">${escapeHtml(t('operator_name'))}</label>
                <input id="operator-name" class="form-control">
            </div>
            <div class="form-group">
                <label for="operator-pin">${escapeHtml(t('new_pin'))}</label>
                <input id="operator-pin" class="form-control" inputmode="numeric" maxlength="4">
                <p class="form-help-text">${escapeHtml(t('pin_help'))}</p>
            </div>`;
        let values = null;
        const ok = await showDialog(t('add_operator'), html, t('save'), function() {
            const name = document.getElementById('operator-name').value.trim();
            const pin = document.getElementById('operator-pin').value.trim();
            if (!name || !/^\d{4}$/.test(pin)) {
                document.getElementById(name ? 'operator-pin' : 'operator-name').focus();
                return false;
            }
            values = {name, pin, role: 'operator'};
            return true;
        });
        if (!ok || !values) return;
        try {
            await fetchJSON(`${API_BASE}/auth/operators?db=${db}`, {
                method: 'POST',
                body: JSON.stringify(values)
            });
            loadOperators();
        } catch (e) {
            showError(apiErrorMessage(e, t('create_operator_failed')));
        }
    });
    
    document.getElementById('settings-form').addEventListener('submit', function(e) {
        e.preventDefault();
        const formData = new FormData(this);
        const settings = {};
        
        // Handle regular inputs and selects
        for (const [key, value] of formData.entries()) {
            settings[key] = value;
        }
        
        // Handle checkboxes — set to '0' if unchecked
        const checkboxes = this.querySelectorAll('input[type="checkbox"]');
        checkboxes.forEach(cb => {
            if (!cb.checked) {
                settings[cb.name] = '0';
            } else if (cb.value !== 'on') {
                settings[cb.name] = cb.value;
            }
        });
        
        fetchJSON(`${API_BASE}/settings/?db=${db}`, {
            method: 'POST',
            body: JSON.stringify(settings)
        }).then(() => {
            showSuccess(t('settings_saved'));
            // Go back to dashboard after saving
            sections.forEach(s => s.classList.remove('active'));
            document.getElementById('admin-dashboard').classList.add('active');
            navLinks.forEach(l => {
                l.classList.remove('active');
                l.removeAttribute('aria-current');
            });
            const dashboardLink = document.querySelector('.admin-nav a[data-section="dashboard"]');
            if (dashboardLink) {
                dashboardLink.classList.add('active');
                dashboardLink.setAttribute('aria-current', 'page');
            }
        }).catch(err => {
            showError(t('save_settings_failed') + ': ' + err);
        });
    });

    document.getElementById('test-print-btn').addEventListener('click', async function() {
        try {
            const station = (typeof getStation === 'function') ? getStation() : '';
            const r = await fetchJSON(`${API_BASE}/printer/test?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({station: station})
            });
            showSuccess(t('test_print_ok') + ' (' + r.device + ')');
        } catch (err) {
            showError(t('printer_failed') + ': ' + (err.message || err));
        }
    });

    document.getElementById('detect-baud-btn').addEventListener('click', async function() {
        const pathInput = document.querySelector('#settings-form [name="printer_path"]');
        const baudSelect = document.querySelector('#settings-form [name="printer_baud"]');
        const path = (pathInput && pathInput.value.trim()) || '';
        if (!path) {
            showError(t('printer_path_first'));
            return;
        }
        this.disabled = true;
        try {
            const r = await fetchJSON(`${API_BASE}/printer/detect?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({path})
            });
            let opt = Array.from(baudSelect.options).find(o => o.value === String(r.baud));
            if (!opt) {
                opt = document.createElement('option');
                opt.value = String(r.baud);
                opt.textContent = String(r.baud);
                baudSelect.appendChild(opt);
            }
            baudSelect.value = String(r.baud);
            showSuccess(t('detect_baud_ok') + ': ' + r.baud);
        } catch (err) {
            showError(t('printer_failed') + ': ' + (err.message || err));
        } finally {
            this.disabled = false;
        }
    });

    // === Tag Button Handlers ===
    document.getElementById('create-tag-btn').addEventListener('click', async function() {
        const name = document.getElementById('new-tag-name').value.trim();
        const color = document.getElementById('new-tag-color').value;
        const bgColor = document.getElementById('new-tag-bg-color').value;
        const textColor = document.getElementById('new-tag-text-color').value;

        if (!name) {
            showError(t('tag_name_required'));
            return;
        }

        try {
            await fetchJSON(`${API_BASE}/products/tags?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    name: name,
                    color: color,
                    bg_color: bgColor === '#ffffff' ? null : bgColor,
                    text_color: textColor === '#333333' ? null : textColor
                })
            });
            // Clear inputs
            document.getElementById('new-tag-name').value = '';
            document.getElementById('new-tag-color').value = '#3498db';
            document.getElementById('new-tag-bg-color').value = '#ffffff';
            document.getElementById('new-tag-text-color').value = '#333333';
            // Refresh tag list
            loadTags();
        } catch(e) {
            showError(t('create_tag_failed') + ': ' + (e.message || e));
        }
    });

    document.getElementById('assign-tag-btn').addEventListener('click', async function() {
        const productId = document.getElementById('product-select').value;
        const tagId = document.getElementById('tag-select').value;

        if (!productId || !tagId) {
            showError(t('select_product_and_tag'));
            return;
        }

        try {
            await fetchJSON(`${API_BASE}/products/${productId}/tags?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ tag_id: parseInt(tagId) })
            });
            loadProductTags(productId);
        } catch(e) {
            showError(t('assign_tag_failed') + ': ' + e);
        }
    });

    // === Filter Event Listeners ===
    // Populate section filter dropdown
    async function populateFilterDropdowns() {
        try {
            allSections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
            const sectionFilter = document.getElementById('filter-section');
            sectionFilter.innerHTML = '<option value="">All Sections</option>';
            allSections.forEach(s => {
                const opt = document.createElement('option');
                opt.value = s.id;
                opt.textContent = s.name;
                sectionFilter.appendChild(opt);
            });

            // Populate tag filter dropdown
            allTags = await fetchJSON(`${API_BASE}/products/tags?db=${db}`);
            const tagFilter = document.getElementById('filter-tag');
            tagFilter.innerHTML = '<option value="">All Tags</option>';
            allTags.forEach(t => {
                const opt = document.createElement('option');
                opt.value = t.id;
                opt.textContent = t.name;
                tagFilter.appendChild(opt);
            });
        } catch (e) {
            console.error('Failed to populate filter dropdowns:', e);
        }
    }

    // Section filter change → populate subsections
    document.getElementById('filter-section').addEventListener('change', function() {
        const subsectionFilter = document.getElementById('filter-subsection');
        const sectionId = this.value;
        subsectionFilter.innerHTML = '<option value="">All Subsections</option>';
        if (sectionId) {
            const section = allSections.find(s => s.id == sectionId);
            if (section && section.subsections) {
                section.subsections.forEach(sub => {
                    const opt = document.createElement('option');
                    opt.value = sub.id;
                    opt.textContent = sub.name;
                    subsectionFilter.appendChild(opt);
                });
            }
        }
        loadProducts();
    });

    // Subsection filter change → reload
    document.getElementById('filter-subsection').addEventListener('change', loadProducts);

    // Tag filter change → reload
    document.getElementById('filter-tag').addEventListener('change', loadProducts);

    // Active filter change → reload
    document.getElementById('filter-active').addEventListener('change', loadProducts);

    // Search input with debounce
    let searchDebounceTimer;
    document.getElementById('product-search').addEventListener('input', function() {
        clearTimeout(searchDebounceTimer);
        searchDebounceTimer = setTimeout(() => loadProducts(), 300);
    });

    // Clear filters button
    document.getElementById('clear-filters-btn').addEventListener('click', function() {
        document.getElementById('product-search').value = '';
        document.getElementById('filter-section').value = '';
        document.getElementById('filter-subsection').innerHTML = '<option value="">All Subsections</option>';
        document.getElementById('filter-tag').value = '';
        document.getElementById('filter-active').value = '';
        loadProducts();
    });

    // === Select All Checkbox ===
    document.getElementById('select-all-products').addEventListener('change', function() {
        const checkboxes = document.querySelectorAll('.product-checkbox');
        checkboxes.forEach(cb => {
            cb.checked = this.checked;
            if (this.checked) {
                if (!selectedProductIds.includes(parseInt(cb.value))) {
                    selectedProductIds.push(parseInt(cb.value));
                }
            } else {
                selectedProductIds = selectedProductIds.filter(id => id !== parseInt(cb.value));
            }
        });
        updateBulkEditBar();
    });

    // === Bulk Edit Bar ===
    function updateBulkEditBar() {
        const checkboxes = document.querySelectorAll('.product-checkbox:checked');
        selectedProductIds = Array.from(checkboxes).map(cb => parseInt(cb.value));
        const count = selectedProductIds.length;
        document.getElementById('bulk-selected-count').textContent = `${count} ${t('selected')}`;
        document.getElementById('bulk-edit-bar').style.display = count > 0 ? 'flex' : 'none';
    }

    // Clear selection button
    document.getElementById('bulk-clear-selection').addEventListener('click', function() {
        selectedProductIds = [];
        document.querySelectorAll('.product-checkbox').forEach(cb => cb.checked = false);
        const selectAll = document.getElementById('select-all-products');
        if (selectAll) selectAll.checked = false;
        document.getElementById('bulk-edit-bar').style.display = 'none';
    });

    // Bulk Edit Attributes button
    document.getElementById('bulk-edit-btn').addEventListener('click', async function() {
        if (selectedProductIds.length === 0) {
            showError(t('no_products_selected'));
            return;
        }
        const updates = await showBulkEditDialog();
        if (!updates || Object.keys(updates).length === 0) return;

        try {
            const result = await fetchJSON(`${API_BASE}/products/products/bulk?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    product_ids: selectedProductIds,
                    updates: updates
                })
            });
            showSuccess(result.message);
            loadProducts();
        } catch (e) {
            showError(t('bulk_update_failed') + ': ' + (e.message || e));
        }
    });

    // Bulk Mark Active/Inactive
    document.getElementById('bulk-active-btn').addEventListener('click', async function() {
        if (selectedProductIds.length === 0) return;
        const okActive = await confirmDialog(t('bulk_activate'),
            selectedProductIds.length + ' · ' + t('bulk_available_confirm'), t('confirm'));
        if (!okActive) return;
        try {
            await fetchJSON(`${API_BASE}/products/products/bulk?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    product_ids: selectedProductIds,
                    updates: { is_active: true }
                })
            });
            loadProducts();
        } catch (e) {
            showError(t('update_failed') + ': ' + (e.message || e));
        }
    });

    document.getElementById('bulk-inactive-btn').addEventListener('click', async function() {
        if (selectedProductIds.length === 0) return;
        const okInactive = await confirmDialog(t('bulk_deactivate'),
            selectedProductIds.length + ' · ' + t('bulk_unavailable_confirm'), t('confirm'));
        if (!okInactive) return;
        try {
            await fetchJSON(`${API_BASE}/products/products/bulk?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    product_ids: selectedProductIds,
                    updates: { is_active: false }
                })
            });
            loadProducts();
        } catch (e) {
            showError(t('update_failed') + ': ' + (e.message || e));
        }
    });

    // Bulk Delete Products
    document.getElementById('bulk-delete-btn').addEventListener('click', async function() {
        if (selectedProductIds.length === 0) return;
        const okDelete = await confirmDialog(t('bulk_delete'),
            selectedProductIds.length + ' · ' + t('bulk_delete_confirm'), t('delete'), true);
        if (!okDelete) return;
        try {
            // Delete each product individually (API supports single-product DELETE)
            for (const productId of selectedProductIds) {
                await fetchJSON(`${API_BASE}/products/products/${productId}?db=${db}`, {
                    method: 'DELETE'
                });
            }
            showSuccess(t('deleted_products') + ': ' + selectedProductIds.length);
            selectedProductIds = [];
            document.getElementById('bulk-edit-bar').style.display = 'none';
            loadProducts();
        } catch(e) {
            showError(t('delete_products_failed') + ': ' + (e.message || e));
        }
    });

    // === Bulk Edit Dialog ===
    async function showBulkEditDialog() {
        // Fetch sections for dropdown
        await populateFilterDropdowns();

        let sectionOptions = '<option value="">' + t('no_change_option') + '</option>';
        allSections.forEach(section => {
            sectionOptions += `<option value="${section.id}">${escapeHtml(section.name)}</option>`;
        });

        let subsectionOptions = '<option value="">' + t('no_change_option') + '</option>';

        const html = `
            <div class="form-group">
                <label>${t('name_label')}:</label>
                <input type="text" id="bulk-name" placeholder="${t('leave_blank_keep')}" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('price_label')}:</label>
                <input type="number" id="bulk-price" step="0.01" placeholder="${t('leave_blank_keep')}" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('sku_label')}:</label>
                <input type="text" id="bulk-sku" placeholder="${t('leave_blank_keep')}" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('section_label')}:</label>
                <select id="bulk-section" class="form-control">${sectionOptions}</select>
            </div>
            <div class="form-group">
                <label>${t('subsection_label')}:</label>
                <select id="bulk-subsection" class="form-control">${subsectionOptions}</select>
            </div>
            <div class="form-group">
                <label>${t('stock_label')}:</label>
                <input type="number" id="bulk-stock" placeholder="${t('leave_blank_keep')}" class="form-control">
            </div>
            <div class="form-group">
                <label>${t('tags_label')}:</label>
                <select id="bulk-tags" multiple class="form-control form-control-multiselect">
                    ${allTags.map(t => `<option value="${t.id}">${escapeHtml(t.name)}</option>`).join('')}
                </select>
                <p class="form-help-text">Hold Ctrl/Cmd to select multiple. Leave unselected to keep existing tags.</p>
            </div>
        `;

        // Read form values in onConfirm callback (runs before overlay is removed)
        let updates = null;

        const onConfirm = function() {
            updates = {};

            const name = document.getElementById('bulk-name').value.trim();
            if (name) updates.name = name;

            const price = document.getElementById('bulk-price').value;
            if (price) updates.price = parseFloat(price);

            const sku = document.getElementById('bulk-sku').value.trim();
            if (sku) updates.sku = sku;

            const sectionId = document.getElementById('bulk-section').value;
            if (sectionId) {
                updates.section_id = parseInt(sectionId);
                const subsectionId = document.getElementById('bulk-subsection').value;
                if (subsectionId) updates.subsection_id = parseInt(subsectionId);
            }

            const stock = document.getElementById('bulk-stock').value;
            if (stock !== '') {
                updates.stock = parseInt(stock);
            }

            const selectedTagOpts = document.getElementById('bulk-tags').selectedOptions;
            if (selectedTagOpts.length > 0) {
                updates.tags = Array.from(selectedTagOpts).map(opt => parseInt(opt.value));
            }
        };

        const confirmed = await showDialog(t('bulk_edit'), html, t('apply_changes'), onConfirm);
        if (!confirmed || !updates) return null;

        return updates;
    }

    // === Assign Tags to Selected Products ===
    document.getElementById('bulk-assign-tags-btn').addEventListener('click', async function() {
        if (selectedProductIds.length === 0) {
            showError(t('no_products_selected'));
            return;
        }

        await populateFilterDropdowns();
        const tagOptions = allTags.map(t =>
            `<option value="${t.id}">${escapeHtml(t.name)}</option>`
        ).join('');

        const html = `
            <p>Select tags to assign to ${selectedProductIds.length} product(s):</p>
            <select id="bulk-assign-tags-select" multiple class="form-control form-control-multiselect">
                ${tagOptions}
            </select>
        `;

        let selectedTagIds = null;

        const onConfirm = function() {
            const selectedTagOpts = document.getElementById('bulk-assign-tags-select').selectedOptions;
            selectedTagIds = Array.from(selectedTagOpts).map(opt => parseInt(opt.value));
            if (selectedTagIds.length === 0) {
                showError(t('select_one_tag'));
                return false; // Don't close the dialog
            }
        };

        const confirmed = await showDialog(t('assign_tags_heading'), html, t('assign'), onConfirm);
        if (!confirmed || !selectedTagIds || selectedTagIds.length === 0) return;

        try {
            await fetchJSON(`${API_BASE}/products/products/bulk?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    product_ids: selectedProductIds,
                    updates: { tags: selectedTagIds }
                })
            });
            showSuccess(t('assigned_tags') + ': ' + selectedTagIds.length + ' / ' + selectedProductIds.length);
            loadProducts();
        } catch (e) {
            showError(t('assign_tags_failed') + ': ' + (e.message || e));
        }
    });

    // === Sections Reorder ===
    async function loadSections() {
        try {
            const sections = await fetchJSON(`${API_BASE}/products/?db=${db}`);
            const listEl = document.getElementById('sections-list');
            listEl.innerHTML = '';
            sections.forEach((section, idx) => {
                const div = document.createElement('div');
                div.className = 'section-item';
                div.draggable = true;
                div.dataset.sectionId = section.id;
                div.innerHTML = `
                    <span class="drag-handle" aria-hidden="true">≡</span>
                    <span class="section-name">${escapeHtml(section.name)}</span>
                    <span class="section-meta">${section.subsections ? section.subsections.length : 0} ${t('subsections')}</span>
                    <span class="section-arrows">
                        <button type="button" class="section-move-up" title="${t('move_up')}" aria-label="${t('move_up')}">▲</button>
                        <button type="button" class="section-move-down" title="${t('move_down')}" aria-label="${t('move_down')}">▼</button>
                    </span>`;
                listEl.appendChild(div);
            });
            setupDragAndDrop();
            setupSectionArrows();
        } catch (e) {
            console.error('Sections load failed:', e);
        }
    }

    // === Backups: snapshot list + snapshot-now + restore active party ===
    function fmtSize(bytes) {
        if (!bytes) return '—';
        if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
        return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    }

    async function loadBackups() {
        const tbody = document.querySelector('#backups-table tbody');
        const hint = document.getElementById('no-snapshots-hint');
        const tableWrap = tbody ? tbody.closest('.table-wrap') : null;
        const exportBtn = document.getElementById('export-backup-btn');
        if (exportBtn) {
            exportBtn.href = `${API_BASE}/parties/backup.zip?db=${encodeURIComponent(db)}`;
        }
        try {
            const snaps = await fetchJSON(`${API_BASE}/parties/backups`);
            tbody.innerHTML = '';
            if (hint) hint.classList.toggle('hidden', snaps.length > 0);
            if (tableWrap) tableWrap.classList.toggle('hidden', snaps.length === 0);
            snaps.forEach(function(s) {
                const tr = document.createElement('tr');
                const files = (s.files || []).length;
                tr.innerHTML = `<td>${s.name}</td><td>${fmtSize(s.size)} · ${files} ${t('files')}</td><td></td>`;
                const btn = document.createElement('button');
                btn.className = 'btn-danger btn-sm';
                btn.type = 'button';
                btn.textContent = t('restore');
                btn.addEventListener('click', function() { restoreBackup(s.name); });
                tr.lastChild.appendChild(btn);
                tbody.appendChild(tr);
            });
        } catch (e) {
            showError(e.message || e);
        }
    }

    async function restoreBackup(snapshot) {
        const ok = await confirmDialog(t('restore'), t('restore_confirm'),
            t('restore'), true);
        if (!ok) return;
        try {
            const result = await fetchJSON(
                `${API_BASE}/parties/${encodeURIComponent(db)}/restore`, {
                    method: 'POST',
                    body: JSON.stringify({ snapshot: snapshot })
                });
            showSuccess(result.message);
            loadBackups();
        } catch (e) {
            showError(e.message || e);
        }
    }

    const snapshotNowBtn = document.getElementById('snapshot-now-btn');
    if (snapshotNowBtn) {
        snapshotNowBtn.addEventListener('click', async function() {
            try {
                const result = await fetchJSON(`${API_BASE}/parties/backups`, {
                    method: 'POST'
                });
                showSuccess(result.message);
                loadBackups();
            } catch (e) {
                showError(e.message || e);
            }
        });
    }


    const restoreBackupBtn = document.getElementById('restore-backup-btn');
    const restoreBackupFile = document.getElementById('restore-backup-file');
    if (restoreBackupBtn && restoreBackupFile) {
        restoreBackupBtn.addEventListener('click', function() {
            restoreBackupFile.click();
        });
        restoreBackupFile.addEventListener('change', async function() {
            const file = restoreBackupFile.files && restoreBackupFile.files[0];
            if (!file) return;
            const ok = await confirmDialog(t('restore_backup'),
                t('restore_backup_warning'), t('restore'), true);
            if (!ok) {
                restoreBackupFile.value = '';
                return;
            }
            const fd = new FormData();
            fd.append('file', file);
            try {
                const r = await fetch(
                    `${API_BASE}/parties/backup.zip/restore?db=${encodeURIComponent(db)}`,
                    {method: 'POST', body: fd});
                const data = await r.json().catch(function() { return {}; });
                if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
                showSuccess(t('backup_restored'));
                loadBackups();
                setTimeout(function() { window.location.reload(); }, 900);
            } catch (e) {
                showError(apiErrorMessage(e, t('backup_restore_failed')));
            } finally {
                restoreBackupFile.value = '';
            }
        });
    }

    function setupDragAndDrop() {
        var listEl = document.getElementById('sections-list');
        if (!listEl) return;

        var dragSrcEl = null;

        listEl.addEventListener('dragstart', function(e) {
            dragSrcEl = e.target.closest('.section-item');
            if (dragSrcEl) {
                dragSrcEl.classList.add('dragging');
                e.dataTransfer.effectAllowed = 'move';
            }
        });

        listEl.addEventListener('dragover', function(e) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            var afterElement = getDragAfterElement(listEl, e.clientY);
            var draggable = listEl.querySelector('.dragging');
            if (afterElement == null) {
                listEl.appendChild(draggable);
            } else {
                listEl.insertBefore(draggable, afterElement);
            }
        });

        listEl.addEventListener('dragend', function(e) {
            var item = e.target.closest('.section-item');
            if (item) {
                item.classList.remove('dragging');
            }
            dragSrcEl = null;
            // Save new order
            var orderedIds = Array.from(listEl.querySelectorAll('.section-item'))
                .map(el => parseInt(el.dataset.sectionId));
            fetchJSON(`${API_BASE}/products/sections/reorder?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ section_ids: orderedIds })
            }).catch(e => console.error('Failed to save section order:', e));
        });

        function getDragAfterElement(container, y) {
            var draggableElements = container.querySelectorAll('.section-item:not(.dragging)');
            var afterElement = null;
            for (var i = 0; i < draggableElements.length; i++) {
                var el = draggableElements[i];
                var rect = el.getBoundingClientRect();
                var offset = y - rect.top - rect.height / 2;
                if (offset < 0) {
                    afterElement = el;
                    break;
                }
            }
            return afterElement;
        }
    }

    function setupSectionArrows() {
        var listEl = document.getElementById('sections-list');
        if (!listEl) return;
        listEl.addEventListener('click', function(e) {
            var upBtn = e.target.closest('.section-move-up');
            var downBtn = e.target.closest('.section-move-down');
            if (!upBtn && !downBtn) return;
            var item = e.target.closest('.section-item');
            if (!item) return;
            var items = Array.from(listEl.querySelectorAll('.section-item'));
            var idx = items.indexOf(item);
            var targetIdx = upBtn ? idx - 1 : idx + 1;
            if (targetIdx < 0 || targetIdx >= items.length) return;
            var target = items[targetIdx];
            if (upBtn) {
                listEl.insertBefore(item, target);
            } else {
                listEl.insertBefore(target, item);
            }
            saveSectionOrder();
        });
    }

    async function saveSectionOrder() {
        var listEl = document.getElementById('sections-list');
        if (!listEl) return;
        var orderedIds = Array.from(listEl.querySelectorAll('.section-item'))
            .map(el => parseInt(el.dataset.sectionId));
        try {
            await fetchJSON(`${API_BASE}/products/sections/reorder?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ section_ids: orderedIds })
            });
        } catch (e) {
            console.error('Failed to save section order:', e);
        }
    }



    // === Connect devices (QR pairing) ===
    let connectUrl = '';

    async function loadConnect() {
        try {
            const st = await fetchJSON(`${API_BASE}/status`);
            connectUrl = st.lan_url || (window.location.origin + '/');
            const urlEl = document.getElementById('connect-url');
            if (urlEl) urlEl.textContent = connectUrl;
            const qr = document.getElementById('connect-qr');
            if (qr) {
                qr.src = `${API_BASE}/status/qr.svg?t=${Date.now()}`;
                qr.alt = t('qr_alt');
            }
            const screensEl = document.getElementById('connect-screens');
            if (screensEl) {
                const n = st.connected_screens || 0;
                if (n > 1) screensEl.textContent = n + ' ' + t('screens_connected');
                else if (n === 1) screensEl.textContent = '1 ' + t('screen_connected');
                else screensEl.textContent = t('only_this_till');
            }
        } catch (e) {
            showError(e.message || t('connect_failed'));
        }
    }

    async function copyConnectUrl() {
        if (!connectUrl) return;
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(connectUrl);
            } else {
                const ta = document.createElement('textarea');
                ta.value = connectUrl;
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                if (!ok) throw new Error('copy failed');
            }
            showSuccess(t('copied'));
        } catch (e) {
            showError(t('copy_failed'));
        }
    }

    const connectCopy = document.getElementById('connect-copy-btn');
    if (connectCopy) connectCopy.addEventListener('click', copyConnectUrl);

    // === Activity / audit trail ===
    function auditQuery() {
        const params = new URLSearchParams({db: db, limit: '200'});
        const action = document.getElementById('audit-action-filter').value;
        const date = document.getElementById('audit-date-filter').value;
        if (action) params.set('action', action);
        if (date) params.set('date', date);
        return params;
    }

    function formatAuditTime(ts) {
        const d = new Date(String(ts).replace(' ', 'T') + 'Z');
        return isNaN(d.getTime()) ? ts : d.toLocaleString();
    }

    async function loadAudit() {
        const params = auditQuery();
        const exportBtn = document.getElementById('audit-export-btn');
        if (exportBtn) exportBtn.href = `${API_BASE}/audit/export?${params}`;
        const tbody = document.getElementById('audit-tbody');
        if (!tbody) return;
        try {
            const rows = await fetchJSON(`${API_BASE}/audit/?${params}`);
            tbody.innerHTML = '';
            if (!rows.length) {
                const tr = tbody.insertRow();
                const td = tr.insertCell(0);
                td.colSpan = 4;
                td.className = 'muted-text';
                td.textContent = t('no_activity');
                return;
            }
            rows.forEach(row => {
                const tr = tbody.insertRow();
                tr.insertCell(0).textContent = formatAuditTime(row.timestamp);
                tr.insertCell(1).textContent = row.operator_name || '—';
                const actionCell = tr.insertCell(2);
                const badge = document.createElement('span');
                badge.className = 'audit-action';
                badge.textContent = row.action;
                actionCell.appendChild(badge);
                tr.insertCell(3).textContent = row.details || '';
            });
        } catch (e) {
            showError(t('activity_failed') + ': ' + (e.message || e));
        }
    }

    const auditRefresh = document.getElementById('audit-refresh-btn');
    if (auditRefresh) auditRefresh.addEventListener('click', loadAudit);
    const auditAction = document.getElementById('audit-action-filter');
    if (auditAction) auditAction.addEventListener('change', loadAudit);
    const auditDate = document.getElementById('audit-date-filter');
    if (auditDate) auditDate.addEventListener('change', loadAudit);

    // === Init ===
    initSettings();
    loadDashboard();
    populateFilterDropdowns();

    // === Translate page on load ===
    function translatePage() {
        document.querySelectorAll('[data-i18n]').forEach(function(el) {
            el.textContent = t(el.dataset.i18n);
        });
        document.querySelectorAll('[data-i18n-placeholder]').forEach(function(el) {
            el.placeholder = t(el.dataset.i18nPlaceholder);
        });
    }

    async function initSettings() {
        try {
            AppState.settings = await fetchJSON(`${API_BASE}/settings/?db=${db}`);
            initAutoLogout(AppState.settings.auto_logout_minutes);
            translatePage();
        } catch (e) {
            console.error('Settings load failed:', e);
            AppState.settings = {};
            initAutoLogout(0);
            translatePage();
        }
    }
});
