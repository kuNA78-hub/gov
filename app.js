// State variables for the frontend
let activeCitizenId = 1;
let currentCitizen = null;
let currentBankAccounts = null;
let currentBlockchain = null;
let currentLogs = null;
let currentRules = null;
let currentAuditTrail = null;
let currentSettlements = null;

// Global container to store the active QR payload for scanner autoload
let activeQrPayload = "";
let activeRole = null;
let activeMerchantVpa = "";
let activeMerchantName = ""; // human-readable name for DB filtering
let merchantPollInterval = null; // real-time balance poller for merchant view


const API_BASE = (window.location.protocol === "file:" || window.location.port !== "8080") ? "http://localhost:8080" : "";

// Format number as Indian Rupees
function formatINR(val) {
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(val);
}

// Initial UI load
document.addEventListener("DOMContentLoaded", () => {
  setCitizen(1);
  updateEconomicCalculator();
  showLandingPage();
});

// Modal Gateway Visibility Helpers
function openLoginGateway() {
  const gateway = document.getElementById("role-login-gateway");
  if (gateway) gateway.style.display = "flex";
}

function closeLoginGateway() {
  const gateway = document.getElementById("role-login-gateway");
  if (gateway) gateway.style.display = "none";
}

function showLandingPage() {
  logoutSession();
}

// Dynamic role-based session handlers
async function loginAsRole(role) {
  activeRole = role;
  
  closeLoginGateway();
  
  const landing = document.getElementById("view-landing");
  const simulator = document.getElementById("view-simulator");
  const dashboard = document.getElementById("simulator-active-dashboard");
  const govCont = document.getElementById("dashboard-gov-container");
  const citizenCont = document.getElementById("dashboard-citizen-container");
  const merchantCont = document.getElementById("dashboard-merchant-container");
  
  if (landing) landing.style.display = "none";
  if (simulator) simulator.style.display = "block";
  if (dashboard) dashboard.style.display = "block";
  
  if (govCont) govCont.style.display = "none";
  if (citizenCont) citizenCont.style.display = "none";
  if (merchantCont) merchantCont.style.display = "none";

  // Change Navbar login button to LOGOUT
  const loginBtn = document.getElementById("nav-login-btn");
  if (loginBtn) {
    loginBtn.innerText = "LOGOUT";
    loginBtn.onclick = logoutSession;
    loginBtn.className = "swiss-btn swiss-btn-outline";
  }

  // Pre-resolve active merchant parameters BEFORE fetchState() runs
  if (role === 'merchant') {
    const merchantVpa = document.getElementById("login-merchant-select").value;
    activeMerchantVpa = merchantVpa;
    sessionStorage.setItem('merchantId', merchantVpa);

    let mName = "Balaji Kirana Store";
    if (merchantVpa === "balaji.grocery@sbi") {
      mName = "Balaji Kirana Store";
    } else if (merchantVpa === "arogya.meds@hdfc") {
      mName = "Arogya Pharmacy";
    } else if (merchantVpa === "sharma.electronics@icici") {
      mName = "Sharma Electronics";
    } else if (merchantVpa === "liquor.palace@pnb") {
      mName = "Local Liquor Palace";
    }
    activeMerchantName = mName;
    sessionStorage.setItem('merchantName', mName);
  } else {
    activeMerchantVpa = "";
    activeMerchantName = "";
  }

  await fetchState(); // Pull latest database/blockchain states first

  if (role === 'gov') {
    if (govCont) govCont.style.display = "grid";
    document.getElementById("active-session-title").innerText = "ROLE: GOVERNMENT ADMIN // SECURE AUDIT PORTAL";
  } else if (role === 'citizen') {
    if (citizenCont) citizenCont.style.display = "flex";
    const citizenId = document.getElementById("login-citizen-select").value;
    await setCitizen(Number(citizenId));
    document.getElementById("active-session-title").innerText = `ROLE: BENEFICIARY // WALLET: ${currentCitizen ? currentCitizen.name : 'RAMESH KUMAR'}`;
  } else if (role === 'merchant') {
    if (merchantCont) merchantCont.style.display = "grid";
    
    // Find merchant details
    let mCategory = "GROCERY // MCC 5411";
    let bankDetails = "State Bank of India (Acc: SBI-9021-002)";
    
    if (activeMerchantVpa === "balaji.grocery@sbi") {
      mCategory = "GROCERY // MCC 5411"; bankDetails = "State Bank of India (Acc: SBI-9021-002)";
    } else if (activeMerchantVpa === "arogya.meds@hdfc") {
      mCategory = "PHARMACY // MCC 5912"; bankDetails = "HDFC Bank (Acc: HDFC-8812-094)";
    } else if (activeMerchantVpa === "sharma.electronics@icici") {
      mCategory = "CONSUMER TECH // MCC 5732"; bankDetails = "ICICI Bank (Acc: ICICI-3341-229)";
    } else if (activeMerchantVpa === "liquor.palace@pnb") {
      mCategory = "ALCOHOL (RESTRICTED) // MCC 5921"; bankDetails = "Punjab National Bank (Acc: PNB-1102-441)";
    }

    document.getElementById("merchant-own-name").innerText = activeMerchantName.toUpperCase();
    document.getElementById("merchant-own-badge").innerText = mCategory;
    document.getElementById("merchant-own-vpa").innerText = `UPI VPA: ${activeMerchantVpa}`;
    document.getElementById("merchant-own-bank-details").innerText = bankDetails;

    // Fetch ONLY this merchant's state (balance, settlements, logs) via filtered endpoint
    try {
      const merchantStateRes = await fetch(`${API_BASE}/api/merchant/state?merchantId=${encodeURIComponent(activeMerchantVpa)}`);
      if (merchantStateRes.ok) {
        const merchantState = await merchantStateRes.json();
        // Set bank balance from merchant-specific response
        const balEl = document.getElementById("merchant-own-bank-balance");
        if (balEl) balEl.innerText = formatINR(merchantState.bankBalance);
        // Set ONLY this merchant's settlements
        currentSettlements = merchantState.settlements;
        renderSettlements();
        // Set ONLY this merchant's logs (+ system logs)
        currentLogs = merchantState.logs;
        renderLogs();
      }
    } catch (e) {
      console.error('Failed to fetch merchant state:', e);
    }

    // Still fetch banks for the card balance display
    updateMerchantBalanceDisplay();
    document.getElementById("active-session-title").innerText = `ROLE: RETAILER // TERMINAL: ${mName.toUpperCase()}`;

    // Real-time polling: refresh THIS merchant's data every 3 seconds using filtered endpoint
    if (merchantPollInterval) clearInterval(merchantPollInterval);
    merchantPollInterval = setInterval(async () => {
      if (activeRole !== 'merchant') { clearInterval(merchantPollInterval); return; }
      try {
        const [banksRes, merchantStateRes] = await Promise.all([
          fetch(`${API_BASE}/api/banks`),
          fetch(`${API_BASE}/api/merchant/state?merchantId=${encodeURIComponent(activeMerchantVpa)}`)
        ]);
        if (banksRes.ok) {
          currentBankAccounts = await banksRes.json();
          updateMerchantBalanceDisplay();
          renderMerchants(); // refresh card balances in-place
        }
        if (merchantStateRes.ok) {
          const merchantState = await merchantStateRes.json();
          // Update bank balance from filtered response
          const balEl = document.getElementById("merchant-own-bank-balance");
          if (balEl) {
            const newVal = formatINR(merchantState.bankBalance);
            if (balEl.innerText !== newVal) {
              balEl.style.color = "#0ca678";
              balEl.innerText = newVal;
              setTimeout(() => { balEl.style.color = "var(--swiss-black)"; }, 1200);
            }
          }
          // Update ONLY this merchant's settlements
          currentSettlements = merchantState.settlements;
          renderSettlements();
          // Update ONLY this merchant's logs
          currentLogs = merchantState.logs;
          renderLogs();
        }
      } catch (e) { /* ignore network blips */ }
    }, 3000);
  }
}

