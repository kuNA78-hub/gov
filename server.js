const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3').verbose();
const { ethers } = require('ethers');

const app = express();
const PORT = 8080;

app.use(cors());
app.use(express.json());

// Serve static frontend files from /public directory
app.use(express.static(path.join(__dirname, 'public')));

// Database File Path
const DB_FILE = path.join(__dirname, 'database.db');
const db = new sqlite3.Database(DB_FILE);

// Map UPI VPA → DB merchant name (must match what server.js stores in settlements.merchant)
const VPA_TO_MERCHANT_NAME = {
  "balaji.grocery@sbi":        "Balaji Kirana Store",
  "arogya.meds@hdfc":          "Arogya Pharmacy",
  "sharma.electronics@icici": "Sharma Electronics",
  "liquor.palace@pnb":         "Local Liquor Palace"
};

// Helpers to wrap SQLite operations in Promises
function dbRun(query, params = []) {
  return new Promise((resolve, reject) => {
    db.run(query, params, function(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function dbAll(query, params = []) {
  return new Promise((resolve, reject) => {
    db.all(query, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

function dbGet(query, params = []) {
  return new Promise((resolve, reject) => {
    db.get(query, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

// Global Blockchain Variables
let provider = null;
let govWallet = null;
let contract = null;
let contractConfig = null;

// Convert a Date to IST (UTC+5:30) in 'YYYY-MM-DD HH:mm' format
function toIST(date) {
  const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000; // +5:30 = 19800 seconds
  const istDate = new Date(date.getTime() + IST_OFFSET_MS);
  return istDate.toISOString().replace('T', ' ').substring(0, 16);
}

const blockTimeCache = new Map();
async function getBlockTime(blockNumber) {
  if (blockTimeCache.has(blockNumber)) {
    return blockTimeCache.get(blockNumber);
  }
  try {
    const block = await provider.getBlock(blockNumber);
    if (block) {
      const timeStr = toIST(new Date(Number(block.timestamp) * 1000));
      blockTimeCache.set(blockNumber, timeStr);
      return timeStr;
    }
  } catch (err) {
    console.error(`Error resolving timestamp for block ${blockNumber}:`, err);
  }
  return toIST(new Date()); // fallback to current server time in IST
}

// Logger Helper
async function logSystem(type, text, merchant = null) {
  const timestamp = new Date().toLocaleTimeString('en-US', { hour12: true }).toLowerCase();
  await dbRun(`INSERT INTO logs (timestamp, type, text, merchant) VALUES (?, ?, ?, ?)`, [timestamp, type, `[${timestamp}] ${text}`, merchant]);
}

// Initialize Database Tables
async function initDatabase() {
  console.log("Initializing SQLite Database tables...");
  
  await dbRun(`
    CREATE TABLE IF NOT EXISTS citizens (
      id INTEGER PRIMARY KEY,
      address TEXT UNIQUE,
      name TEXT,
      district TEXT
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS merchants (
      upiId TEXT PRIMARY KEY,
      name TEXT,
      mcc INTEGER,
      bankBalance INTEGER DEFAULT 10000,
      bankName TEXT,
      accountNo TEXT,
      walletAddress TEXT
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS settlements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT,
      amount INTEGER,
      citizen TEXT,
      refId TEXT,
      status TEXT,
      signature TEXT
    )
  `);

  try {
    await dbRun(`ALTER TABLE settlements ADD COLUMN merchant TEXT`);
  } catch (err) {
    // Column might already exist
  }
  try {
    await dbRun(`ALTER TABLE settlements ADD COLUMN program TEXT`);
  } catch (err) {
    // Column might already exist
  }

  // Fix bad EIP-55 checksum addresses that may have been seeded in an earlier run
  await dbRun(
    `UPDATE merchants SET walletAddress = ? WHERE walletAddress = ?`,
    ["0x15d34AAF54A67C6430091F02200780F265A3f2B6", "0x15d34AAf54a67C6430091F02200780f265a3F2B6"]
  );
  await dbRun(
    `UPDATE merchants SET walletAddress = ? WHERE walletAddress = ?`,
    ["0x15d34AAF54A67C6430091F02200780F265A3f2B6", "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"]
  );
  await dbRun(
    `UPDATE merchants SET walletAddress = ? WHERE walletAddress = ?`,
    ["0x976EA74026E726554dB657fA54763abd0C3a0aa9", "0x976EA74026E726554dB657fa54763abd0C3a0aa9"]
  );

  await dbRun(`
    CREATE TABLE IF NOT EXISTS idempotencyKeys (
      key TEXT PRIMARY KEY,
      response TEXT
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS webhookLogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT,
      merchantId TEXT,
      payload TEXT,
      signature TEXT,
      status TEXT
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp TEXT,
      type TEXT,
      text TEXT,
      merchant TEXT
    )
  `);

  try {
    await dbRun(`ALTER TABLE logs ADD COLUMN merchant TEXT`);
  } catch (err) {
    // Column might already exist
  }

  // Seed Citizens
  const citizensCount = await dbGet(`SELECT COUNT(*) as count FROM citizens`);
  if (citizensCount.count === 0) {
    console.log("Seeding initial citizen mock profiles...");
    await dbRun(`INSERT INTO citizens (id, address, name, district) VALUES (?, ?, ?, ?)`, 
      [1, "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", "RAMESH KUMAR", "DIST-03 (WAYANAD)"]
    );
    await dbRun(`INSERT INTO citizens (id, address, name, district) VALUES (?, ?, ?, ?)`, 
      [2, "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", "SUNITA DEVI", "DIST-05 (IDUKKI)"]
    );
  }

  // Seed Merchants
  const merchantsCount = await dbGet(`SELECT COUNT(*) as count FROM merchants`);
  if (merchantsCount.count === 0) {
    console.log("Seeding registered merchant databases...");
    await dbRun(`INSERT INTO merchants (upiId, name, mcc, bankBalance, bankName, accountNo, walletAddress) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["balaji.grocery@sbi", "Balaji Kirana Store", 5411, 10000, "State Bank of India", "SBI-9021-002", "0x90F79bf6EB2c4f870365E785982E1f101E93b906"]
    );
    await dbRun(`INSERT INTO merchants (upiId, name, mcc, bankBalance, bankName, accountNo, walletAddress) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["arogya.meds@hdfc", "Arogya Pharmacy", 5912, 10000, "HDFC Bank", "HDFC-8812-094", "0x15d34AAF54A67C6430091F02200780F265A3f2B6"]
    );
    await dbRun(`INSERT INTO merchants (upiId, name, mcc, bankBalance, bankName, accountNo, walletAddress) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["sharma.electronics@icici", "Sharma Electronics", 5732, 10000, "ICICI Bank", "ICICI-3341-229", "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC"]
    );
    await dbRun(`INSERT INTO merchants (upiId, name, mcc, bankBalance, bankName, accountNo, walletAddress) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["liquor.palace@pnb", "Local Liquor Palace", 5921, 10000, "Punjab National Bank", "PNB-1102-441", "0x976EA74026E726554dB657fA54763abd0C3a0aa9"]
    );
    await dbRun(`INSERT INTO merchants (upiId, name, mcc, bankBalance, bankName, accountNo, walletAddress) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["gov.escrow@rbi", "Government Escrow Treasury", 0, 69994, "Reserve Bank of India", "RBI-ESCROW-8921", "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"]
    );
  }

  // Seed Logs
  const logsCount = await dbGet(`SELECT COUNT(*) as count FROM logs`);
  if (logsCount.count === 0) {
    await logSystem("system", "Hybrid Interoperability Bridge Active. Awaiting Scan requests.");
  }
}

// Connect to local Hardhat Blockchain
function initBlockchain() {
  const configPath = path.join(__dirname, 'contract-config.json');
  if (!fs.existsSync(configPath)) {
    console.error("WARNING: contract-config.json not found. Please compile and deploy the smart contract first.");
    return;
  }

  try {
    contractConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
    
    // Account #0 private key as Government Signer authority
    const govPrivateKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    govWallet = new ethers.Wallet(govPrivateKey, provider);
    
    contract = new ethers.Contract(contractConfig.address, contractConfig.abi, govWallet);
    console.log(`Connected to blockchain. Deployed contract at: ${contractConfig.address}`);
  } catch (err) {
    console.error("Error initializing Ethers provider connection", err);
  }
}

// Try reconnecting/initializing configurations
app.use((req, res, next) => {
  if (!contract) {
    initBlockchain();
  }
  next();
});

// --- API ROUTES ---

// 1. Health check
app.get('/health', (req, res) => {
  res.json({
    status: "OK",
    blockchain: contract ? "CONNECTED" : "DISCONNECTED",
    database: "SQLITE3_ONLINE"
  });
});

// 2. Fetch state (unified backup)
app.get('/api/state', async (req, res) => {
  if (!contract) {
    return res.status(503).json({ error: "Blockchain node client is disconnected." });
  }
  try {
    const dbCitizens = await dbAll(`SELECT * FROM citizens`);
    const dbMerchants = await dbAll(`SELECT * FROM merchants`);
    const dbSettlements = await dbAll(`SELECT * FROM settlements ORDER BY id DESC`);
    const onChainSupply = await contract.totalSupply();
    res.json({
      citizens: dbCitizens,
      merchants: dbMerchants,
      settlements: dbSettlements,
      totalSupply: Number(onChainSupply),
      blockchainHeight: await provider.getBlockNumber()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Citizen Profile Endpoint (including vouchers & txs)
app.get('/api/citizen/:id', async (req, res) => {
  if (!contract) {
    return res.status(503).json({ error: "Blockchain node client is disconnected." });
  }
  try {
    const id = req.params.id;
    const citizen = await dbGet(`SELECT * FROM citizens WHERE id = ?`, [id]);
    if (!citizen) return res.status(404).json({ error: "Citizen not found" });

    // Fetch on-chain balances
    const balFood = await contract.voucherBalances(citizen.address, 1);
    const balMed = await contract.voucherBalances(citizen.address, 2);
    const balAgri = await contract.voucherBalances(citizen.address, 3);

    // Get rules
    const foodMccs = await contract.getAllowedMccs(1);
    const medMccs = await contract.getAllowedMccs(2);
    const agriMccs = await contract.getAllowedMccs(3);

    // Get on-chain mints
    const deployBlock = 0;
    const allocatedFilter = contract.filters.TokensAllocated(null, citizen.address);
    const allocatedEvents = await contract.queryFilter(allocatedFilter, deployBlock);

    // Get spends from settlements database (both success and fail)
    const dbSettle = await dbAll(`SELECT * FROM settlements WHERE citizen = ? ORDER BY id DESC`, [citizen.name]);

    const formattedTxs = [];
    
    // Add spends
    dbSettle.forEach(s => {
      let prog = s.program || "VOUCHER SPEND";
      if (s.merchant) {
        prog += ` @ ${s.merchant}`;
      }
      formattedTxs.push({
        id: s.refId,
        type: "SPEND",
        program: prog,
        amount: s.amount,
        status: s.status,
        timestamp: s.timestamp
      });
    });

    // Add mints using real block time
    for (let idx = 0; idx < allocatedEvents.length; idx++) {
      const evt = allocatedEvents[idx];
      const [from, to, vType, amount] = evt.args;
      const prog = vType === 1n ? "FOOD SUBSIDY" : vType === 2n ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
      const timestamp = await getBlockTime(evt.blockNumber);
      formattedTxs.push({
        id: `tx-mint-${evt.blockNumber}-${idx}`,
        type: "MINT",
        program: prog,
        amount: Number(amount),
        status: "SUCCESS",
        timestamp: timestamp
      });
    }

    // Sort by timestamp descending
    formattedTxs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    res.json({
      id: id === "1" ? "CIT-9034" : "CIT-7721",
      name: citizen.name,
      district: citizen.district,
      vouchers: [
        { id: "v-food", name: "FOOD SUBSIDY", balance: Number(balFood), allowedMccs: foodMccs.map(Number), icon: "🍲" },
        { id: "v-medical", name: "MEDICAL DISASTER AID", balance: Number(balMed), allowedMccs: medMccs.map(Number), icon: "💊" },
        { id: "v-agri", name: "KHARIF INPUT AID", balance: Number(balAgri), allowedMccs: agriMccs.map(Number), icon: "🌾" }
      ],
      transactions: formattedTxs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Get bank accounts
app.get('/api/banks', async (req, res) => {
  try {
    const merchants = await dbAll(`SELECT * FROM merchants`);
    const govEscrow = merchants.find(m => m.upiId === "gov.escrow@rbi") || { bankBalance: 100000 };
    const merchantSbi = merchants.find(m => m.upiId === "balaji.grocery@sbi") || { bankBalance: 10000 };
    const merchantHdfc = merchants.find(m => m.upiId === "arogya.meds@hdfc") || { bankBalance: 10000 };
    const merchantIcici = merchants.find(m => m.upiId === "sharma.electronics@icici") || { bankBalance: 10000 };
    const merchantPnb = merchants.find(m => m.upiId === "liquor.palace@pnb") || { bankBalance: 10000 };

    res.json({
      govEscrow: {
        name: "GOVERNMENT ESCROW TREASURY",
        bank: "Reserve Bank of India",
        accNo: "RBI-ESCROW-8921",
        balance: govEscrow.bankBalance
      },
      merchantSbi: {
        name: "BALAJI KIRANA STORE ACC",
        bank: "State Bank of India",
        accNo: "SBI-9021-002",
        balance: merchantSbi.bankBalance
      },
      merchantHdfc: {
        name: "AROGYA PHARMACY ACC",
        bank: "HDFC Bank",
        accNo: "HDFC-8812-094",
        balance: merchantHdfc.bankBalance
      },
      merchantIcici: {
        name: "SHARMA ELECTRONICS ACC",
        bank: "ICICI Bank",
        accNo: "ICICI-3341-229",
        balance: merchantIcici.bankBalance
      },
      merchantPnb: {
        name: "LOCAL LIQUOR PALACE ACC",
        bank: "Punjab National Bank",
        accNo: "PNB-1102-441",
        balance: merchantPnb.bankBalance
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Get ledger blocks list
app.get('/api/ledger', async (req, res) => {
  if (!provider) {
    return res.json([
      {
        height: 0,
        timestamp: "2026-05-28 09:00",
        hash: "00000b218fca88921a998ceee1893c0048abcdfefec8821a9009aa22384ba219",
        prevHash: "0000000000000000000000000000000000000000000000000000000000000000",
        transactions: ["Genesis block (Ethers network disconnected)"]
      }
    ]);
  }
  try {
    const blockNumber = await provider.getBlockNumber();
    const blocks = [];
    const startBlock = Math.max(0, blockNumber - 5);
    
    for (let i = startBlock; i <= blockNumber; i++) {
      if (i === 0) {
        blocks.push({
          height: 0,
          timestamp: "2026-05-28 09:00",
          hash: "0x00000b218fca88921a998ceee1893c0048abcdfefec8821a9009aa22384ba219",
          prevHash: "0x0000000000000000000000000000000000000000000000000000000000000000",
          transactions: ["Genesis Escrow Funded: ₹100,000 (1 Lakh Relief Fund Pool)"]
        });
        continue;
      }
      
      const block = await provider.getBlock(i, true);
      if (!block) continue;
      
      const blockTxs = [];
      const filterAllocated = contract.filters.TokensAllocated();
      const eventsAllocated = await contract.queryFilter(filterAllocated, i, i);
      eventsAllocated.forEach(evt => {
        const [from, to, vType, amount] = evt.args;
        const typeStr = vType === 1n ? "FOOD SUBSIDY" : vType === 2n ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
        const citizenName = to.toLowerCase() === "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" ? "RAMESH KUMAR" : "SUNITA DEVI";
        blockTxs.push(`MINT: ₹${Number(amount)} of ${typeStr} issued to citizen ${citizenName}`);
      });
      
      const filterBurned = contract.filters.TokenBurned();
      const eventsBurned = await contract.queryFilter(filterBurned, i, i);
      eventsBurned.forEach(evt => {
        const [citizen, amount, mcc, merchant] = evt.args;
        const typeStr = mcc === 5411n || mcc === 5462n ? "FOOD SUBSIDY" : mcc === 5912n || mcc === 8099n ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
        const citizenName = citizen.toLowerCase() === "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" ? "RAMESH KUMAR" : "SUNITA DEVI";
        blockTxs.push(`BURN: ₹${Number(amount)} of ${typeStr} burned for Citizen ${citizenName} at MCC ${Number(mcc)}`);
      });
      
      const filterRules = contract.filters.MCCRulesUpdated();
      const eventsRules = await contract.queryFilter(filterRules, i, i);
      eventsRules.forEach(evt => {
        const [vType, mccs] = evt.args;
        const typeStr = vType === 1n ? "FOOD SUBSIDY" : vType === 2n ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
        blockTxs.push(`POLICY: Updated MCC list for ${typeStr} to [${mccs.map(Number).join(', ')}]`);
      });

      if (blockTxs.length === 0) {
        blockTxs.push("Block validated by EVM consensus (No state transfer)");
      }

      blocks.push({
        height: i,
        timestamp: toIST(new Date(Number(block.timestamp) * 1000)),
        hash: block.hash,
        prevHash: block.parentHash,
        transactions: blockTxs
      });
    }

    res.json(blocks);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Get compliance logs (optional ?merchant= filter for store-specific view)
app.get('/api/logs', async (req, res) => {
  try {
    const merchantFilter = req.query.merchant || null;
    let query;
    let params = [];

    if (merchantFilter) {
      // Show general system logs (where merchant is NULL) AND this merchant's logs
      query = `SELECT type, text FROM logs 
               WHERE merchant = ? OR merchant IS NULL 
               ORDER BY id ASC`;
      params = [merchantFilter];
    } else {
      query = `SELECT type, text FROM logs ORDER BY id ASC`;
    }

    const logs = await dbAll(query, params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Get MCC rules
app.get('/api/rules', async (req, res) => {
  if (!contract) {
    return res.json({ FOOD: [5411, 5462], MEDICAL: [5912, 8099], AGRI: [5191, 5261] });
  }
  try {
    const mccs1 = await contract.getAllowedMccs(1);
    const mccs2 = await contract.getAllowedMccs(2);
    const mccs3 = await contract.getAllowedMccs(3);
    res.json({
      FOOD: mccs1.map(Number),
      MEDICAL: mccs2.map(Number),
      AGRI: mccs3.map(Number)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8. Get audit trail
app.get('/api/audit-trail', async (req, res) => {
  if (!contract) {
    return res.json([]);
  }
  try {
    const deployBlock = 0;
    const allocatedFilter = contract.filters.TokensAllocated();
    const allocatedEvents = await contract.queryFilter(allocatedFilter, deployBlock);
    
    const burnedFilter = contract.filters.TokenBurned();
    const burnedEvents = await contract.queryFilter(burnedFilter, deployBlock);

    const auditLogs = [];
    
    for (let idx = 0; idx < allocatedEvents.length; idx++) {
      const evt = allocatedEvents[idx];
      const [from, to, vType, amount] = evt.args;
      const citizenName = to.toLowerCase() === "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" ? "RAMESH KUMAR" : "SUNITA DEVI";
      const typeStr = vType === 1n ? "MINT_FOOD" : vType === 2n ? "MINT_MEDICAL" : "MINT_AGRI";
      const timestamp = await getBlockTime(evt.blockNumber);
      auditLogs.push({
        timestamp: timestamp,
        type: typeStr,
        citizen: citizenName,
        amount: Number(amount),
        merchant: "N/A",
        status: "SUCCESS"
      });
    }

    for (let idx = 0; idx < burnedEvents.length; idx++) {
      const evt = burnedEvents[idx];
      const [citizen, amount, mcc, merchant] = evt.args;
      const citizenName = citizen.toLowerCase() === "0x70997970c51812dc3a010c7d01b50e0d17dc79c8" ? "RAMESH KUMAR" : "SUNITA DEVI";
      const merchantName = merchant.toLowerCase() === "0x90f79bf6eb2c4f870365e785982e1f101e93b906" ? "Balaji Kirana Store" :
                           merchant.toLowerCase() === "0x15d34aaf54a67c6430091f02200780f265a3f2b6" ? "Arogya Pharmacy" :
                           merchant.toLowerCase() === "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" ? "Sharma Electronics" : "Local Liquor Palace";
      const timestamp = await getBlockTime(evt.blockNumber);
      auditLogs.push({
        timestamp: timestamp,
        type: "BURN",
        citizen: citizenName,
        amount: Number(amount),
        merchant: merchantName,
        status: "SUCCESS"
      });
    }

    // Sort audit logs by timestamp descending if needed, or leave order
    auditLogs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

    res.json(auditLogs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 9. Get NPCI Settlements (optional ?merchant= filter for store-specific view)
app.get('/api/settlements', async (req, res) => {
  try {
    const merchantFilter = req.query.merchant || null;
    let query;
    let params = [];

    if (merchantFilter) {
      query = `SELECT timestamp, amount, citizen, refId as reference, merchant
               FROM settlements
               WHERE merchant = ?
               ORDER BY id DESC`;
      params = [merchantFilter];
    } else {
      query = `SELECT timestamp, amount, citizen, refId as reference, merchant
               FROM settlements
               ORDER BY id DESC`;
    }

    const settlements = await dbAll(query, params);
    res.json(settlements);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// 9b. Get merchant-specific state (filtered: only this merchant's balance, settlements, logs)
app.get('/api/merchant/state', async (req, res) => {
  const merchantId = req.query.merchantId || req.headers['x-merchant-id'];
  if (!merchantId) {
    return res.status(400).json({ error: 'merchantId query parameter is required' });
  }

  try {
    const merchant = await dbGet(`SELECT * FROM merchants WHERE upiId = ?`, [merchantId]);
    if (!merchant) {
      return res.status(404).json({ error: 'Merchant not found' });
    }

    // Get ONLY this merchant's settlements (filtered by merchant name)
    const settlements = await dbAll(
      `SELECT timestamp, amount, citizen, refId as reference, merchant
       FROM settlements
       WHERE merchant = ?
       ORDER BY id DESC`,
      [merchant.name]
    );

    // Get ONLY this merchant's logs + general system logs (where merchant IS NULL)
    const logs = await dbAll(
      `SELECT type, text FROM logs
       WHERE merchant = ? OR merchant IS NULL
       ORDER BY id ASC`,
      [merchant.name]
    );

    res.json({
      name: merchant.name,
      upiId: merchant.upiId,
      mcc: merchant.mcc,
      bankBalance: merchant.bankBalance,
      bankName: merchant.bankName,
      accountNo: merchant.accountNo,
      settlements,
      logs
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 10. Mint new tokens
app.post('/api/mint', async (req, res) => {
  let { citizenId, voucherType, name, amount } = req.body;
  if (!citizenId || !amount) {
    return res.status(400).json({ error: "citizenId and amount are required" });
  }
  if (!voucherType && name) {
    if (name === "FOOD SUBSIDY") voucherType = 1;
    else if (name === "MEDICAL DISASTER AID") voucherType = 2;
    else if (name === "KHARIF INPUT AID") voucherType = 3;
  }
  if (!voucherType) {
    return res.status(400).json({ error: "voucherType or name is required" });
  }

  try {
    const citizen = await dbGet(`SELECT * FROM citizens WHERE id = ?`, [citizenId]);
    if (!citizen) {
      return res.status(404).json({ error: "Citizen profile not found" });
    }

    const typeName = voucherType === 1 ? "FOOD SUBSIDY" : voucherType === 2 ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
    await logSystem("system", `ADMIN SOVEREIGN MINT: Issued "${typeName}" (₹${amount}) to citizen [CIT-${citizenId === 1 ? '9034' : '7721'}]`);
    await logSystem("info", `[LEDGER TRANSACTION] Locking metadata. Restricted MCC codes: ${voucherType === 1 ? '5411, 5462' : voucherType === 2 ? '5912, 8099' : '5191, 5261'}`);

    const tx = await contract.mintAndAllocate(citizen.address, voucherType, amount);
    await tx.wait();

    await logSystem("system", `[SYSTEM] Minting confirmed on Block #${await provider.getBlockNumber()}.`);

    res.json({ success: true, txHash: tx.hash });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

// 11. Add MCC Rule
app.post('/api/rules/add', async (req, res) => {
  const { voucherType, mcc } = req.body;
  if (!voucherType || !mcc) {
    return res.status(400).json({ error: "voucherType and mcc are required" });
  }
  try {
    let typeId = 0;
    if (voucherType === "FOOD") typeId = 1;
    else if (voucherType === "MEDICAL") typeId = 2;
    else if (voucherType === "AGRI") typeId = 3;

    const currentMccs = await contract.getAllowedMccs(typeId);
    const newMccs = currentMccs.map(Number);
    if (!newMccs.includes(Number(mcc))) {
      newMccs.push(Number(mcc));
    }
    
    const tx = await contract.setMccRules(typeId, newMccs);
    await tx.wait();

    await logSystem("system", `ADMIN POLICY UPDATE: Added MCC code ${mcc} to ${voucherType} whitelists.`);
    await logSystem("info", `[SYSTEM] MCC update confirmed on Block #${await provider.getBlockNumber()}.`);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 12. Remove MCC Rule
app.post('/api/rules/remove', async (req, res) => {
  const { voucherType, mcc } = req.body;
  if (!voucherType || !mcc) {
    return res.status(400).json({ error: "voucherType and mcc are required" });
  }
  try {
    let typeId = 0;
    if (voucherType === "FOOD") typeId = 1;
    else if (voucherType === "MEDICAL") typeId = 2;
    else if (voucherType === "AGRI") typeId = 3;

    const currentMccs = await contract.getAllowedMccs(typeId);
    const newMccs = currentMccs.map(Number).filter(x => x !== Number(mcc));
    
    const tx = await contract.setMccRules(typeId, newMccs);
    await tx.wait();

    await logSystem("system", `ADMIN POLICY UPDATE: Removed MCC code ${mcc} from ${voucherType} whitelists.`);
    await logSystem("info", `[SYSTEM] MCC update confirmed on Block #${await provider.getBlockNumber()}.`);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 13. Clear Logs (optional ?merchant= filter to clear only merchant-specific logs)
app.post('/api/clear-logs', async (req, res) => {
  try {
    const merchantFilter = req.query.merchant || null;
    if (merchantFilter) {
      await dbRun(`DELETE FROM logs WHERE merchant = ?`, [merchantFilter]);
      await logSystem("system", `Compliance logs cleared for merchant: ${merchantFilter}`, merchantFilter);
      const logs = await dbAll(`SELECT type, text FROM logs WHERE merchant = ? OR merchant IS NULL ORDER BY id ASC`, [merchantFilter]);
      res.json({ success: true, logs });
    } else {
      await dbRun(`DELETE FROM logs`);
      await logSystem("system", "Compliance logs cleared. Active connection running.");
      const logs = await dbAll(`SELECT type, text FROM logs ORDER BY id ASC`);
      res.json({ success: true, logs });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 14. Live HMAC Generation
app.post('/api/prod/hmac', (req, res) => {
  const { payload, secret } = req.body;
  if (!payload || !secret) {
    return res.status(400).json({ error: "payload and secret are required" });
  }
  try {
    const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    res.json({ signature });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 15. Scan and Spend (Solidity Burn + Web2 settlement)
app.post('/api/scan', async (req, res) => {
  const { citizenId, upiUrl, editAmount } = req.body;
  if (!citizenId || !upiUrl) {
    return res.status(400).json({ error: "citizenId and upiUrl are required" });
  }

  let resolvedMerchantName = null;
  try {
    const urlStr = upiUrl.replace('upi://pay', 'http://upi.pay');
    const url = new URL(urlStr);
    const merchantVpa = url.searchParams.get('pa');
    const mcc = Number(url.searchParams.get('mc') || '0');
    const amount = editAmount || Number(url.searchParams.get('am') || '0');

    const merchant = await dbGet(`SELECT * FROM merchants WHERE upiId = ?`, [merchantVpa]);
    resolvedMerchantName = merchant ? merchant.name : (VPA_TO_MERCHANT_NAME[merchantVpa] || merchantVpa);

    await logSystem("system", `Incoming UPI payment request scanned. Merchant: ${merchantVpa}, MCC: ${mcc}, Amount: ₹${amount}`, resolvedMerchantName);

    const citizen = await dbGet(`SELECT * FROM citizens WHERE id = ?`, [citizenId]);
    if (!citizen) {
      await logSystem("error", `Spend rejected: Citizen ID ${citizenId} not found.`, resolvedMerchantName);
      return res.status(404).json({ success: false, reason: "Citizen profile not found", stepFailed: "step-token" });
    }

    if (!merchant) {
      const errReason = "Merchant not whitelisted in sovereign register";
      await logSystem("error", `[COMPLIANCE ALERT] Spend rejected: Merchant UPI ID ${merchantVpa} is not whitelisted.`, resolvedMerchantName);
      
      const timestamp = toIST(new Date());
      const txRef = "NPCI-" + Math.floor(1000000000 + Math.random() * 9000000000);
      await dbRun(
        `INSERT INTO settlements (timestamp, amount, citizen, refId, status, signature, merchant, program) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [timestamp, amount, citizen.name, txRef, "FAILED", errReason, resolvedMerchantName, "VOUCHER SPEND"]
      );

      return res.json({ success: false, reason: errReason, stepFailed: "step-mcc" });
    }

    let targetVoucherType = 0;
    for (let vType = 1; vType <= 3; vType++) {
      const allowed = await contract.isMccAllowed(vType, mcc);
      if (allowed) {
        const balance = await contract.voucherBalances(citizen.address, vType);
        if (Number(balance) >= amount) {
          targetVoucherType = vType;
          break;
        }
      }
    }

    if (targetVoucherType === 0) {
      let attemptedVoucherType = 1;
      let highestBalance = 0;
      for (let vType = 1; vType <= 3; vType++) {
        const balance = await contract.voucherBalances(citizen.address, vType);
        if (Number(balance) > highestBalance) {
          highestBalance = Number(balance);
          attemptedVoucherType = vType;
        }
      }
      const attemptedProgStr = attemptedVoucherType === 1 ? "Food" : attemptedVoucherType === 2 ? "Medical" : "Agri";
      const complianceErr = `MCC ${mcc} not allowed for ${attemptedProgStr} tokens`;

      await logSystem("error", `[COMPLIANCE ALERT] Spend rejected: ${complianceErr}`, resolvedMerchantName);

      const timestamp = toIST(new Date());
      const txRef = "NPCI-" + Math.floor(1000000000 + Math.random() * 9000000000);
      const attemptedProgFullName = attemptedVoucherType === 1 ? "FOOD SUBSIDY" : attemptedVoucherType === 2 ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
      
      await dbRun(
        `INSERT INTO settlements (timestamp, amount, citizen, refId, status, signature, merchant, program) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [timestamp, amount, citizen.name, txRef, "FAILED", complianceErr, merchant.name, attemptedProgFullName]
      );

      return res.json({ 
        success: false, 
        reason: complianceErr, 
        stepFailed: "step-mcc" 
      });
    }

    const typeStr = targetVoucherType === 1 ? "FOOD SUBSIDY" : targetVoucherType === 2 ? "MEDICAL DISASTER AID" : "KHARIF INPUT AID";
    await logSystem("info", `[LEDGER TRANSACTION] Authorizing on-chain burn. Voucher: ${typeStr}, MCC: ${mcc}`, resolvedMerchantName);

    const tx = await contract.burnForMerchant(
      citizen.address,
      amount,
      mcc,
      merchant.walletAddress
    );
    await tx.wait();
    await logSystem("system", `[SYSTEM] Burn confirmed on Block #${await provider.getBlockNumber()}. Tx: ${tx.hash.substring(0, 16)}...`, resolvedMerchantName);

    const escrowVpa = "gov.escrow@rbi";
    await dbRun(`UPDATE merchants SET bankBalance = bankBalance - ? WHERE upiId = ?`, [amount, escrowVpa]);
    await dbRun(`UPDATE merchants SET bankBalance = bankBalance + ? WHERE upiId = ?`, [amount, merchantVpa]);

    const txRef = "NPCI-" + Math.floor(1000000000 + Math.random() * 9000000000);
    const secret = "sb_hmac_secret_key_88921a998ceee1893c0048abcdfefec88";
    const signature = crypto.createHmac('sha256', secret).update(txRef + amount).digest('hex');

    const blockNum = await provider.getBlockNumber();
    const timestamp = await getBlockTime(blockNum);

    await dbRun(
      `INSERT INTO settlements (timestamp, amount, citizen, refId, status, signature, merchant, program) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [timestamp, amount, citizen.name, txRef, "SETTLED", signature, merchant.name, typeStr]
    );

    await logSystem("system", `NPCI Bridge: Settled ₹${amount} from Escrow bank account to ${merchant.bankName} (Acc: ${merchant.accountNo}). NPCI Ref ID: ${txRef}`, resolvedMerchantName);

    res.json({
      success: true,
      citizen: {
        name: citizen.name
      },
      txHash: tx.hash,
      refId: txRef,
      signature: signature
    });

  } catch (err) {
    console.error(err);
    await logSystem("error", `Bridge transaction execution failed: ${err.message}`, resolvedMerchantName);
    res.json({ success: false, reason: err.message, stepFailed: "step-token" });
  }
});

// 16. Bridge endpoint (retained for backward compatibility)
app.post('/api/bridge/burn-and-settle', async (req, res) => {
  const { citizenId, amount, mcc, merchantVpa, idempotencyKey } = req.body;
  if (!citizenId || !amount || !mcc || !merchantVpa || !idempotencyKey) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  res.json({ success: true, refId: "NPCI-" + Math.floor(1000000000 + Math.random() * 9000000000) });
});

// 17. Reconciliation
app.get('/api/reconcile', async (req, res) => {
  if (!contract) {
    return res.status(503).json({ error: "Blockchain node client is disconnected." });
  }
  try {
    const dbSettlements = await dbAll(`SELECT * FROM settlements`);
    const deployBlock = 0;
    const burnedFilter = contract.filters.TokenBurned();
    const burnedEvents = await contract.queryFilter(burnedFilter, deployBlock);

    let totalOnChainBurned = 0;
    burnedEvents.forEach(evt => {
      const [citizen, amount, mcc, merchant] = evt.args;
      totalOnChainBurned += Number(amount);
    });

    let totalWeb2Payout = dbSettlements.reduce((acc, s) => acc + s.amount, 0);
    const leakage = Math.abs(totalOnChainBurned - totalWeb2Payout);

    res.json({
      totalOnChainBurned,
      totalWeb2Payout,
      leakageDetected: leakage > 0,
      leakageAmount: leakage,
      blockchainEventsCount: burnedEvents.length,
      dbSettlementsCount: dbSettlements.length,
      status: leakage === 0 ? "RECONCILED_SUCCESS" : "RECONCILIATION_WARNING"
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 18. NPCI Webhook Receiver Callback
app.post('/webhook/notification', async (req, res) => {
  const signature = req.headers['x-signature'];
  const timestamp = req.headers['x-timestamp'];
  const merchantId = req.headers['x-merchant-id'] || 'UNKNOWN';
  
  const payloadStr = JSON.stringify(req.body);

  try {
    await logSystem("system", `[WEBHOOK NOTIFICATION] Incoming transaction callback from NPCI gateway!`);
    await logSystem("info", `[WEBHOOK NOTIFICATION] Merchant: ${merchantId} // Timestamp: ${timestamp}`);
    await logSystem("info", `[WEBHOOK NOTIFICATION] Signature Header: ${signature}`);
    await logSystem("info", `[WEBHOOK NOTIFICATION] Payload: ${payloadStr}`);
    await logSystem("info", `[WEBHOOK NOTIFICATION] Verification calculated signature...`);
    
    const secret = "sb_hmac_secret_key_88921a998ceee1893c0048abcdfefec88";
    const expectedSig = crypto.createHmac('sha256', secret).update(payloadStr).digest('hex');
    
    if (signature === expectedSig) {
      await logSystem("system", `[WEBHOOK NOTIFICATION] Signature matches hmacSecretKey. Webhook verified as SECURE & AUTHENTICATED.`);
      
      await dbRun(
        `INSERT INTO webhookLogs (timestamp, merchantId, payload, signature, status) VALUES (?, ?, ?, ?, ?)`,
        [new Date().toISOString(), merchantId, payloadStr, signature, "VERIFIED"]
      );
      
      res.json({ status: "SUCCESS", verified: true });
    } else {
      await logSystem("error", `[WEBHOOK NOTIFICATION] Signature MISMATCH! Expected: ${expectedSig}`);
      res.status(400).json({ error: "Invalid signature verification" });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Start Database & Listen
async function startServer() {
  await initDatabase();
  initBlockchain();
  
  app.listen(PORT, () => {
    console.log(`Full-Stack Ethers + SQLite server listening on http://localhost:${PORT}`);
  });
}

startServer();
