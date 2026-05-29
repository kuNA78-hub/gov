const hre = require("hardhat");
const fs = require("fs");
const path = require("path");

async function main() {
  console.log("Compiling and deploying ReliefToken...");

  // Compile and deploy ReliefToken
  const ReliefToken = await hre.ethers.getContractFactory("ReliefToken");
  const token = await ReliefToken.deploy();
  await token.waitForDeployment();

  const contractAddress = await token.getAddress();
  console.log(`ReliefToken deployed successfully to address: ${contractAddress}`);

  // Set default allowed MCC category rules for the 3 voucher types
  // 1 = FOOD, 2 = MEDICAL, 3 = AGRI
  console.log("Configuring default Smart Contract MCC rules...");
  await token.setMccRules(1, [5411, 5462]); // Food (Grocery, Bakery)
  await token.setMccRules(2, [5912, 8099]); // Medical (Pharmacy, Med Services)
  await token.setMccRules(3, [5191, 5261]); // Agri (Farm Supplies, Garden)

  console.log("Allowed MCC policy rules configured on-chain.");

  console.log("Minting initial allocations to citizens...");
  // Ramesh: 500 FOOD, 200 MEDICAL
  await token.mintAndAllocate("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", 1, 500);
  await token.mintAndAllocate("0x70997970C51812dc3A010C7d01b50e0d17dc79C8", 2, 200);
  // Sunita: 4000 FOOD, 8000 AGRI
  await token.mintAndAllocate("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", 1, 4000);
  await token.mintAndAllocate("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", 3, 8000);
  console.log("Initial allocations minted.");

  // Save the contract configuration (Address and ABI) for Express server to read
  const artifactPath = path.join(__dirname, "../artifacts/contracts/ReliefToken.sol/ReliefToken.json");
  const contractArtifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  const config = {
    address: contractAddress,
    abi: contractArtifact.abi
  };

  fs.writeFileSync(
    path.join(__dirname, "../contract-config.json"),
    JSON.stringify(config, null, 2),
    "utf8"
  );
  
  console.log("Exported deployment configuration to contract-config.json");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