function updateMerchantBalanceDisplay() {
  if (!currentBankAccounts || !activeMerchantVpa) return;
  const balanceKey = MERCHANT_BANK_KEY[activeMerchantVpa] || "merchantSbi";

  const acc = currentBankAccounts[balanceKey];
  if (acc) {
    const el = document.getElementById("merchant-own-bank-balance");
    if (el) {
      const newVal = formatINR(acc.balance);
      if (el.innerText !== newVal) {
        el.style.color = "#0ca678"; // flash green on update
        el.innerText = newVal;
        setTimeout(() => { el.style.color = "var(--swiss-black)"; }, 1200);
      }
    }
  }

  // Also refresh balances on individual merchant cards (if rendered)
  if (typeof MERCHANT_LIST !== 'undefined') {
    MERCHANT_LIST.forEach(m => {
      const key = MERCHANT_BANK_KEY[m.pa];
      const cardBalEl = document.getElementById(`card-bal-${m.pa.replace(/[@.]/g, '-')}`);
      if (cardBalEl && currentBankAccounts && currentBankAccounts[key]) {
        const newBal = formatINR(currentBankAccounts[key].balance);
        if (cardBalEl.innerText !== newBal) {
          cardBalEl.style.color = "#0ca678";
          cardBalEl.innerText = newBal;
          setTimeout(() => { cardBalEl.style.color = ""; }, 1200);
        }
      }
    });
  }
}

function logoutSession() {
  closeLoginGateway();
  
  // Clear any running merchant poll
  if (merchantPollInterval) { clearInterval(merchantPollInterval); merchantPollInterval = null; }

  // Clear merchant session data
  sessionStorage.removeItem('merchantId');
  sessionStorage.removeItem('merchantName');

  const landing = document.getElementById("view-landing");

  const simulator = document.getElementById("view-simulator");
  const dashboard = document.getElementById("simulator-active-dashboard");
  
  if (landing) landing.style.display = "block";
  if (simulator) simulator.style.display = "none";
  if (dashboard) dashboard.style.display = "none";
  
  activeRole = null;
  activeMerchantVpa = "";
  activeMerchantName = "";

  // Reset global state arrays
  currentSettlements = [];
  currentLogs = [];

  // Clear DOM elements
  const settlementsTable = document.getElementById("settlements-table-body");
  if (settlementsTable) {
    settlementsTable.innerHTML = "";
  }
  const consoleLogs = document.getElementById("console-logs");
  if (consoleLogs) {
    consoleLogs.innerHTML = "";
  }

  // Change Navbar logout button to LOGIN
  const loginBtn = document.getElementById("nav-login-btn");
  if (loginBtn) {
    loginBtn.innerText = "LOGIN";
    loginBtn.onclick = openLoginGateway;
    loginBtn.className = "swiss-btn";
  }
}

function showOwnMerchantQr() {
  if (activeMerchantVpa) {
    showMerchantQr(activeMerchantVpa);
  }
}

// Switch dashboard tabs/panels
function switchView(viewId) {
  document.querySelectorAll(".dashboard-view").forEach(view => {
    view.classList.remove("active");
  });
  
  document.querySelectorAll(".sidebar-link").forEach(tab => {
    tab.classList.remove("active");
  });
  
  const targetView = document.getElementById(`view-${viewId}`);
  if (targetView) {
    targetView.classList.add("active");
  }
  
  const targetTab = document.getElementById(`tab-${viewId}`);
  if (targetTab) {
    targetTab.classList.add("active");
  }

  // Pull latest state if opening the simulator or production views
  if (viewId === 'simulator' || viewId === 'production') {
    fetchState();
  }
}

// Fetch all database states from the API server
async function fetchState() {
  try {
    // 1. Fetch active citizen
    const citizenRes = await fetch(`${API_BASE}/api/citizen/${activeCitizenId}`);
    if (citizenRes.ok) {
      currentCitizen = await citizenRes.json();
      renderVouchers();
      updateHeaderStats();
    }

    // 2. Fetch banks
    const banksRes = await fetch(`${API_BASE}/api/banks`);
    if (banksRes.ok) {
      currentBankAccounts = await banksRes.json();
      renderBankAccounts();
      renderEscrowBalance();
    }

    // 3. Fetch ledger blocks
    const ledgerRes = await fetch(`${API_BASE}/api/ledger`);
    if (ledgerRes.ok) {
      currentBlockchain = await ledgerRes.json();
      renderBlocks();
      updateCirculatingSupply();
    }

    // 4. Fetch logs
    let logsUrl = `${API_BASE}/api/logs`;
    if (activeRole === 'merchant' && activeMerchantName) {
      logsUrl += `?merchant=${encodeURIComponent(activeMerchantName)}`;
    }
    const logsRes = await fetch(logsUrl);
    if (logsRes.ok) {
      currentLogs = await logsRes.json();
      renderLogs();
    }

    // 5. Fetch MCC rules
    const rulesRes = await fetch(`${API_BASE}/api/rules`);
    if (rulesRes.ok) {
      currentRules = await rulesRes.json();
      renderRulesEditor();
    }

    // 6. Fetch Audit Trail
    const auditRes = await fetch(`${API_BASE}/api/audit-trail`);
    if (auditRes.ok) {
      currentAuditTrail = await auditRes.json();
      renderAuditTrail();
    }

    // 7. Fetch Settlements
    let settleUrl = `${API_BASE}/api/settlements`;
    if (activeRole === 'merchant' && activeMerchantName) {
      settleUrl += `?merchant=${encodeURIComponent(activeMerchantName)}`;
    }
    const settleRes = await fetch(settleUrl);
    if (settleRes.ok) {
      currentSettlements = await settleRes.json();
      renderSettlements();
    }

    // Render merchant terminals
    renderMerchants();
    updateMerchantBalanceDisplay();

  } catch (err) {
    console.error("API Connection error.", err);
    const consoleBox = document.getElementById("console-logs");
    if (consoleBox) {
      consoleBox.innerHTML = `<div class="console-log-entry error">[CONNECTION ERROR] Express backend server is offline! Please run 'npm start' in the console.</div>`;
    }
  }
}

