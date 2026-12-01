/* POS screen JavaScript */
document.addEventListener('DOMContentLoaded', function() {
    const db = getActiveDb();
    
    // DOM elements
    const sectionsTree = document.getElementById('sections-tree');
    const productsGrid = document.getElementById('products-grid');
    const cartItemsEl = document.getElementById('cart-items');
    const cartSubtotalEl = document.getElementById('cart-subtotal');
    const cartDiscountEl = document.getElementById('cart-discount');
    const cartTotalEl = document.getElementById('cart-total');
    const discountRow = document.getElementById('discount-row');
    const checkoutBtn = document.getElementById('checkout-btn');
    const clearBtn = document.getElementById('clear-btn');
    const discountBtn = document.getElementById('discount-btn');
    const adminBtn = document.getElementById('admin-btn');
    const dashboardBtn = document.getElementById('dashboard-btn');
    const logoutBtn = document.getElementById('logout-btn');
    const partyNameEl = document.getElementById('party-name');
    const connPill = document.getElementById('conn-pill');
    const connLabel = document.getElementById('conn-label');
    const cartCountEl = document.getElementById('cart-count');
    const cartEmptyEl = document.getElementById('cart-empty');
    const productsEmptyEl = document.getElementById('products-empty');
    const posSectionTitle = document.getElementById('pos-section-title');
    const checkoutModal = document.getElementById('checkout-modal');
    const receiptModal = document.getElementById('receipt-modal');
    const cashTenderModal = document.getElementById('cash-tender-modal');
    
    // Current cart state
    let cart = [];
    let discount = null;
    let sections = [];

    // Idempotency key for the current sale — one UUID per sale, sent with
    // every checkout request. If a request fails (network/server) and the
    // operator retries, the server returns the original order instead of
    // creating a duplicate. Rotated after each successful sale.
    let saleKey = newSaleKey();
    function newSaleKey() {
        if (typeof crypto !== 'undefined' && crypto.randomUUID) {
            return crypto.randomUUID();
        }
        // Fallback for older webviews without crypto.randomUUID
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
            const r = Math.random() * 16 | 0;
            return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
        });
    }

    // --- Active party: name is clickable, centered modal lists parties ---
    // (the operator's party switcher lives here: the POS has no settings page)
    const partyMenu = document.getElementById('party-menu');
    const partyMenuList = document.getElementById('party-menu-list');
    const partyMenuClose = document.getElementById('party-menu-close');
    if (partyNameEl) partyNameEl.textContent = db;
    function closePartyMenu() {
        if (partyMenu) partyMenu.classList.add('hidden');
    }
    if (partyNameEl && partyMenu && partyMenuList) {
        partyNameEl.addEventListener('click', function() {
            document.getElementById('party-menu-title').textContent = t('select_party');
            fetchJSON(`${API_BASE}/parties/`).then(function(parties) {
                partyMenuList.innerHTML = '';
                (parties || []).forEach(function(p) {
                    var btn = document.createElement('button');
                    btn.textContent = p.name + (p.name === db ? ' ✓' : '');
                    btn.className = 'btn-secondary party-menu-btn';
                    btn.addEventListener('click', async function() {
                        closePartyMenu();
                        if (!p.name || p.name === db) return;
                        if (cart.length > 0) {
                            const ok = await confirmDialog(t('group_party'),
                                t('switch_party_confirm'), t('confirm'));
                            if (!ok) return;
                        }
                        switchActiveParty(p.name, db);
                    });
                    partyMenuList.appendChild(btn);
                });
                partyMenu.classList.remove('hidden');
            }).catch(function() {});
        });
        partyMenuClose.addEventListener('click', closePartyMenu);
        partyMenu.addEventListener('click', function(e) {
            if (e.target === partyMenu) closePartyMenu();
        });
    }

    // --- Thermal printer: fire-and-forget after the receipt shows ---
    function tryThermalPrint(text) {
        var path = (AppState.settings && AppState.settings.printer_path) || '';
        var station = (typeof getStation === 'function') ? getStation() : '';
        if ((!path && !station) || !text) return;
        fetchJSON(`${API_BASE}/printer/print?db=${db}`, {
            method: 'POST',
            body: JSON.stringify({text: text, station: station})
        }).catch(function(e) {
            showError(t('printer_failed') + ': ' + (e.message || e));
        });
    }

    // --- Operator preferences (this device, this browser) ---
    // Language + beep live in localStorage: per-operator, survive party
    // switches, reloads and browser restarts, never touch party settings.
    function loadPrefs() {
        try {
            return JSON.parse(window.localStorage.getItem('posPrefs') || '{}') || {};
        } catch (e) {
            return {};
        }
    }
    function savePrefs(prefs) {
        try { window.localStorage.setItem('posPrefs', JSON.stringify(prefs)); } catch (e) {}
    }
    function beep(freq) {
        if (loadPrefs().beep === '0') return;
        try {
            var Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return;
            beep.ctx = beep.ctx || new Ctx();
            var ctx = beep.ctx;
            if (ctx.state === 'suspended') ctx.resume();
            var o = ctx.createOscillator(), g = ctx.createGain();
            o.type = 'sine';
            o.frequency.value = freq || 880;
            g.gain.setValueAtTime(0.001, ctx.currentTime);
            g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + 0.02);
            g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
            o.connect(g);
            g.connect(ctx.destination);
            o.start();
            o.stop(ctx.currentTime + 0.18);
        } catch (e) {}
    }

    // --- Operator settings modal wiring ---
    var opSettingsBtn = document.getElementById('op-settings-btn');
    var opSettings = document.getElementById('op-settings');
    var opSettingsClose = document.getElementById('op-settings-close');
    var opLang = document.getElementById('op-lang');
    var opBeep = document.getElementById('op-beep');
    function closeOpSettings() {
        if (opSettings) opSettings.classList.add('hidden');
    }
    if (opSettingsBtn && opSettings) {
        opSettingsBtn.addEventListener('click', function() {
            document.getElementById('op-settings-title').textContent = t('settings');
            var prefs = loadPrefs();
            opLang.value = prefs.lang || '';
            opBeep.checked = prefs.beep !== '0';
            opSettings.classList.remove('hidden');
        });
        opSettingsClose.addEventListener('click', closeOpSettings);
        opSettings.addEventListener('click', function(e) {
            if (e.target === opSettings) closeOpSettings();
        });
        opLang.addEventListener('change', function() {
            var prefs = loadPrefs();
            prefs.lang = opLang.value;
            savePrefs(prefs);
            window.location.reload(); // cart lives server-side: safe
        });
        opBeep.addEventListener('change', function() {
            var prefs = loadPrefs();
            prefs.beep = opBeep.checked ? '1' : '0';
            savePrefs(prefs);
        });
    }

    // --- Load settings ---
    async function loadSettings() {
        try {
            AppState.settings = await fetchJSON(`${API_BASE}/settings/?db=${db}`);
        } catch (e) {
            console.error('Failed to load settings:', e);
            AppState.settings = {};
        }
        // Operator language preference wins over the party default.
        var prefLang = loadPrefs().lang;
        if (prefLang) AppState.settings.language = prefLang;
        initAutoLogout(AppState.settings.auto_logout_minutes);
        translatePage();
    }

    function translatePage() {
        // Static labels (top bar, empty states, settings modal).
        document.querySelectorAll('[data-i18n]').forEach(function(el) {
            el.textContent = t(el.dataset.i18n);
        });

        // Header buttons
        if (logoutBtn) logoutBtn.textContent = t('logout');
        if (dashboardBtn) dashboardBtn.textContent = t('reports');
        if (adminBtn) adminBtn.textContent = t('admin');
        if (opSettingsBtn) {
            opSettingsBtn.setAttribute('aria-label', t('settings'));
            opSettingsBtn.title = t('settings');
        }
        if (partyNameEl) partyNameEl.title = t('select_party');
        if (connLabel) connLabel.textContent = t(connected ? 'online' : 'offline');

        // Cart sidebar
        var currentOrderEl = document.querySelector('.order-summary h3');
        if (currentOrderEl) currentOrderEl.textContent = t('current_order');
        var subtotalLabel = document.querySelector('.cart-totals .total-row');
        if (subtotalLabel) subtotalLabel.querySelector('span').textContent = t('subtotal');
        var discountLabelRow = document.querySelector('#discount-row');
        if (discountLabelRow) discountLabelRow.querySelector('span').textContent = t('discount');
        var totalRow = document.querySelector('.grand-total');
        if (totalRow) totalRow.querySelector('span').textContent = t('total');

        // Cart buttons
        if (checkoutBtn) checkoutBtn.textContent = t('checkout');
        if (discountBtn) discountBtn.textContent = t('discount_btn');
        if (clearBtn) clearBtn.textContent = t('clear');

        // Checkout modal
        var checkoutTitle = checkoutModal.querySelector('h3');
        if (checkoutTitle) checkoutTitle.textContent = t('checkout_title');

        // Cash tender modal
        var tenderTitle = cashTenderModal.querySelector('h3');
        if (tenderTitle) tenderTitle.textContent = t('cash_title');
        var tenderTotal = cashTenderModal.querySelector('.grand-total');
        if (tenderTotal) {
            var spans = tenderTotal.querySelectorAll('span');
            if (spans.length > 0) spans[0].textContent = t('total_due');
        }
        var tenderLabel = cashTenderModal.querySelector('label');
        if (tenderLabel) tenderLabel.textContent = t('amount_received');
        var changeLabel = cashTenderModal.querySelector('#change-due');
        var changeParent = changeLabel && changeLabel.parentElement;
        if (changeParent) changeParent.querySelector('span').textContent = t('change_due');

        // Cash tender buttons
        var cancelTenderBtn = cashTenderModal.querySelector('#cancel-tender');
        if (cancelTenderBtn) cancelTenderBtn.textContent = t('cancel');
        var completeBtn = cashTenderModal.querySelector('#complete-cash-sale');
        if (completeBtn) completeBtn.textContent = t('complete_sale');

        // Receipt modal
        var receiptTitle = receiptModal.querySelector('h3');
        if (receiptTitle) receiptTitle.textContent = t('receipt_title');
        var printReceiptBtn = receiptModal.querySelector('#print-receipt');
        if (printReceiptBtn) printReceiptBtn.textContent = t('print_receipt');
        var closeReceiptBtn = receiptModal.querySelector('#close-receipt');
        if (closeReceiptBtn) closeReceiptBtn.textContent = t('done');

        // Cancel checkout button
        var cancelCheckoutBtn = checkoutModal.querySelector('#cancel-checkout');
        if (cancelCheckoutBtn) cancelCheckoutBtn.textContent = t('cancel');
    }
    
    // --- Load sections ---
    async function loadSections() {
        try {
            const data = await fetchJSON(`${API_BASE}/products/?db=${db}`);
            sections = data;
            renderSections();
        } catch (e) {
            console.error('Failed to load sections:', e);
        }
    }

    function renderSections() {
        sectionsTree.innerHTML = '';
        sections.forEach(section => {
            const sectionDiv = document.createElement('div');
            sectionDiv.className = 'section';
            sectionDiv.innerHTML = `<h3>${escapeHtml(section.name)}</h3>`;
            
            const subsectionsDiv = document.createElement('div');
            subsectionsDiv.className = 'subsections';
            
            (section.subsections || []).forEach(sub => {
                const subDiv = document.createElement('div');
                subDiv.className = 'subsection';
                subDiv.textContent = sub.name;
                subDiv.dataset.subsectionId = sub.id;
                subDiv.setAttribute('role', 'button');
                subDiv.tabIndex = 0;
                subDiv.addEventListener('click', () => {
                    document.querySelectorAll('.subsection').forEach(s => {
                        s.classList.remove('active');
                        s.removeAttribute('aria-current');
                    });
                    subDiv.classList.add('active');
                    subDiv.setAttribute('aria-current', 'true');
                    if (posSectionTitle) posSectionTitle.textContent = sub.name;
                    loadProducts(sub.id);
                });
                subDiv.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        subDiv.click();
                    }
                });
                subsectionsDiv.appendChild(subDiv);
            });
            
            sectionDiv.appendChild(subsectionsDiv);
            sectionsTree.appendChild(sectionDiv);
        });
        
        // Select first subsection by default
        const firstSub = sectionsTree.querySelector('.subsection');
        if (firstSub) {
            firstSub.click();
        }
    }

    // --- Load products ---
    async function loadProducts(subsectionId) {
        try {
            const data = await fetchJSON(`${API_BASE}/products/${subsectionId}/products?db=${db}`);
            renderProducts(data);
        } catch (e) {
            console.error('Failed to load products:', e);
        }
    }

    function renderProducts(products) {
        productsGrid.innerHTML = '';
        if (productsEmptyEl) productsEmptyEl.classList.toggle('hidden', products.length > 0);
        products.forEach(product => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'product-btn';
            btn.dataset.productId = product.id;
            
            // Determine stock/availability
            const isOutOfStock = product.stock_count !== null && product.stock_count <= 0;
            const isInactive = !product.is_active;
            
            if (isOutOfStock || isInactive) {
                btn.classList.add('out-of-stock');
            }
            
            // Apply tag-based background color if any tag has bg_color.
            // Text colour follows the client's tag setting when given; if
            // not, pick ink or white from the background luminance so a
            // dark category colour cannot make the price unreadable.
            let tagStyle = null;
            let tagLabels = '';
            if (product.tags && product.tags.length > 0) {
                const primaryTag = product.tags[0];
                if (primaryTag.bg_color) {
                    tagStyle = {
                        background: primaryTag.bg_color,
                        color: primaryTag.text_color || readableTextColor(primaryTag.bg_color)
                    };
                    btn.dataset.tagStyled = '1';
                }
                // Build tag label badges
                tagLabels = product.tags.map(t =>
                    `<span class="tag-badge" style="background-color: ${escapeHtml(t.color || '#136f55')};color: ${readableTextColor(t.color || '#136f55')};">${escapeHtml(t.name)}</span>`
                ).join('');
            }
            
            // Build availability dot
            let availDot = '';
            if (product.stock_count !== null) {
                availDot = `<span class="product-avail-dot${isOutOfStock ? ' out-of-stock' : ''}"></span>`;
            }
            
            // Build inner HTML with tag badges and availability dot
            let stockText = '';
            if (product.stock_count !== null && product.stock_count !== undefined) {
                stockText = `<span class="product-stock">${t('stock')}: ${product.stock_count}</span>`;
            }
            let availText = '';
            if (!product.is_active) {
                availText = `<span class="product-unavailable">${t('unavailable')}</span>`;
            }
            btn.innerHTML = `
                ${availDot}
                <div class="product-name">${escapeHtml(product.name)}</div>
                <div class="product-price">${formatCurrency(product.price)}</div>
                ${stockText ? `<div class="product-stock-row">${stockText}</div>` : ''}
                ${availText ? `<div class="product-avail-row">${availText}</div>` : ''}
                ${tagLabels ? `<div class="product-tags">${tagLabels}</div>` : ''}
            `;
            if (tagStyle) {
                btn.style.backgroundColor = tagStyle.background;
                btn.style.color = tagStyle.color;
            }
            
            // Right-click context menu for price/availability editing
            btn.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showPosContextMenu(e.pageX, e.pageY, product, btn);
            });

            // Click handler:
            //   Shift+Click opens the stock count editor
            //   Shift+L toggle mode + Click toggles availability
            //   Regular click adds to cart (if active & in stock)
            btn.addEventListener('click', async (e) => {
                if (e.shiftKey && !availabilityToggleMode) {
                    // Shift+Click: edit stock count
                    e.preventDefault();
                    await editProductStock(product);
                } else if (availabilityToggleMode) {
                    // Shift+L toggle mode: toggle availability
                    e.preventDefault();
                    availabilityToggleMode = false;
                    productsGrid.classList.remove('availability-toggle-mode');
                    await toggleProductAvailability(product);
                } else if (!(isOutOfStock || isInactive)) {
                    e.preventDefault();
                    addToCart(product);
                }
            });
            
            productsGrid.appendChild(btn);
        });
    }

    // --- Cart operations ---
    async function addToCart(product) {
        try {
            const data = await fetchJSON(`${API_BASE}/cart/add?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ product_id: product.id, quantity: 1 })
            });
            cart = data.cart;
            updateCartDisplay();
            beep(880); // item added
        } catch (e) {
            console.error('Failed to add to cart:', e);
            showError(e.message || e);
        }
    }

    function updateCartDisplay() {
        cartItemsEl.innerHTML = '';
        cart.forEach(item => {
            const div = document.createElement('div');
            div.className = 'cart-item';
            div.innerHTML = `
                <div class="item-info">
                    <span class="item-name">${escapeHtml(item.name)}</span>
                    <span class="item-price">${formatCurrency(item.unit_price)} × ${item.quantity}</span>
                </div>
                <div class="item-controls">
                    <button class="qty-btn qty-minus" type="button" data-id="${item.product_id}" title="${t('decrease')}" aria-label="${t('decrease')}">−</button>
                    <button class="qty-btn qty-plus" type="button" data-id="${item.product_id}" title="${t('increase')}" aria-label="${t('increase')}">+</button>
                    <button class="remove-btn" type="button" data-id="${item.product_id}" title="${t('remove')}" aria-label="${t('remove')}">×</button>
                    <span class="item-total">${formatCurrency(item.line_total)}</span>
                </div>
            `;
            cartItemsEl.appendChild(div);
        });

        if (cartCountEl) {
            cartCountEl.textContent = cart.reduce((sum, item) => sum + item.quantity, 0);
        }
        if (cartEmptyEl) {
            cartEmptyEl.classList.toggle('hidden', cart.length > 0);
        }

        const subtotal = cart.reduce((sum, item) => sum + item.line_total, 0);
        const discountAmount = discount ? (
            discount.type === 'percentage'
                ? subtotal * (Math.min(discount.value, 100) / 100)
                : Math.min(discount.value, subtotal)
        ) : 0;
        const total = Math.max(0, subtotal - discountAmount);

        cartSubtotalEl.textContent = formatCurrency(subtotal);
        cartTotalEl.textContent = formatCurrency(total);

        if (discount) {
            discountRow.style.display = 'block';
            cartDiscountEl.textContent = `-${formatCurrency(discountAmount)}`;
        } else {
            discountRow.style.display = 'none';
        }
    }

    // --- Cart item event handlers ---
    cartItemsEl.addEventListener('click', async function(e) {
        const minusBtn = e.target.closest('.qty-minus');
        const plusBtn = e.target.closest('.qty-plus');
        const removeBtn = e.target.closest('.remove-btn');

        if (minusBtn) {
            const productId = parseInt(minusBtn.dataset.id);
            const item = cart.find(i => i.product_id === productId);
            if (item && item.quantity > 1) {
                const data = await fetchJSON(`${API_BASE}/cart/update?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({ product_id: productId, quantity: item.quantity - 1 })
                });
                cart = data.cart;
                updateCartDisplay();
            }
        }

        if (plusBtn) {
            const productId = parseInt(plusBtn.dataset.id);
            const item = cart.find(i => i.product_id === productId);
            if (item) {
                const data = await fetchJSON(`${API_BASE}/cart/update?db=${db}`, {
                    method: 'POST',
                    body: JSON.stringify({ product_id: productId, quantity: item.quantity + 1 })
                });
                cart = data.cart;
                updateCartDisplay();
            }
        }

        if (removeBtn) {
            const productId = parseInt(removeBtn.dataset.id);
            const data = await fetchJSON(`${API_BASE}/cart/remove?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({ product_id: productId })
            });
            cart = data.cart;
            discount = null;
            updateCartDisplay();
            // Also clear discount on backend
            fetchJSON(`${API_BASE}/cart/remove-discount?db=${db}`, { method: 'POST' });
        }
    });

    // --- Button handlers ---
    checkoutBtn.addEventListener('click', openCheckoutModal);
    clearBtn.addEventListener('click', clearCart);
    discountBtn.addEventListener('click', openDiscountModal);
    adminBtn.addEventListener('click', () => {
        window.location.href = '/admin';
    });
    if (dashboardBtn) {
        dashboardBtn.addEventListener('click', () => {
            window.location.href = '/dashboard';
        });
    }
    
    // Logout button — available to all operators (not just admin)
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            const ok = await confirmDialog(t('logout'), t('log_out_confirm'), t('logout'));
            if (!ok) return;
            try {
                await fetchJSON(`${API_BASE}/auth/logout?db=${db}`, { method: 'POST' });
            } catch (e) {
                // Ignore logout errors — still redirect
            }
            window.location.href = '/';
        });
    }

    async function clearCart() {
        await fetchJSON(`${API_BASE}/cart/clear?db=${db}`, { method: 'POST' });
        cart = [];
        discount = null;
        updateCartDisplay();
    }

    // --- Discount modal ---
    async function openDiscountModal() {
        if (cart.length === 0) {
            showError(t('empty_cart'));
            return;
        }

        // Same dialog system as the rest of the app (no native prompt).
        var discountInput = await promptDialog(
            t('discount_btn'),
            t('discount'),
            '',
            {help: t('discount_prompt'), required: false}
        );

        if (discountInput === null) return; // User cancelled

        discountInput = discountInput.trim();

        if (discountInput === '') {
            // Remove discount
            fetchJSON(`${API_BASE}/cart/remove-discount?db=${db}`, { method: 'POST' });
            discount = null;
            updateCartDisplay();
            return;
        }

        // Parse discount
        var isPercentage = discountInput.endsWith('%');
        var value = parseFloat(discountInput.replace('%', '').trim());

        if (isNaN(value) || value < 0) {
            showError(t('invalid_discount'));
            return;
        }

        // Clamp percentage discounts to 100% to prevent negative totals
        if (isPercentage && value > 100) {
            value = 100;
        }

        // Apply discount via API
        var discountType = isPercentage ? 'percentage' : 'fixed';
        fetchJSON(`${API_BASE}/cart/discount?db=${db}`, {
            method: 'POST',
            body: JSON.stringify({ type: discountType, value: value })
        }).then(function(data) {
            discount = {
                type: discountType,
                value: value
            };
            updateCartDisplay();
        }).catch(function(e) {
            console.error('Failed to apply discount:', e);
        });
    }

    async function openCheckoutModal() {
        if (!connected) {
            // Nothing can be recorded right now: fail loudly instead of
            // walking the operator through tender and a dead request.
            showError(t('connection_lost'));
            return;
        }
        if (cart.length === 0) {
            showError(t('empty_cart'));
            return;
        }
        // Fresh sale, fresh key — retries of THIS sale reuse it, so a
        // failed request can never turn into a duplicate order.
        saleKey = newSaleKey();
        const subtotal = cart.reduce((sum, item) => sum + item.line_total, 0);
        const discountAmount = discount ? (
            discount.type === 'percentage'
                ? subtotal * (Math.min(discount.value, 100) / 100)
                : Math.min(discount.value, subtotal)
        ) : 0;
        const total = Math.max(0, subtotal - discountAmount);

        // If both skip_cash_tender and auto_checkout are set, skip checkout modal entirely
        // and go straight to the receipt
        if (AppState.settings &&
            AppState.settings.skip_cash_tender == '1' &&
            AppState.settings.auto_checkout == '1') {
            const method = AppState.settings.default_payment_method || 'cash';
            if (method === 'cash') {
                // For cash, create the order with tendered = total (exact amount, no change)
                try {
                    const data = await fetchJSON(`${API_BASE}/orders/checkout?db=${db}`, {
                        method: 'POST',
                        body: JSON.stringify({
                            payment_method: 'cash',
                            tendered: total,
                            idempotency_key: saleKey
                        })
                    });
                    data.change_due = 0;
                    data.tendered = total;
                    showReceipt(data);
                } catch (e) {
                    showError(e.message || t('checkout_failed'));
                }
            } else {
                completeSale(method, total);
            }
            return;
        }

        // Show subtotal, discount, and total in checkout modal
        const checkoutSubtotalEl = checkoutModal.querySelector('#checkout-subtotal');
        const checkoutDiscountRow = checkoutModal.querySelector('#checkout-discount-row');
        const checkoutDiscountEl = checkoutModal.querySelector('#checkout-discount');
        const checkoutTotalEl = checkoutModal.querySelector('#checkout-total');

        if (checkoutSubtotalEl) checkoutSubtotalEl.textContent = formatCurrency(subtotal);
        if (discount) {
            if (checkoutDiscountRow) checkoutDiscountRow.style.display = 'block';
            if (checkoutDiscountEl) checkoutDiscountEl.textContent = `-${formatCurrency(discountAmount)}`;
        } else {
            if (checkoutDiscountRow) checkoutDiscountRow.style.display = 'none';
        }
        if (checkoutTotalEl) checkoutTotalEl.textContent = formatCurrency(total);

        // Check for default payment method — if set, skip payment selection
        fetchJSON(`${API_BASE}/settings/default-payment?db=${db}`)
            .then(function(settingsData) {
                var defaultMethod = settingsData.default_payment_method;
                if (defaultMethod) {
                    // Skip payment selection, go straight to sale
                    completeSale(defaultMethod, total);
                } else {
                    // Show payment method tabs
                    renderPaymentMethods(total);
                }
            })
            .catch(function() {
                // If API fails, just show payment methods
                renderPaymentMethods(total);
            });

        checkoutModal.classList.remove('hidden');
    }

    // Phase 2: Payment method tabs instead of flat buttons
    function renderPaymentMethods(total) {
        var container = checkoutModal.querySelector('#payment-methods');
        container.innerHTML = `
            <div class="payment-tabs">
                <div class="payment-tab-nav">
                    <button class="tab-btn active" onclick="selectPaymentTab('cash')">${t('cash')}</button>
                    <button class="tab-btn" onclick="selectPaymentTab('card')">${t('card')}</button>
                    <button class="tab-btn" onclick="selectPaymentTab('wallet')">${t('wallet')}</button>
                    <button class="tab-btn" onclick="selectPaymentTab('tab')">${t('tab')}</button>
                </div>
                <div class="payment-tab-content" id="payment-tab-content">
                    <!-- Dynamic content based on selected tab -->
                </div>
            </div>
        `;
        // Default to cash tab
        selectPaymentTab('cash');
    }

    window.selectPaymentTab = function(method) {
        // Update active tab
        const tabs = checkoutModal.querySelectorAll('.tab-btn');
        tabs.forEach(t => t.classList.remove('active'));
        const activeTab = checkoutModal.querySelector(`.tab-btn[onclick="selectPaymentTab('${method}')"]`);
        if (activeTab) activeTab.classList.add('active');

        // Update content
        const contentEl = checkoutModal.querySelector('#payment-tab-content');
        if (!contentEl) return;

        var total = cart.reduce((sum, item) => sum + item.line_total, 0);
        const discountAmount = discount ? (
            discount.type === 'percentage'
                ? total * (Math.min(discount.value, 100) / 100)
                : Math.min(discount.value, total)
        ) : 0;
        total = total - discountAmount;

        if (method === 'cash') {
            contentEl.innerHTML = `
                <div class="total-row grand-total">
                    <span>${t('total_due')}</span>
                    <span>${formatCurrency(total)}</span>
                </div>
                <button class="btn-primary btn-block" onclick="startCashTender()">
                    ${t('enter_amount_received')}
                </button>
            `;
        } else if (method === 'card') {
            contentEl.innerHTML = `
                <button class="btn-primary btn-block" onclick="completeSale('${method}', ${total})">
                    ${t('process_card')}
                </button>
            `;
        } else if (method === 'wallet') {
            contentEl.innerHTML = `
                <button class="btn-primary btn-block" onclick="completeSale('${method}', ${total})">
                    ${t('generate_qr')}
                </button>
            `;
        } else if (method === 'tab') {
            contentEl.innerHTML = `
                <div class="form-group">
                    <label for="tab-guest">${t('guest_name')}</label>
                    <input type="text" id="tab-guest" placeholder="${t('guest_name_placeholder')}" class="form-input-block">
                </div>
                <button class="btn-primary btn-block" onclick="completeSale('${method}', ${total})">
                    ${t('charge_to_tab')}
                </button>
            `;
        }
    };

    window.startCashTender = function() {
        const total = getCartTotal();
        
        // If total is 0 (e.g. 100% discount), skip the tender screen
        if (total === 0) {
            window.completeCashSale();
            return;
        }
        
        // Check if skip_cash_tender setting is enabled
        if (AppState.settings && AppState.settings.skip_cash_tender == '1') {
            // Auto-accept: tendered = total (exact change, no change due)
            cashTenderModal.querySelector('#tender-total').textContent = formatCurrency(total);
            cashTenderModal.querySelector('#tender-input').value = total.toFixed(2);
            cashTenderModal.querySelector('#change-due').textContent = formatCurrency(0);
            checkoutModal.classList.add('hidden');
            cashTenderModal.classList.remove('hidden');
            
            // Auto-focus and select the tender input for quick adjustment
            const tenderInput = cashTenderModal.querySelector('#tender-input');
            tenderInput.focus();
            tenderInput.select();
            return;
        }
        
        cashTenderModal.querySelector('#tender-total').textContent = formatCurrency(total);
        cashTenderModal.querySelector('#tender-input').value = '';
        cashTenderModal.querySelector('#change-due').textContent = formatCurrency(0);

        checkoutModal.classList.add('hidden');
        cashTenderModal.classList.remove('hidden');

        // Focus and select the tender input
        const tenderInput = cashTenderModal.querySelector('#tender-input');
        tenderInput.focus();
        tenderInput.select();
    };

    window.cancelTender = function() {
        cashTenderModal.classList.add('hidden');
        checkoutModal.classList.remove('hidden');
    };

    // Handle tender input — calculate change in real-time
    const tenderInput = document.getElementById('tender-input');
    if (tenderInput) {
        tenderInput.addEventListener('input', function() {
            const tend = parseFloat(this.value) || 0;
            const total = getCartTotal();
            const change = tend - total;
            const changeEl = cashTenderModal.querySelector('#change-due');
            if (changeEl) {
                changeEl.textContent = formatCurrency(Math.max(0, change));
                changeEl.style.color = change < 0 ? '#e74c3c' : '#27ae60';
            }
        });

        // Handle Enter key
        tenderInput.addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                window.completeCashSale();
            }
        });
    }

    function getCartTotal() {
        const subtotal = cart.reduce((sum, item) => sum + item.line_total, 0);
        const discountAmount = discount ? (
            discount.type === 'percentage'
                ? subtotal * (Math.min(discount.value, 100) / 100)
                : Math.min(discount.value, subtotal)
        ) : 0;
        return subtotal - discountAmount;
    }

    // Make completeSale available globally — handles all non-cash methods
    window.completeSale = async function(paymentMethod, totalAmount) {
        try {
            if (paymentMethod === 'cash') {
                // For cash, go through the tender screen
                startCashTender();
                return;
            }

            const body = { payment_method: paymentMethod, idempotency_key: saleKey };
            if (paymentMethod === 'tab') {
                const guestInput = document.getElementById('tab-guest');
                body.guest_name = guestInput ? guestInput.value.trim() : '';
            }
            const data = await fetchJSON(`${API_BASE}/orders/checkout?db=${db}`, {
                method: 'POST',
                body: JSON.stringify(body)
            });

            showReceipt(data);
        } catch (e) {
            showError(e.message || t('checkout_failed'));
        }
    };

    // Complete cash sale with tendered amount
    window.completeCashSale = async function() {
        // Guard against double-execution: the complete-cash-sale button has both
        // an onclick handler in the HTML and an addEventListener in this module,
        // which would fire twice and create a duplicate order (double stock deduction).
        if (window._completeCashSaleInProgress) return;
        window._completeCashSaleInProgress = true;

        const tenderInput = document.getElementById('tender-input');
        const tend = parseFloat(tenderInput.value) || 0;
        const total = getCartTotal();

        // If no amount entered, use total as tendered (exact amount, no change).
        // A typed amount BELOW the total is a typo or a short payment: refuse
        // it instead of silently recording the full total as received.
        let tendered = tend;
        if (total === 0) {
            tendered = 0;
        } else if (tend === 0) {
            tendered = total;
        } else if (Math.round(tend * 100) < Math.round(total * 100)) {
            window._completeCashSaleInProgress = false;
            showError(t('amount_below_total'));
            tenderInput.focus();
            tenderInput.select();
            return;
        }

        try {
            const data = await fetchJSON(`${API_BASE}/orders/checkout?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    payment_method: 'cash',
                    tendered: tendered,
                    idempotency_key: saleKey
                })
            });

            // Store change due for receipt display
            data.change_due = tendered - data.total;
            data.tendered = tendered;

            cashTenderModal.classList.add('hidden');
            showReceipt(data);
        } catch (e) {
            // Retry stays possible: release the double-submit guard so the
            // operator can press Complete again (same idempotency key —
            // the server replays instead of double-charging).
            window._completeCashSaleInProgress = false;
            showError(e.message || t('checkout_failed'));
        }
    };

    // Build receipt text using a helper to avoid template literal escaping issues
    function buildReceipt(orderData, items, kitchenSlip) {
        // `items` defaults to the full cart; callers can pass a subset (e.g. one
        // section's items) to generate per-section mini-receipts.
        // `kitchenSlip` — when true, produce a minimal slip with just a header
        // and item quantity/name lines (no totals), suitable for giving to the
        // kitchen / cuochine. The last printed receipt is always the full
        // customer receipt.
        var receiptItems = items || cart;
        var lines = [];
        var separator = '=================================';
        if (kitchenSlip) {
            // Minimal kitchen slip: section header + item lines only
            lines.push(separator);
            lines.push('  ' + (orderData.section_name || t('items')));
            lines.push(separator);
            receiptItems.forEach(item => {
                lines.push(`  ${item.quantity} x ${item.name}`);
            });
            lines.push(separator);
            return lines.join('\n');
        }
        var subtotal = receiptItems.reduce((sum, item) => sum + item.line_total, 0);
        var settings = AppState.settings || {};
        lines.push(separator);
        lines.push('           POSZIONA RECEIPT        ');
        // Party receipt header (admin → Receipt), e.g. the venue name
        var header = (settings.receipt_header || '').trim();
        if (header) lines.push('  ' + header);
        lines.push(separator);
        lines.push(t('items'));
        receiptItems.forEach(item => {
            lines.push(`  ${item.name} x${item.quantity} @ ${formatCurrency(item.unit_price)}`);
        });
        lines.push('');
        lines.push(t('subtotal') + ' ' + formatCurrency(subtotal));
        if (discount) {
            // Same caps as getCartTotal() and the server (max 100%)
            var discountAmt = discount.type === 'percentage'
                ? subtotal * (Math.min(discount.value, 100) / 100)
                : Math.min(discount.value, subtotal);
            lines.push(t('discount') + ' -' + formatCurrency(discountAmt));
        }
        lines.push(t('total') + ' ' + formatCurrency(orderData.total));
        lines.push(t('payment') + ' ' + orderData.payment_method);
        if (orderData.guest_name) {
            lines.push(t('guest_name') + ' ' + orderData.guest_name);
        }
        if (orderData.payment_method === 'cash' && orderData.change_due !== undefined) {
            lines.push(t('tendered') + ' ' + formatCurrency(orderData.tendered));
            lines.push(t('change') + ' ' + formatCurrency(orderData.change_due));
        }
        lines.push(t('order_num') + ' ' + orderData.order_id);
        lines.push(separator);
        // Party receipt footer; the untouched English default falls back
        // to the translated thank-you line so Italian receipts stay Italian.
        var footer = (settings.receipt_footer || '').trim();
        if (!footer || footer === 'Thank you for your purchase!') footer = t('thank_you');
        lines.push('  ' + footer + '  ');
        lines.push(separator);
        return lines.join('\n');
    }

    async function showReceipt(orderData) {
        beep(1320); // sale completed
        var settings = AppState.settings || {};
        var splitReceipts = settings.split_receipts == '1';
        var showRecovery = settings.print_recovery_receipt == '1';

        // Fetch all products to build a product_id -> section_name map
        // so we can group cart items by section (in section order).
        var productToSection = {};
        try {
            var allProducts = await fetchJSON(`${API_BASE}/products/all?db=${db}`);
            allProducts.forEach(function(p) {
                productToSection[p.id] = p.section_name;
            });
        } catch (e) {
            console.error('Could not fetch products for receipt splitting:', e);
        }

        // Group cart items by section, following the section order loaded in
        // the POS sidebar. Items that don\'t map to a section go in "Other".
        var sectionsWithItems = [];
        sections.forEach(function(sec) {
            var items = cart.filter(function(item) {
                return productToSection[item.product_id] === sec.name;
            });
            if (items.length > 0) {
                sectionsWithItems.push({ section: sec.name, items: items });
            }
        });
        var unmatched = cart.filter(function(item) {
            return !productToSection[item.product_id];
        });
        if (unmatched.length > 0) {
            sectionsWithItems.push({ section: t('other'), items: unmatched });
        }

        var receiptEl = document.getElementById('receipt-content');
        checkoutModal.classList.add('hidden');
        receiptModal.classList.remove('hidden');

        // Always build and log the recovery (full) receipt to the server,
        // unless the party disabled recovery receipts in settings.
        var recoveryReceipt = buildReceipt(orderData);
        if (showRecovery) {
            fetchJSON(`${API_BASE}/orders/log-receipt?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({
                    order_id: orderData.order_id,
                    receipt: recoveryReceipt
                })
            }).catch(function(e) {
                console.error('Failed to log recovery receipt:', e);
            });
        }

        // Display: kitchen slips per section if split_receipts is on,
        // followed by the full customer receipt. If split_receipts is off,
        // just show the single full receipt.
        var thermalText;
        if (splitReceipts) {
            var slips = sectionsWithItems.map(function(s) {
                var slipData = { section_name: s.section };
                return buildReceipt(slipData, s.items, true); // kitchen slip per section
            });
            slips.push(buildReceipt(orderData)); // full receipt last
            receiptEl.textContent = slips.join('\n\n' + t('separator') + '\n\n');
            // Thermal: cut after every section slip and before the recap.
            thermalText = slips.join('\n\f\n');
        } else {
            receiptEl.textContent = buildReceipt(orderData);
            thermalText = receiptEl.textContent;
        }

        // Thermal printer (if configured): send the same text shown above.
        // Browser-popup printing stays on the Print button as fallback.
        tryThermalPrint(thermalText);

        // Clear cart and reset state after showing receipt
        cart = [];
        discount = null;
        saleKey = newSaleKey(); // next sale gets a fresh idempotency key
        fetchJSON(`${API_BASE}/cart/clear?db=${db}`, { method: 'POST' });
        fetchJSON(`${API_BASE}/cart/remove-discount?db=${db}`, { method: 'POST' });
        updateCartDisplay();
        // Reload the product grid so stock counts and out-of-stock states
        // reflect the items that were just sold. Without this, the displayed
        // stock/availability is stale until the operator manually re-selects
        // the subsection.
        const activeSub = document.querySelector('.subsection.active');
        if (activeSub) {
            loadProducts(activeSub.dataset.subsectionId);
        }
    }

    // --- Button event handlers (set up after DOM elements exist) ---
    // Cancel checkout button
    const cancelCheckoutBtn = checkoutModal.querySelector('#cancel-checkout');
    if (cancelCheckoutBtn) {
        cancelCheckoutBtn.addEventListener('click', () => {
            checkoutModal.classList.add('hidden');
        });
    }

    // Print receipt button: thermal printer when configured, else the
    // browser popup (which is also the fallback if thermal fails, so the
    // operator always walks away with a receipt).
    function browserPrint(receiptContent) {
        const printWindow = window.open('', '_blank');
        printWindow.document.write(`<pre>${receiptContent.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre>`);
        printWindow.document.title = 'Posziona Receipt';
        printWindow.focus();
        printWindow.print();
        printWindow.close();
    }
    const printReceiptBtn = receiptModal.querySelector('#print-receipt');
    if (printReceiptBtn) {
        printReceiptBtn.addEventListener('click', () => {
            const receiptContent = document.getElementById('receipt-content').textContent;
            if (!receiptContent) return;
            var path = (AppState.settings && AppState.settings.printer_path) || '';
            var station = (typeof getStation === 'function') ? getStation() : '';
            if (!path && !station) {
                browserPrint(receiptContent);
                return;
            }
            fetchJSON(`${API_BASE}/printer/print?db=${db}`, {
                method: 'POST',
                body: JSON.stringify({text: receiptContent, station: station})
            }).catch(function(e) {
                showError(t('printer_failed') + ': ' + (e.message || e));
                browserPrint(receiptContent);
            });
        });
    }

    // Close receipt button (also re-enables cash sales for the next checkout)
    const closeReceiptBtn = receiptModal.querySelector('#close-receipt');
    if (closeReceiptBtn) {
        closeReceiptBtn.addEventListener('click', () => {
            receiptModal.classList.add('hidden');
            window._completeCashSaleInProgress = false;
        });
    }

    // Complete cash sale button — note: the onclick handler in pos.html already
    // calls window.completeCashSale(), so no duplicate listener is needed here.
    // (Previously both onclick and addEventListener were attached, causing the
    // function to fire twice and create a duplicate order.)

    // Cancel tender button
    const cancelTenderBtn = cashTenderModal.querySelector('#cancel-tender');
    if (cancelTenderBtn) {
        cancelTenderBtn.addEventListener('click', () => {
            window.cancelTender();
        });
    }

    // --- POS Product Context Menu (right-click) ---
    // Checks if the current operator is admin before enabling price/availability edits
    let _isAdminCache = null;
    async function checkAdmin() {
        if (_isAdminCache !== null) return _isAdminCache;
        try {
            const data = await fetchJSON(`${API_BASE}/auth/status`);
            _isAdminCache = data.operator && data.operator.role === 'admin';
        } catch (e) {
            _isAdminCache = false;
        }
        return _isAdminCache;
    }
    
    function showPosContextMenu(pageX, pageY, product, buttonEl) {
        // Remove any existing context menu
        const existing = document.getElementById('pos-context-menu');
        if (existing) existing.remove();
        
        const menu = document.createElement('div');
        menu.id = 'pos-context-menu';
        menu.className = 'pos-context-menu';
        menu.style.left = pageX + 'px';
        menu.style.top = pageY + 'px';
        
        const makeItem = (label, onclick, icon) => {
            const item = document.createElement('div');
            item.className = 'menu-item';
            item.innerHTML = `${icon || ''} <span>${label}</span>`;
            item.onclick = () => { menu.remove(); onclick(); };
            return item;
        };
        
        // Edit Price
        menu.appendChild(makeItem(
            t('edit_price'),
            () => editProductPrice(product),
            '💰'
        ));
        
        // Toggle Availability
        const availLabel = product.is_active ? t('set_unavailable') : t('set_available');
        menu.appendChild(makeItem(
            availLabel,
            () => toggleProductAvailability(product),
            '👁️'
        ));
        
        // Set Stock Count
        menu.appendChild(makeItem(
            t('set_stock'),
            () => editProductStock(product),
            '📦'
        ));
        
        // Close menu on outside click
        const closeMenu = () => { menu.remove(); document.removeEventListener('click', closeMenu); };
        setTimeout(() => document.addEventListener('click', closeMenu), 0);
        
        document.body.appendChild(menu);
    }
    
    async function editProductPrice(product) {
        const admin = await checkAdmin();
        if (!admin) {
            showError(t('admin_access_required'));
            return;
        }

        const newPriceStr = await promptDialog(t('edit_price'), t('enter_new_price'),
            String(product.price), {type: 'number', inputmode: 'decimal'});
        if (newPriceStr === null) return;

        const newPrice = parseFloat(newPriceStr);
        if (isNaN(newPrice) || newPrice < 0) {
            showError(t('invalid_price'));
            return;
        }

        try {
            await fetchJSON(`${API_BASE}/products/products/${product.id}?db=${db}`, {
                method: 'PUT',
                body: JSON.stringify({ price: newPrice })
            });
            product.price = newPrice;
            // Re-render to update displayed price
            const activeSub = document.querySelector('.subsection.active');
            if (activeSub) {
                loadProducts(activeSub.dataset.subsectionId);
            }
        } catch (e) {
            showError(e.message || t('price_update_failed'));
        }
    }
    
    async function toggleProductAvailability(product) {
        const admin = await checkAdmin();
        if (!admin) {
            showError(t('admin_access_required'));
            return;
        }
        
        const newActive = !product.is_active;
        try {
            await fetchJSON(`${API_BASE}/products/products/${product.id}?db=${db}`, {
                method: 'PUT',
                body: JSON.stringify({ is_active: newActive ? 1 : 0 })
            });
            product.is_active = newActive;
            // Re-render to update displayed state
            const activeSub = document.querySelector('.subsection.active');
            if (activeSub) {
                loadProducts(activeSub.dataset.subsectionId);
            }
        } catch (e) {
            showError(e.message || t('availability_update_failed'));
        }
    }

    async function editProductStock(product) {
        const admin = await checkAdmin();
        if (!admin) {
            showError(t('admin_access_required'));
            return;
        }

        const currentStock = product.stock_count === null ? '' : String(product.stock_count);
        const newStockStr = await promptDialog(t('stock'), t('enter_new_stock'),
            currentStock, {type: 'number', inputmode: 'numeric'});
        if (newStockStr === null) return; // User cancelled

        const trimmed = newStockStr.trim();
        let newStock = null;
        if (trimmed !== '') {
            newStock = parseInt(trimmed, 10);
            if (isNaN(newStock) || newStock < 0) {
                showError(t('invalid_stock'));
                return;
            }
        }

        try {
            await fetchJSON(`${API_BASE}/products/products/${product.id}?db=${db}`, {
                method: 'PUT',
                body: JSON.stringify({ stock: newStock })
            });
            product.stock_count = newStock;
            // Re-render to update displayed stock
            const activeSub = document.querySelector('.subsection.active');
            if (activeSub) {
                loadProducts(activeSub.dataset.subsectionId);
            }
        } catch (e) {
            showError(e.message || t('stock_update_failed'));
        }
    }
    
    // --- Live availability updates via SSE ---
    // Availability toggle mode: press Shift+L to enter "availability toggle mode",
    // then click any product to toggle its availability (is_active).
    // Shift+Click directly opens the stock count editor.
    let availabilityToggleMode = false;

    // --- Connection state (see connectSSEEvents) ---
    let connected = true;
    let offlineTimer = null;

    // Debounced banner: an SSE blip reconnects in about a second, so the
    // warning waits a moment; the checkout button goes dead at once
    // (clicking it while offline could only fail after the PIN/tender).
    function setConnected(isConnected) {
        const wasOffline = !connected;
        connected = isConnected;
        if (connPill) connPill.dataset.state = isConnected ? 'online' : 'offline';
        if (connLabel) connLabel.textContent = t(isConnected ? 'online' : 'offline');
        if (isConnected) {
            if (offlineTimer) {
                clearTimeout(offlineTimer);
                offlineTimer = null;
            }
            hideBanner();
            if (wasOffline) {
                // Adds that failed while offline never reached the server:
                // adopt the server's cart instead of guessing what landed.
                loadCart();
            }
        } else if (!offlineTimer) {
            offlineTimer = setTimeout(function() {
                offlineTimer = null;
                showBanner(t('connection_lost'));
            }, 3000);
        }
        if (checkoutBtn) {
            checkoutBtn.disabled = !isConnected;
            checkoutBtn.title = isConnected ? '' : t('connection_lost');
        }
        return isConnected;
    }

    // --- Add keyboard shortcut before connectSSEEvents ---
    document.addEventListener('keydown', function(e) {
        // Shift+L: enter availability toggle mode
        if (e.shiftKey && (e.key === 'l' || e.key === 'L')) {
            e.preventDefault();
            availabilityToggleMode = true;
            productsGrid.classList.add('availability-toggle-mode');
            showError(t('availability_toggle_mode'));
            // Exit toggle mode after 5 seconds of inactivity
            setTimeout(function() {
                if (availabilityToggleMode) {
                    availabilityToggleMode = false;
                    productsGrid.classList.remove('availability-toggle-mode');
                }
            }, 5000);
        }
        // Escape: exit toggle mode
        if (e.key === 'Escape') {
            availabilityToggleMode = false;
            productsGrid.classList.remove('availability-toggle-mode');
        }
    });

    function connectSSEEvents() {
        const evtSource = new EventSource(`${API_BASE}/events`);

        // Live/offline state. The cart and every sale live on the server,
        // so a dropped Wi-Fi must be visible: one toast per failed tap and
        // a checkout button that still looks ready is how a busy operator
        // keeps "selling" nothing for ten minutes.
        evtSource.addEventListener('open', function() {
            setConnected(true);
        });
        evtSource.addEventListener('error', function() {
            // EventSource retries by itself; keep the state honest meanwhile.
            console.warn('SSE connection error, will retry...');
            setConnected(false);
        });

        // Single product update (toggled active/archived/deleted)
        evtSource.addEventListener('product_update', function(event) {
            const payload = JSON.parse(event.data);
            handleProductUpdate(payload);
        });

        // Bulk product update
        evtSource.addEventListener('bulk_product_update', function(event) {
            const payload = JSON.parse(event.data);
            if (isOtherParty(payload)) return;
            // For bulk updates, reload the current subsection to pick up changes
            reloadActiveSubsection();
            // Check if any cart items need trimming due to stock changes
            if (payload.stock_count !== undefined && payload.stock_count !== null) {
                _trimCartForStock(payload.product_ids, payload.stock_count);
            }
        });

        // Settings update (e.g. default_payment_method, auto_checkout, etc.)
        evtSource.addEventListener('settings_update', function(event) {
            // Not filtered by party: counter settings (payment method,
            // printer...) are shared by every party on this machine.
            // Re-fetch settings so checkout logic picks up the new values
            loadSettings();
        });

        // Database corruption — persistent banner, must not be missed.
        // The server already quarantined the file and recreated a fresh
        // DB; sales can continue, data comes back via snapshot restore.
        evtSource.addEventListener('database_corruption', function(event) {
            const payload = JSON.parse(event.data);
            let msg = `DATABASE PROBLEM on "${payload.db}": sales continue on a fresh database.`;
            if (payload.snapshot) {
                msg += ` A snapshot (${payload.snapshot}) is available to restore from.`;
            } else {
                msg += ' NO snapshot exists yet — data may be lost.';
            }
            if (payload.salvage) {
                msg += ` A salvage copy was kept (${payload.salvage}).`;
            }
            msg += ' Tell the admin immediately.';
            showBanner(msg);
        });
    }

    // Product ids are per party DB (every party has a product 1): events
    // from a party this screen is not selling for must be ignored.
    function isOtherParty(payload) {
        return payload && payload.db && payload.db !== db;
    }

    function reloadActiveSubsection() {
        const activeSub = document.querySelector('.subsection.active');
        if (activeSub) {
            loadProducts(activeSub.dataset.subsectionId);
        }
    }

    function handleProductUpdate(payload) {
        if (isOtherParty(payload)) return;

        // If this product is in the cart and stock is now insufficient,
        // trim the cart quantity to the new available stock (silent)
        if (payload.stock_count !== undefined && payload.stock_count !== null) {
            _trimCartForStock([payload.product_id], payload.stock_count);
        }

        // Re-render the grid from the server: every button then gets fresh
        // availability and a single click handler built from current data.
        reloadActiveSubsection();
    }

    // --- Live availability updates via SSE ---
    // Connect to the server-sent events stream so that when an admin
    // toggles product availability (active/archived) on the web admin
    // panel, the change is reflected instantly on the POS screen
    // without requiring a page reload or cart reset.

    /**
     * Check if any cart items exceed the new stock count and trim them.
     * product_ids: array of product IDs (or null for all)
     * newStock: the new stock count (applies to all listed products)
     */
    function _trimCartForStock(product_ids, newStock) {
        if (newStock === null || newStock === undefined) return;
        const ids = product_ids ? product_ids : cart.map(i => i.product_id);
        for (const pid of ids) {
            const cartItem = cart.find(i => i.product_id === pid);
            if (cartItem && newStock < cartItem.quantity) {
                // Stock depleted: drop the item; otherwise shrink to newStock.
                // (quantities < 1 are rejected by /cart/update.)
                const url = newStock <= 0
                    ? `${API_BASE}/cart/remove?db=${db}`
                    : `${API_BASE}/cart/update?db=${db}`;
                fetchJSON(url, {
                    method: 'POST',
                    body: JSON.stringify({ product_id: pid, quantity: newStock })
                }).then(function(data) {
                    cart = data.cart;
                    updateCartDisplay();
                }).catch(function(e) {
                    console.error('Failed to trim cart after stock change:', e);
                });
            }
        }
    }

    // --- Restore the server-side cart (reload, language switch, crash) ---
    // The cart lives in the session: without this a refreshed screen shows
    // an empty cart while the server still holds the items.
    async function loadCart() {
        try {
            const data = await fetchJSON(`${API_BASE}/cart/?db=${db}`);
            cart = data.items || [];
            discount = data.discount || null;
            updateCartDisplay();
        } catch (e) {
            console.error('Failed to load cart:', e);
        }
    }

    // --- Init ---
    loadSettings().then(loadCart);
    loadSections();
    connectSSEEvents();

    // Hide admin button if user is not admin
    fetchJSON(`${API_BASE}/auth/status`)
        .then(function(data) {
            if (data.operator && data.operator.role !== 'admin') {
                if (adminBtn) {
                    adminBtn.style.display = 'none';
                }
            }
        })
        .catch(function() {
            // If auth status fails, just leave the button visible
        });
});
