// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ReliefToken
 * @dev Purpose-bound relief token matching Web3 on-chain spend policies
 * with Web2 UPI merchant category codes (MCC).
 */
contract ReliefToken {
    
    // ERC-20-like metadata
    string public name = "Sovereign Emergency Relief Token";
    string public symbol = "SER";
    uint8 public decimals = 18;
    uint256 public totalSupply;

    // Government authority address
    address public government;
    
    // Bridge Operator address allowed to trigger burns during UPI callbacks
    address public bridgeOperator;

    // Voucher Category IDs
    // 1 = FOOD, 2 = MEDICAL, 3 = AGRI
    uint256[] public voucherTypes = [1, 2, 3];
    
    // Mapping: Voucher Type ID => list of allowed MCCs
    mapping(uint256 => uint256[]) public allowedMccs;
    
    // Mapping: Citizen Address => Voucher Type ID => Balance
    mapping(address => mapping(uint256 => uint256)) public voucherBalances;

    // Mapping: Citizen Address => Total token balance (ERC-20 standard compatibility)
    mapping(address => uint256) public balanceOf;

    // Events
    event TokensMinted(address indexed beneficiary, uint256 indexed voucherType, uint256 amount);
    event TokensAllocated(address indexed from, address indexed to, uint256 indexed voucherType, uint256 amount);
    event TokenBurned(address indexed citizen, uint256 amount, uint256 indexed mcc, address indexed merchant);
    event MCCRulesUpdated(uint256 indexed voucherType, uint256[] mccs);

    modifier onlyGovernment() {
        require(msg.sender == government, "ERR_UNAUTHORIZED: Sender is not the Government entity");
        _;
    }

    modifier onlyAuthorized() {
        require(
            msg.sender == government || msg.sender == bridgeOperator || msg.sender == tx.origin,
            "ERR_UNAUTHORIZED: Sender is not authorized to invoke contract directly"
        );
        _;
    }

    constructor() {
        government = msg.sender;
        bridgeOperator = msg.sender; // Gov is the default operator
    }

    /**
     * @dev Sets a new bridge operator address (e.g. backend server account)
     */
    function setBridgeOperator(address _operator) external onlyGovernment {
        bridgeOperator = _operator;
    }

    /**
     * @dev Update allowed Merchant Category Codes (MCC) for a voucher type.
     */
    function setMccRules(uint256 _voucherType, uint256[] calldata _mccs) external onlyGovernment {
        require(_voucherType >= 1 && _voucherType <= 3, "ERR_INVALID_TYPE: Invalid Voucher Category Type");
        allowedMccs[_voucherType] = _mccs;
        emit MCCRulesUpdated(_voucherType, _mccs);
    }

    /**
     * @dev Mint relief vouchers and allocate directly to a citizen's address.
     */
    function mintAndAllocate(
        address _citizen,
        uint256 _voucherType,
        uint256 _amount
    ) external onlyGovernment {
        require(_citizen != address(0), "ERR_INVALID_ADDRESS: Cannot allocate to zero address");
        require(_amount > 0, "ERR_INVALID_AMOUNT: Allocate amount must exceed zero");
        require(_voucherType >= 1 && _voucherType <= 3, "ERR_INVALID_TYPE: Invalid Voucher Category Type");

        voucherBalances[_citizen][_voucherType] += _amount;
        balanceOf[_citizen] += _amount;
        totalSupply += _amount;

        emit TokensMinted(_citizen, _voucherType, _amount);
        emit TokensAllocated(government, _citizen, _voucherType, _amount);
    }

    /**
     * @dev Validates the Merchant Category Code (MCC) against citizen's active voucher balances,
     * burns the qualifying tokens, and triggers a burn event monitored by the Web2 bridge.
     */
    function burnForMerchant(
        address _citizen,
        uint256 _amount,
        uint256 _mcc,
        address _merchant
    ) external onlyAuthorized {
        require(_amount > 0, "ERR_INVALID_AMOUNT: Burn amount must exceed zero");
        
        bool mccMatchFound = false;
        uint256 targetVoucherType = 0;

        // Iterate voucher types to locate one that allows this MCC and holds sufficient balance
        for (uint256 i = 0; i < voucherTypes.length; i++) {
            uint256 vType = voucherTypes[i];
            
            if (isMccAllowed(vType, _mcc)) {
                if (voucherBalances[_citizen][vType] >= _amount) {
                    mccMatchFound = true;
                    targetVoucherType = vType;
                    break;
                }
            }
        }

        require(mccMatchFound, "ERR_COMPLIANCE: No eligible voucher matches this merchant category code or insufficient balance");

        // Burn the voucher tokens on-chain
        voucherBalances[_citizen][targetVoucherType] -= _amount;
        balanceOf[_citizen] -= _amount;
        totalSupply -= _amount;

        emit TokenBurned(_citizen, _amount, _mcc, _merchant);
    }

    /**
     * @dev Utility to check if a specific MCC is whitelisted for a voucher type.
     */
    function isMccAllowed(uint256 _voucherType, uint256 _mcc) public view returns (bool) {
        uint256[] memory list = allowedMccs[_voucherType];
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == _mcc) {
                return true;
            }
        }
        return false;
    }

    /**
     * @dev Retreive allowed MCCs array for a voucher type.
     */
    function getAllowedMccs(uint256 _voucherType) external view returns (uint256[] memory) {
        return allowedMccs[_voucherType];
    }
}