// Citizen updates
async function setCitizen(citizenId) {
  activeCitizenId = citizenId;
  
  const btn1 = document.getElementById("btn-citizen-1");
  const btn2 = document.getElementById("btn-citizen-2");
  if (btn1 && btn2) {
    btn1.className = activeCitizenId === 1 ? "swiss-btn" : "swiss-btn swiss-btn-outline";
    btn2.className = activeCitizenId === 2 ? "swiss-btn" : "swiss-btn swiss-btn-outline";
  }

  const nameEl = document.getElementById("citizen-name");
  const distEl = document.getElementById("citizen-district");
  if (activeCitizenId === 1) {
    if (nameEl) nameEl.innerText = "RAMESH KUMAR";
    if (distEl) distEl.innerText = "DIST-03 (WAYANAD)";
  } else {
    if (nameEl) nameEl.innerText = "SUNITA DEVI";
    if (distEl) distEl.innerText = "DIST-05 (IDUKKI)";
  }

  showPhoneHome();
}

// -------------------------------------------------------------
// PANEL 1: GOVERNMENT PORTAL RENDERERS & ACTIONS
// -------------------------------------------------------------

function renderEscrowBalance() {
  if (!currentBankAccounts) return;
  const bal = currentBankAccounts.govEscrow.balance;
  const el = document.getElementById("gov-escrow-cash");
  if (el) el.innerText = formatINR(bal);
}

function updateCirculatingSupply() {
  if (!currentCitizen || !currentBlockchain) return;
  // Circular supply computed by escrow usage
  const escrowRemaining = currentBankAccounts ? currentBankAccounts.govEscrow.balance : 80000;
  let totalCirculating = 100000 - escrowRemaining;
  if (totalCirculating < 0) totalCirculating = 0;

  const el = document.getElementById("token-circulating-supply");
  if (el) el.innerText = formatINR(totalCirculating);
}

function renderRulesEditor() {
  const container = document.getElementById("mcc-rules-rows");
  if (!container || !currentRules) return;

  container.innerHTML = "";
  
  const voucherTypes = [
    { key: "FOOD", name: "Food Vouchers (FOOD SUBSIDY)" },
    { key: "MEDICAL", name: "Medical Vouchers (MEDICAL DISASTER AID)" },
    { key: "AGRI", name: "Agriculture Vouchers (KHARIF INPUT AID)" }
  ];

  voucherTypes.forEach(prog => {
    const mccs = currentRules[prog.key] || [];
    const row = document.createElement("div");
    row.style.borderBottom = "1px solid #ddd";
    row.style.padding = "0.4rem 0";
    row.style.display = "flex";
    row.style.justifyContent = "space-between";
    row.style.alignItems = "center";
    
    let tagsHtml = mccs.map(mcc => `
      <span style="display: inline-flex; align-items: center; background-color: var(--swiss-muted-gray); border: 1px solid black; padding: 0.1rem 0.3rem; font-size: 0.7rem; font-weight: bold; font-family: monospace;">
        ${mcc}
        <span onclick="removeMccRule('${prog.key}', '${mcc}')" style="margin-left: 0.3rem; color: var(--swiss-red); cursor: pointer; font-weight: bold;">×</span>
      </span>
    `).join(' ');

    if (mccs.length === 0) {
      tagsHtml = `<span style="font-size: 0.7rem; color: #999;">No MCC codes allowed</span>`;
    }

    row.innerHTML = `
      <div style="flex-grow: 1; padding-right: 10px;">
        <span class="swiss-label-small" style="font-size: 0.65rem; font-weight: bold; display: block;">${prog.name}</span>
        <div style="display: flex; gap: 0.2rem; flex-wrap: wrap; margin-top: 0.2rem;">
          ${tagsHtml}
        </div>
      </div>
      <div style="display: flex; align-items: center; gap: 0.2rem;">
        <input class="swiss-input" type="text" placeholder="MCC" id="add-mcc-${prog.key}" style="width: 50px; padding: 0.2rem; font-size: 0.7rem; border-width: 1px; height: 26px;">
        <button class="swiss-btn" style="padding: 0.2rem 0.4rem; font-size: 0.7rem; border-width: 1px; height: 26px;" onclick="addMccRule('${prog.key}')">+</button>
      </div>
    `;
    container.appendChild(row);
  });
}

async function addMccRule(voucherType) {
  const input = document.getElementById(`add-mcc-${voucherType}`);
  const mcc = input.value.trim();
  if (!mcc || isNaN(mcc) || mcc.length !== 4) {
    alert("Please enter a valid 4-digit Merchant Category Code (MCC).");
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/rules/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voucherType, mcc })
    });
    if (res.ok) {
      input.value = "";
      await fetchState();
    }
  } catch (err) {
    console.error(err);
  }
}

async function removeMccRule(voucherType, mcc) {
  try {
    const res = await fetch(`${API_BASE}/api/rules/remove`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voucherType, mcc })
    });
    if (res.ok) {
      await fetchState();
    }
  } catch (err) {
    console.error(err);
  }
}

function renderAuditTrail() {
  const tbody = document.getElementById("gov-audit-trail-body");
  if (!tbody || !currentAuditTrail) return;

  tbody.innerHTML = "";
  if (currentAuditTrail.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#999; padding: 1rem;">No events logged.</td></tr>`;
    return;
  }

  currentAuditTrail.forEach(evt => {
    const tr = document.createElement("tr");
    let typeColor = "black";
    if (evt.type.startsWith("MINT")) typeColor = "#0066cc";
    if (evt.type.startsWith("BURN")) typeColor = "var(--swiss-red)";
    if (evt.status === "REJECTED" || evt.status === "RESTRICTED") typeColor = "orange";

    tr.innerHTML = `
      <td style="padding: 0.2rem; font-family: monospace; font-size: 0.65rem;">${evt.timestamp.substring(11)}</td>
      <td style="padding: 0.2rem; font-weight: bold; color: ${typeColor};">${evt.type}</td>
      <td style="padding: 0.2rem;">${evt.citizen.split(' ')[0]}</td>
      <td style="padding: 0.2rem; font-weight: bold;">₹${evt.amount}</td>
      <td style="padding: 0.2rem;">${evt.merchant}</td>
      <td style="padding: 0.2rem; font-weight: bold; color: ${evt.status === 'SUCCESS' ? '#0ca678' : 'var(--swiss-red)'}">${evt.status}</td>
    `;
    tbody.appendChild(tr);
  });
}

// Minting trigger from Portal panel
async function executeAdminMint() {
  const citizenId = parseInt(document.getElementById("mint-target-citizen").value);
  const type = document.getElementById("mint-voucher-type").value; // FOOD SUBSIDY, MEDICAL DISASTER AID, KHARIF INPUT AID
  const amountVal = parseFloat(document.getElementById("mint-alloc-amount").value);

  if (isNaN(amountVal) || amountVal <= 0) {
    alert("Please enter a valid amount.");
    return;
  }

  let allowedMccs = [];
  if (!currentRules) {
    alert("MCC rules not loaded yet. Please ensure the blockchain node is running and the contract is deployed, then refresh.");
    return;
  }
  if (type === "FOOD SUBSIDY") allowedMccs = currentRules.FOOD;
  if (type === "MEDICAL DISASTER AID") allowedMccs = currentRules.MEDICAL;
  if (type === "KHARIF INPUT AID") allowedMccs = currentRules.AGRI;

  try {
    const res = await fetch(`${API_BASE}/api/mint`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        citizenId,
        name: type,
        amount: amountVal,
        allowedMccs
      })
    });

    if (res.ok) {
      alert("Relief tokens successfully minted and allocated!");
      document.getElementById("mint-alloc-amount").value = "5000";
      await fetchState();
    } else {
      const err = await res.json();
      alert(`Allocation Failed: ${err.error}`);
    }
  } catch (err) {
    console.error(err);
  }
}

// -------------------------------------------------------------
// PANEL 2: CITIZEN RELIEF APP RENDERERS & ACTIONS (Smartphone)
// -------------------------------------------------------------

function renderVouchers() {
  const container = document.getElementById("vouchers-list");
  if (!container || !currentCitizen) return;

  container.innerHTML = "";
  
  currentCitizen.vouchers.forEach(v => {
    const card = document.createElement("div");
    card.style.border = "2px solid var(--swiss-black)";
    card.style.padding = "0.5rem";
    card.style.backgroundColor = "var(--swiss-white)";
    card.style.display = "flex";
    card.style.justifyContent = "space-between";
    card.style.alignItems = "center";

    card.innerHTML = `
      <div style="display: flex; align-items: center; gap: 0.4rem;">
        <span style="font-size: 1.1rem;">${v.icon}</span>
        <div>
          <span style="font-weight: 700; font-size: 0.75rem; display: block; line-height: 1.1;">${v.name}</span>
          <span class="swiss-meta-label" style="font-size: 0.55rem; color:#666;">MCCs: ${v.allowedMccs.join(', ')}</span>
        </div>
      </div>
      <div style="text-align: right;">
        <span style="font-weight: 900; font-size: 0.95rem; color: var(--swiss-black);">${formatINR(v.balance)}</span>
      </div>
    `;
    container.appendChild(card);
  });
}

function showPhoneHome() {
  const homeBtn = document.getElementById("phone-nav-home");
  const histBtn = document.getElementById("phone-nav-history");
  const infoBtn = document.getElementById("phone-nav-info");
  if (homeBtn && histBtn && infoBtn) {
    homeBtn.className = "phone-nav-btn active";
    histBtn.className = "phone-nav-btn";
    infoBtn.className = "phone-nav-btn";
  }

  const screenContent = document.getElementById("phone-content");
  if (!screenContent || !currentCitizen) return;

  screenContent.innerHTML = `
    <div id="wallet-view" style="display: flex; flex-direction: column; height: 100%; justify-content: space-between;">
      <div>
        <div style="border-bottom: 2px solid var(--swiss-black); padding-bottom: 0.3rem; margin-bottom: 0.6rem; display: flex; justify-content: space-between; align-items: center;">
          <div>
            <span class="swiss-meta-label" style="font-size: 0.55rem;">BENEFICIARY</span>
            <div style="font-weight: 700; font-size: 0.95rem;">${currentCitizen.name}</div>
          </div>
          <div style="text-align: right;">
            <span class="swiss-meta-label" style="font-size: 0.55rem;">DISTRICT ID</span>
            <div style="font-weight: 700; font-size: 0.75rem;">${currentCitizen.district.split(' ')[1]}</div>
          </div>
        </div>

        <span class="swiss-label-small" style="font-size: 0.6rem; color: #ff3000; margin-bottom: 0.4rem; display: block;">AVAILABLE VOUCHERS</span>
        <div id="vouchers-list" style="display: flex; flex-direction: column; gap: 0.4rem; margin-bottom: 1rem;"></div>
      </div>

      <div style="border-top: 2px solid var(--swiss-black); padding-top: 0.8rem; background-color: var(--swiss-white);">
        <span class="swiss-label-small" style="display: block; margin-bottom: 0.4rem; font-size:0.6rem; color: var(--swiss-red);">SIMULATE SCAN (UPI QR)</span>
        
        <div style="display: flex; flex-direction: column; gap: 0.4rem;">
          <div>
            <input type="text" class="swiss-input" id="custom-qr-input" placeholder="Paste or type upi://pay?pa=..." style="padding: 0.3rem 0.5rem; font-size: 0.65rem; height: 28px; border-width: 1.5px;">
          </div>
          
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 0.25rem;">
            <button class="swiss-btn swiss-btn-outline" style="padding: 0.25rem; font-size: 0.52rem; border-width: 1px; height: 24px; text-align: center;" onclick="prefillQr('upi://pay?pa=balaji.grocery@sbi&pn=Balaji Kirana Store&mc=5411&am=100')">
              🍲 GROCERY (MCC 5411)
            </button>
            <button class="swiss-btn swiss-btn-outline" style="padding: 0.25rem; font-size: 0.52rem; border-width: 1px; height: 24px; text-align: center;" onclick="prefillQr('upi://pay?pa=arogya.meds@hdfc&pn=Arogya Pharmacy&mc=5912&am=100')">
              💊 PHARMACY (MCC 5912)
            </button>
            <button class="swiss-btn swiss-btn-outline" style="padding: 0.25rem; font-size: 0.52rem; border-width: 1px; height: 24px; text-align: center;" onclick="prefillQr('upi://pay?pa=sharma.electronics@icici&pn=Sharma Electronics&mc=5732&am=100')">
              ⚡ ELECTRONICS (MCC 5732)
            </button>
            <button class="swiss-btn swiss-btn-outline" style="padding: 0.25rem; font-size: 0.52rem; border-width: 1px; height: 24px; text-align: center;" onclick="prefillQr('upi://pay?pa=liquor.palace@pnb&pn=Local Liquor Palace&mc=5921&am=100')">
              🍺 LIQUOR (MCC 5921)
            </button>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1.2fr; gap: 0.4rem; align-items: end; margin-top: 0.2rem;">
            <div>
              <label class="swiss-meta-label" style="font-size: 0.5rem; display: block; margin-bottom: 0.1rem;">AMOUNT (₹)</label>
              <input type="number" id="preview-pay-amount" value="100" style="padding: 0.3rem 0.5rem; font-size: 0.7rem; height: 28px; border-width: 1.5px;" class="swiss-input">
            </div>
            <button class="swiss-btn swiss-btn-red" style="padding: 0.3rem; font-size: 0.65rem; height: 28px; border-width: 1.5px;" onclick="handleCustomQrSubmit()">
              PAY &amp; BURN
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
  renderVouchers();
}

function prefillQr(qrString) {
  const input = document.getElementById("custom-qr-input");
  if (input) {
    input.value = qrString;
  }
  const urlObj = new URL(qrString.replace('upi://pay', 'http://upi.pay'));
  const am = urlObj.searchParams.get('am');
  const amtInput = document.getElementById("preview-pay-amount");
  if (amtInput && am) {
    amtInput.value = am;
  }
}

function handleCustomQrSubmit() {
  const input = document.getElementById("custom-qr-input");
  const amtInput = document.getElementById("preview-pay-amount");
  if (!input || !input.value.trim()) {
    alert("Please enter or select a mock UPI QR string.");
    return;
  }
  const upiUrl = input.value.trim();
  const editAmount = parseFloat(amtInput.value);
  if (isNaN(editAmount) || editAmount <= 0) {
    alert("Please enter a valid payment amount.");
    return;
  }
  executePaymentFlow(upiUrl, editAmount);
}

function cancelScan() {
  showPhoneHome();
}

async function executePaymentFlow(upiUrl, editAmount) {
  const container = document.getElementById("phone-content");
  if (!container) return;

  container.innerHTML = `
    <div style="flex:1; display:flex; flex-direction:column; justify-content:center; text-align:center; padding:1rem;">
      <div class="qr-scanner-window" style="width: 50px; height: 50px; border-width:2px; margin: 0 auto 1rem auto;">
        <div class="qr-scanner-laser"></div>
      </div>
      <h3 class="swiss-header-medium" style="margin-bottom:0.5rem; font-size:1rem;">PIPELINE RESOLVING</h3>
      <p style="font-size:0.7rem; color:#666;" id="pipeline-status-text">Checking smart contract voucher rules...</p>
    </div>
  `;

  try {
    const res = await fetch(`${API_BASE}/api/scan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        citizenId: activeCitizenId,
        upiUrl,
        editAmount
      })
    });

    const result = await res.json();
    
    setTimeout(() => {
      const statusText = document.getElementById("pipeline-status-text");
      if (statusText) statusText.innerText = "Verifying Merchant Category Code (MCC)...";
      
      setTimeout(async () => {
        if (result.success) {
          if (statusText) statusText.innerText = "Burning Web3 tokens and releasing escrow cash...";

          setTimeout(() => {
            showTransactionResult(true, `PAYMENT SUCCESSFUL!<br>₹${editAmount} burned on-chain.<br>Escrow bank balance debited directly.`, editAmount, result.citizen.name, upiUrl);
            fetchState();
            
            // Post transaction ticker alert
            const urlObj = new URL(upiUrl.replace('upi://pay', 'http://upi.pay'));
            const pn = decodeURIComponent(urlObj.searchParams.get('pn') || 'Merchant');
            const ticker = document.getElementById("block-transaction-ticker");
            if (ticker) {
              ticker.innerText = `🔥 Token Burn: ₹${editAmount} from ${result.citizen.name.split(' ')[0]} to ${pn.toUpperCase()}`;
            }
          }, 1000);
        } else {
          showTransactionResult(false, result.reason, editAmount, currentCitizen.name, upiUrl);
          fetchState();
        }
      }, 1000);
    }, 1000);

  } catch (err) {
    console.error(err);
    showTransactionResult(false, "API server pipeline error.", editAmount, currentCitizen.name, upiUrl);
  }
}

// Show transaction completion panel inside the mobile screen
function showTransactionResult(isSuccess, message, amount, name, upiUrl) {
  const screenContent = document.getElementById("phone-content");
  if (!screenContent) return;

  let pa = "N/A";
  let pn = "N/A";
  let mc = "N/A";
  try {
    const urlObj = new URL(upiUrl.replace('upi://pay', 'http://upi.pay'));
    pa = urlObj.searchParams.get('pa') || 'N/A';
    const pnRaw = urlObj.searchParams.get('pn') || 'N/A';
    pn = decodeURIComponent(pnRaw);
    mc = urlObj.searchParams.get('mc') || 'N/A';
  } catch (e) {
    console.error("Error parsing QR URL parameters:", e);
  }
  
  screenContent.innerHTML = `
    <div style="flex: 1; display: flex; flex-direction: column; justify-content: center; text-align: center; padding: 0.5rem;">
      <div style="margin: 0 auto 1rem auto; width: 48px; height: 48px; border: 3px solid ${isSuccess ? '#0ca678' : 'var(--swiss-red)'}; display: flex; align-items: center; justify-content: center;">
        <span style="font-size: 1.5rem; color: ${isSuccess ? '#0ca678' : 'var(--swiss-red)'}; font-weight: bold;">
          ${isSuccess ? '✓' : '!'}
        </span>
      </div>
      
      <h3 class="swiss-header-medium" style="color: ${isSuccess ? '#0ca678' : 'var(--swiss-red)'}; margin-bottom: 0.4rem; font-size:1.1rem;">
        ${isSuccess ? 'SETTLED' : 'REJECTED'}
      </h3>
      
      <p style="font-size: 0.75rem; margin-bottom: 1rem; word-wrap: break-word; line-height:1.3;">
        ${message}
      </p>

      <div style="border: 1px solid var(--swiss-black); padding: 0.5rem; background-color: var(--swiss-muted-gray); text-align: left; font-family: monospace; font-size: 0.65rem; margin-bottom: 1rem;">
        <div><strong>STORE:</strong> ${pn.toUpperCase()}</div>
        <div><strong>UPI ID:</strong> ${pa}</div>
        <div><strong>MCC CATEGORY:</strong> ${mc}</div>
        <div><strong>AMOUNT:</strong> ₹${amount}</div>
      </div>

      <button class="swiss-btn" style="margin-bottom:0.5rem;" onclick="showPhoneHome()">RETURN TO WALLET</button>
      <button class="swiss-btn swiss-btn-outline" onclick="showPhoneHistory()">VIEW HISTORY →</button>
    </div>
  `;
}

async function showPhoneHistory() {
  const homeBtn = document.getElementById("phone-nav-home");
  const histBtn = document.getElementById("phone-nav-history");
  const infoBtn = document.getElementById("phone-nav-info");
  if (homeBtn && histBtn && infoBtn) {
    homeBtn.className = "phone-nav-btn";
    histBtn.className = "phone-nav-btn active";
    infoBtn.className = "phone-nav-btn";
  }

  const screenContent = document.getElementById("phone-content");
  if (!screenContent) return;

  // Show loading spinner while fetching fresh data
  screenContent.innerHTML = `<div style="text-align:center; padding:2rem; font-size:0.75rem; opacity:0.6;">Loading history...</div>`;

  // Always fetch fresh data to get the latest transactions
  try {
    const res = await fetch(`${API_BASE}/api/citizen/${activeCitizenId}`);
    if (res.ok) {
      currentCitizen = await res.json();
      renderVouchers();
    }
  } catch(e) {
    console.error('Failed to refresh citizen data for history', e);
  }

  if (!currentCitizen) {
    screenContent.innerHTML = `<div style="font-size:0.75rem; opacity:0.6; text-align:center; padding:2rem 0;">No data available.</div>`;
    return;
  }

  let txRows = "";
  if (!currentCitizen.transactions || currentCitizen.transactions.length === 0) {
    txRows = `<div style="font-size:0.75rem; opacity:0.6; text-align:center; padding: 2rem 0;">No transactions yet.</div>`;
  } else {
    currentCitizen.transactions.forEach(tx => {
      let isSuccess = tx.status === "SUCCESS" || tx.status === "SETTLED";
      let statusColor = isSuccess ? "#0ca678" : "var(--swiss-red)";
      let typeIcon = tx.type === "MINT" ? "↓" : isSuccess ? "✓" : "✗";
      let amtSign = (isSuccess && tx.type !== 'MINT') ? '-' : (tx.type === 'MINT' ? '+' : '-');
      txRows += `
        <div style="border-bottom:1px solid #ddd; padding:0.5rem 0; display:flex; justify-content:space-between; align-items:flex-start; gap:0.3rem;">
          <div style="flex:1; min-width:0;">
            <span style="font-weight:700; font-size:0.72rem; display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${typeIcon} ${tx.program}</span>
            <span class="swiss-meta-label" style="font-size:0.52rem; display:block;">${tx.timestamp} IST</span>
            <span style="font-size:0.5rem; font-weight:bold; color:${statusColor};">${tx.status}</span>
          </div>
          <div style="text-align:right; flex-shrink:0;">
            <span style="font-weight:900; font-size:0.82rem; color:${statusColor};">${amtSign}${formatINR(tx.amount)}</span>
          </div>
        </div>
      `;
    });
  }

  screenContent.innerHTML = `
    <div style="display:flex; flex-direction:column; gap:0.3rem; height:100%;">
      <div style="border-bottom:2px solid var(--swiss-black); padding-bottom:0.3rem; display:flex; justify-content:space-between; align-items:center;">
        <span class="swiss-label-small" style="font-size:0.65rem;">TRANSACTION HISTORY</span>
        <span class="swiss-meta-label" style="font-size:0.52rem;">${currentCitizen.transactions ? currentCitizen.transactions.length : 0} records</span>
      </div>
      <div style="flex:1; overflow-y:auto; padding-right:0.1rem;">
        ${txRows}
      </div>
    </div>
  `;
}

function showPhoneInfo() {
  const homeBtn = document.getElementById("phone-nav-home");
  const histBtn = document.getElementById("phone-nav-history");
  const infoBtn = document.getElementById("phone-nav-info");
  if (homeBtn && histBtn && infoBtn) {
    homeBtn.className = "phone-nav-btn";
    histBtn.className = "phone-nav-btn";
    infoBtn.className = "phone-nav-btn active";
  }

  const screenContent = document.getElementById("phone-content");
  if (!screenContent) return;

  screenContent.innerHTML = `
    <div style="display:flex; flex-direction:column; gap:0.8rem; font-size:0.75rem; line-height:1.3;">
      <div style="border-bottom:2px solid var(--swiss-black); padding-bottom:0.2rem;">
        <span class="swiss-label-small" style="font-size:0.65rem;">SYSTEM SECURITY</span>
      </div>
      
      <div style="border-left: 2px solid var(--swiss-red); padding-left: 0.4rem;">
        <strong>Sovereign Escrow</strong>
        <p style="color:#555; font-size:0.65rem;">Tokens represent funds in government bank accounts. Direct transfers occur Gov escrow ➔ merchant bank.</p>
      </div>

      <div style="border-left: 2px solid var(--swiss-black); padding-left: 0.4rem;">
        <strong>Policy Enforcement</strong>
        <p style="color:#555; font-size:0.65rem;">Smart contracts restrict expenditures to whitelisted Merchant Category Codes (MCCs).</p>
      </div>

      <div style="border-left: 2px solid var(--swiss-black); padding-left: 0.4rem;">
        <strong>Audit Trail</strong>
        <p style="color:#555; font-size:0.65rem;">Every token burn leaves an immutable fingerprint on a permissioned Hyperledger Besu blockchain explorer ledger.</p>
      </div>
    </div>
  `;
}

// -------------------------------------------------------------
// PANEL 3: MERCHANT TERMINAL & BANK LEDGER RENDERERS & ACTIONS
// -------------------------------------------------------------

// Map UPI id -> bank account key in currentBankAccounts
const MERCHANT_BANK_KEY = {
  "balaji.grocery@sbi":        "merchantSbi",
  "arogya.meds@hdfc":          "merchantHdfc",
  "sharma.electronics@icici": "merchantIcici",
  "liquor.palace@pnb":         "merchantPnb"
};

const MERCHANT_LIST = [
  { pa: "balaji.grocery@sbi",        name: "Balaji Grocery Store", mcc: "5411", category: "Grocery/Food" },
  { pa: "arogya.meds@hdfc",          name: "Arogya Pharmacy",      mcc: "5912", category: "Pharmacy/Medical" },
  { pa: "sharma.electronics@icici", name: "Sharma Electronics",   mcc: "5732", category: "Consumer Tech" },
  { pa: "liquor.palace@pnb",         name: "Local Liquor Palace",  mcc: "5921", category: "Alcohol (Restricted)" }
];

function renderMerchants() {
  const grid = document.getElementById("merchant-cards-grid");
  if (!grid) return;

  grid.innerHTML = "";

  MERCHANT_LIST.forEach(m => {
    const bankKey = MERCHANT_BANK_KEY[m.pa];
    const isOwn = (m.pa === activeMerchantVpa);
    const card = document.createElement("div");
    card.id = `merchant-card-${m.pa.replace(/[@.]/g, '-')}`;

    if (isOwn) {
      // ── Full card for the logged-in merchant ──────────────────────────────
      const balText = (currentBankAccounts && currentBankAccounts[bankKey])
        ? formatINR(currentBankAccounts[bankKey].balance)
        : "—";

      card.style.cssText = `border: 2px solid var(--swiss-red); padding: 0.6rem; background-color: #fff5f5; display: flex; flex-direction: column; gap: 0.35rem; position: relative; overflow: hidden;`;

      card.innerHTML = `
        <div style="position: absolute; top: 0; left: 0; width: 4px; height: 100%; background: var(--swiss-red);"></div>
        <div style="padding-left: 0.3rem;">
          <span class="swiss-badge bg-swiss-red" style="font-size:0.5rem; padding: 0.1rem 0.25rem; display: inline-block; margin-bottom: 0.2rem;">MCC ${m.mcc}</span>
          <div style="font-size: 0.72rem; font-weight: 900; line-height: 1.1; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${m.name.toUpperCase()}</div>
          <div class="swiss-meta-label" style="font-family: monospace; font-size: 0.5rem; color: #555; margin-top: 0.1rem; word-break: break-all;">UPI: ${m.pa}</div>
          <div class="swiss-meta-label" style="font-size: 0.5rem; color: var(--swiss-red); margin-top: 0.08rem;">${m.category}</div>
        </div>
        <div style="border-top: 1px solid #f0c0c0; padding-top: 0.3rem; padding-left: 0.3rem; display: flex; justify-content: space-between; align-items: center;">
          <div>
            <div class="swiss-meta-label" style="font-size: 0.48rem; color: #888;">BANK BALANCE</div>
            <div id="card-bal-${m.pa.replace(/[@.]/g, '-')}" style="font-size: 0.88rem; font-weight: 900; transition: color 0.4s;">${balText}</div>
          </div>
          <button class="swiss-btn swiss-btn-red" style="padding: 0.2rem 0.5rem; font-size: 0.58rem; border-width: 1px; height: 26px; white-space: nowrap;" onclick="showMerchantQr('${m.pa}')">
            SHOW QR
          </button>
        </div>
      `;
    } else {
      // ── Minimal locked card for other stores ─────────────────────────────
      card.style.cssText = `border: 1px solid #ccc; padding: 0.5rem 0.6rem; background-color: #f7f7f7; display: flex; align-items: center; justify-content: space-between; gap: 0.4rem; opacity: 0.6;`;

      card.innerHTML = `
        <div style="display: flex; align-items: center; gap: 0.4rem; min-width: 0; flex: 1;">
          <span class="swiss-badge" style="font-size:0.48rem; padding: 0.1rem 0.22rem; flex-shrink: 0; background:#ddd; color:#555; border-color:#bbb;">MCC ${m.mcc}</span>
          <div style="font-size: 0.68rem; font-weight: 700; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; color: #555;">${m.name.toUpperCase()}</div>
        </div>
        <span style="font-size: 0.75rem; color: #bbb; flex-shrink: 0;" title="Login as this store to view details">🔒</span>
      `;
    }

    grid.appendChild(card);
  });
}


function renderBankAccounts() {
  const container = document.getElementById("merchant-bank-ledger-list");
  if (!container || !currentBankAccounts) return;

  container.innerHTML = "";
  
  const merchantKeys = ["merchantSbi", "merchantHdfc", "merchantIcici", "merchantPnb"];
  
  merchantKeys.forEach(key => {
    const acc = currentBankAccounts[key];
    if (!acc) return;
    const card = document.createElement("div");
    card.style.border = "1px solid var(--swiss-black)";
    card.style.padding = "0.4rem";
    card.style.backgroundColor = "var(--swiss-white)";
    
    card.innerHTML = `
      <span class="swiss-meta-label" style="font-size:0.55rem;">${acc.name.split(' ')[0]} BANK</span>
      <div style="font-weight:900; font-size:0.9rem;">${formatINR(acc.balance)}</div>
      <span class="swiss-meta-label" style="font-size: 0.5rem; color:#888;">Acc: ${acc.accNo}</span>
    `;
    container.appendChild(card);
  });
}

function renderSettlements() {
  const tbody = document.getElementById("settlements-table-body");
  if (!tbody || !currentSettlements) return;

  tbody.innerHTML = "";

  // Update record count badge
  const countEl = document.getElementById("merchant-settlement-count");
  if (countEl) countEl.innerText = `${currentSettlements.length} record${currentSettlements.length !== 1 ? 's' : ''}`;

  if (currentSettlements.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:#999; padding: 1rem; font-size: 0.7rem;">No settlements logged yet.</td></tr>`;
    return;
  }

  currentSettlements.forEach((s, idx) => {
    const tr = document.createElement("tr");
    const rowBg = idx % 2 === 0 ? "var(--swiss-white)" : "var(--swiss-muted-gray)";
    tr.style.backgroundColor = rowBg;
    tr.innerHTML = `
      <td style="padding: 0.3rem 0.4rem; font-family: monospace; font-size: 0.63rem; white-space: nowrap;">${s.timestamp ? s.timestamp.substring(11) : '—'}</td>
      <td style="padding: 0.3rem 0.4rem; font-weight: 900; color: #0ca678; text-align: right; white-space: nowrap;">+${formatINR(s.amount)}</td>
      <td style="padding: 0.3rem 0.4rem; font-size: 0.68rem; font-weight: 600;">${s.citizen ? s.citizen.split(' ')[0] : '—'}</td>
      <td style="padding: 0.3rem 0.4rem; font-family: monospace; font-size: 0.58rem; color: #555;">${s.reference || '—'}</td>
    `;
    tbody.appendChild(tr);
  });
}

function showMerchantQr(upiId) {
  let mName = "Merchant";
  let mcc = "0000";
  let category = "Retail";
  let defaultAmount = "1200";

  if (upiId === "balaji.grocery@sbi") {
    mName = "Balaji Kirana Store"; mcc = "5411"; category = "Grocery/Food"; defaultAmount = "1200";
  } else if (upiId === "arogya.meds@hdfc") {
    mName = "Arogya Pharmacy"; mcc = "5912"; category = "Pharmacy/Medical"; defaultAmount = "850";
  } else if (upiId === "sharma.electronics@icici") {
    mName = "Sharma Electronics"; mcc = "5732"; category = "Consumer Tech"; defaultAmount = "4500";
  } else if (upiId === "liquor.palace@pnb") {
    mName = "Local Liquor Palace"; mcc = "5921"; category = "Alcohol (Restricted)"; defaultAmount = "900";
  }

  document.getElementById("qr-modal-merchant-name").innerText = mName.toUpperCase();
  document.getElementById("qr-modal-merchant-category").innerText = `${category.toUpperCase()} // MCC ${mcc}`;
  
  activeQrPayload = `upi://pay?pa=${upiId}&pn=${encodeURIComponent(mName)}&mc=${mcc}&am=${defaultAmount}`;
  document.getElementById("qr-modal-raw-uri").innerText = activeQrPayload;

  const qrGrid = document.getElementById("qr-grid-cells");
  qrGrid.innerHTML = "";
  
  for (let i = 0; i < 100; i++) {
    const cell = document.createElement("div");
    const row = Math.floor(i / 10);
    const col = i % 10;
    let isBlack = false;
    
    if (row < 3 && col < 3) isBlack = (row === 0 || row === 2 || col === 0 || col === 2);
    else if (row < 3 && col > 6) isBlack = (row === 0 || row === 2 || col === 7 || col === 9);
    else if (row > 6 && col < 3) isBlack = (row === 7 || row === 9 || col === 0 || col === 2);
    else isBlack = Math.random() > 0.45;

    cell.style.backgroundColor = isBlack ? "black" : "white";
    qrGrid.appendChild(cell);
  }

  document.getElementById("qr-modal-overlay").style.display = "flex";
}

function closeQrModal() {
  document.getElementById("qr-modal-overlay").style.display = "none";
}

function autoloadQrIntoScanner() {
  closeQrModal();
  switchView('simulator');
  loginAsRole('citizen');
  startScanTransaction(activeQrPayload);
}

// -------------------------------------------------------------
// PANEL 4: PERMISSIONED BLOCKCHAIN EXPLORER RENDERERS
// -------------------------------------------------------------

function renderBlocks() {
  const container = document.getElementById("block-explorer");
  if (!container || !currentBlockchain) return;

  container.innerHTML = "";
  for (let i = currentBlockchain.length - 1; i >= 0; i--) {
    const block = currentBlockchain[i];
    const card = document.createElement("div");
    card.className = "block-card";
    
    card.innerHTML = `
      <div class="block-card-header">
        <span style="font-weight:900; font-size: 0.75rem;">BLOCK #${String(block.height).padStart(3, '0')}</span>
        <span class="swiss-meta-label" style="font-size:0.6rem;">${block.timestamp}</span>
      </div>
      <div style="font-size: 0.7rem; margin-top: 0.3rem;">
        <div style="margin-bottom: 0.1rem;"><strong class="swiss-meta-label" style="font-size:0.55rem;">HASH:</strong> <span style="font-family:monospace; color: var(--swiss-red);">${block.hash.substring(0, 24)}...</span></div>
        <div style="margin-bottom: 0.3rem;"><strong class="swiss-meta-label" style="font-size:0.55rem;">PREV:</strong> <span style="font-family:monospace;">${block.prevHash.substring(0, 16)}...</span></div>
        <div>
          <span class="swiss-label-small" style="font-size: 0.55rem; display: block; margin-bottom: 0.1rem;">TX LEDGER ENTRY:</span>
          <div style="background-color: var(--swiss-muted-gray); padding: 0.3rem; border-left: 2px solid var(--swiss-black); font-family: monospace; font-size: 0.65rem;">
            ${block.transactions.join('<br>')}
          </div>
        </div>
      </div>
    `;
    container.appendChild(card);
  }
}

function renderLogs() {
  const container = document.getElementById("console-logs");
  if (!container || !currentLogs) return;

  container.innerHTML = "";
  currentLogs.forEach(log => {
    const entry = document.createElement("div");
    entry.className = "console-log-entry";
    if (log.type === "error") entry.classList.add("error");
    if (log.type === "system") entry.classList.add("system");
    entry.innerText = log.text;
    container.appendChild(entry);
  });
  container.scrollTop = container.scrollHeight;
}

async function clearLogs() {
  try {
    // If logged in as merchant, only clear THIS merchant's logs
    let url = `${API_BASE}/api/clear-logs`;
    if (activeRole === 'merchant' && activeMerchantName) {
      url += `?merchant=${encodeURIComponent(activeMerchantName)}`;
    }
    const res = await fetch(url, { method: "POST" });
    if (res.ok) {
      const data = await res.json();
      currentLogs = data.logs;
      renderLogs();
    }
  } catch (err) {
    console.error(err);
  }
}

function updateHeaderStats() {
  if (!currentBlockchain) return;
  const heightStr = "#" + String(currentBlockchain.length).padStart(3, '0');
  const el = document.getElementById("header-block-height");
  if (el) el.innerText = heightStr;
}

// -------------------------------------------------------------
// PANEL 5: FEASIBILITY ECONOMIC CALCULATOR
// -------------------------------------------------------------

function updateEconomicCalculator() {
  const volInput = document.getElementById("calc-volume");
  if (!volInput) return;
  const volVal = parseInt(volInput.value);

  document.getElementById("calc-volume-label").innerText = volVal.toLocaleString('en-IN') + " TX";
  document.getElementById("calc-summary-vol").innerText = volVal.toLocaleString('en-IN');

  const cost = 2.00 - ((volVal - 1000) / 999000) * 1.50;
  const nodeCost = cost * 0.20;
  const apiCost = cost * 0.80;

  document.getElementById("calc-node-cost").innerText = `₹${nodeCost.toFixed(2)}`;
  document.getElementById("calc-api-cost").innerText = `₹${apiCost.toFixed(2)}`;
  document.getElementById("calc-total-cost").innerText = `₹${cost.toFixed(2)}`;
}

// -------------------------------------------------------------
// PANEL 6: PRODUCTION WEBHOOK & CRYPTO INTEGRATIONS
// -------------------------------------------------------------

async function generateHmacSignature() {
  const secret = document.getElementById("hmac-gen-secret").value.trim();
  const payload = document.getElementById("hmac-gen-payload").value.trim();

  if (!secret || !payload) {
    alert("Please enter both the HMAC secret key and JSON payload.");
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/prod/hmac`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ payload, secret })
    });
    if (res.ok) {
      const data = await res.json();
      document.getElementById("hmac-gen-result").innerText = data.signature;
    } else {
      document.getElementById("hmac-gen-result").innerText = "Calculation error. Check JSON format.";
    }
  } catch (err) {
    console.error(err);
    alert("API call failed.");
  }
}

// Triggers simulated post request to verify NPCI Webhook Receiver endpoint
async function triggerWebhookCallbackTest() {
  const amt = parseFloat(document.getElementById("webhook-test-amount").value);
  const name = document.getElementById("webhook-test-citizen").value.trim();

  if (isNaN(amt) || amt <= 0 || !name) {
    alert("Please enter a valid amount and citizen name.");
    return;
  }

  const payloadObj = {
    amount: amt,
    citizenName: name,
    status: "SETTLED",
    timestamp: new Date().toISOString()
  };
  const payloadStr = JSON.stringify(payloadObj);

  // Locally compute expected signature with sandbox keys to let server confirm matching signature
  // sandbox HMAC key: "sb_hmac_secret_key_88921a998ceee1893c0048abcdfefec88"
  // Using Web Crypto API or endpoint to calculate signature for headers
  try {
    const hmacRes = await fetch(`${API_BASE}/api/prod/hmac`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payload: payloadStr,
        secret: "sb_hmac_secret_key_88921a998ceee1893c0048abcdfefec88"
      })
    });
    const hmacData = await hmacRes.json();
    const signature = hmacData.signature;

    // Trigger POST call to webhook endpoint
    const webhookRes = await fetch(`${API_BASE}/webhook/notification`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-signature": signature,
        "x-timestamp": String(Date.now()),
        "x-merchant-id": "GOVT_RELIEF_SANDBOX_01"
      },
      body: payloadStr
    });

    if (webhookRes.ok) {
      const data = await webhookRes.json();
      document.getElementById("webhook-test-result").innerText = `✓ Webhook Trigger SUCCESS! Server Response: ${JSON.stringify(data)}. View results in compliance logs on sandbox panel.`;
      
      // Auto refresh logs if they are on simulator tab
      fetchState();
    } else {
      document.getElementById("webhook-test-result").innerText = "✗ Webhook trigger failed. Server returned error status.";
    }

  } catch (err) {
    console.error(err);
    document.getElementById("webhook-test-result").innerText = "✗ Network communication failure.";
  }
}
